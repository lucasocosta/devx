export type TaskComplexity = "simple" | "standard" | "complex";

export type GateMode = "none" | "approval";

export type GateKind = "approval" | "optional_stage";

export type OptionalStageDefault = "run" | "skip";

export type GateAction = "approve" | "revise" | "skip" | "abort";

export interface GateDecision {
  action: GateAction;
  feedback?: string;
  /** Quando true em modo worktree, reverte mudanças da etapa atual para o checkpoint anterior. */
  revertChanges?: boolean;
}

export type WorktreeStatus = "active" | "applied" | "kept" | "discarded";

export type WorktreeFinalizeAction = "apply" | "keep" | "discard";

export interface WorktreeDiffFile {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed" | "untracked" | "binary";
  oldPath?: string;
  insertions: number;
  deletions: number;
}

export interface WorktreeDiffStats {
  filesChanged: number;
  insertions: number;
  deletions: number;
  statText: string;
  files: WorktreeDiffFile[];
}

export interface WorktreeDiffSummary extends WorktreeDiffStats {
  patch?: string;
  patchTruncated?: boolean;
}

export interface WorktreeCheckpoint {
  stageId: string;
  stageName: string;
  callPath?: string;
  attempt: number;
  beforeCommit: string;
  afterCommit: string;
  filesChanged: number;
  insertions: number;
  deletions: number;
  createdAt: string;
  reverted?: boolean;
  /** Pastas versionadas que já tinham um .git próprio neste ponto. Ausente em sessões antigas. */
  nestedGitDirs?: string[];
}

export interface SessionWorktreeState {
  enabled: boolean;
  originalRoot: string;
  worktreePath: string;
  branch: string;
  baseCommit: string;
  headCommit: string;
  pendingTree?: string;
  status: WorktreeStatus;
  checkpoints: WorktreeCheckpoint[];
  finalDiffSummary?: WorktreeDiffStats;
}

export interface WorktreeApplyResult {
  applied: boolean;
  reason?: string;
  conflicts?: string[];
  /** Pasta com os `.git` dos repositórios internos cujos arquivos foram aplicados. */
  nestedBackup?: string;
}

export interface WorktreeFinalizeRequest {
  runId: string;
  workflowId: string;
  workflowName: string;
  originalRoot: string;
  worktreePath: string;
  branch: string;
  baseCommit: string;
  headCommit: string;
  diffSummary: WorktreeDiffSummary;
  lastApplyError?: WorktreeApplyResult;
}

export interface WorktreeFinalizeDecision {
  action: WorktreeFinalizeAction;
  removeWorktreeDir?: boolean;
}

export type WorktreeFinalizeHandler = (
  request: WorktreeFinalizeRequest,
  signal?: AbortSignal,
) => Promise<WorktreeFinalizeDecision> | WorktreeFinalizeDecision;

export interface ChangePreviewSummary {
  source: "sdk-experimental" | "git-unstaged-fallback";
  filesChanged: number;
  insertions: number;
  deletions: number;
  statText: string;
  files: Array<{ path: string; changeType: string }>;
  unavailableReason?: string;
}

export interface ArtifactRecord {
  key: string;
  content: string;
  path?: string;
  relativePath?: string;
  stageId?: string;
  source: "stage-capture" | "stage-file" | "preloaded";
}

export interface ProducedArtifactRef {
  key: string;
  path?: string;
  relativePath?: string;
}

export interface EventScopeMeta {
  callPath?: string;
  rootStageId?: string;
  parentStageKey?: string;
}

export interface HumanApprovalRequest extends EventScopeMeta {
  kind?: GateKind;
  stageKind?: StageExecutionKind;
  optionalDefault?: OptionalStageDefault;
  allowSkip?: boolean;
  verdict?: {
    field: string;
    value: string;
    target: string;
  };
  workflowId: string;
  stageId: string;
  stageTitle: string;
  agentId: string;
  attempt: number;
  summary: string;
  output: string;
  loadedSkills: string[];
  producedArtifacts?: ProducedArtifactRef[];
  diffSummary?: WorktreeDiffSummary;
  cumulativeDiffSummary?: WorktreeDiffSummary;
  changePreview?: ChangePreviewSummary;
  worktreeBranch?: string;
  canRevertStage?: boolean;
}

export type HumanApprovalHandler = (
  request: HumanApprovalRequest,
  signal?: AbortSignal,
) => Promise<GateDecision> | GateDecision;

export type AskUserMode = "legacy" | "elicitation";

export type ElicitationAction = "accept" | "decline" | "cancel" | "defer";

export type BlockerSource = "verdict" | "user_input";

export interface WorkflowBlocker {
  /** Etapa raiz (ou folha) que originou o bloqueio. */
  stageId: string;
  /** Caminho estável para sub-workflows e itens de for_each. */
  callPath?: string;
  /** Identificador do item de for_each que bloqueou, quando aplicável. */
  itemId?: string;
  /** Origem do bloqueio: veredito de rota ou adiamento de ask_user/elicitation. */
  source: BlockerSource;
  /** Veredito emitido (quando source === "verdict"). */
  verdict?: string;
  /** Motivo objetivo do bloqueio. */
  reason: string;
  /** Ação ou decisão externa necessária para desbloquear. */
  actionRequired?: string;
  /** Caminhos relativos de diagnósticos preservados no disco (sem aprovação). */
  diagnosticPaths?: string[];
  createdAt: string;
}

export type ElicitationFieldValue = string | number | boolean | string[];

export type ElicitationSchemaField =
  | {
      type: "string";
      title?: string;
      description?: string;
      enum: string[];
      enumNames?: string[];
      default?: string;
    }
  | {
      type: "string";
      title?: string;
      description?: string;
      oneOf: Array<{ const: string; title: string }>;
      default?: string;
    }
  | {
      type: "array";
      title?: string;
      description?: string;
      minItems?: number;
      maxItems?: number;
      items: { type: "string"; enum: string[] };
      default?: string[];
    }
  | {
      type: "array";
      title?: string;
      description?: string;
      minItems?: number;
      maxItems?: number;
      items: { anyOf: Array<{ const: string; title: string }> };
      default?: string[];
    }
  | {
      type: "boolean";
      title?: string;
      description?: string;
      default?: boolean;
    }
  | {
      type: "string";
      title?: string;
      description?: string;
      minLength?: number;
      maxLength?: number;
      format?: "email" | "uri" | "date" | "date-time";
      default?: string;
    }
  | {
      type: "number" | "integer";
      title?: string;
      description?: string;
      minimum?: number;
      maximum?: number;
      default?: number;
    };

export interface ElicitationSchema {
  type: "object";
  properties: Record<string, ElicitationSchemaField>;
  required?: string[];
}

export interface ElicitationRequest extends EventScopeMeta {
  id: string;
  workflowId: string;
  stageId: string;
  stageTitle: string;
  agentId: string;
  attempt: number;
  message: string;
  requestedSchema: ElicitationSchema;
  elicitationSource?: string;
}

export interface ElicitationResponse {
  action: ElicitationAction;
  content?: Record<string, ElicitationFieldValue | undefined>;
}

export type ElicitationHandler = (
  request: ElicitationRequest,
  signal?: AbortSignal,
) => Promise<ElicitationResponse> | ElicitationResponse;

export type ImageMimeType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

export type RunAttachmentKind = "file" | "directory" | "selection" | "blob";

export interface RunAttachmentLineRange {
  start: number;
  end: number;
}

export interface RunAttachmentMetadata {
  kind: RunAttachmentKind;
  sha256?: string;
  displayName: string;
  relativePath?: string;
  mimeType?: ImageMimeType;
  bytes?: number;
  lineRange?: RunAttachmentLineRange;
}

export type RunAttachment = { sha256?: string } & (
  | {
      kind: "file";
      path: string;
      displayName: string;
      relativePath?: string;
      bytes: number;
    }
  | {
      kind: "directory";
      bytes?: number;
      path: string;
      displayName: string;
      relativePath?: string;
    }
  | {
      kind: "selection";
      filePath: string;
      displayName: string;
      relativePath?: string;
      lineRange: RunAttachmentLineRange;
      text: string;
      bytes: number;
    }
  | {
      kind: "blob";
      data: string;
      mimeType: ImageMimeType;
      displayName: string;
      relativePath?: string;
      bytes: number;
    });

export interface UserInputRequest extends EventScopeMeta {
  id: string;
  workflowId: string;
  stageId: string;
  stageTitle: string;
  agentId: string;
  attempt: number;
  question: string;
  choices?: string[];
  allowFreeform: boolean;
}

export interface UserInputResponse {
  answer: string;
  wasFreeform: boolean;
  cancelled?: boolean;
  deferred?: boolean;
}

export interface UserInputRecord extends EventScopeMeta {
  id: string;
  timestamp: string;
  workflowId: string;
  stageId: string;
  attempt: number;
  question: string;
  choices?: string[];
  answer: string;
  wasFreeform: boolean;
  mode?: AskUserMode;
  action?: ElicitationAction;
  fields?: Record<string, ElicitationFieldValue>;
}

export type UserInputHandler = (
  request: UserInputRequest,
  signal?: AbortSignal,
) => Promise<UserInputResponse> | UserInputResponse;

export type PermissionPolicyMode = "ask" | "rules" | "approve-all";

export type SandboxMode = "off" | "auto" | "required";

export type PermissionCategory =
  | "read"
  | "write"
  | "shell"
  | "url"
  | "mcp"
  | "script"
  | "hook"
  | "custom-tool"
  | "memory"
  | "other";

export interface PermissionPolicyConfig {
  mode?: PermissionPolicyMode;
  allow_read?: string[];
  allow_write?: string[];
  allow_shell?: string[];
  allow_url?: string[];
  allow_mcp?: string[];
  allow_scripts?: string[];
  trusted_workflows?: string[];
  /** Variáveis cujo valor é sempre um segredo, mesmo que o nome não indique. */
  secret_env?: string[];
  sandbox?: SandboxMode;
  sandbox_mcp_servers?: boolean;
}

export interface RuntimeSandboxConfig {
  mode: SandboxMode;
  sandboxMcpServers: boolean;
}

export interface PermissionPromptRequest extends EventScopeMeta {
  id: string;
  workflowId: string;
  stageId: string;
  stageTitle: string;
  agentId: string;
  attempt: number;
  category: PermissionCategory;
  source: "sdk" | "devx";
  summary: string;
  target: string;
  sessionRuleKey: string;
  sessionRuleLabel: string;
  details?: string[];
  managedApprovalRequired?: boolean;
  noSession?: boolean;
}

export type PermissionPromptAction =
  | "approve_once"
  | "approve_session"
  | "approve_autopilot"
  | "deny"
  | "abort";

export interface PermissionPromptResponse {
  action: PermissionPromptAction;
}

export type PermissionPromptHandler = (
  request: PermissionPromptRequest,
  signal?: AbortSignal,
) => Promise<PermissionPromptResponse> | PermissionPromptResponse;

export type PermissionDecisionOutcome =
  | "approved"
  | "approved_session"
  | "approved_by_rule"
  | "denied"
  | "denied_by_rules"
  | "denied_non_interactive"
  | "aborted";

export interface PermissionDecisionRecord extends EventScopeMeta {
  id: string;
  timestamp: string;
  workflowId: string;
  stageId: string;
  attempt: number;
  category: PermissionCategory;
  source: "sdk" | "devx";
  target: string;
  decision: PermissionDecisionOutcome;
  reason?: string;
}

export interface ShellAuthRequest extends EventScopeMeta {
  id: string;
  requestId: string;
  workflowId: string;
  stageId: string;
  stageTitle: string;
  agentId: string;
  attempt: number;
  program: string;
  prompt: string;
  inputKind: "secret" | "text" | "confirm";
  command: string;
  cwd: string;
}

export type ShellAuthResponse =
  | { action: "accept"; value: string }
  | { action: "cancel" };

export type ShellAuthHandler = (
  request: ShellAuthRequest,
  signal?: AbortSignal,
) => Promise<ShellAuthResponse> | ShellAuthResponse;

export type StageStatus =
  | "pending"
  | "running"
  | "awaiting_approval"
  | "completed"
  | "blocked"
  | "failed"
  | "skipped";

export interface LoadedResourceEvent extends EventScopeMeta {
  kind: "agent" | "skill" | "tool" | "mcp";
  id: string;
  stageId: string;
  trigger: "stage-required" | "stage-optional" | "agent-default" | "runtime-on-demand";
  fromCache: boolean;
  sourcePath: string;
  timestamp: string;
}

export type StageExecutionKind = "agent" | "script" | "workflow" | "parallel";

export type SessionReuseMode = "fresh" | "resumed" | "resumed_fallback";

export interface ForEachCompletedItemCheckpoint {
  id: string;
  title?: string;
  exports: Record<string, string>;
  exportsHash?: string;
  completedAt: string;
}

/** Aprovação obrigatória declarada por uma etapa quando a sessão começou. */
export interface RecordedApproval {
  id: string;
  /** O que permitia concluir a etapa sem abrir a aprovação. */
  bypasses?: string[];
}

export interface ForEachStageCheckpoint {
  stageId: string;
  fingerprint: string;
  /**
   * Resumo com chave local de cada entrada que continha segredos. O fingerprint usa o texto já mascarado e
   * sozinho não distingue um segredo de outro.
   */
  secretSources?: Record<string, string>;
  completedItems: ForEachCompletedItemCheckpoint[];
}

export interface ReusableSessionEntry {
  stageKey: string;
  sessionId: string;
  fingerprint: string;
  updatedAt: string;
}

export interface StageExecutionResult extends EventScopeMeta {
  stageId: string;
  stageKind?: StageExecutionKind;
  agentId: string;
  childWorkflowId?: string;
  status: "passed" | "blocked" | "failed" | "skipped" | "aborted";
  output: string;
  attempt: number;
  loadedAgents: string[];
  loadedSkills: string[];
  invokedSkills: string[];
  durationMs: number;
  producedArtifacts?: ProducedArtifactRef[];
  artifactContents?: Record<string, string>;
  gateAction?: GateAction;
  verdict?: string;
  verdictTarget?: string;
  userInputs?: UserInputRecord[];
  /** Chaves de artefatos efetivamente entregues ao prompt (inputs + placeholders/paths). */
  deliveredInputs?: string[];
  /** Procedência da sessão do agente (nova, retomada ou fallback após falha no resume). */
  sessionMode?: SessionReuseMode;
  sessionFallbackReason?: string;
  /** Identificador lógico da sessão do SDK quando disponível. */
  sdkSessionId?: string;
  /** Resumo de execução para etapas kind="workflow" com for_each. */
  forEachProgress?: {
    total: number;
    completed: number;
    reused: number;
    failedItemId?: string;
    blockedItemId?: string;
  };
  /** Resumo de execução para etapas kind="parallel". */
  parallelBranches?: Array<{
    id: string;
    agentId: string;
    status: "passed" | "blocked" | "failed" | "aborted";
    deliveredInputs?: string[];
    error?: string;
  }>;
  changePreview?: ChangePreviewSummary;
  worktreeCheckpoint?: WorktreeCheckpoint;
  blocker?: WorkflowBlocker;
  error?: string;
}

export type InterventionDelivery = "immediate" | "queued";

export interface RunBudget {
  /** Consumo anterior da cadeia de retomadas, separado das estatísticas desta sessão. */
  previousUsage?: UsageMetrics;
  maxAiCredits?: number;
  maxCalls?: number;
}

export interface InfiniteSessionsConfig {
  enabled?: boolean;
  backgroundCompactionThreshold?: number;
  bufferExhaustionThreshold?: number;
}

export type AiCreditsStatus = "complete" | "partial" | "unavailable";

export interface ToolFileEdit {
  kind: string;
  path: string;
}

export interface ContextWindowUsage {
  currentTokens: number;
  tokenLimit: number;
  systemTokens?: number;
  toolDefinitionsTokens?: number;
  conversationTokens?: number;
  messagesLength?: number;
  compactions?: number;
  estimated?: boolean;
}

export interface UsageMetrics {
  aiCredits: number;
  aiCreditsReportedCalls: number;
  aiCreditsStatus: AiCreditsStatus;
  premiumCost: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  reasoningTokens: number;
  calls: number;
}

export interface ProjectContextSourceRef {
  relativePath: string;
  chars: number;
  originalChars: number;
  truncated: boolean;
  origin: "auto" | "configured";
}

export interface StageDecisionSnapshot {
  status: StageExecutionResult["status"];
  attempt: number;
  gateAction?: GateDecision["action"];
  autoApproved: boolean;
}

export interface WorkflowRunState {
  runId: string;
  resumedFromRunId?: string;
  resumeCount?: number;
  task: string;
  workflowId: string;
  workflowName: string;
  complexity: TaskComplexity;
  status: "idle" | "running" | "awaiting_approval" | "completed" | "blocked" | "failed" | "aborted";
  currentStageId?: string;
  stageStatuses: Record<string, StageStatus>;
  stageDecisions?: Record<string, StageDecisionSnapshot>;
  stageResults: StageExecutionResult[];
  stopReason?: string;
  blocker?: WorkflowBlocker;
  artifacts: Record<string, string>;
  artifactRecords?: Record<string, ArtifactRecord>;
  artifactsDir?: string;
  attachments?: RunAttachmentMetadata[];
  projectContextSources?: ProjectContextSourceRef[];
  userInputs?: UserInputRecord[];
  permissionDecisions?: PermissionDecisionRecord[];
  forEachCheckpoints?: Record<string, ForEachStageCheckpoint>;
  reusableSessions?: Record<string, ReusableSessionEntry>;
  loadHistory: LoadedResourceEvent[];
  usage?: UsageMetrics;
  budget?: RunBudget;
  worktree?: SessionWorktreeState;
  startedAt: string;
  finishedAt?: string;
}

/** Parecer ainda não atendido. O caminho vai da etapa do workflow externo até a que deve atendê-lo. */
export interface PendingReview {
  path: Array<{ stage: string; /** Item de for_each em que o sub-workflow da etapa rodava. */ item?: string }>;
  feedback: string;
}

export type HarnessEvent =
  | {
      type: "workflow.started";
      /** Etapa inicial de uma retomada. As anteriores não rodam. */
      fromStage?: string;
      /** Quando true, continua a mesma execução (runId) in-place preservando etapas anteriores. */
      resumedInPlace?: boolean;
      resumeCount?: number;
      resumeFeedback?: string;
      initialStageStatuses?: Record<string, StageStatus>;
      initialStageDecisions?: Record<string, StageDecisionSnapshot>;
      artifactsDir?: string;
      pendingJump?: { target: string; feedback: string };
      pendingReviews?: PendingReview[];
      userInputs?: UserInputRecord[];
      forEachCheckpoints?: Record<string, ForEachStageCheckpoint>;
      usageKeys?: string[];
      reusableSessions?: Record<string, ReusableSessionEntry>;
      timestamp: string;
      runId: string;
      resumedFromRunId?: string;
      workingDirectory?: string;
      runtimeName?: string;
      sandboxKind?: string;
      worktree?: SessionWorktreeState;
      workflowId: string;
      workflowName: string;
      complexity: TaskComplexity;
      task: string;
      budget?: RunBudget;
      attachments?: RunAttachmentMetadata[];
      projectContextSources?: ProjectContextSourceRef[];
      stages: Array<{
        id: string;
        title: string;
        agent: string;
        gate: GateMode;
        gateAllowSkip?: boolean;
        mandatoryApprovals?: RecordedApproval[];
        kind?: StageExecutionKind;
        optional?: boolean;
        optionalDefault?: OptionalStageDefault;
      }>;
    }
  | ({
      type: "stage.started";
      timestamp: string;
      stageId: string;
      stageTitle: string;
      gate?: GateMode;
      stageKind?: StageExecutionKind;
      agentId: string;
      childWorkflowId?: string;
      model?: string;
      reasoningEffort?: string;
      attempt: number;
      requiredSkills: string[];
      optionalSkills: string[];
      customTools?: string[];
      mcpServers?: string[];
      subagents: string[];
    } & EventScopeMeta)
  | ({
      type: "resource.loaded";
      timestamp: string;
      resource: LoadedResourceEvent;
    } & EventScopeMeta)
  | ({
      type: "agent.delta";
      timestamp: string;
      stageId: string;
      agentId: string;
      content: string;
    } & EventScopeMeta)
  | ({
      type: "agent.message";
      timestamp: string;
      stageId: string;
      agentId: string;
      content: string;
    } & EventScopeMeta)
  | ({
      type: "tool.started";
      timestamp: string;
      stageId: string;
      agentId: string;
      toolCallId: string;
      toolName: string;
      toolTitle?: string;
      args?: unknown;
      argsSummary?: string;
      displayCommand?: string;
      readOnly?: boolean;
      mcpServer?: string;
    } & EventScopeMeta)
  | ({
      type: "tool.completed";
      timestamp: string;
      stageId: string;
      agentId: string;
      toolCallId: string;
      toolName: string;
      success: boolean;
      durationMs?: number;
      resultSummary?: string;
      detailedOutput?: string;
      fileEdits?: ToolFileEdit[];
      error?: string;
    } & EventScopeMeta)
  | ({
      type: "context.updated";
      timestamp: string;
      stageId: string;
      agentId: string;
      currentTokens: number;
      tokenLimit: number;
      systemTokens?: number;
      toolDefinitionsTokens?: number;
      conversationTokens?: number;
      messagesLength?: number;
    } & EventScopeMeta)
  | ({
      type: "context.compacted";
      timestamp: string;
      stageId: string;
      agentId: string;
      currentTokens?: number;
      tokenLimit?: number;
      conversationTokens?: number;
      systemTokens?: number;
      success: boolean;
      error?: string;
    } & EventScopeMeta)
  | ({
      type: "skill.invoked";
      timestamp: string;
      stageId: string;
      skillName: string;
      trigger: string;
    } & EventScopeMeta)
  | ({
      type: "subagent.started";
      timestamp: string;
      stageId: string;
      agentName: string;
      toolCallId?: string;
      displayName: string;
    } & EventScopeMeta)
  | ({
      type: "subagent.completed";
      timestamp: string;
      stageId: string;
      agentName: string;
      toolCallId?: string;
      success: boolean;
    } & EventScopeMeta)
  | ({
      type: "gate.requested";
      timestamp: string;
      request: HumanApprovalRequest;
    } & EventScopeMeta)
  | ({
      type: "gate.resolved";
      timestamp: string;
      stageId: string;
      kind?: GateKind;
      decision: GateDecision;
    } & EventScopeMeta)
  | ({
      type: "user_input.requested";
      timestamp: string;
      request: UserInputRequest;
    } & EventScopeMeta)
  | ({
      type: "elicitation.requested";
      timestamp: string;
      request: ElicitationRequest;
    } & EventScopeMeta)
  | ({
      type: "user_input.resolved";
      timestamp: string;
      stageId: string;
      record: UserInputRecord;
    } & EventScopeMeta)
  | ({
      type: "permission.requested";
      timestamp: string;
      request: PermissionPromptRequest;
    } & EventScopeMeta)
  | ({
      type: "permission.resolved";
      timestamp: string;
      stageId: string;
      record: PermissionDecisionRecord;
    } & EventScopeMeta)
  | ({
      type: "runtime.warning";
      timestamp: string;
      stageId?: string;
      code?: string;
      message: string;
    } & EventScopeMeta)
  | {
      type: "human.intervention";
      timestamp: string;
      stageId?: string;
      message: string;
      delivery?: InterventionDelivery;
    }
  | ({
      type: "usage.recorded";
      timestamp: string;
      stageId: string;
      agentId: string;
      model?: string;
      usageId?: string;
      sourceSessionId?: string;
      aiCredits?: number;
      aiCreditsStatus: AiCreditsStatus;
      premiumCost?: number;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      reasoningTokens: number;
    } & EventScopeMeta)
  | {
      type: "artifact.saved";
      timestamp: string;
      stageId?: string;
      key: string;
      path?: string;
      relativePath?: string;
      source: ArtifactRecord["source"];
      content?: string;
    }
  | ({
      type: "for_each.checkpoint";
      timestamp: string;
      stageId: string;
      checkpoint: ForEachStageCheckpoint;
      stageKey?: string;
    } & EventScopeMeta)
  | {
      /** Todos os pareceres internos de sub-workflows ainda não atendidos. */
      type: "reviews.updated";
      timestamp: string;
      reviews: PendingReview[];
    }
  | ({
      type: "session.reusable_updated";
      timestamp: string;
      stageKey: string;
      entry?: ReusableSessionEntry;
    } & EventScopeMeta)
  | ({
      type: "stage.completed";
      transition?: { statuses: Record<string, StageStatus>; invalidated: string[]; feedback: string; target: string };
      timestamp: string;
      result: StageExecutionResult;
    } & EventScopeMeta)
  | ({
      type: "worktree.checkpoint";
      timestamp: string;
      checkpoint: WorktreeCheckpoint;
      headCommit: string;
    } & EventScopeMeta)
  | ({
      type: "worktree.reverted";
      timestamp: string;
      stageId: string;
      targetCommit: string;
      reason?: string;
    } & EventScopeMeta)
  | {
      type: "worktree.finalized";
      timestamp: string;
      action: WorktreeFinalizeAction;
      status: WorktreeStatus;
      diffSummary?: WorktreeDiffStats;
      reason?: string;
    }
  | {
      type: "workflow.completed";
      timestamp: string;
      state: WorkflowRunState;
    };

export type HarnessEventListener = (event: HarnessEvent) => void;
