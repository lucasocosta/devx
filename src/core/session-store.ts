import { compileExtraRedactPatterns, redactSecretsWithPatterns, redactSecrets, redactSecretsInPayload, type KeepFields } from "./redact.js";
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { constants, lstat, mkdir, open, readdir, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { readArtifactFileIfExists } from "./artifacts.js";
import { decodeJsonl, encodeJsonl, sameJsonDocument, type JsonlLayout } from "./jsonl.js";
import { normalizeContextPath } from "./workspace-text.js";
import { assertLockHeld, LockLostError, withFileLock } from "./file-lock.js";
import { decisionLabels, optionalDecisionLabels, statusLabels } from "./labels.js";
import {
  createExistingWorktreeContext,
  GitWorktreeSandbox,
  hasRecoverableBranch,
} from "../sandbox/git-worktree-sandbox.js";
import type {
  ArtifactRecord,
  ContextWindowUsage,
  ForEachStageCheckpoint,
  GateAction,
  GateKind,
  GateMode,
  OptionalStageDefault,
  PendingReview,
  HarnessEvent,
  InterventionDelivery,
  ProducedArtifactRef,
  ProjectContextSourceRef,
  ReusableSessionEntry,
  RunAttachmentMetadata,
  RunBudget,
  SessionReuseMode,
  SessionWorktreeState,
  StageDecisionSnapshot,
  StageExecutionKind,
  StageExecutionResult,
  StageStatus,
  TaskComplexity,
  ToolFileEdit,
  UsageMetrics,
  PermissionDecisionRecord,
  RecordedApproval,
  UserInputRecord,
  WorkflowBlocker,
  WorkflowRunState,
  WorktreeStatus,
} from "./types.js";
import { accumulateUsage, createEmptyUsageMetrics, mergeUsageMetrics } from "./usage.js";

export const SESSION_RECORD_VERSION = 1;
const MAX_STAGE_TOOLS = 200;
const MAX_TOOL_DETAILED_OUTPUT_CHARS = 16_384;
const MAX_TOOL_SUMMARY_CHARS = 2_048;
const MAX_TOOL_ARGS_CHARS = 1_024;
const MAX_STAGE_OUTPUT_CHARS = 131_072;
const MAX_ARTIFACT_CONTENT_CHARS = 262_144;
const MAX_SUMMARY_TASK_CHARS = 400;
/** Conversões por posse da trava. Outros processos esperam no máximo 5 s para gravar. */
const MIGRATION_BATCH = 50;
/** Nome que atomicWrite dá ao arquivo antes de publicá-lo. */
const TEMPORARY_FILE =
  /^(?:\.index-dirty|[a-zA-Z0-9_-]{3,80}\.jsonl?)\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/;
/** Nome da cópia preservada quando os dois formatos da mesma sessão se contradizem. */
const CONFLICT_FILE = /^[a-zA-Z0-9_-]{3,80}\.jsonl?\.[0-9a-f-]{36}\.conflict$/;

export const SessionIdSchema = z
  .string()
  .regex(/^[a-zA-Z0-9_-]{3,80}$/, "ID de sessão inválido.")
  .refine((id) => id.toLowerCase() !== "index", "ID de sessão reservado.");

export interface SessionStageSummary {
  id: string;
  title: string;
  agent: string;
  gate: GateMode;
  gateAllowSkip?: boolean;
  /** Identidade de cada aprovação obrigatória da etapa e dos sub-workflows dela. Ausente em sessões de versões anteriores. */
  mandatoryApprovals?: RecordedApproval[];
  kind?: StageExecutionKind;
  optional?: boolean;
  optionalDefault?: OptionalStageDefault;
  status: StageStatus;
  model?: string;
  reasoningEffort?: string;
  attempt?: number;
  durationMs?: number;
}

export interface SessionToolCallRecord {
  toolCallId: string;
  stageKey: string;
  stageId: string;
  agentId: string;
  toolName: string;
  toolTitle?: string;
  argsSummary?: string;
  displayCommand?: string;
  readOnly?: boolean;
  mcpServer?: string;
  status: "running" | "ok" | "error";
  startedAtMs: number;
  durationMs?: number;
  resultSummary?: string;
  detailedOutput?: string;
  fileEdits?: ToolFileEdit[];
  error?: string;
}

export interface SessionSubagentRecord {
  toolCallId?: string;
  name: string;
  displayName: string;
  status: "running" | "ok" | "error";
}

export interface SessionStageRunRecord {
  key: string;
  stageId: string;
  stageTitle: string;
  stageKind?: StageExecutionKind;
  agentId: string;
  childWorkflowId?: string;
  attempt: number;
  gate: GateMode;
  model?: string;
  reasoningEffort?: string;
  callPath?: string;
  rootStageId?: string;
  parentStageKey?: string;
  status: StageStatus;
  startedAt: string;
  startedAtMs: number;
  finishedAt?: string;
  durationMs?: number;
  requiredSkills: string[];
  optionalSkills: string[];
  customTools?: string[];
  mcpServers?: string[];
  loadedSkills: Array<{ id: string; trigger: string; fromCache: boolean }>;
  invokedSkills: string[];
  subagents: SessionSubagentRecord[];
  tools: SessionToolCallRecord[];
  omittedTools?: number;
  toolCounts: { total: number; ok: number; error: number };
  /** null after an agent message, undefined for older sessions without event order. */
  lastCompletedToolId?: string | null;
  outputSummary?: string;
  output?: string;
  producedArtifacts?: ProducedArtifactRef[];
  gateAction?: GateAction;
  verdict?: string;
  verdictTarget?: string;
  deliveredInputs?: string[];
  sessionMode?: SessionReuseMode;
  sessionFallbackReason?: string;
  forEachProgress?: StageExecutionResult["forEachProgress"];
  parallelBranches?: StageExecutionResult["parallelBranches"];
  error?: string;
  usage: UsageMetrics;
  compactions?: number;
  lastInputTokens?: number;
  contextWindow?: ContextWindowUsage;
}

export type SessionTimelineItem =
  | { kind: "stage"; id: string; stageKey: string }
  | {
      kind: "event";
      id: string;
      timestamp?: string;
      entryKind: "info" | "decision" | "intervention" | "error";
      label: string;
      detail: string;
      meta?: string;
    };

export interface SessionResumePoint {
  fromStage: string;
  fromStageTitle?: string;
  worktree?: SessionWorktreeState;
  reason: string;
  availableArtifacts: string[];
}

export interface SessionRecord {
  version: typeof SESSION_RECORD_VERSION;
  runId: string;
  resumedFromRunId?: string;
  resumeCount?: number;
  workingDirectory: string;
  task: string;
  workflowId: string;
  workflowName: string;
  complexity: TaskComplexity;
  runtimeName: string;
  simulated: boolean;
  sandboxKind: string;
  status: WorkflowRunState["status"];
  startedAt: string;
  finishedAt?: string;
  durationMs: number;
  usage: UsageMetrics;
  budget?: RunBudget;
  modelsUsed: string[];
  usageByModel: Record<string, UsageMetrics>;
  stages: SessionStageSummary[];
  stageDecisions?: Record<string, StageDecisionSnapshot>;
  stageRuns: SessionStageRunRecord[];
  pendingJump?: { target: string; feedback: string; source?: string };
  /** Pareceres ainda não atendidos que não cabem em pendingJump: os internos de sub-workflows e os anteriores a ele. */
  pendingReviews?: PendingReview[];
  timeline: SessionTimelineItem[];
  artifacts: Record<string, string>;
  artifactRecords: Record<string, ArtifactRecord>;
  /** Destinos aprovados a proteger no disco mesmo após invalidar as saídas de uma etapa. */
  publishedArtifactPaths?: string[];
  artifactsDir?: string;
  /** Arquivos já aprovados que uma etapa em andamento está regravando, com a cópia do conteúdo aprovado. */
  draftArtifacts?: Array<{ key: string; relativePath: string; backupPath?: string }>;
  attachments?: RunAttachmentMetadata[];
  projectContextSources?: ProjectContextSourceRef[];
  loadedAgents: string[];
  loadedSkills: string[];
  interventions: Array<{ timestamp: string; stageId?: string; message: string; delivery?: InterventionDelivery }>;
  userInputs?: UserInputRecord[];
  permissionDecisions?: PermissionDecisionRecord[];
  forEachCheckpoints?: Record<string, ForEachStageCheckpoint>;
  usageKeys?: string[];
  reusableSessions?: Record<string, ReusableSessionEntry>;
  decisions: Array<{
    timestamp: string;
    stageId: string;
    kind?: GateKind;
    callPath?: string;
    action: GateAction;
    feedback?: string;
  }>;
  blocker?: WorkflowBlocker;
  error?: string;
  resumePoint?: SessionResumePoint;
  worktree?: SessionWorktreeState;
}

export interface SessionSummaryWorktree {
  branch: string;
  status: WorktreeStatus;
  worktreePath: string;
  originalRoot: string;
}

export interface SessionSummary {
  version: typeof SESSION_RECORD_VERSION;
  runId: string;
  resumedFromRunId?: string;
  resumeCount?: number;
  workingDirectory: string;
  task: string;
  workflowId: string;
  workflowName: string;
  complexity: TaskComplexity;
  runtimeName: string;
  simulated: boolean;
  sandboxKind: string;
  status: WorkflowRunState["status"];
  startedAt: string;
  finishedAt?: string;
  durationMs: number;
  usage: UsageMetrics;
  budget?: RunBudget;
  modelsUsed: string[];
  usageByModel: Record<string, UsageMetrics>;
  totalStages: number;
  completedStages: number;
  executedSteps: number;
  toolCalls: number;
  failedToolCalls: number;
  artifactsCount: number;
  resumableFromStage?: string;
  worktree?: SessionSummaryWorktree;
  blocker?: Pick<WorkflowBlocker, "stageId" | "callPath" | "source" | "reason">;
  error?: string;
}

function devxVersion(): string {
  try {
    return createRequire(import.meta.url)("../../package.json").version;
  } catch {
    return "?"; // Código empacotado fora da estrutura do pacote.
  }
}


/** Registro que não pôde ser lido. A assinatura do arquivo indica quando tentar de novo. */
interface UnreadableRecord {
  runId: string;
  /** Vazia se a falha foi de E/S e pode ser passageira: nesse caso o índice não vale como cache. */
  signature: string;
}

interface SessionIndex {
  sessions: SessionSummary[];
  unreadable: UnreadableRecord[];
}

interface SessionIndexFile {
  version: typeof SESSION_RECORD_VERSION;
  sessions: SessionSummary[];
  unreadable?: UnreadableRecord[];
}

/** Uma linha por etapa, passo, evento, artefato e decisão. O cabeçalho guarda os demais campos. */
export const SESSION_JSONL: JsonlLayout = {
  kind: "session",
  fields: [
    "stages", "stageRuns", "timeline", "artifacts", "artifactRecords",
    "interventions", "userInputs", "permissionDecisions", "decisions",
  ],
};
const INDEX_JSONL: JsonlLayout = { kind: "index", fields: ["sessions"] };

// Identificadores e caminhos que o devx usa para localizar o projeto, a worktree e as etapas. A redação
// tem falsos positivos, como uma pasta "sk-learn-classification-demo", e o valor alterado deixaria a
// sessão inacessível. Texto livre e respostas humanas nunca entram aqui.
const LIST = { "*": true } as const;
const FILES = { "*": { path: true } } as const;
const SCOPE = { stageId: true, callPath: true, rootStageId: true, parentStageKey: true } as const;
const REQUEST = { ...SCOPE, id: true, workflowId: true } as const;
const WORKTREE_REF = { originalRoot: true, worktreePath: true, branch: true } as const;
const SUMMARY_STRUCTURE: KeepFields = {
  runId: true, resumedFromRunId: true, workingDirectory: true, workflowId: true,
  status: true, startedAt: true, finishedAt: true, runtimeName: true, sandboxKind: true, complexity: true,
  usage: { aiCreditsStatus: true }, usageByModel: { "*": { aiCreditsStatus: true } }, budget: { previousUsage: { aiCreditsStatus: true } },
  resumableFromStage: true, worktree: { ...WORKTREE_REF, status: true },
  blocker: { stageId: true, callPath: true, source: true },
};
const WORKTREE_STRUCTURE: KeepFields = {
  ...WORKTREE_REF, status: true, baseCommit: true, headCommit: true, pendingTree: true,
  checkpoints: { "*": { ...SCOPE, beforeCommit: true, afterCommit: true, nestedGitDirs: LIST } },
  finalDiffSummary: { files: { "*": { path: true, oldPath: true } } },
};
const RECORD_STRUCTURE: KeepFields = {
  ...SUMMARY_STRUCTURE,
  artifactsDir: true, publishedArtifactPaths: LIST,
  worktree: WORKTREE_STRUCTURE,
  stages: { "*": { id: true, agent: true, status: true, kind: true, gate: true, optionalDefault: true, mandatoryApprovals: { "*": { id: true, bypasses: LIST } } } },
  stageDecisions: { "*": { status: true, gateAction: true } },
  stageRuns: { "*": {
    ...SCOPE, usage: { aiCreditsStatus: true }, status: true, stageKind: true, sessionMode: true, gateAction: true, key: true, agentId: true, childWorkflowId: true, verdictTarget: true, lastCompletedToolId: true,
    requiredSkills: LIST, optionalSkills: LIST, invokedSkills: LIST, loadedSkills: { "*": { id: true } },
    customTools: LIST, mcpServers: LIST, deliveredInputs: LIST,
    subagents: { "*": { toolCallId: true, name: true } },
    tools: { "*": { stageKey: true, stageId: true, agentId: true, toolCallId: true, toolName: true, mcpServer: true, fileEdits: FILES } },
    producedArtifacts: { "*": { key: true, path: true, relativePath: true } },
    forEachProgress: { failedItemId: true, blockedItemId: true },
    parallelBranches: { "*": { id: true, agentId: true, deliveredInputs: LIST } },
  } },
  blocker: { stageId: true, callPath: true, itemId: true, source: true, verdict: true, diagnosticPaths: LIST },
  timeline: { "*": { stageKey: true, kind: true, entryKind: true, timestamp: true, id: true } },
  pendingJump: { target: true, source: true },
  pendingReviews: { "*": { path: { "*": { stage: true } } } },
  artifactRecords: { "*": { key: true, source: true, path: true, relativePath: true, stageId: true } },
  draftArtifacts: { "*": { key: true, relativePath: true, backupPath: true } },
  attachments: { "*": { relativePath: true, kind: true, sha256: true, mimeType: true } },
  projectContextSources: { "*": { relativePath: true, origin: true } },
  loadedAgents: LIST,
  loadedSkills: LIST,
  interventions: { "*": { stageId: true, delivery: true } },
  userInputs: { "*": { ...REQUEST, timestamp: true, mode: true, action: true } },
  permissionDecisions: { "*": { ...REQUEST, timestamp: true, category: true, source: true, decision: true } },
  decisions: { "*": { ...SCOPE, timestamp: true, kind: true, action: true } },
  forEachCheckpoints: { "*": { stageId: true, fingerprint: true, secretSources: LIST, completedItems: { "*": { id: true, exportsHash: true } } } },
  usageKeys: LIST,
  reusableSessions: { "*": { stageKey: true, sessionId: true, fingerprint: true } },
  resumePoint: { fromStage: true, availableArtifacts: LIST, worktree: WORKTREE_STRUCTURE },
};

/** A sessão é o único caminho dos comandos `devx worktree` até as alterações ainda não aplicadas. */
async function hasPendingWorktree(
  { worktree }: Partial<SessionSummary>,
  readState: () => Promise<SessionWorktreeState | undefined>,
): Promise<boolean> {
  if (!worktree || !["active", "kept"].includes(worktree.status)) return false;
  try {
    await lstat(worktree.worktreePath);
    return true;
  } catch (error) {
    // Outra falha não prova que a pasta foi removida.
    if (!["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return true;
    const state = await readState();
    return Boolean(state && await hasRecoverableBranch(state));
  }
}

/** Resultado da conversão do histórico JSON (até a v1.2.1) para JSON Lines. */
export interface SessionMigrationReport {
  dryRun: boolean;
  /** Sessões convertidas ou, com `dryRun`, prontas para converter. */
  migrated: string[];
  /** Arquivos mantidos como estavam. */
  failed: Array<{ file: string; reason: string }>;
  /** Cópias que se contradizem com a que vale para a sessão. `keptAs` é o nome da cópia preservada. */
  conflicts?: Array<{ file: string; keptAs?: string }>;
}

const usageSchema = z.object({
  aiCredits: z.number().nonnegative(),
  aiCreditsReportedCalls: z.number().nonnegative(),
  aiCreditsStatus: z.enum(["complete", "partial", "unavailable"]),
  premiumCost: z.number().nonnegative(),
  inputTokens: z.number().nonnegative(),
  outputTokens: z.number().nonnegative(),
  cacheReadTokens: z.number().nonnegative(),
  reasoningTokens: z.number().nonnegative(),
  calls: z.number().nonnegative(),
});

const sessionMetadata = z.object({
  version: z.literal(SESSION_RECORD_VERSION),
  runId: SessionIdSchema,
  resumedFromRunId: SessionIdSchema.optional(),
  resumeCount: z.number().int().nonnegative().optional(),
  workingDirectory: z.string().min(1),
  task: z.string(),
  workflowId: z.string(),
  workflowName: z.string(),
  runtimeName: z.string(),
  simulated: z.boolean(),
  status: z.enum(["idle", "running", "awaiting_approval", "completed", "blocked", "failed", "aborted"]),
  startedAt: z.string().refine((value) => Number.isFinite(Date.parse(value))),
  durationMs: z.number().nonnegative(),
  modelsUsed: z.array(z.string()),
  usage: usageSchema,
  budget: z.object({
    previousUsage: usageSchema.optional(),
    maxAiCredits: z.number().positive().optional(),
    maxCalls: z.number().int().positive().optional(),
  }).optional(),
  usageByModel: z.record(z.string(), usageSchema),
});

const summarySchema = sessionMetadata.extend({
  totalStages: z.number().nonnegative(),
  completedStages: z.number().nonnegative(),
  executedSteps: z.number().nonnegative(),
  toolCalls: z.number().nonnegative(),
  failedToolCalls: z.number().nonnegative(),
  artifactsCount: z.number().nonnegative(),
  blocker: z.object({
    stageId: z.string(),
    callPath: z.string().optional(),
    source: z.enum(["verdict", "user_input"]),
    reason: z.string(),
  }).optional(),
});

const recordSchema = sessionMetadata.extend({
  stages: z.array(z.object({
    id: z.string(), title: z.string(), status: z.string(), 
    mandatoryApprovals: z.array(z.object({ id: z.string(), bypasses: z.array(z.string()).optional() })).optional(),
    optional: z.boolean().optional(), optionalDefault: z.enum(["run", "skip"]).optional(),
  })),
  artifactsDir: z.string().min(1).optional(),
  publishedArtifactPaths: z.array(z.string()).optional(),
  stageDecisions: z.record(z.string(), z.object({
    status: z.enum(["passed", "blocked", "failed", "skipped", "aborted"]),
    attempt: z.number().int().nonnegative(),
    gateAction: z.enum(["approve", "revise", "skip", "abort"]).optional(),
    autoApproved: z.boolean(),
  })).optional(),
  pendingJump: z.object({ target: z.string(), feedback: z.string(), source: z.string().optional() }).optional(),
  pendingReviews: z.array(z.object({
    path: z.array(z.object({ stage: z.string(), item: z.string().optional() })).min(1), feedback: z.string(),
  })).optional(),
  stageRuns: z.array(z.object({
    key: z.string(), stageId: z.string(), stageTitle: z.string(), usage: usageSchema,
    tools: z.array(z.object({ toolName: z.string() })), toolCounts: z.object({ total: z.number(), error: z.number() }),
    requiredSkills: z.array(z.string()), optionalSkills: z.array(z.string()),
    loadedSkills: z.array(z.object({ id: z.string() })), invokedSkills: z.array(z.string()),
    subagents: z.array(z.object({ name: z.string() })),
  })),
  timeline: z.array(z.object({ kind: z.enum(["stage", "event"]) })),
  loadedSkills: z.array(z.string()),
  loadedAgents: z.array(z.string()),
  attachments: z.array(z.strictObject({
    kind: z.enum(["file", "directory", "selection", "blob"]),
    sha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    displayName: z.string(),
    relativePath: z.string().optional(),
    mimeType: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]).optional(),
    bytes: z.number().int().nonnegative().optional(),
    lineRange: z.strictObject({
      start: z.number().int().positive(),
      end: z.number().int().positive(),
    }).optional(),
  })).optional(),
  projectContextSources: z.array(z.strictObject({
    relativePath: z.string().refine(value => normalizeContextPath(value) === value),
    chars: z.number().int().nonnegative(),
    originalChars: z.number().int().nonnegative(),
    truncated: z.boolean(),
    origin: z.enum(["auto", "configured"]),
  })).optional(),
  artifacts: z.record(z.string(), z.string()),
  artifactRecords: z.record(z.string(), z.object({
    key: z.string(), content: z.string(), path: z.string().optional(), relativePath: z.string().optional(),
    stageId: z.string().optional(), source: z.enum(["stage-capture", "stage-file", "preloaded"]),
  })),
  draftArtifacts: z.array(z.object({
    key: z.string(), relativePath: z.string(), backupPath: z.string().optional(),
  })).optional(),
  decisions: z.array(z.object({
    stageId: z.string(), timestamp: z.string(), callPath: z.string().optional(),
    kind: z.enum(["approval", "optional_stage"]).optional(),
    action: z.enum(["approve", "revise", "skip", "abort"]), feedback: z.string().optional(),
  })),
  interventions: z.array(z.object({
    message: z.string(),
    delivery: z.enum(["immediate", "queued"]).optional(),
  })),
  userInputs: z.array(z.object({
    id: z.string(),
    timestamp: z.string(),
    workflowId: z.string(),
    stageId: z.string(),
    attempt: z.number().int().positive(),
    callPath: z.string().optional(),
    question: z.string(),
    choices: z.array(z.string()).optional(),
    answer: z.string(),
    wasFreeform: z.boolean(),
    mode: z.enum(["legacy", "elicitation"]).optional(),
    action: z.enum(["accept", "decline", "cancel", "defer"]).optional(),
    fields: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])).optional(),
  })).optional(),
  blocker: z.object({
    stageId: z.string(),
    callPath: z.string().optional(),
    itemId: z.string().optional(),
    source: z.enum(["verdict", "user_input"]),
    verdict: z.string().optional(),
    reason: z.string(),
    actionRequired: z.string().optional(),
    diagnosticPaths: z.array(z.string()).optional(),
    createdAt: z.string(),
  }).optional(),
  permissionDecisions: z.array(z.object({
    id: z.string(),
    timestamp: z.string(),
    workflowId: z.string(),
    stageId: z.string(),
    attempt: z.number().int().positive(),
    callPath: z.string().optional(),
    category: z.enum(["read", "write", "shell", "url", "mcp", "script", "hook", "custom-tool", "memory", "other"]),
    source: z.enum(["sdk", "devx"]),
    target: z.string(),
    decision: z.enum(["approved", "approved_session", "approved_by_rule", "denied", "denied_by_rules", "denied_non_interactive", "aborted"]),
    reason: z.string().optional(),
  })).optional(),
  forEachCheckpoints: z.record(z.string(), z.object({
    stageId: z.string(),
    fingerprint: z.string(),
    secretSources: z.record(z.string(), z.string()).optional(),
    completedItems: z.array(z.object({
      id: z.string(),
      title: z.string().optional(),
      exportsHash: z.string().optional(),
      exports: z.record(z.string(), z.string()),
      completedAt: z.string(),
    })),
  })).optional(),
  usageKeys: z.array(z.string()).optional(),
  reusableSessions: z.record(z.string(), z.object({
    stageKey: z.string(),
    sessionId: z.string(),
    fingerprint: z.string(),
    updatedAt: z.string(),
  })).optional(),
  worktree: z.object({
    enabled: z.boolean(),
    originalRoot: z.string(),
    worktreePath: z.string(),
    branch: z.string(),
    baseCommit: z.string(),
    headCommit: z.string(),
    pendingTree: z.string().optional(),
    status: z.enum(["active", "applied", "kept", "discarded"]),
    checkpoints: z.array(z.object({
      stageId: z.string(),
      stageName: z.string(),
      callPath: z.string().optional(),
      attempt: z.number().int().positive(),
      beforeCommit: z.string(),
      afterCommit: z.string(),
      filesChanged: z.number().int().nonnegative(),
      insertions: z.number().int().nonnegative(),
      deletions: z.number().int().nonnegative(),
      createdAt: z.string(),
      reverted: z.boolean().optional(),
      nestedGitDirs: z.array(z.string()).optional(),
    })),
    finalDiffSummary: z.object({
      filesChanged: z.number().int().nonnegative(),
      insertions: z.number().int().nonnegative(),
      deletions: z.number().int().nonnegative(),
      statText: z.string(),
      files: z.array(z.object({
        path: z.string(),
        status: z.enum(["added", "modified", "deleted", "renamed", "untracked", "binary"]),
        oldPath: z.string().optional(),
        insertions: z.number().int().nonnegative(),
        deletions: z.number().int().nonnegative(),
      })),
    }).optional(),
  }).optional(),
});

export interface ListSessionsOptions {
  workingDirectory?: string;
  all?: boolean;
  status?: WorkflowRunState["status"];
  workflowId?: string;
  realOnly?: boolean;
  days?: number;
  limit?: number;
  /** Quando true, nunca grava ou reconstrói o índice em disco (consulta somente leitura). */
  readOnly?: boolean;
}

export interface SessionStatsOptions {
  workingDirectory?: string;
  all?: boolean;
  workflowId?: string;
  days?: number;
  includeSimulated?: boolean;
}

export interface WorkflowStatsEntry {
  workflowId: string;
  workflowName: string;
  sessions: number;
  completed: number;
  blocked: number;
  failed: number;
  aborted: number;
  durationMs: number;
  usage: UsageMetrics;
}

export interface ModelStatsEntry {
  model: string;
  sessions: number;
  usage: UsageMetrics;
}

export interface SessionStats {
  totalSessions: number;
  excludedSimulatedCount: number;
  byStatus: Record<string, number>;
  successRate: number;
  totalDurationMs: number;
  averageDurationMs: number;
  totalSteps: number;
  totalToolCalls: number;
  failedToolCalls: number;
  usage: UsageMetrics;
  byWorkflow: WorkflowStatsEntry[];
  byModel: ModelStatsEntry[];
}

export interface PruneSessionsOptions {
  workingDirectory?: string;
  all?: boolean;
  keep?: number;
  olderThanDays?: number;
  simulatedOnly?: boolean;
  includeBlocked?: boolean;
}

export interface ResumePlan {
  sourceRunId: string;
  /** Quando true, continua na mesma run (runId/artifactsDir/histórico). Quando false, cria uma nova run (fork). */
  continueInPlace: boolean;
  continueRunId?: string;
  continueArtifactsDir?: string;
  initialStageStatuses?: Record<string, StageStatus>;
  initialStageDecisions?: Record<string, StageDecisionSnapshot>;
  initialUserInputs?: SessionRecord["userInputs"];
  initialForEachCheckpoints?: Record<string, ForEachStageCheckpoint>;
  initialUsageKeys?: string[];
  initialReusableSessions?: Record<string, ReusableSessionEntry>;
  initialFeedback?: string;
  initialPendingReviews?: PendingReview[];
  automaticResume: boolean;
  resumeBlockedStageId?: string;
  resumeBlockedCallPath?: string;
  resumeBlockedItemId?: string;
  blocker?: WorkflowBlocker;
  workingDirectory: string;
  task: string;
  workflowId: string;
  complexityOverride: TaskComplexity;
  fromStage: string;
  fromStageTitle?: string;
  worktree?: SessionWorktreeState;
  initialArtifacts: Record<string, { path?: string; content?: string }>;
  resumedFromRunId?: string;
  loadedArtifacts: Array<{ key: string; source: "disk" | "snapshot"; path?: string }>;
}

export interface SessionStoreOptions {
  homeDir?: string;
  sessionsDir?: string;
  extraRedactPatterns?: readonly RegExp[];
}

function truncateText(value: string | undefined, maxChars: number): string | undefined {
  if (value === undefined) return undefined;
  value = redactSecrets(value);
  if (value.length <= maxChars) return value;
  const omitted = value.length - maxChars;
  return `${value.slice(0, maxChars)}\n... [${omitted} caracteres truncados no histórico]`;
}

function summarizeOutput(content: string): string | undefined {
  const cleaned = redactSecrets(content)
    .split("\n")
    .map((line) => line.trim().replace(/^#+\s*/, ""))
    .find((line) => line.length > 0);
  if (!cleaned) return undefined;
  return cleaned.length > 130 ? `${cleaned.slice(0, 127)}...` : cleaned;
}

export function isSimulatedRuntime(runtimeName: string): boolean {
  return (
    runtimeName === "mock" ||
    runtimeName.startsWith("mock-") ||
    runtimeName === "cassette-replay"
  );
}

export function normalizeWorkingDirectory(dir: string): string {
  const resolved = path.resolve(dir);
  try {
    return realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

function rebaseArtifactsDirToRoot(
  artifactsDir: string | undefined,
  fromRoot: string,
  toRoot: string,
): string | undefined {
  if (!artifactsDir) return undefined;
  const rawRoot = path.resolve(fromRoot);
  const abs = path.resolve(rawRoot, artifactsDir);
  const rel = path.relative(rawRoot, abs);
  if (rel && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) {
    return path.resolve(toRoot, rel);
  }
  return artifactsDir;
}

function parseTimestampMs(iso?: string): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function resolveSessionsDir(homeDir = os.homedir()): string {
  return path.join(path.resolve(homeDir), ".devx", "sessions");
}

/** Texto dos pareceres para quem recebe o primeiro passo do caminho. `itemId` identifica o item desse passo. */
export function describeReviews(reviews: PendingReview[], itemId?: string): string {
  return reviews.map(({ path, feedback }) => path.slice(path.length > 1 ? 1 : 0).reduceRight((text, step, idx) => {
    const item = path.length > 1 ? path[idx]!.item : itemId;
    return `Parecer pendente para a etapa "${step.stage}"${item ? ` do item "${item}"` : ""}:\n${text}`;
  }, feedback)).join("\n\n");
}

/**
 * Etapa cujos artefatos o destino do salto pendente também recebe: a que publicou os achados do veredito ou o
 * próprio destino. Quem devolveu o trabalho por rejeição ou falha só tem versões antigas, que fariam o motor
 * pular a etapa na retomada, junto com a aprovação dela.
 */
function jumpFindingsStage(record: Pick<SessionRecord, "stageRuns" | "pendingJump">): string | undefined {
  const { source, target } = record.pendingJump ?? {};
  if (!source || source === target) return source;
  return record.stageRuns.findLast(run => !run.parentStageKey && run.stageId === source)?.verdict ? source : undefined;
}

export function computeResumePoint(
  record: Pick<SessionRecord, "status" | "stages" | "stageRuns" | "artifactRecords" | "artifacts" | "worktree" | "pendingJump" | "blocker">,
): SessionResumePoint | undefined {
  if (record.status === "completed" || (record.worktree && record.worktree.status !== "active")) return undefined;
  if (record.stages.length === 0) return undefined;

  const targetIdx = record.stages.findIndex(
    (stage) => stage.status !== "completed" && stage.status !== "skipped",
  );
  if (targetIdx === -1) return undefined;

  // A blocked return keeps the failed review visible but resumes at its requested correction.
  const jump = record.pendingJump;
  const jumpIdx = jump && jump.source === record.stages[targetIdx]!.id
    ? record.stages.findIndex(stage => stage.id === jump.target) : -1;
  const resumeIdx = jumpIdx >= 0 && jumpIdx <= targetIdx ? jumpIdx : targetIdx;
  const target = record.stages[resumeIdx]!;
  const priorStageIds = new Set(record.stages.slice(0, resumeIdx).map((s) => s.id));
  const findings = jumpFindingsStage(record);
  if (jump?.target === target.id && findings) priorStageIds.add(findings);
  const availableArtifacts: string[] = [];

  for (const [key, artifact] of Object.entries(record.artifactRecords ?? {})) {
    const hasContent = Boolean(artifact.content?.trim()) || Boolean(artifact.path) || Boolean(artifact.relativePath);
    if (!hasContent) continue;
    if (!artifact.stageId || priorStageIds.has(artifact.stageId)) {
      availableArtifacts.push(key);
    }
  }
  for (const [key, content] of Object.entries(record.artifacts ?? {})) {
    if (!Object.hasOwn(record.artifactRecords ?? {}, key) && content.trim().length > 0) {
      availableArtifacts.push(key);
    }
  }

  const reason = resumeIdx < targetIdx
    ? `Retorno de "${jump!.source}" para "${target.id}" com novas tentativas`
    : target.status === "blocked"
      ? record.blocker?.reason
        ? `Bloqueada em "${target.id}": ${record.blocker.reason}`
        : `Etapa "${target.id}" bloqueada aguardando desbloqueio`
      : target.status === "failed"
        ? `Etapa "${target.id}" falhou`
        : target.status === "awaiting_approval"
          ? `Interrompida aguardando aprovação em "${target.id}"`
          : target.status === "running"
            ? `Interrompida durante "${target.id}"`
            : `Próxima etapa pendente: "${target.id}"`;

  return {
    fromStage: target.id,
    fromStageTitle: target.title,
    reason,
    availableArtifacts,
  };
}

const isPrefix = (a: readonly unknown[] = [], b: readonly unknown[] = []) =>
  a.length <= b.length && a.every((item, index) => isDeepStrictEqual(item, b[index]));

/**
 * Indica se `past` é um estado anterior da mesma execução, que `next` já contém. A data do arquivo não
 * prova isso: uma cópia restaurada tem data nova e conteúdo antigo. As listas comparadas só crescem, e
 * depois do fim da execução só a worktree muda. Na dúvida, a resposta é não.
 */
function isEarlierState(past: SessionRecord, next: SessionRecord): boolean {
  if (past.startedAt !== next.startedAt || past.workflowId !== next.workflowId || past.task !== next.task ||
      past.durationMs > next.durationMs) return false;
  const [from, to] = [past.worktree, next.worktree];
  if (from && (!to || from.worktreePath !== to.worktreePath || from.branch !== to.branch ||
      from.checkpoints.length > to.checkpoints.length ||
      (from.status !== to.status && from.status !== "active" && !(from.status === "kept" && to.status !== "active")))) return false;
  if (!["idle", "running", "awaiting_approval"].includes(past.status)) {
    const rest = (record: SessionRecord) => ({ ...record, worktree: undefined, resumePoint: undefined });
    return isDeepStrictEqual(rest(past), rest(next));
  }
  return isPrefix(past.timeline, next.timeline) && isPrefix(past.decisions, next.decisions) &&
    isPrefix(past.interventions, next.interventions) && isPrefix(past.userInputs, next.userInputs) &&
    isPrefix(past.permissionDecisions, next.permissionDecisions) &&
    // Um artefato só some quando o trabalho volta a uma etapa anterior, e então a execução avançou.
    (next.timeline.length > past.timeline.length || next.pendingJump !== undefined ||
      Object.keys(past.artifacts).every((key) => Object.hasOwn(next.artifacts, key))) && past.stageRuns.length <= next.stageRuns.length &&
    past.stageRuns.every((run, index) => {
      const later = next.stageRuns[index]!;
      return run.key === later.key && run.startedAt === later.startedAt &&
        (!run.finishedAt || (run.finishedAt === later.finishedAt && run.output === later.output));
    });
}

export function summarizeSessionRecord(record: SessionRecord): SessionSummary {
  const completedStages = record.stages.filter(
    (s) => s.status === "completed" || s.status === "skipped",
  ).length;
  const toolCalls = record.stageRuns.reduce((sum, s) => sum + (s.toolCounts?.total ?? s.tools.length), 0);
  const failedToolCalls = record.stageRuns.reduce(
    (sum, s) => sum + (s.toolCounts?.error ?? s.tools.filter((t) => t.status === "error").length),
    0,
  );
  const resumePoint = computeResumePoint(record);
  const task = redactSecrets(record.task);

  return {
    version: SESSION_RECORD_VERSION,
    runId: record.runId,
    ...(record.resumedFromRunId ? { resumedFromRunId: record.resumedFromRunId } : {}),
    ...(record.resumeCount ? { resumeCount: record.resumeCount } : {}),
    workingDirectory: normalizeWorkingDirectory(record.workingDirectory),
    task:
      task.length > MAX_SUMMARY_TASK_CHARS
        ? `${task.slice(0, MAX_SUMMARY_TASK_CHARS - 3)}...`
        : task,
    workflowId: record.workflowId,
    workflowName: record.workflowName,
    complexity: record.complexity,
    runtimeName: record.runtimeName,
    simulated: record.simulated,
    sandboxKind: record.sandboxKind,
    status: record.status,
    startedAt: record.startedAt,
    ...(record.finishedAt ? { finishedAt: record.finishedAt } : {}),
    durationMs: record.durationMs,
    usage: record.usage,
    ...(record.budget ? { budget: structuredClone(record.budget) } : {}),
    modelsUsed: [...record.modelsUsed],
    usageByModel: Object.fromEntries(
      Object.entries(record.usageByModel).map(([k, v]) => [k, { ...v }]),
    ),
    totalStages: record.stages.length,
    completedStages,
    executedSteps: record.stageRuns.length,
    toolCalls,
    failedToolCalls,
    artifactsCount: Object.keys(record.artifactRecords ?? record.artifacts ?? {}).length,
    ...(resumePoint ? { resumableFromStage: resumePoint.fromStage } : {}),
    ...(record.worktree?.enabled
      ? {
          worktree: {
            branch: record.worktree.branch,
            status: record.worktree.status,
            worktreePath: record.worktree.worktreePath,
            originalRoot: record.worktree.originalRoot,
          },
        }
      : {}),
    ...(record.blocker
      ? {
          blocker: {
            stageId: record.blocker.stageId,
            ...(record.blocker.callPath ? { callPath: record.blocker.callPath } : {}),
            source: record.blocker.source,
            reason: truncateText(record.blocker.reason, 240)!,
          },
        }
      : {}),
    ...(record.error ? { error: truncateText(record.error, MAX_TOOL_SUMMARY_CHARS) } : {}),
  };
}

export async function buildResumePlan(
  session: SessionRecord,
  options: {
    fromStage?: string;
    workingDirectory?: string;
    overrideKeys?: string[];
    feedback?: string;
    homeDir?: string;
    worktreesRoot?: string;
    /** Quando true, força criar uma nova run (fork) ligada via resumedFromRunId em vez de continuar in-place. */
    newRun?: boolean;
  } = {},
): Promise<ResumePlan> {
  const cwd = normalizeWorkingDirectory(options.workingDirectory ?? session.workingDirectory);
  let artifactBaseDir = cwd;

  if (session.worktree?.enabled) {
    const sessionDir = normalizeWorkingDirectory(session.workingDirectory);
    const originalRoot = normalizeWorkingDirectory(session.worktree.originalRoot);
    if (cwd !== originalRoot || sessionDir !== originalRoot) {
      throw new Error("Retome a sessão na raiz do repositório original.");
    }
    const validator = new GitWorktreeSandbox({
      homeDir: options.homeDir,
      worktreesRoot: options.worktreesRoot,
      existingWorktree: session.worktree,
    });
    const check = await validator.validateExisting(createExistingWorktreeContext(session.worktree));
    if (!check.ok) {
      throw new Error(
        check.reason ??
          `A worktree da sessão "${session.runId}" não está válida para retomada.`,
      );
    }
    artifactBaseDir = session.worktree.worktreePath;
  }

  const autoPoint = computeResumePoint(session);

  let fromStage = options.fromStage;
  let fromStageTitle: string | undefined;

  if (fromStage) {
    const matched = session.stages.find((s) => s.id === fromStage);
    if (!matched) {
      const available = session.stages.map((s) => s.id).join(", ");
      throw new Error(
        `Etapa "${fromStage}" não existe na sessão "${session.runId}" (workflow "${session.workflowId}"). Etapas disponíveis: ${available}`,
      );
    }
    fromStageTitle = matched?.title;
  } else if (autoPoint) {
    fromStage = autoPoint.fromStage;
    fromStageTitle = autoPoint.fromStageTitle;
  } else if (session.status !== "completed") {
    throw new Error(`Não há etapa pendente na sessão "${session.runId}". Informe --from-stage <etapa>.`);
  } else {
    throw new Error(
      `A sessão "${session.runId}" já foi concluída (${statusLabels[session.status]}). Use --from-stage <etapa> se quiser reexecutar a partir de uma etapa específica.`,
    );
  }

  const targetIdx = session.stages.findIndex((s) => s.id === fromStage);
  const blocked = session.stages.slice(0, targetIdx).find(stage =>
    stage.gateAllowSkip === false && stage.status !== "completed" && stage.status !== "skipped");
  if (blocked) throw new Error(`A retomada não pode pular a aprovação obrigatória de "${blocked.id}".`);
  const priorStageIds = new Set(session.stages.slice(0, targetIdx).map((s) => s.id));

  const findings = jumpFindingsStage(session);
  if (session.pendingJump?.target === fromStage && findings) priorStageIds.add(findings);
  const initialArtifacts: Record<string, { path?: string; content?: string }> = Object.create(null);
  const loadedArtifacts: ResumePlan["loadedArtifacts"] = [];

  const records = session.artifactRecords ?? {};
  const overridden = new Set(options.overrideKeys);
  const changed = new Set(overridden);
  const loadSnapshot = (key: string, content: string) => {
    if (content.length > MAX_ARTIFACT_CONTENT_CHARS && content.endsWith(" caracteres truncados no histórico]")) {
      throw new Error(`O artefato "${key}" foi truncado no histórico. Informe --artifact ${key}=<caminho>.`);
    }
    initialArtifacts[key] = { content };
    loadedArtifacts.push({ key, source: "snapshot" });
  };

  for (const [key, artifact] of Object.entries(records)) {
    const eligible = artifact.stageId ? priorStageIds.has(artifact.stageId) : true;
    if (!eligible || overridden.has(key)) continue;

    const candidatePath =
      artifact.relativePath
        ? path.resolve(artifactBaseDir, artifact.relativePath)
        : artifact.path
          ? path.resolve(artifact.path)
          : undefined;

    const draft = session.draftArtifacts?.find(item => path.resolve(artifactBaseDir, item.relativePath) === candidatePath);
    if (draft) {
      // O arquivo em disco é um rascunho sem aprovação, a não ser que a cópia já tenha sido desfeita.
      const approved = draft.backupPath
        ? await readArtifactFileIfExists(path.resolve(artifactBaseDir, draft.backupPath), artifactBaseDir).catch(() => undefined)
        : artifact.content;
      if (approved?.trim()) {
        if (approved !== artifact.content) changed.add(key);
        loadSnapshot(key, approved);
        continue;
      }
    }

    if (candidatePath) {
      // Apply the same containment, symlink and hardlink checks as the engine before reading.
      const disk = await readArtifactFileIfExists(candidatePath, artifactBaseDir).catch(() => undefined);
      if (disk?.trim()) {
        if (disk !== artifact.content) changed.add(key);
        const rel = path.relative(artifactBaseDir, candidatePath).split(path.sep).join("/");
        initialArtifacts[key] = { path: rel };
        loadedArtifacts.push({ key, source: "disk", path: rel });
        continue;
      }
    }

    if (artifact.content?.trim()) {
      loadSnapshot(key, artifact.content);
    }
  }

  for (const [key, content] of Object.entries(session.artifacts ?? {})) {
    if (overridden.has(key) || Object.hasOwn(records, key) || !content.trim()) continue;
    loadSnapshot(key, content);
  }

  const eligibleForEach: Record<string, ForEachStageCheckpoint> = {};
  if (session.forEachCheckpoints) {
    for (const [stageId, checkpoint] of Object.entries(session.forEachCheckpoints)) {
      if (stageId.split(/[#/]/)[0] === fromStage && checkpoint.completedItems.length > 0) {
        eligibleForEach[stageId] = structuredClone(checkpoint);
      }
    }
  }

  const reviews = (session.pendingReviews ?? []).filter(({ path: [step] }) =>
    session.stages.findIndex(stage => stage.id === step!.stage) >= targetIdx);
  const blockedStage =
    session.stages[targetIdx]?.status === "blocked" ||
    (session.status === "blocked" && autoPoint?.fromStage === fromStage);
  const userFeedback = options.feedback?.trim()
    ? blockedStage && session.blocker
      ? `Decisão/resposta para desbloqueio (${session.blocker.reason}):\n${options.feedback.trim()}`
      : options.feedback.trim()
    : undefined;
  const initialFeedback = [
    session.pendingJump?.target === fromStage ? session.pendingJump.feedback : undefined,
    describeReviews(reviews.filter(({ path: [step] }) => step!.stage === fromStage)),
    userFeedback,
  ].filter(Boolean).join("\n\n");

  const continueInPlace = !options.newRun && session.status !== "completed";
  const initialStageStatuses: Record<string, StageStatus> = {};
  const initialStageDecisions: Record<string, StageDecisionSnapshot> = {};

  // Alterações no disco também invalidam o consentimento para a versão anterior.
  let earliestOverriddenStageIdx = cwd === normalizeWorkingDirectory(session.workingDirectory) ? Infinity : 0;
  for (const key of changed) {
    const index = session.stages.findIndex(stage => stage.id === records[key]?.stageId);
    earliestOverriddenStageIdx = Math.min(earliestOverriddenStageIdx, Math.max(0, index));
  }

  if (continueInPlace && targetIdx > 0) {
    for (let i = 0; i < targetIdx; i++) {
      const st = session.stages[i]!;
      initialStageStatuses[st.id] = st.status === "completed" ? "completed" : "skipped";
      const decision = session.stageDecisions?.[st.id];
      if (i < earliestOverriddenStageIdx && st.status === "completed" && decision?.status === "passed" &&
          decision.autoApproved === false && (!decision.gateAction || decision.gateAction === "approve")) {
        initialStageDecisions[st.id] = structuredClone(decision);
      }
    }
  }

  return {
    sourceRunId: session.runId,
    continueInPlace,
    ...(continueInPlace ? { continueRunId: session.runId } : {}),
    ...(continueInPlace && session.artifactsDir ? { continueArtifactsDir: session.artifactsDir } : {}),
    ...(Object.keys(initialStageStatuses).length > 0 ? { initialStageStatuses } : {}),
    ...(Object.keys(initialStageDecisions).length > 0 ? { initialStageDecisions } : {}),
    initialUsageKeys: session.usageKeys?.slice(),
    ...(session.userInputs?.length ? { initialUserInputs: [...session.userInputs] } : {}),
    ...(Object.keys(eligibleForEach).length > 0 ? { initialForEachCheckpoints: eligibleForEach } : {}),
    ...(session.reusableSessions && Object.keys(session.reusableSessions).length > 0
      ? { initialReusableSessions: structuredClone(session.reusableSessions) }
      : {}),
    ...(initialFeedback ? { initialFeedback } : {}),
    ...(reviews.length ? { initialPendingReviews: structuredClone(reviews) } : {}),
    automaticResume: !options.fromStage,
    ...(blockedStage ? { resumeBlockedStageId: fromStage } : {}),
    ...(blockedStage && session.blocker?.callPath ? { resumeBlockedCallPath: session.blocker.callPath } : {}),
    ...(blockedStage && session.blocker?.itemId ? { resumeBlockedItemId: session.blocker.itemId } : {}),
    ...(blockedStage && session.blocker ? { blocker: structuredClone(session.blocker) } : {}),
    workingDirectory: cwd,
    task: session.task,
    workflowId: session.workflowId,
    complexityOverride: session.complexity,
    fromStage,
    fromStageTitle,
    ...(session.worktree?.enabled ? { worktree: structuredClone(session.worktree) } : {}),
    initialArtifacts,
    ...(continueInPlace ? {} : { resumedFromRunId: session.runId }),
    loadedArtifacts,
  };
}

function appendBoundedTool(
  stage: SessionStageRunRecord,
  tool: SessionToolCallRecord,
): void {
  if (stage.tools.length < MAX_STAGE_TOOLS) {
    stage.tools.push(tool);
    return;
  }
  const oldestFinished = stage.tools.findIndex((t) => t.status !== "running");
  stage.tools.splice(Math.max(0, oldestFinished), 1);
  stage.omittedTools = (stage.omittedTools ?? 0) + 1;
  stage.tools.push(tool);
}

export function uniqueStageKey(base: string, keys: { has(key: string): boolean }, resumeCount = 0): string {
  if (!keys.has(base)) return base;
  let suffix = resumeCount || 1;
  while (keys.has(`${base}@r${suffix}`)) suffix++;
  return `${base}@r${suffix}`;
}

export class SessionRecorder {
  private readonly store: SessionStore;
  private readonly rawWorkingDirectory: string;
  private readonly defaultWorkingDirectory: string;
  private readonly defaultRuntimeName: string;
  private readonly defaultSandboxKind: string;
  private readonly continueSession?: SessionRecord;
  private readonly redactText: (text: string) => string;
  private accumulatedDurationMs = 0;
  private segmentStartedAtMs = 0;
  private record: SessionRecord | null = null;
  private stageRunByKey = new Map<string, SessionStageRunRecord>();
  private latestStageKeyById = new Map<string, string>();
  private activeStageKeys = new Map<string, string>();
  private pendingStageSkills = new Map<string, Array<{ id: string; trigger: string; fromCache: boolean }>>();
  private stageGates = new Map<string, GateMode>();
  private stageTitles = new Map<string, string>();
  private seenUsageIds = new Set<string>();
  private timelineCounter = 0;
  private pendingFlush?: Promise<void>;
  private checkpointFailed = false;
  private saved?: { headCommit?: string };
  private dirty = false;
  private warned = false;

  constructor(
    store: SessionStore,
    meta: { workingDirectory: string; runtimeName: string; sandboxKind: string; continueSession?: SessionRecord; redactText?: (text: string) => string },
  ) {
    this.store = store;
    this.rawWorkingDirectory = path.resolve(meta.workingDirectory);
    this.defaultWorkingDirectory = normalizeWorkingDirectory(meta.workingDirectory);
    this.defaultRuntimeName = meta.runtimeName;
    this.defaultSandboxKind = meta.sandboxKind;
    this.continueSession = meta.continueSession;
    this.redactText = (text) => store.redactText(meta.redactText?.(text) ?? text);
  }

  get currentRecord(): SessionRecord | null {
    return this.record;
  }

  /** A última gravação que chegou ao disco pode ser retomada. A worktree precisa estar no commit registrado nela. */
  isResumableAt(headCommit?: string): boolean {
    return this.saved !== undefined && this.saved.headCommit === headCommit;
  }

  private scheduleCheckpoint(): void {
    if (!this.record) return;
    this.dirty = true;
    if (!this.pendingFlush) this.pendingFlush = this.writeCheckpoints();
  }

  private async writeCheckpoints(): Promise<void> {
    // Eventos emitidos em sequência descrevem uma só mudança e vão na mesma gravação.
    await Promise.resolve();
    // Coalesce events received during disk I/O instead of retaining one full copy per event.
    let retried = false;
    while (this.dirty) {
      this.dirty = false;
      try {
        const snapshot = this.buildSnapshot();
        const headCommit = snapshot.worktree?.headCommit;
        await this.store.save(snapshot, this.redactText);
        this.checkpointFailed = false;
        this.saved = { headCommit };
        retried = false;
      } catch (error) {
        // Só esta execução grava esta sessão: com a trava de volta, a gravação recomeça sobre o índice atual.
        if (error instanceof LockLostError && !retried) {
          retried = true;
          this.dirty = true;
          continue;
        }
        this.checkpointFailed = true;
        if (!this.warned) console.warn("Não foi possível salvar o histórico da sessão.", this.redactText(error instanceof Error ? error.message : String(error)));
        this.warned = true;
      }
    }
    this.pendingFlush = undefined;
  }

  private buildSnapshot(): SessionRecord {
    const rec = this.record!;
    const endMs = rec.finishedAt ? parseTimestampMs(rec.finishedAt) : Date.now();
    if (this.segmentStartedAtMs > 0) {
      rec.durationMs = this.accumulatedDurationMs + Math.max(0, endMs - this.segmentStartedAtMs);
    } else {
      const startMs = parseTimestampMs(rec.startedAt);
      rec.durationMs = startMs > 0 ? Math.max(0, endMs - startMs) : rec.durationMs;
    }
    rec.resumePoint = computeResumePoint(rec);
    return rec;
  }

  private truncateText(value: string | undefined, maxChars: number) {
    return truncateText(value === undefined ? undefined : this.redactText(value), maxChars);
  }

  private pushTimelineEvent(
    entryKind: "info" | "decision" | "intervention" | "error",
    label: string,
    detail: string,
    timestamp?: string,
    meta?: string,
  ): void {
    if (!this.record) return;
    this.record.timeline.push({
      kind: "event",
      id: `ev-${++this.timelineCounter}`,
      ...(timestamp ? { timestamp } : {}),
      entryKind,
      label,
      detail: this.truncateText(detail, MAX_TOOL_SUMMARY_CHARS)!,
      ...(meta ? { meta } : {}),
    });
  }

  private trackModel(model?: string): void {
    if (!this.record || !model) return;
    if (!this.record.modelsUsed.includes(model)) {
      this.record.modelsUsed.push(model);
    }
  }

  onEvent(event: HarnessEvent): void {
    if (event.type === "workflow.started") {
      this.stageRunByKey.clear();
      this.latestStageKeyById.clear();
      this.activeStageKeys.clear();
      this.pendingStageSkills.clear();
      this.stageGates.clear();
      this.stageTitles.clear();
      this.seenUsageIds = new Set(event.usageKeys);
      this.timelineCounter = 0;

      const runtimeName = event.runtimeName ?? this.defaultRuntimeName;
      const workingDirectory = normalizeWorkingDirectory(
        event.workingDirectory ?? this.defaultWorkingDirectory,
      );
      const sandboxKind = event.sandboxKind ?? this.defaultSandboxKind;

      for (const st of event.stages) {
        this.stageGates.set(st.id, st.gate);
        this.stageTitles.set(st.id, st.title);
      }

      const fromIdx = event.stages.findIndex((s) => s.id === event.fromStage);
      if (event.resumedInPlace && this.continueSession && this.continueSession.runId === event.runId) {
        const rec = structuredClone(this.continueSession);
        rec.usageByModel = Object.assign(Object.create(null), rec.usageByModel);
        this.accumulatedDurationMs = Math.max(0, rec.durationMs ?? 0);
        this.segmentStartedAtMs = parseTimestampMs(event.timestamp) || Date.now();
        this.timelineCounter = rec.timeline.reduce((max, entry) =>
          Math.max(max, Number(entry.id?.match(/^(?:ev|tl)-(\d+)$/)?.[1] ?? 0)), rec.timeline.length);
        for (const sr of rec.stageRuns) {
          this.stageRunByKey.set(sr.key, sr);
          if (!sr.parentStageKey) this.latestStageKeyById.set(sr.stageId, sr.key);
        }
        rec.status = "running";
        delete rec.finishedAt;
        delete rec.error;
        delete rec.blocker;
        rec.resumeCount = event.resumeCount ?? ((rec.resumeCount ?? 0) + 1);
        rec.workingDirectory = workingDirectory;
        rec.workflowName = event.workflowName;
        rec.complexity = event.complexity;
        rec.task = event.task;
        rec.artifactsDir = rebaseArtifactsDirToRoot(event.artifactsDir, this.rawWorkingDirectory, workingDirectory);
        rec.projectContextSources = event.projectContextSources;
        if (event.attachments?.length) rec.attachments = [...(rec.attachments ?? []), ...event.attachments];
        rec.runtimeName = runtimeName;
        rec.simulated = isSimulatedRuntime(runtimeName);
        rec.sandboxKind = sandboxKind;
        for (const key of rec.usageKeys ?? []) this.seenUsageIds.add(key);
        if (this.seenUsageIds.size) rec.usageKeys = [...this.seenUsageIds];
        if (event.budget) rec.budget = event.budget;
        if (event.worktree) rec.worktree = structuredClone(event.worktree);
        if (event.pendingJump) rec.pendingJump = event.pendingJump;
        else delete rec.pendingJump;
        if (event.pendingReviews?.length) rec.pendingReviews = structuredClone(event.pendingReviews);
        else delete rec.pendingReviews;
        if (event.userInputs?.length) rec.userInputs = [...event.userInputs];
        if (event.forEachCheckpoints && Object.keys(event.forEachCheckpoints).length > 0) {
          rec.forEachCheckpoints = structuredClone(event.forEachCheckpoints);
        } else {
          delete rec.forEachCheckpoints;
        }
        if (event.reusableSessions && Object.keys(event.reusableSessions).length > 0) {
          rec.reusableSessions = structuredClone(event.reusableSessions);
        } else delete rec.reusableSessions;
        const effectiveFromIdx = fromIdx >= 0 ? fromIdx : 0;
        rec.stages = event.stages.map((s, idx) => {
          const prevStage = rec.stages.find((p) => p.id === s.id);
          const preservedStatus =
            idx < effectiveFromIdx
              ? (event.initialStageStatuses?.[s.id] ?? prevStage?.status ?? "skipped")
              : "pending";
          return {
            id: s.id,
            title: s.title,
            agent: s.agent,
            gate: s.gate,
            gateAllowSkip: s.gateAllowSkip,
            ...(s.mandatoryApprovals ? { mandatoryApprovals: structuredClone(s.mandatoryApprovals) } : {}),
            kind: s.kind,
            ...(s.optional ? { optional: true, optionalDefault: s.optionalDefault } : {}),
            ...(idx < effectiveFromIdx && prevStage?.model ? { model: prevStage.model } : {}),
            ...(idx < effectiveFromIdx && prevStage?.reasoningEffort ? { reasoningEffort: prevStage.reasoningEffort } : {}),
            ...(idx < effectiveFromIdx && prevStage?.attempt ? { attempt: prevStage.attempt } : {}),
            ...(idx < effectiveFromIdx && prevStage?.durationMs !== undefined ? { durationMs: prevStage.durationMs } : {}),
            status: preservedStatus,
          };
        });
        // O motor reemite somente os artefatos válidos. Preserve separadamente os
        // caminhos publicados para poder restaurá-los se um novo rascunho for recusado.
        const published = new Set(rec.publishedArtifactPaths);
        for (const { relativePath } of Object.values(rec.artifactRecords)) {
          if (relativePath) published.add(relativePath);
        }
        for (const draft of rec.draftArtifacts ?? []) if (!draft.backupPath) published.delete(draft.relativePath);
        if (published.size) rec.publishedArtifactPaths = [...published];
        else delete rec.publishedArtifactPaths;
        delete rec.draftArtifacts;
        rec.artifacts = Object.create(null);
        rec.artifactRecords = Object.create(null);
        rec.stageDecisions = structuredClone(event.initialStageDecisions ?? {});
        this.record = rec;
        const fromTitle = event.fromStage ? (this.stageTitles.get(event.fromStage) ?? event.fromStage) : event.stages[0]?.title ?? "";
        this.pushTimelineEvent(
          "info",
          "retomada",
          `Retomando em "${fromTitle}" (#${rec.resumeCount})${event.resumeFeedback ? ` — ${event.resumeFeedback}` : ""}`,
          event.timestamp,
        );
        this.scheduleCheckpoint();
        return;
      }

      this.accumulatedDurationMs = 0;
      this.segmentStartedAtMs = parseTimestampMs(event.timestamp) || Date.now();
      this.record = {
        version: SESSION_RECORD_VERSION,
        runId: event.runId,
        ...(event.usageKeys?.length ? { usageKeys: [...event.usageKeys] } : {}),
        ...(event.resumedFromRunId ? { resumedFromRunId: event.resumedFromRunId } : {}),
        workingDirectory,
        task: event.task,
        workflowId: event.workflowId,
        workflowName: event.workflowName,
        complexity: event.complexity,
        runtimeName,
        simulated: isSimulatedRuntime(runtimeName),
        sandboxKind,
        status: "running",
        ...(event.artifactsDir ? { artifactsDir: rebaseArtifactsDirToRoot(event.artifactsDir, this.rawWorkingDirectory, workingDirectory) } : {}),
        startedAt: event.timestamp,
        durationMs: 0,
        usage: createEmptyUsageMetrics(),
        ...(event.budget ? { budget: event.budget } : {}),
        modelsUsed: [],
        usageByModel: Object.create(null),
        stages: event.stages.map((s, idx) => ({
          id: s.id,
          title: s.title,
          agent: s.agent,
          gate: s.gate,
          gateAllowSkip: s.gateAllowSkip,
          ...(s.mandatoryApprovals ? { mandatoryApprovals: structuredClone(s.mandatoryApprovals) } : {}),
          kind: s.kind,
          ...(s.optional ? { optional: true, optionalDefault: s.optionalDefault } : {}),
          // Interrompida antes da primeira etapa, a sessão ainda deve continuar deste ponto, com o parecer dele.
          status: idx < fromIdx ? "skipped" : "pending",
        })),
        stageRuns: [],
        ...(event.pendingJump ? { pendingJump: event.pendingJump } : {}),
        ...(event.pendingReviews?.length ? { pendingReviews: structuredClone(event.pendingReviews) } : {}),
        ...(event.userInputs?.length ? { userInputs: [...event.userInputs] } : {}),
        ...(event.forEachCheckpoints && Object.keys(event.forEachCheckpoints).length > 0
          ? { forEachCheckpoints: structuredClone(event.forEachCheckpoints) }
          : {}),
        ...(event.reusableSessions && Object.keys(event.reusableSessions).length > 0
          ? { reusableSessions: structuredClone(event.reusableSessions) }
          : {}),
        timeline: [],
        artifacts: Object.create(null),
        artifactRecords: Object.create(null),
        ...(event.attachments && event.attachments.length > 0
          ? { attachments: event.attachments.map((a) => ({ ...a, ...(a.lineRange ? { lineRange: { ...a.lineRange } } : {}) })) }
          : {}),
        ...(event.projectContextSources && event.projectContextSources.length > 0
          ? { projectContextSources: event.projectContextSources }
          : {}),
        loadedAgents: [],
        loadedSkills: [],
        interventions: [],
        decisions: [],
        ...(event.worktree ? { worktree: structuredClone(event.worktree) } : {}),
      };
      this.scheduleCheckpoint();
      if (event.attachments && event.attachments.length > 0) {
        const names = event.attachments.map((a) => a.displayName).join(", ");
        this.pushTimelineEvent("info", "anexos", names, event.timestamp, `${event.attachments.length}`);
      }
      if (event.projectContextSources && event.projectContextSources.length > 0) {
        const names = event.projectContextSources
          .map((s) => `${s.relativePath}${s.truncated ? " (truncado)" : ""}`)
          .join(", ");
        this.pushTimelineEvent("info", "contexto", names, event.timestamp, "projeto");
      }
      return;
    }

    const rec = this.record;
    if (!rec) return;

    switch (event.type) {
      case "stage.started": {
        const startedAtMs = parseTimestampMs(event.timestamp) || Date.now();
        const isChild = Boolean(event.parentStageKey);
        const baseStageKey = event.callPath ?? `${event.stageId}#${event.attempt}`;
        const stageKey = uniqueStageKey(baseStageKey, this.stageRunByKey, rec.resumeCount);
        const bufferKey = event.callPath ?? event.stageId;
        if (!isChild) {
          this.latestStageKeyById.set(event.stageId, stageKey);
          const stageSummary = rec.stages.find((s) => s.id === event.stageId);
          if (stageSummary) {
            stageSummary.status = "running";
            stageSummary.model = event.model ?? stageSummary.model;
            stageSummary.reasoningEffort = event.reasoningEffort ?? stageSummary.reasoningEffort;
            stageSummary.attempt = event.attempt;
            stageSummary.durationMs = undefined;
          }
        }
        this.activeStageKeys.set(bufferKey, stageKey);
        const bufferedSkills = this.pendingStageSkills.get(bufferKey) ?? [];
        this.pendingStageSkills.delete(bufferKey);
        this.trackModel(event.model);

        const stageRun: SessionStageRunRecord = {
          key: stageKey,
          stageId: event.stageId,
          stageTitle: event.stageTitle,
          stageKind: event.stageKind ?? "agent",
          agentId: event.agentId,
          ...(event.childWorkflowId ? { childWorkflowId: event.childWorkflowId } : {}),
          attempt: event.attempt,
          gate: event.gate ?? (isChild ? "none" : this.stageGates.get(event.stageId) ?? "none"),
          ...(event.model ? { model: event.model } : {}),
          ...(event.reasoningEffort ? { reasoningEffort: event.reasoningEffort } : {}),
          ...(event.callPath ? { callPath: event.callPath } : {}),
          ...(event.rootStageId ? { rootStageId: event.rootStageId } : {}),
          ...(event.parentStageKey ? { parentStageKey: this.stageRunByKey.get(event.parentStageKey)?.key ?? event.parentStageKey } : {}),
          status: "running",
          startedAt: event.timestamp,
          startedAtMs,
          requiredSkills: [...event.requiredSkills],
          optionalSkills: [...event.optionalSkills],
          ...(event.customTools && event.customTools.length > 0
            ? { customTools: [...event.customTools] }
            : {}),
          ...(event.mcpServers && event.mcpServers.length > 0
            ? { mcpServers: [...event.mcpServers] }
            : {}),
          loadedSkills: [...bufferedSkills],
          invokedSkills: [],
          subagents: [],
          tools: [],
          toolCounts: { total: 0, ok: 0, error: 0 },
          usage: createEmptyUsageMetrics(),
        };

        this.stageRunByKey.set(baseStageKey, stageRun);
        this.stageRunByKey.set(stageKey, stageRun);
        rec.stageRuns.push(stageRun);
        rec.timeline.push({
          kind: "stage",
          id: `tl-${++this.timelineCounter}`,
          stageKey,
        });
        this.scheduleCheckpoint();
        break;
      }

      case "resource.loaded": {
        const r = event.resource;
        if (r.kind === "agent") {
          if (!rec.loadedAgents.includes(r.id)) rec.loadedAgents.push(r.id);
        } else if (r.kind === "skill") {
          if (!rec.loadedSkills.includes(r.id)) rec.loadedSkills.push(r.id);
          const lookupKey = event.callPath ?? r.callPath ?? r.stageId;
          const stageKey = this.activeStageKeys.get(lookupKey);
          const skillEntry = { id: r.id, trigger: r.trigger, fromCache: r.fromCache };
          if (stageKey) {
            const current = this.stageRunByKey.get(stageKey);
            if (current && !current.loadedSkills.some((s) => s.id === r.id)) {
              current.loadedSkills.push(skillEntry);
            }
          } else {
            const list = this.pendingStageSkills.get(lookupKey) ?? [];
            if (!list.some((s) => s.id === r.id)) {
              list.push(skillEntry);
              this.pendingStageSkills.set(lookupKey, list);
            }
          }
        }
        break;
      }

      case "agent.message": {
        const stageKey = event.callPath ?? this.latestStageKeyById.get(event.stageId);
        const current = stageKey ? this.stageRunByKey.get(stageKey) : undefined;
        const summary = summarizeOutput(this.redactText(event.content));
        if (current && summary) {
          current.outputSummary = summary;
          current.lastCompletedToolId = null;
        }
        break;
      }

      case "tool.started": {
        const stageKey = event.callPath ?? this.latestStageKeyById.get(event.stageId);
        const current = stageKey ? this.stageRunByKey.get(stageKey) : undefined;
        if (!stageKey || !current) break;
        if (current.tools.some((t) => t.toolCallId === event.toolCallId)) break;
        const startedAtMs = parseTimestampMs(event.timestamp) || Date.now();
        current.toolCounts.total += 1;
        appendBoundedTool(current, {
          toolCallId: event.toolCallId,
          stageKey: current.key,
          stageId: event.stageId,
          agentId: event.agentId,
          toolName: event.toolName,
          ...(event.toolTitle ? { toolTitle: event.toolTitle } : {}),
          ...(event.argsSummary ? { argsSummary: this.truncateText(event.argsSummary, MAX_TOOL_ARGS_CHARS) } : {}),
          ...(event.displayCommand ? { displayCommand: this.truncateText(event.displayCommand, MAX_TOOL_ARGS_CHARS) } : {}),
          ...(event.readOnly !== undefined ? { readOnly: event.readOnly } : {}),
          ...(event.mcpServer ? { mcpServer: event.mcpServer } : {}),
          status: "running",
          startedAtMs,
        });
        break;
      }

      case "tool.completed": {
        const stageKey = event.callPath ?? this.latestStageKeyById.get(event.stageId);
        const current = stageKey ? this.stageRunByKey.get(stageKey) : undefined;
        if (!stageKey || !current) break;
        const now = parseTimestampMs(event.timestamp) || Date.now();
        const existing = current.tools.find((t) => t.toolCallId === event.toolCallId);
        if (existing) {
          if (existing.status !== "running") break;
          existing.status = event.success ? "ok" : "error";
          existing.durationMs = event.durationMs ?? Math.max(0, now - existing.startedAtMs);
          if (event.resultSummary) {
            existing.resultSummary = this.truncateText(event.resultSummary, MAX_TOOL_SUMMARY_CHARS);
          }
          if (event.detailedOutput) {
            existing.detailedOutput = this.truncateText(event.detailedOutput, MAX_TOOL_DETAILED_OUTPUT_CHARS);
          }
          if (event.fileEdits) existing.fileEdits = event.fileEdits.slice(0, MAX_STAGE_TOOLS);
          if (event.error) existing.error = this.truncateText(event.error, MAX_TOOL_SUMMARY_CHARS);
        } else {
          current.toolCounts.total += 1;
          appendBoundedTool(current, {
            toolCallId: event.toolCallId,
            stageKey: current.key,
            stageId: event.stageId,
            agentId: event.agentId,
            toolName: event.toolName,
            status: event.success ? "ok" : "error",
            startedAtMs: now,
            durationMs: event.durationMs,
            ...(event.resultSummary ? { resultSummary: this.truncateText(event.resultSummary, MAX_TOOL_SUMMARY_CHARS) } : {}),
            ...(event.detailedOutput ? { detailedOutput: this.truncateText(event.detailedOutput, MAX_TOOL_DETAILED_OUTPUT_CHARS) } : {}),
            ...(event.fileEdits ? { fileEdits: event.fileEdits.slice(0, MAX_STAGE_TOOLS) } : {}),
            ...(event.error ? { error: this.truncateText(event.error, MAX_TOOL_SUMMARY_CHARS) } : {}),
          });
        }
        current.lastCompletedToolId = event.toolCallId;
        if (event.success) current.toolCounts.ok += 1;
        else current.toolCounts.error += 1;
        break;
      }

      case "context.updated": {
        const stageKey = event.callPath ?? this.latestStageKeyById.get(event.stageId);
        const current = stageKey ? this.stageRunByKey.get(stageKey) : undefined;
        if (!current || event.agentId !== current.agentId) break;
        current.contextWindow = {
          currentTokens: event.currentTokens,
          tokenLimit: event.tokenLimit,
          systemTokens: event.systemTokens,
          toolDefinitionsTokens: event.toolDefinitionsTokens,
          conversationTokens: event.conversationTokens,
          messagesLength: event.messagesLength,
          compactions: current.compactions ?? 0,
          estimated: false,
        };
        break;
      }

      case "context.compacted": {
        const stageKey = event.callPath ?? this.latestStageKeyById.get(event.stageId);
        const current = stageKey ? this.stageRunByKey.get(stageKey) : undefined;
        if (!current || event.agentId !== current.agentId || !event.success) break;
        const prevCtx = current.contextWindow;
        const nextCompactions = (current.compactions ?? 0) + 1;
        current.compactions = nextCompactions;
        const nextLimit = prevCtx?.tokenLimit ?? event.tokenLimit ?? 0;
        const nextTokens = event.currentTokens ?? prevCtx?.currentTokens;
        if (nextLimit > 0 && nextTokens !== undefined) {
          current.contextWindow = {
            ...prevCtx,
            currentTokens: nextTokens,
            tokenLimit: nextLimit,
            systemTokens: event.systemTokens ?? prevCtx?.systemTokens,
            conversationTokens: event.conversationTokens ?? prevCtx?.conversationTokens,
            compactions: nextCompactions,
            estimated: false,
          };
        }
        break;
      }

      case "skill.invoked": {
        if (!rec.loadedSkills.includes(event.skillName)) rec.loadedSkills.push(event.skillName);
        const stageKey = event.callPath ?? this.latestStageKeyById.get(event.stageId);
        const current = stageKey ? this.stageRunByKey.get(stageKey) : undefined;
        if (current && !current.invokedSkills.includes(event.skillName)) {
          current.invokedSkills.push(event.skillName);
        }
        break;
      }

      case "subagent.started": {
        const stageKey = event.callPath ?? this.latestStageKeyById.get(event.stageId);
        const current = stageKey ? this.stageRunByKey.get(stageKey) : undefined;
        if (!current) break;
        current.subagents.push({
          ...(event.toolCallId ? { toolCallId: event.toolCallId } : {}),
          name: event.agentName,
          displayName: event.displayName,
          status: "running",
        });
        break;
      }

      case "subagent.completed": {
        const stageKey = event.callPath ?? this.latestStageKeyById.get(event.stageId);
        const current = stageKey ? this.stageRunByKey.get(stageKey) : undefined;
        if (!current) break;
        const sub = current.subagents.find(
          (s) =>
            s.status === "running" &&
            (event.toolCallId ? s.toolCallId === event.toolCallId : s.name === event.agentName),
        );
        if (sub) sub.status = event.success ? "ok" : "error";
        break;
      }

      case "gate.requested": {
        rec.status = "awaiting_approval";
        const rootId = event.rootStageId ?? event.request.rootStageId ?? event.request.stageId;
        const rootSummary = rec.stages.find((s) => s.id === rootId);
        if (rootSummary) rootSummary.status = "awaiting_approval";
        if (event.request.kind !== "optional_stage") {
          const stageKey =
            event.callPath ??
            event.request.callPath ??
            this.latestStageKeyById.get(event.request.stageId);
          const current = stageKey ? this.stageRunByKey.get(stageKey) : undefined;
          if (current) current.status = "awaiting_approval";
        }
        this.scheduleCheckpoint();
        break;
      }

      case "gate.resolved": {
        rec.status = "running";
        const rootSummary = rec.stages.find((s) => s.id === (event.rootStageId ?? event.stageId));
        if (rootSummary?.status === "awaiting_approval") {
          rootSummary.status = event.kind === "optional_stage" && !event.parentStageKey ? "pending" : "running";
        }
        if (event.kind !== "optional_stage") {
          const stageKey = event.callPath ?? this.latestStageKeyById.get(event.stageId);
          const current = stageKey ? this.stageRunByKey.get(stageKey) : undefined;
          if (current?.status === "awaiting_approval") current.status = "running";
        }
        rec.decisions.push({
          timestamp: event.timestamp,
          stageId: event.stageId,
          ...(event.kind ? { kind: event.kind } : {}),
          ...(event.callPath ? { callPath: event.callPath } : {}),
          action: event.decision.action,
          ...(event.decision.feedback ? { feedback: this.truncateText(event.decision.feedback, MAX_TOOL_SUMMARY_CHARS) } : {}),
        });
        const stageTitle =
          (event.callPath ? undefined : this.stageTitles.get(event.stageId)) ?? event.stageId;
        const isOptional = event.kind === "optional_stage";
        const actionLabel = isOptional
          ? optionalDecisionLabels[event.decision.action]
          : decisionLabels[event.decision.action];
        this.pushTimelineEvent(
          "decision",
          isOptional ? "opcional" : "aprovação",
          `${stageTitle}: ${actionLabel}${
            event.decision.feedback ? ` (${event.decision.feedback})` : ""
          }`,
          event.timestamp,
        );
        this.scheduleCheckpoint();
        break;
      }

      case "user_input.requested":
      case "elicitation.requested": {
        this.scheduleCheckpoint();
        break;
      }

      case "user_input.resolved": {
        rec.userInputs ??= [];
        rec.userInputs.push({
          ...event.record,
          ...(event.record.fields ? { fields: structuredClone(event.record.fields) } : {}),
        });
        const stageTitle =
          (event.callPath ? undefined : this.stageTitles.get(event.stageId)) ?? event.stageId;
        const label = event.record.mode === "elicitation" ? "formulário" : "pergunta";
        this.pushTimelineEvent(
          "decision",
          label,
          `${stageTitle}: ${this.truncateText(event.record.question, 80)} -> ${this.truncateText(event.record.answer, 80)}`,
          event.timestamp,
        );
        this.scheduleCheckpoint();
        break;
      }

      case "permission.resolved": {
        rec.permissionDecisions ??= [];
        rec.permissionDecisions.push({
          ...event.record,
          target: this.truncateText(event.record.target, MAX_TOOL_SUMMARY_CHARS) ?? event.record.target,
          ...(event.record.reason ? { reason: this.truncateText(event.record.reason, MAX_TOOL_SUMMARY_CHARS) } : {}),
        });
        this.pushTimelineEvent(
          "decision",
          "permissão",
          `[${event.record.category}] ${this.truncateText(event.record.target, 80)} -> ${event.record.decision}`,
          event.timestamp,
        );
        this.scheduleCheckpoint();
        break;
      }

      case "runtime.warning": {
        this.pushTimelineEvent(
          "info",
          "aviso",
          this.truncateText(event.message, MAX_TOOL_SUMMARY_CHARS) ?? event.message,
          event.timestamp,
          event.code,
        );
        break;
      }

      case "human.intervention": {
        rec.interventions.push({
          timestamp: event.timestamp,
          ...(event.stageId ? { stageId: event.stageId } : {}),
          ...(event.delivery ? { delivery: event.delivery } : {}),
          message: this.truncateText(event.message, MAX_TOOL_SUMMARY_CHARS)!,
        });
        const badge = event.delivery === "immediate" ? "ao vivo" : "enfileirado";
        this.pushTimelineEvent("intervention", "você", event.message, event.timestamp, badge);
        break;
      }

      case "usage.recorded": {
        if (event.usageId) {
          const dedupeKey = JSON.stringify([event.sourceSessionId || null, event.usageId]);
          if (this.seenUsageIds.has(dedupeKey)) break;
          this.seenUsageIds.add(dedupeKey);
          if (event.sourceSessionId) (rec.usageKeys ??= []).push(dedupeKey);
        }
        rec.usage = accumulateUsage(rec.usage, event);
        const stageKey = event.callPath ?? this.latestStageKeyById.get(event.stageId);
        const current = stageKey ? this.stageRunByKey.get(stageKey) : undefined;
        const resolvedModel = this.redactText(event.model ?? current?.model ?? "desconhecido");
        if (event.model) this.trackModel(event.model);
        rec.usageByModel[resolvedModel] = accumulateUsage(
          rec.usageByModel[resolvedModel] ?? createEmptyUsageMetrics(),
          event,
        );
        if (current) {
          current.usage = accumulateUsage(current.usage, event);
          if (event.agentId === current.agentId) {
            if (event.model) current.model = event.model;
            if (event.inputTokens > 0) current.lastInputTokens = event.inputTokens;
          }
        }
        this.scheduleCheckpoint();
        break;
      }

      case "artifact.saved": {
        const content = this.truncateText(event.content, MAX_ARTIFACT_CONTENT_CHARS) ?? "";
        if (content) {
          rec.artifacts[event.key] = content;
        }
        rec.artifactRecords[event.key] = {
          key: event.key,
          content,
          ...(event.path ? { path: event.path } : {}),
          ...(event.relativePath ? { relativePath: event.relativePath } : {}),
          ...(event.stageId ? { stageId: event.stageId } : {}),
          source: event.source,
        };
        if (event.source === "preloaded") {
          this.pushTimelineEvent(
            "info",
            "artefato",
            `${event.key}${event.relativePath ? ` (${event.relativePath})` : ""}`,
            event.timestamp,
            "pré-carregado",
          );
        }
        this.scheduleCheckpoint();
        break;
      }

      case "for_each.checkpoint": {
        rec.forEachCheckpoints ??= {};
        const key = event.stageKey ?? event.stageId;
        if (event.checkpoint.completedItems.length) rec.forEachCheckpoints[key] = structuredClone(event.checkpoint);
        else {
          delete rec.forEachCheckpoints[key];
          if (!Object.keys(rec.forEachCheckpoints).length) delete rec.forEachCheckpoints;
        }
        this.scheduleCheckpoint();
        break;
      }

      case "reviews.updated": {
        rec.pendingReviews = event.reviews.map(review => ({
          path: structuredClone(review.path), feedback: this.truncateText(review.feedback, MAX_STAGE_OUTPUT_CHARS)!,
        }));
        if (!rec.pendingReviews.length) delete rec.pendingReviews;
        this.scheduleCheckpoint();
        break;
      }

      case "session.reusable_updated": {
        if (event.entry) {
          rec.reusableSessions ??= {};
          rec.reusableSessions[event.stageKey] = structuredClone(event.entry);
        } else if (rec.reusableSessions) {
          delete rec.reusableSessions[event.stageKey];
          if (Object.keys(rec.reusableSessions).length === 0) {
            delete rec.reusableSessions;
          }
        }
        this.scheduleCheckpoint();
        break;
      }

      case "stage.completed": {
        const isChild = Boolean(event.parentStageKey ?? event.result.parentStageKey);
        const nextStatus: StageStatus =
          event.result.status === "passed"
            ? event.result.gateAction === "revise"
              ? "skipped"
              : "completed"
            : event.result.status === "blocked"
              ? "blocked"
              : event.result.status === "skipped"
                ? "skipped"
                : "failed";

        if (!isChild) {
          const summary = rec.stages.find((s) => s.id === event.result.stageId);
          if (summary) {
            summary.status = event.result.gateAction === "revise" ? "pending" : nextStatus;
            summary.durationMs = event.result.durationMs;
            summary.attempt = event.result.attempt;
          }
          if (event.result.blocker) {
            rec.blocker = {
              ...event.result.blocker,
              reason: this.truncateText(event.result.blocker.reason, MAX_STAGE_OUTPUT_CHARS) ?? event.result.blocker.reason,
              ...(event.result.blocker.actionRequired
                ? { actionRequired: this.truncateText(event.result.blocker.actionRequired, MAX_STAGE_OUTPUT_CHARS) }
                : {}),
              ...(event.result.blocker.diagnosticPaths
                ? { diagnosticPaths: [...event.result.blocker.diagnosticPaths] }
                : {}),
            };
          }
        }

        if (!isChild && event.transition) {
          const { statuses, invalidated, feedback, target } = event.transition;
          for (const stage of rec.stages) stage.status = statuses[stage.id] ?? stage.status;
          for (const key of invalidated) {
            delete rec.artifacts[key];
            delete rec.artifactRecords[key];
          }
          // Se o destino devolve o trabalho a si mesmo antes de atender um veredito, os achados do veredito continuam valendo.
          const findings = target === event.result.stageId && rec.pendingJump?.target === target ? jumpFindingsStage(rec) : undefined;
          rec.pendingJump = { target, source: findings ?? event.result.stageId, feedback: this.truncateText(feedback, MAX_STAGE_OUTPUT_CHARS)! };
        } else if (!isChild && rec.pendingJump?.target === event.result.stageId && (nextStatus === "completed" || nextStatus === "skipped")) {
          delete rec.pendingJump;
        }

        if (event.result.attempt === 0 && nextStatus === "skipped") {
          if (!isChild) {
            this.pushTimelineEvent("info", event.result.stageId, event.result.output, event.timestamp);
          }
          this.scheduleCheckpoint();
          break;
        }

        const stageKey =
          event.callPath ?? event.result.callPath ?? `${event.result.stageId}#${event.result.attempt}`;
        const lookupKey = event.callPath ?? event.result.callPath ?? event.result.stageId;
        if (this.activeStageKeys.get(lookupKey) === this.stageRunByKey.get(stageKey)?.key) {
          this.activeStageKeys.delete(lookupKey);
        }

        const current = this.stageRunByKey.get(stageKey);
        if (current) {
          current.status = nextStatus;
          current.finishedAt = event.timestamp;
          current.durationMs = event.result.durationMs;
          current.invokedSkills = Array.from(
            new Set([...current.invokedSkills, ...event.result.invokedSkills]),
          );
          current.output = this.truncateText(event.result.output, MAX_STAGE_OUTPUT_CHARS);
          current.outputSummary = summarizeOutput(this.redactText(event.result.output)) || current.outputSummary;
          if (event.result.producedArtifacts) {
            current.producedArtifacts = event.result.producedArtifacts;
          }
          if (event.result.gateAction) current.gateAction = event.result.gateAction;
          if (event.result.verdict) current.verdict = event.result.verdict;
          if (event.result.verdictTarget) current.verdictTarget = event.result.verdictTarget;
          if (event.result.deliveredInputs) current.deliveredInputs = [...event.result.deliveredInputs];
          if (event.result.sessionMode) current.sessionMode = event.result.sessionMode;
          if (event.result.sessionFallbackReason) {
            current.sessionFallbackReason = this.truncateText(event.result.sessionFallbackReason, MAX_TOOL_SUMMARY_CHARS);
          }
          if (event.result.forEachProgress) current.forEachProgress = { ...event.result.forEachProgress };
          if (event.result.parallelBranches) {
            current.parallelBranches = event.result.parallelBranches.map((b) => ({ ...b }));
          }
          if (event.result.error) {
            current.error = this.truncateText(event.result.error, MAX_TOOL_SUMMARY_CHARS);
          }
        }
        if (!isChild && nextStatus === "completed" && rec.forEachCheckpoints?.[event.result.stageId]) {
          delete rec.forEachCheckpoints[event.result.stageId];
          if (Object.keys(rec.forEachCheckpoints).length === 0) {
            delete rec.forEachCheckpoints;
          }
        }

        if (!isChild && event.result.artifactContents) {
          for (const [key, content] of Object.entries(event.result.artifactContents)) {
            const safeContent = this.truncateText(content, MAX_ARTIFACT_CONTENT_CHARS) ?? "";
            if (safeContent) rec.artifacts[key] = safeContent;
            if (!rec.artifactRecords[key] || rec.artifactRecords[key].content !== safeContent) {
              const ref = event.result.producedArtifacts?.find((a) => a.key === key);
              rec.artifactRecords[key] = {
                key,
                content: safeContent,
                ...(ref?.path ? { path: ref.path } : {}),
                ...(ref?.relativePath ? { relativePath: ref.relativePath } : {}),
                stageId: event.result.stageId,
                source: ref?.path ? "stage-file" : "stage-capture",
              };
            }
          }
        }

        this.scheduleCheckpoint();
        break;
      }

      case "worktree.checkpoint": {
        if (rec.worktree) {
          delete rec.worktree.pendingTree;
          rec.worktree.headCommit = event.headCommit;
          rec.worktree.checkpoints.push(structuredClone(event.checkpoint));
        }
        this.pushTimelineEvent(
          "info",
          "checkpoint",
          `${event.checkpoint.stageId}: ${event.checkpoint.filesChanged} arq (+${event.checkpoint.insertions} -${event.checkpoint.deletions})`,
          event.timestamp,
          event.headCommit.slice(0, 8),
        );
        this.scheduleCheckpoint();
        break;
      }

      case "worktree.reverted": {
        if (rec.worktree) {
          // Os artefatos só são registrados depois da aprovação, e a reversão descarta apenas trabalho não aprovado.
          delete rec.worktree.pendingTree;
          rec.worktree.headCommit = event.targetCommit;
        }
        this.pushTimelineEvent(
          "decision",
          "reversão",
          `${event.stageId} revertida para ${event.targetCommit.slice(0, 8)}${event.reason ? ` (${event.reason})` : ""}`,
          event.timestamp,
        );
        this.scheduleCheckpoint();
        break;
      }

      case "worktree.finalized": {
        if (rec.worktree) {
          rec.worktree.status = event.status;
          if (event.diffSummary) {
            rec.worktree.finalDiffSummary = structuredClone(event.diffSummary);
          }
        }
        const actionLabel =
          event.action === "apply"
            ? "aplicada no repositório original"
            : event.action === "discard"
              ? "descartada"
              : "mantida";
        this.pushTimelineEvent(
          "decision",
          "worktree",
          `Worktree ${actionLabel}${event.reason ? ` (${event.reason})` : ""}`,
          event.timestamp,
        );
        this.scheduleCheckpoint();
        break;
      }

      case "workflow.completed": {
        rec.status = event.state.status;
        rec.finishedAt = event.state.finishedAt ?? event.timestamp;
        if (event.state.worktree) {
          rec.worktree = structuredClone(event.state.worktree);
        }
        if (event.state.artifactsDir) {
          rec.artifactsDir = rebaseArtifactsDirToRoot(event.state.artifactsDir, this.rawWorkingDirectory, rec.workingDirectory);
        }
        if (event.state.stageDecisions) {
          rec.stageDecisions = structuredClone(event.state.stageDecisions);
        }
        if (event.state.usage && event.state.usage.calls > rec.usage.calls) {
          rec.usage = { ...event.state.usage };
        }
        for (const stage of rec.stages) {
          const finalStatus = event.state.stageStatuses[stage.id];
          if (finalStatus) stage.status = finalStatus;
        }
        for (const [key, content] of Object.entries(event.state.artifacts ?? {})) {
          if (content && !rec.artifacts[key]) {
            rec.artifacts[key] = this.truncateText(content, MAX_ARTIFACT_CONTENT_CHARS) ?? "";
          }
        }
        for (const [key, artifact] of Object.entries(event.state.artifactRecords ?? {})) {
          rec.artifactRecords[key] = {
            ...artifact,
            content: this.truncateText(artifact.content, MAX_ARTIFACT_CONTENT_CHARS) ?? "",
          };
        }
        if (event.state.blocker) {
          rec.blocker = {
            ...event.state.blocker,
            reason: this.truncateText(event.state.blocker.reason, MAX_STAGE_OUTPUT_CHARS) ?? event.state.blocker.reason,
            ...(event.state.blocker.actionRequired
              ? { actionRequired: this.truncateText(event.state.blocker.actionRequired, MAX_STAGE_OUTPUT_CHARS) }
              : {}),
            ...(event.state.blocker.diagnosticPaths
              ? { diagnosticPaths: [...event.state.blocker.diagnosticPaths] }
              : {}),
          };
        }
        if (event.state.status === "blocked") {
          rec.error =
            this.truncateText(event.state.blocker?.reason || event.state.stopReason, MAX_STAGE_OUTPUT_CHARS) ||
            "Workflow bloqueado aguardando desbloqueio.";
        } else if (event.state.status === "failed" || event.state.status === "aborted") {
          const last = event.state.stageResults.at(-1);
          rec.error =
            this.truncateText(event.state.stopReason || last?.error, MAX_STAGE_OUTPUT_CHARS) ||
            (last?.status === "failed" ? summarizeOutput(last.output) : undefined) ||
            (event.state.status === "aborted"
              ? "Execução abortada."
              : "Workflow finalizado sem concluir todas as etapas.");
        }
        this.pushTimelineEvent(
          event.state.status === "completed" ? "decision" : event.state.status === "blocked" ? "info" : "error",
          "workflow",
          `Finalizado com status: ${statusLabels[event.state.status]}`,
          event.timestamp,
        );
        this.scheduleCheckpoint();
        break;
      }
    }
  }

  setStageDecisions(decisions: Record<string, StageDecisionSnapshot>): void {
    if (!this.record) return;
    this.record.stageDecisions = structuredClone(decisions);
    this.scheduleCheckpoint();
  }

  setDraftArtifacts(drafts: NonNullable<SessionRecord["draftArtifacts"]>): void {
    if (!this.record) return;
    if (drafts.length) this.record.draftArtifacts = drafts;
    else delete this.record.draftArtifacts;
    this.scheduleCheckpoint();
  }

  async finalizeOnError(error: unknown, aborted = false): Promise<void> {
    if (!this.record) return;
    if (this.record.status === "running" || this.record.status === "awaiting_approval") {
      const isAbort = aborted || (error instanceof Error && error.name === "AbortError");
      const message = error instanceof Error ? error.message : String(error);
      this.record.status = isAbort ? "aborted" : "failed";
      this.record.finishedAt = new Date().toISOString();
      this.record.error = this.truncateText(
        isAbort ? "Execução cancelada pelo usuário." : message,
        MAX_STAGE_OUTPUT_CHARS,
      );
      this.pushTimelineEvent(
        "error",
        "workflow",
        isAbort ? "Execução cancelada pelo usuário." : `Erro inesperado: ${message}`,
        this.record.finishedAt,
      );
      this.scheduleCheckpoint();
    }
    await this.flush();
  }

  async persistForm(event: Extract<HarnessEvent, { type: "user_input.resolved" }>, signal: AbortSignal) {
    const rec = this.record;
    if (!rec) throw new Error("Sessão indisponível para persistir o formulário.");
    signal.throwIfAborted();
    this.onEvent(event);
    const decision = rec.timeline.at(-1);
    const rollback = () => {
      rec.userInputs = rec.userInputs?.filter(input => input.id !== event.record.id);
      rec.timeline = rec.timeline.filter(item => item !== decision);
      this.scheduleCheckpoint();
    };
    if (signal.aborted) rollback();
    else signal.addEventListener("abort", rollback, { once: true });
    try {
      await this.flush(true);
      signal.throwIfAborted();
    } catch (error) {
      if (!signal.aborted) rollback();
      await this.flush(true);
      throw error;
    } finally {
      signal.removeEventListener("abort", rollback);
    }
  }

  async flush(required = false): Promise<void> {
    await this.pendingFlush;
    if (required && this.checkpointFailed) throw new Error("Falha ao persistir o checkpoint da sessão (ask_user, for_each ou reutilização).");
  }
}

export class SessionStore {
  readonly sessionsDir: string;
  readonly homeDir?: string;
  private readonly indexPath: string;
  private readonly lockPath: string;
  private readonly extraRedactPatterns: RegExp[];
  private writeQueue: Promise<unknown> = Promise.resolve();

  constructor(options: SessionStoreOptions = {}) {
    this.homeDir = options.homeDir;
    this.sessionsDir = path.resolve(
      options.sessionsDir ?? resolveSessionsDir(options.homeDir),
    );
    this.indexPath = path.join(this.sessionsDir, "index.jsonl");
    this.lockPath = path.join(this.sessionsDir, ".sessions.lock");
    this.extraRedactPatterns = compileExtraRedactPatterns(options.extraRedactPatterns);
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writeQueue.catch(() => {}).then(() =>
      withFileLock(this.lockPath, "histórico", fn),
    );
    this.writeQueue = next.catch(() => {});
    return next;
  }

  private sessionFilePath(runId: string, ext: "jsonl" | "json" = "jsonl"): string {
    const valid = SessionIdSchema.parse(runId);
    return path.join(this.sessionsDir, `${valid}.${ext}`);
  }

  private async atomicWrite(targetPath: string, content: string, flush = false): Promise<void> {
    await mkdir(path.dirname(targetPath), { recursive: true });
    const tmpPath = `${targetPath}.${randomUUID()}.tmp`;
    try {
      await writeFile(tmpPath, content, { flag: "wx", mode: 0o600, flush });
      // Quem assume a trava apaga os temporários antes de ler: se ela se perder depois desta consulta, a renomeação falha.
      await assertLockHeld(this.lockPath);
      await rename(tmpPath, targetPath).catch(async (error) => {
        await assertLockHeld(this.lockPath);
        throw error;
      });
    } finally {
      await rm(tmpPath, { force: true }).catch(() => {});
    }
  }

  private async removeProtected(file: string): Promise<void> {
    await assertLockHeld(this.lockPath);
    await rm(file, { force: true });
  }

  private async writeIndex({ sessions, unreadable }: SessionIndex): Promise<void> {
    const index: SessionIndexFile = redactSecretsInPayload(
      { version: SESSION_RECORD_VERSION, sessions, ...(unreadable.length ? { unreadable } : {}) },
      { sessions: { "*": SUMMARY_STRUCTURE }, unreadable: { "*": { runId: true } } },
      this.extraRedactPatterns,
    );
    await this.atomicWrite(this.indexPath, encodeJsonl(index, INDEX_JSONL));
    await this.removeProtected(path.join(this.sessionsDir, ".index-dirty"));
    await this.removeProtected(path.join(this.sessionsDir, "index.json"));
  }

  /**
   * Obriga a refazer o índice se a gravação de um registro for interrompida. O marcador `.index-dirty`
   * das versões até a 1.2.1 não basta: elas o removem ao publicar o próprio índice, em index.json.
   */
  private async invalidateIndex(): Promise<void> {
    await this.atomicWrite(this.indexPath, "");
  }

  private async readHistoryFile(file: string): Promise<string> {
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1) throw new Error("Arquivo de histórico inseguro.");
      return await handle.readFile("utf8");
    } finally {
      await handle.close();
    }
  }

  /** Arquivos da sessão no disco, com a data de alteração. */
  private async statSession(runId: string): Promise<{ json?: number; jsonl?: number }> {
    const modified = async (ext: "jsonl" | "json") => {
      const stat = await lstat(this.sessionFilePath(runId, ext)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      return stat?.isFile() ? stat.mtimeMs : undefined;
    };
    // O legado primeiro: se já foi removido, a cópia que o substitui existe.
    const json = await modified("json");
    return { json, jsonl: await modified("jsonl") };
  }

  /** Conteúdo validado ou o motivo da recusa. Falhas de E/S são lançadas: não provam que o arquivo é inválido. */
  private async readFormat(runId: string, ext: "jsonl" | "json"): Promise<{ record?: SessionRecord; error?: unknown }> {
    try {
      const raw = await this.readHistoryFile(this.sessionFilePath(runId, ext));
      const record = (ext === "json" ? JSON.parse(raw) : decodeJsonl(raw, SESSION_JSONL)) as SessionRecord;
      return recordSchema.safeParse(record).success && record.runId === runId ? { record } : {};
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code) throw error;
      return { error };
    }
  }

  /**
   * Registro que vale para a sessão. `undefined` indica registro ausente ou fora do contrato.
   *
   * Os dois formatos só coexistem após uma conversão interrompida, se uma versão antiga do devx gravou
   * depois da conversão ou se uma cópia foi restaurada. Vale o estado que contém o outro ou, se um deles
   * é inválido, o válido. Se os dois se contradizem, vale o mais recente, e `conflict` indica o outro.
   */
  private async readRecord(runId: string): Promise<{ record: SessionRecord; legacy: boolean; conflict?: "jsonl" | "json" } | undefined> {
    const files = await this.statSession(runId);
    if (files.json === undefined && files.jsonl === undefined) return undefined;
    let json: { record?: SessionRecord; error?: unknown } = {};
    let jsonl: typeof json = {};
    try {
      if (files.json !== undefined) json = await this.readFormat(runId, "json");
      if (files.jsonl !== undefined) jsonl = await this.readFormat(runId, "jsonl");
    } catch (error) {
      // Outro processo concluiu a conversão depois de statSession.
      if (files.json !== undefined && (error as NodeJS.ErrnoException).code === "ENOENT") return this.readRecord(runId);
      throw error;
    }
    if (!json.record || !jsonl.record) {
      const conflict = files.json === undefined || files.jsonl === undefined ? {} : { conflict: json.record ? "jsonl" as const : "json" as const };
      if (json.record) return { record: json.record, legacy: true, ...conflict };
      if (jsonl.record) return { record: jsonl.record, legacy: false, ...conflict };
      const error = jsonl.error ?? json.error;
      if (error) throw error;
      return undefined;
    }
    const current = { record: jsonl.record, legacy: false };
    const legacy = { record: json.record, legacy: true };
    if (sameJsonDocument(json.record, jsonl.record)) return current;
    const superseded = isEarlierState(json.record, jsonl.record);
    if (superseded !== isEarlierState(jsonl.record, json.record)) return superseded ? current : legacy;
    const newer = files.json! > files.jsonl!;
    // Dois momentos da mesma etapa em andamento não se contradizem.
    if (superseded) return newer ? legacy : current;
    return newer ? { ...legacy, conflict: "jsonl" } : { ...current, conflict: "json" };
  }

  /** IDs presentes no disco, em qualquer formato. */
  private async sessionIdsOnDisk(): Promise<{ all: Set<string>; legacy: string[]; dirty: boolean }> {
    const all = new Set<string>();
    const legacy: string[] = [];
    let dirty = false;
    let entries;
    try {
      entries = await readdir(this.sessionsDir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { all, legacy, dirty };
      throw error;
    }
    for (const entry of entries) {
      if (entry.name === ".index-dirty") dirty = true;
      const match = /^(.+)\.(jsonl?)$/.exec(entry.name);
      if (!match || !entry.isFile() || !SessionIdSchema.safeParse(match[1]).success) continue;
      all.add(match[1]!);
      if (match[2] === "json") legacy.push(match[1]!);
    }
    return { all, legacy, dirty };
  }

  /**
   * Muda se um dos arquivos da sessão for alterado, trocado ou tiver as permissões ajustadas. A versão
   * entra porque outra pode aceitar um registro que esta recusa.
   */
  private async fileSignature(runId: string): Promise<string> {
    const parts = await Promise.all((["jsonl", "json"] as const).map(async (ext) => {
      const stat = await lstat(this.sessionFilePath(runId, ext)).catch(() => undefined);
      return stat ? `${stat.ino}:${stat.size}:${stat.ctimeMs}` : "-";
    }));
    return [devxVersion(), ...parts].join("/");
  }

  private async cachedIndex(): Promise<SessionIndex | undefined> {
    try {
      const parsed = decodeJsonl(await this.readHistoryFile(this.indexPath), INDEX_JSONL) as SessionIndexFile;
      if (parsed.version !== SESSION_RECORD_VERSION || !Array.isArray(parsed.sessions)) return;
      const ids = new Set<string>();
      for (const item of parsed.sessions) {
        if (!summarySchema.safeParse(item).success || ids.has(item.runId)) return;
        ids.add(item.runId);
      }
      // A crash between the record rename/removal and index publication leaves stale membership.
      // A legacy record is either pending conversion or newer than its converted copy.
      const disk = await this.sessionIdsOnDisk();
      if (disk.dirty) return;
      const unreadable = parsed.unreadable ?? [];
      const skipped = new Set<string>();
      for (const { runId, signature } of unreadable) {
        if (ids.has(runId) || !signature || await this.fileSignature(runId) !== signature) return;
        skipped.add(runId);
      }
      if (disk.legacy.some((id) => !skipped.has(id)) || disk.all.size !== ids.size + skipped.size) return;
      for (const id of disk.all) if (!ids.has(id) && !skipped.has(id)) return;
      return { sessions: parsed.sessions, unreadable };
    } catch {
      // Missing, unreadable or malformed cache. Individual records are authoritative.
    }
  }

  /**
   * Converte `<runId>.json` em `<runId>.jsonl`. O original só é removido depois que a cópia
   * gravada é relida e comparada com ele. Registros inválidos ou ilegíveis ficam intactos.
   * Se já existe um `.jsonl`, a cópia preterida só é removida se for igual ou um estado anterior
   * da que vale. Senão, ela é renomeada, sai do histórico e é excluída com a sessão.
   * Nenhum valor muda: a redação tem falsos positivos e o original não estaria mais disponível.
   */
  async migrateLegacy(options: { dryRun?: boolean } = {}): Promise<SessionMigrationReport> {
    await this.writeQueue.catch(() => {});
    if (options.dryRun) return this.migrateLegacyUnsafe(true);
    // Sem nada a converter, não cria o diretório nem a trava.
    if (!(await this.sessionIdsOnDisk()).legacy.length) return { dryRun: false, migrated: [], failed: [] };
    const migrated: string[] = [];
    const conflicts: NonNullable<SessionMigrationReport["conflicts"]> = [];
    while (true) {
      const batch = await this.enqueue(async () => {
        await this.removeTemporaryFilesUnsafe();
        return this.migrateLegacyUnsafe();
      });
      migrated.push(...batch.migrated);
      conflicts.push(...batch.conflicts ?? []);
      if (batch.migrated.length < MIGRATION_BATCH) {
        await this.enqueue(async () => this.writeIndex(await this.readIndexUnsafe()));
        return { ...batch, migrated, ...(conflicts.length ? { conflicts } : {}) };
      }
      // Dá a vez a quem consulta a trava em intervalos de 40 ms.
      await new Promise((done) => setTimeout(done, 80));
    }
  }

  private async migrateLegacyUnsafe(dryRun = false, only?: string): Promise<SessionMigrationReport> {
    const report: SessionMigrationReport = { dryRun, migrated: [], failed: [] };
    let invalidated = false;
    for (const id of only ? [only] : (await this.sessionIdsOnDisk()).legacy) {
      // O restante continua legível e será convertido no próximo lote.
      if (!dryRun && report.migrated.length >= MIGRATION_BATCH) break;
      const legacyFile = this.sessionFilePath(id, "json");
      try {
        const source = await this.readRecord(id);
        if (!source) throw new Error("Registro fora do contrato de sessão.");
        if (source.legacy && this.extraRedactPatterns.length) {
          source.record = redactSecretsInPayload(source.record, RECORD_STRUCTURE, this.extraRedactPatterns);
        }
        const content = encodeJsonl(source.record, SESSION_JSONL);
        if (!sameJsonDocument(decodeJsonl(content, SESSION_JSONL), source.record)) throw new Error("Conversão divergente.");
        const conflict = source.conflict && `${id}.${source.conflict}`;
        if (dryRun && conflict) (report.conflicts ??= []).push({ file: conflict });
        if (!dryRun) {
          // O índice pode já ter um resumo antigo deste ID. Se a operação parar aqui, ele não pode continuar valendo.
          if (!invalidated) await this.invalidateIndex();
          invalidated = true;
          if (conflict) (report.conflicts ??= []).push({ file: conflict, keptAs: await this.setAside(conflict) });
          // O flush evita remover o original antes de a cópia chegar ao disco.
          if (source.legacy) await this.atomicWrite(this.sessionFilePath(id), content, true);
          const written = decodeJsonl(await this.readHistoryFile(this.sessionFilePath(id)), SESSION_JSONL);
          if (!sameJsonDocument(written, source.record)) {
            throw new Error("A cópia gravada diverge do original.");
          }
          if (source.conflict !== "json") await this.removeProtected(legacyFile);
        }
        report.migrated.push(id);
      } catch (error) {
        if (error instanceof LockLostError) throw error;
        // SyntaxError inclui um trecho do arquivo, que pode ser sensível.
        const reason = error instanceof SyntaxError ? "JSON inválido." : error instanceof Error ? error.message : String(error);
        report.failed.push({ file: path.basename(legacyFile), reason });
      }
    }
    return report;
  }

  private hasPendingWorktree(session: Pick<SessionSummary, "runId"> & Partial<SessionSummary>): Promise<boolean> {
    return hasPendingWorktree(session, async () => (await this.readRecord(session.runId))?.record.worktree);
  }

  /** Tira um arquivo do histórico sem apagar o conteúdo. */
  private async setAside(name: string): Promise<string | undefined> {
    const keptAs = `${name}.${randomUUID()}.conflict`;
    await assertLockHeld(this.lockPath);
    try {
      await rename(path.join(this.sessionsDir, name), path.join(this.sessionsDir, keptAs));
      return keptAs;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  /** Nomes das cópias preservadas por `setAside`. Não altera arquivos. */
  async listConflicts(): Promise<string[]> {
    const names = await readdir(this.sessionsDir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    return names.filter((name) => CONFLICT_FILE.test(name)).sort();
  }

  /** As cópias preservadas saem primeiro: uma interrupção não as deixa sem a sessão. */
  private async removeSessionFiles(runId: string, conflicts: string[]): Promise<void> {
    for (const name of conflicts) {
      if (name.startsWith(`${runId}.`)) await this.removeProtected(path.join(this.sessionsDir, name));
    }
    await this.removeProtected(this.sessionFilePath(runId, "json"));
    await this.removeProtected(this.sessionFilePath(runId));
  }

  /** Read-only preflight. Unlike list(), never silently repair a damaged index. */
  async inspectIndex(workingDirectory: string): Promise<number> {
    await this.writeQueue.catch(() => {});
    try {
      if (!(await lstat(this.sessionsDir)).isDirectory()) throw new Error("Diretório de sessões inválido.");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
      throw error;
    }
    const entries = await readdir(this.sessionsDir);
    if (!entries.some(name => name.endsWith(".jsonl") || name === ".index-dirty")) return 0;
    const index = await this.cachedIndex();
    if (!index) throw new Error("Índice de sessões ausente, inválido ou desatualizado.");
    const target = normalizeWorkingDirectory(workingDirectory);
    return index.sessions.filter(item => normalizeWorkingDirectory(item.workingDirectory) === target).length;
  }

  /** IDs dos registros que não podem ser lidos. Não altera arquivos. */
  async listUnreadable(): Promise<string[]> {
    await this.writeQueue.catch(() => {});
    const { unreadable } = await this.cachedIndex() ?? await this.rebuildIndexFromDiskUnsafe();
    return unreadable.map((item) => item.runId).sort();
  }

  /** Restos de gravações interrompidas, que podem guardar uma sessão inteira. Só quem tem a trava grava. */
  private async removeTemporaryFilesUnsafe(): Promise<void> {
    for (const entry of await readdir(this.sessionsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !TEMPORARY_FILE.test(entry.name)) continue;
      await assertLockHeld(this.lockPath);
      await rm(path.join(this.sessionsDir, entry.name), { force: true }).catch(() => {});
    }
  }

  /** Exige a trava de gravação: também converte registros legados e remove arquivos temporários. */
  private async readIndexUnsafe(): Promise<SessionIndex> {
    await this.removeTemporaryFilesUnsafe();
    const cached = await this.cachedIndex();
    if (cached) return cached;
    await this.migrateLegacyUnsafe();
    return this.rebuildIndexFromDiskUnsafe();
  }

  private async rebuildIndexFromDiskUnsafe(): Promise<SessionIndex> {
    const sessions: SessionSummary[] = [];
    const unreadable: UnreadableRecord[] = [];
    for (const runId of (await this.sessionIdsOnDisk()).all) {
      // Antes da leitura: se o arquivo mudar durante ela, a assinatura fica desatualizada.
      let signature = await this.fileSignature(runId);
      try {
        const found = await this.readRecord(runId);
        const summary = found && summarizeSessionRecord(found.record);
        if (summarySchema.safeParse(summary).success) {
          sessions.push(summary!);
          continue;
        }
      } catch (error) {
        const { code } = error as NodeJS.ErrnoException;
        const denied = code === "EACCES" && process.platform !== "win32";
        if (code && !denied) signature = "";
      }
      // Arquivos parciais ou inválidos ficam onde estão, para exame ou exclusão explícita.
      unreadable.push({ runId, signature });
    }
    sessions.sort((a, b) => parseTimestampMs(b.startedAt) - parseTimestampMs(a.startedAt));
    return { sessions, unreadable };
  }

  createRecorder(meta: {
    workingDirectory: string;
    runtimeName: string;
    sandboxKind: string;
    continueSession?: SessionRecord;
    redactText?: (text: string) => string;
  }): SessionRecorder {
    return new SessionRecorder(this, meta);
  }

  redactText(text: string): string {
    return redactSecretsWithPatterns(text, this.extraRedactPatterns);
  }

  async save(record: SessionRecord, redactText?: (text: string) => string): Promise<void> {
    SessionIdSchema.parse(record.runId);
    record = redactSecretsInPayload(record, RECORD_STRUCTURE, this.extraRedactPatterns, redactText);
    const summary = summarizeSessionRecord(record);
    await this.enqueue(async () => {
      const { sessions, unreadable } = await this.readIndexUnsafe();
      // Com muitos registros legados, o desta sessão pode ter ficado para outro lote.
      if ((await this.statSession(record.runId)).json !== undefined) await this.migrateLegacyUnsafe(false, record.runId);
      // Updating an existing run leaves membership unchanged if publication is interrupted.
      if ([...sessions, ...unreadable].some((s) => s.runId === record.runId)) {
        await this.invalidateIndex();
      }
      await this.atomicWrite(this.sessionFilePath(record.runId), encodeJsonl(record, SESSION_JSONL));
      // Só resta um legado se ele não pôde ser convertido.
      await this.setAside(`${record.runId}.json`);
      const filtered = sessions.filter((item) => item.runId !== summary.runId);
      filtered.unshift(summary);
      filtered.sort((a, b) => parseTimestampMs(b.startedAt) - parseTimestampMs(a.startedAt));
      await this.writeIndex({ sessions: filtered, unreadable: unreadable.filter((item) => item.runId !== summary.runId) });
    });
  }

  async list(options: ListSessionsOptions = {}): Promise<SessionSummary[]> {
    await this.writeQueue.catch(() => {});
    let index = await this.cachedIndex();
    if (!index) {
      index = options.readOnly
        ? await this.rebuildIndexFromDiskUnsafe()
        : await this.enqueue(async () => {
            const current = await this.readIndexUnsafe();
            await this.writeIndex(current);
            return current;
          }).catch(() => this.rebuildIndexFromDiskUnsafe());
    }
    const targetDir =
      !options.all && options.workingDirectory
        ? normalizeWorkingDirectory(options.workingDirectory)
        : undefined;
    const cutoffMs =
      typeof options.days === "number" && options.days > 0
        ? Date.now() - options.days * 24 * 60 * 60 * 1000
        : undefined;

    let result = index.sessions.filter((s) => {
      if (targetDir && normalizeWorkingDirectory(s.workingDirectory) !== targetDir) return false;
      if (options.status && s.status !== options.status) return false;
      if (options.workflowId && s.workflowId !== options.workflowId) return false;
      if (options.realOnly && s.simulated) return false;
      if (cutoffMs !== undefined && parseTimestampMs(s.startedAt) < cutoffMs) return false;
      return true;
    });

    result.sort((a, b) => parseTimestampMs(b.startedAt) - parseTimestampMs(a.startedAt));
    if (typeof options.limit === "number" && options.limit >= 0) {
      result = result.slice(0, options.limit);
    }
    return result;
  }

  async resolveRunId(runIdOrPrefix: string): Promise<string | undefined> {
    const trimmed = runIdOrPrefix.trim();
    if (!trimmed) return undefined;
    if (SessionIdSchema.safeParse(trimmed).success) {
      try {
        const { json, jsonl } = await this.statSession(trimmed);
        if (json !== undefined || jsonl !== undefined) return trimmed;
      } catch {
        // Fallback to prefix search
      }
    }

    const sessions = await this.list({ all: true });
    const exact = sessions.find((s) => s.runId === trimmed);
    if (exact) return exact.runId;

    const lower = trimmed.toLowerCase();
    const matches = sessions.filter((s) => {
      const id = s.runId.toLowerCase();
      const short = id.startsWith("run-") ? id.slice(4) : id;
      return id.startsWith(lower) || short.startsWith(lower);
    });

    if (matches.length === 1) return matches[0]!.runId;
    if (matches.length > 1) {
      throw new Error(
        `Prefixo de sessão ambíguo "${trimmed}": corresponde a ${matches
          .slice(0, 5)
          .map((m) => m.runId)
          .join(", ")}.`,
      );
    }
    return undefined;
  }

  /** Leitura estritamente somente leitura por ID exato (sem resolução de prefixo nem escrita em disco). */
  async getExact(runId: string): Promise<SessionRecord | undefined> {
    const trimmed = runId.trim();
    if (!trimmed || !SessionIdSchema.safeParse(trimmed).success) return undefined;
    await this.writeQueue.catch(() => {});
    try {
      const parsed = (await this.readRecord(trimmed))?.record;
      if (!parsed || parsed.runId !== trimmed) return undefined;
      const last = parsed.stageRuns.at(-1);
      if (!parsed.pendingJump && parsed.status === "failed" && last?.status === "failed" &&
          !last.parentStageKey && last.verdictTarget && last.verdict && last.output &&
          last.error?.includes("atingiu o limite de tentativas/passos ao redirecionar o veredito")) {
        parsed.pendingJump = { target: last.verdictTarget, source: last.stageId, feedback: last.output };
      }
      parsed.resumePoint = computeResumePoint(parsed);
      return parsed;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  async get(runIdOrPrefix: string): Promise<SessionRecord | undefined> {
    await this.writeQueue.catch(() => {});
    const resolvedId = await this.resolveRunId(runIdOrPrefix);
    if (!resolvedId) return undefined;
    try {
      const parsed = (await this.readRecord(resolvedId))?.record;
      if (!parsed) return undefined;
      // v1.0.0–1.0.1 kept the blocked verdict on the stage, without a pending jump.
      const last = parsed.stageRuns.at(-1);
      if (!parsed.pendingJump && parsed.status === "failed" && last?.status === "failed" &&
          !last.parentStageKey && last.verdictTarget && last.verdict && last.output &&
          last.error?.includes("atingiu o limite de tentativas/passos ao redirecionar o veredito")) {
        parsed.pendingJump = { target: last.verdictTarget, source: last.stageId, feedback: last.output };
      }
      parsed.resumePoint = computeResumePoint(parsed);
      return parsed;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  async stats(options: SessionStatsOptions = {}): Promise<SessionStats> {
    const matched = await this.list({
      workingDirectory: options.workingDirectory,
      all: options.all,
      workflowId: options.workflowId,
      days: options.days,
    });

    const excludedSimulatedCount = options.includeSimulated
      ? 0
      : matched.filter((s) => s.simulated).length;
    const sessions = options.includeSimulated ? matched : matched.filter((s) => !s.simulated);

    const byStatus: Record<string, number> = {};
    let totalDurationMs = 0;
    let totalSteps = 0;
    let totalToolCalls = 0;
    let failedToolCalls = 0;
    let totalUsage = createEmptyUsageMetrics();

    const workflowMap = new Map<string, WorkflowStatsEntry>();
    const modelMap = new Map<string, ModelStatsEntry>();

    for (const s of sessions) {
      byStatus[s.status] = (byStatus[s.status] ?? 0) + 1;
      totalDurationMs += Math.max(0, s.durationMs ?? 0);
      totalSteps += s.executedSteps ?? 0;
      totalToolCalls += s.toolCalls ?? 0;
      failedToolCalls += s.failedToolCalls ?? 0;
      totalUsage = mergeUsageMetrics(totalUsage, s.usage ?? createEmptyUsageMetrics());

      const wfEntry = workflowMap.get(s.workflowId) ?? {
        workflowId: s.workflowId,
        workflowName: s.workflowName,
        sessions: 0,
        completed: 0,
        blocked: 0,
        failed: 0,
        aborted: 0,
        durationMs: 0,
        usage: createEmptyUsageMetrics(),
      };
      wfEntry.sessions += 1;
      if (s.status === "completed") wfEntry.completed += 1;
      else if (s.status === "blocked") wfEntry.blocked += 1;
      else if (s.status === "failed") wfEntry.failed += 1;
      else if (s.status === "aborted") wfEntry.aborted += 1;
      wfEntry.durationMs += Math.max(0, s.durationMs ?? 0);
      wfEntry.usage = mergeUsageMetrics(wfEntry.usage, s.usage ?? createEmptyUsageMetrics());
      workflowMap.set(s.workflowId, wfEntry);

      for (const [model, modelUsage] of Object.entries(s.usageByModel ?? {})) {
        const entry = modelMap.get(model) ?? {
          model,
          sessions: 0,
          usage: createEmptyUsageMetrics(),
        };
        entry.sessions += 1;
        entry.usage = mergeUsageMetrics(entry.usage, modelUsage);
        modelMap.set(model, entry);
      }
    }

    const finishedCount =
      (byStatus.completed ?? 0) + (byStatus.failed ?? 0) + (byStatus.aborted ?? 0);
    const successRate =
      finishedCount > 0 ? Math.round(((byStatus.completed ?? 0) / finishedCount) * 1000) / 10 : 0;

    const byWorkflow = Array.from(workflowMap.values()).sort(
      (a, b) => b.usage.aiCredits - a.usage.aiCredits || b.sessions - a.sessions,
    );
    const byModel = Array.from(modelMap.values()).sort(
      (a, b) =>
        b.usage.aiCredits - a.usage.aiCredits ||
        b.usage.inputTokens + b.usage.outputTokens - (a.usage.inputTokens + a.usage.outputTokens),
    );

    return {
      totalSessions: sessions.length,
      excludedSimulatedCount,
      byStatus,
      successRate,
      totalDurationMs,
      averageDurationMs: sessions.length > 0 ? Math.round(totalDurationMs / sessions.length) : 0,
      totalSteps,
      totalToolCalls,
      failedToolCalls,
      usage: totalUsage,
      byWorkflow,
      byModel,
    };
  }

  /** De um registro ilegível só se conhece o ID. */
  async delete(runIdOrPrefix: string): Promise<Pick<SessionSummary, "runId"> & Partial<SessionSummary>> {
    if (!runIdOrPrefix.trim()) throw new Error("Informe um ID de sessão.");
    return this.enqueue(async () => {
      const { sessions, unreadable } = await this.readIndexUnsafe();
      const current: Array<Pick<SessionSummary, "runId"> & Partial<SessionSummary>> =
        [...sessions, ...unreadable.map(({ runId }) => ({ runId }))];
      const lower = runIdOrPrefix.trim().toLowerCase();
      const exact = current.find((s) => s.runId === runIdOrPrefix.trim());
      let target = exact;
      if (!target) {
        const matches = current.filter((s) => {
          const id = s.runId.toLowerCase();
          const short = id.startsWith("run-") ? id.slice(4) : id;
          return id.startsWith(lower) || short.startsWith(lower);
        });
        if (matches.length > 1) {
          throw new Error(
            `Prefixo de sessão ambíguo "${runIdOrPrefix}": corresponde a ${matches
              .slice(0, 5)
              .map((m) => m.runId)
              .join(", ")}.`,
          );
        }
        target = matches[0];
      }
      if (!target) {
        throw new Error(`Sessão "${runIdOrPrefix}" não encontrada no histórico.`);
      }
      if (await this.hasPendingWorktree(target)) {
        throw new Error(
          `A sessão "${target.runId}" ainda tem alterações na worktree ${target.worktree!.worktreePath} ou na branch ${target.worktree!.branch}. ` +
          `Antes de excluir, execute \`devx worktree apply ${target.runId}\` ou \`devx worktree discard ${target.runId}\`.`,
        );
      }

      await this.removeSessionFiles(target.runId, await this.listConflicts());
      const others = (item: { runId: string }) => item.runId !== target.runId;
      await this.writeIndex({ sessions: sessions.filter(others), unreadable: unreadable.filter(others) });
      return target;
    });
  }

  async prune(options: PruneSessionsOptions = {}): Promise<{
    removed: SessionSummary[];
    /** Sessões que seriam removidas, mas ainda têm worktree ou alterações na branch dela. */
    keptWorktrees: SessionSummary[];
    /** Sessões que seriam removidas, mas estão bloqueadas aguardando desbloqueio. */
    keptBlocked: SessionSummary[];
    remaining: number;
  }> {
    return this.enqueue(async () => {
      const { sessions: current, unreadable } = await this.readIndexUnsafe();
      const targetDir =
        !options.all && options.workingDirectory
          ? normalizeWorkingDirectory(options.workingDirectory)
          : undefined;
      const cutoffMs =
        typeof options.olderThanDays === "number" && options.olderThanDays >= 0
          ? Date.now() - options.olderThanDays * 24 * 60 * 60 * 1000
          : undefined;

      const scoped = current.filter(
        (s) => (!targetDir || normalizeWorkingDirectory(s.workingDirectory) === targetDir) &&
          (!options.simulatedOnly || s.simulated),
      );
      scoped.sort((a, b) => parseTimestampMs(b.startedAt) - parseTimestampMs(a.startedAt));

      const toRemoveIds = new Set<string>();
      scoped.forEach((s, idx) => {
        const exceedsKeep = typeof options.keep === "number" && idx >= options.keep;
        const exceedsAge = cutoffMs !== undefined && parseTimestampMs(s.startedAt) < cutoffMs;
        const removeAll =
          options.keep === undefined && options.olderThanDays === undefined;
        if (removeAll || exceedsKeep || exceedsAge) {
          toRemoveIds.add(s.runId);
        }
      });

      const removed: SessionSummary[] = [];
      const kept: SessionSummary[] = [];
      const keptWorktrees: SessionSummary[] = [];
      const keptBlocked: SessionSummary[] = [];
      const conflicts = await this.listConflicts();
      for (const item of current) {
        const selected = toRemoveIds.has(item.runId);
        if (selected && await this.hasPendingWorktree(item)) {
          keptWorktrees.push(item);
          kept.push(item);
        } else if (selected && !options.includeBlocked && item.status === "blocked") {
          keptBlocked.push(item);
          kept.push(item);
        } else if (selected) {
          await this.removeSessionFiles(item.runId, conflicts);
          removed.push(item);
        } else {
          kept.push(item);
        }
      }

      await this.writeIndex({ sessions: kept, unreadable });

      return { removed, keptWorktrees, keptBlocked, remaining: kept.length };
    });
  }
}
