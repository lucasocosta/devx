import { realpath } from "node:fs/promises";
import path from "node:path";
import { loadDevxConfig, resolveInfiniteSessionsConfig } from "../core/config.js";
import { isPermissionModeBlockedByGovernance, type GovernancePolicy } from "../core/governance.js";
import { resolveSandboxConfig } from "../core/permissions.js";
import { redactSecrets } from "../core/redact.js";
import { buildResumePlan, SessionStore } from "../core/session-store.js";
import type { WorkflowEngine } from "../core/workflow-engine.js";
import { createHarness } from "../index.js";
import { GitWorktreeSandbox } from "../sandbox/git-worktree-sandbox.js";
import { LocalSandbox } from "../sandbox/local-sandbox.js";
import {
  resolveSafeLocalWorkflowsDir,
  validateLocalProjectDir,
} from "./catalog.js";

export interface UiWorkerStartPayload {
  jobId: string;
  mode: "run" | "resume";
  homeDir: string;
  liveDir: string;
  authToken: string;
  canonicalRoot: string;
  workflowId: string;
  expectedRevision?: string;
  task?: string;
  worktree?: boolean;
  autopilot?: boolean;
  /** Propagado pelo servidor UI conforme governança ativa (se `false`, injeta bloqueio de `approve-all` no engine). */
  autopilotAllowed?: boolean;
  resumeRunId?: string;
  feedback?: string;
  promptTimeoutMs?: number;
  mock?: boolean;
}

export type UiWorkerParentMessage =
  | { type: "start"; payload: UiWorkerStartPayload }
  | { type: "abort" }
  | { type: "autopilot"; enabled: boolean };

export type UiWorkerChildMessage =
  | { type: "started"; jobId: string; runId: string; instanceId?: string }
  | { type: "autopilot"; jobId: string; runId?: string; enabled: boolean }
  | { type: "finished"; jobId: string; runId?: string; status: string; error?: string };

const START_HANDSHAKE_TIMEOUT_MS = 10_000;

function sendIpc(msg: UiWorkerChildMessage): void {
  if (typeof process.send === "function" && process.connected) {
    try {
      process.send(msg);
    } catch {
      // Canal IPC já fechado
    }
  }
}

/**
 * Ponto de entrada interno do subprocesso supervisionado pela Torre de Controle (`devx __ui-worker`).
 * - Recebe todos os parâmetros exclusivamente via IPC (nunca via argv ou variáveis de ambiente).
 * - Revalida caminho canônico, dono do diretório e revisão SHA-256 do workflow TOML antes de executar.
 * - Executa sempre em modo `webOnlyInteractive: true` e `worktreeFinalize: "keep"` (sem ler stdin nem auto-aprovar).
 * - Escuta `{ type: "abort" }` e desconexão do canal IPC (`disconnect`) para encerrar limpo via `AbortController`.
 */
export async function runUiSupervisedWorker(workerOptions?: {
  governance?: GovernancePolicy;
}): Promise<number> {
  if (typeof process.send !== "function" || !process.connected) {
    process.stderr.write("devx __ui-worker requer canal IPC ativo do servidor UI.\n");
    return 2;
  }

  const startPayload = await new Promise<UiWorkerStartPayload | undefined>((resolve) => {
    let settled = false;
    const finish = (p: UiWorkerStartPayload | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.off("message", onMessage);
      process.off("disconnect", onDisconnect);
      resolve(p);
    };
    const timer = setTimeout(() => finish(undefined), START_HANDSHAKE_TIMEOUT_MS);
    timer.unref?.();
    const onDisconnect = () => finish(undefined);
    const onMessage = (msg: unknown) => {
      if (msg && typeof msg === "object" && (msg as UiWorkerParentMessage).type === "start") {
        finish((msg as { type: "start"; payload: UiWorkerStartPayload }).payload);
      }
    };
    process.on("message", onMessage);
    process.on("disconnect", onDisconnect);
  });

  if (!startPayload) {
    return 2;
  }

  const runAbort = new AbortController();
  let startedRunId: string | undefined;
  let activeEngine: WorkflowEngine | undefined;
  let autopilotBlockedByGovernance =
    startPayload.autopilotAllowed === false ||
    isPermissionModeBlockedByGovernance(workerOptions?.governance, "approve-all");
  let autopilotEnabled = Boolean(startPayload.autopilot && !autopilotBlockedByGovernance);

  const applyAutopilotState = (next: boolean) => {
    const effective = Boolean(next && !autopilotBlockedByGovernance);
    autopilotEnabled = effective;
    activeEngine?.notifyAutopilotState(effective);
    sendIpc({
      type: "autopilot",
      jobId: startPayload.jobId,
      runId: startedRunId,
      enabled: effective,
    });
  };

  const onControlMsg = (msg: unknown) => {
    if (!msg || typeof msg !== "object") return;
    const typed = msg as UiWorkerParentMessage;
    if (typed.type === "abort") {
      runAbort.abort(new Error("aborted_by_ui"));
    } else if (typed.type === "autopilot") {
      applyAutopilotState(Boolean(typed.enabled));
    }
  };
  const onDisconnect = () => {
    // Watchdog de desconexão: se o servidor pai encerrar, aborta limpo para nunca ficar órfão aguardando Web Inbox.
    runAbort.abort(new Error("ui_parent_disconnected"));
  };
  process.on("message", onControlMsg);
  process.on("disconnect", onDisconnect);

  try {
    // 1. Revalida raiz canônica no próprio filho (previne TOCTOU)
    const dirCheck = await validateLocalProjectDir(startPayload.canonicalRoot);
    if (!dirCheck.ok || dirCheck.canonicalRoot !== startPayload.canonicalRoot) {
      throw new Error(dirCheck.ok ? "Raiz canônica divergiu na revalidação." : dirCheck.error);
    }

    const homeDir = path.resolve(startPayload.homeDir);
    const liveDir = path.resolve(startPayload.liveDir);
    const sessionStore = new SessionStore({ homeDir });
    const loadedConfig = await loadDevxConfig(dirCheck.canonicalRoot, homeDir);
    const devxConfig = loadedConfig.config;

    let effectiveWorkflowId = startPayload.workflowId;
    let effectiveTask = startPayload.task ?? "";
    let resumeRunOptions: Record<string, unknown> = {};
    let sandbox: GitWorktreeSandbox | LocalSandbox;

    if (startPayload.mode === "resume") {
      const targetRunId = startPayload.resumeRunId?.trim();
      if (!targetRunId) throw new Error("resumeRunId ausente.");
      const session = await sessionStore.getExact(targetRunId);
      if (!session) throw new Error(`Sessão "${targetRunId}" não encontrada.`);
      if (!["blocked", "failed", "aborted"].includes(session.status)) {
        throw new Error(`Sessão "${targetRunId}" não está em estado retomável (${session.status}).`);
      }
      if (session.simulated && !startPayload.mock) {
        throw new Error("Sessões simuladas (mock) não podem ser retomadas em runtime real pela Web UI.");
      }
      const sessionDirCheck = await validateLocalProjectDir(session.workingDirectory);
      if (!sessionDirCheck.ok || sessionDirCheck.canonicalRoot !== dirCheck.canonicalRoot) {
        throw new Error("Diretório da sessão divergiu da raiz canônica.");
      }
      const plan = await buildResumePlan(session, {
        feedback: startPayload.feedback,
        homeDir,
      });
      effectiveWorkflowId = plan.workflowId;
      effectiveTask = plan.task;
      resumeRunOptions = {
        fromStage: plan.fromStage,
        automaticResume: plan.automaticResume,
        continueRunId: plan.continueRunId,
        continueArtifactsDir: plan.continueArtifactsDir,
        initialStageStatuses: plan.initialStageStatuses,
        initialStageDecisions: plan.initialStageDecisions,
        initialUserInputs: plan.initialUserInputs,
        initialFeedback: plan.initialFeedback,
        initialPendingReviews: plan.initialPendingReviews,
        initialForEachCheckpoints: plan.initialForEachCheckpoints,
        initialUsageKeys: plan.initialUsageKeys,
        initialReusableSessions: plan.initialReusableSessions,
        resumeBlockedStageId: plan.resumeBlockedStageId,
        resumeBlockedCallPath: plan.resumeBlockedCallPath,
        resumeBlockedItemId: plan.resumeBlockedItemId,
        resumedFromRunId: plan.resumedFromRunId,
        initialArtifacts: plan.initialArtifacts,
        complexityOverride: plan.complexityOverride,
      };
      sandbox = plan.worktree
        ? new GitWorktreeSandbox({ homeDir, existingWorktree: plan.worktree })
        : new LocalSandbox();
    } else {
      sandbox = startPayload.worktree ? new GitWorktreeSandbox({ homeDir }) : new LocalSandbox();
    }

    // Propaga governança do processo/servidor ao engine filho (fechando bypass de `approve_autopilot` na Inbox!)
    const baseGovernance = workerOptions?.governance;
    const effectiveGovernance: GovernancePolicy | undefined =
      startPayload.autopilotAllowed === false
        ? {
            ...(baseGovernance ?? {}),
            blockedPermissionModes: Array.from(
              new Set([...(baseGovernance?.blockedPermissionModes ?? []), "approve-all" as const]),
            ),
          }
        : baseGovernance;

    // Nunca passa symlink externo como diretório de workflows!
    const safeLocalWorkflowsDir = await resolveSafeLocalWorkflowsDir(dirCheck.canonicalRoot);
    const harness = createHarness({
      workingDirectory: dirCheck.canonicalRoot,
      homeDir,
      liveStateDir: liveDir,
      sessionStore,
      extraWorkflowDirs: safeLocalWorkflowsDir ? [safeLocalWorkflowsDir] : [],
      sandbox,
      mock: Boolean(startPayload.mock),
      runtimeId: startPayload.mock ? "mock" : devxConfig.runtime,
      ...(effectiveGovernance ? { governance: effectiveGovernance } : {}),
    });

    // Revalida o hash calculado sobre os MESMOS bytes lidos no parse (zero TOCTOU entre parse e hash!)
    await harness.workflowRegistry.discover();
    const resolvedEntry = harness.workflowRegistry.getEntry(effectiveWorkflowId);
    if (!resolvedEntry) {
      throw new Error(`Workflow "${effectiveWorkflowId}" não encontrado na revalidação.`);
    }
    const realEntryPath = await realpath(resolvedEntry.filePath).catch(() => undefined);
    if (!realEntryPath) {
      throw new Error(`Arquivo do workflow "${effectiveWorkflowId}" indisponível.`);
    }
    if (startPayload.mode === "run" && startPayload.expectedRevision) {
      const parsedRev = resolvedEntry.contentRevision;
      if (!parsedRev || parsedRev !== startPayload.expectedRevision) {
        throw new Error("Revisão do workflow divergiu antes da execução. Revalide o catálogo.");
      }
    }

    // Nunca herda `approve-all` de config local/global em execuções iniciadas pela Web UI;
    // o Piloto automático só é ativado por opt-in explícito da UI e sujeito à governança.
    autopilotBlockedByGovernance = isPermissionModeBlockedByGovernance(harness.engine.governance, "approve-all");
    if (autopilotBlockedByGovernance) {
      autopilotEnabled = false;
    }
    activeEngine = harness.engine;

    const safePermissions = {
      ...(devxConfig.permissions ?? {}),
      mode: devxConfig.permissions?.mode === "rules" ? ("rules" as const) : ("ask" as const),
    };

    const unsub = harness.engine.subscribe((ev) => {
      if (ev.type === "workflow.started") {
        startedRunId = ev.runId;
        sendIpc({
          type: "started",
          jobId: startPayload.jobId,
          runId: ev.runId,
        });
        if (autopilotEnabled) {
          sendIpc({
            type: "autopilot",
            jobId: startPayload.jobId,
            runId: ev.runId,
            enabled: true,
          });
        }
      }
    });

    try {
      const state = await harness.engine.run({
        signal: runAbort.signal,
        task: effectiveTask,
        workingDirectory: dirCheck.canonicalRoot,
        workflowId: effectiveWorkflowId,
        defaultModel: devxConfig.default_model,
        agentModelOverrides: devxConfig.agent_models,
        defaultReasoningEffort: devxConfig.default_reasoning_effort,
        agentEffortOverrides: devxConfig.agent_efforts,
        maxAiCredits: devxConfig.budget?.max_ai_credits,
        maxCalls: devxConfig.budget?.max_calls,
        infiniteSessions: resolveInfiniteSessionsConfig(devxConfig.context),
        sandboxConfig: resolveSandboxConfig(devxConfig.permissions),
        projectContext: devxConfig.project_context ?? {},
        permissions: safePermissions,
        isAutopilotEnabled: () => autopilotEnabled && !autopilotBlockedByGovernance,
        onAutopilotActivated: () => applyAutopilotState(true),
        autoApprove: false,
        webOnlyInteractive: true,
        webOnlyPromptTimeoutMs: startPayload.promptTimeoutMs,
        supervisedByUi: true,
        webInboxAuthToken: startPayload.authToken,
        worktreeFinalize: "keep",
        ...resumeRunOptions,
      });
      sendIpc({
        type: "finished",
        jobId: startPayload.jobId,
        runId: state.runId,
        status: state.status,
      });
      return state.status === "completed" ? 0 : 1;
    } finally {
      unsub();
    }
  } catch (err) {
    const aborted = runAbort.signal.aborted;
    const message = redactSecrets(err instanceof Error ? err.message : String(err));
    sendIpc({
      type: "finished",
      jobId: startPayload.jobId,
      runId: startedRunId,
      status: aborted ? "aborted" : "failed",
      error: aborted ? undefined : message,
    });
    return aborted ? 130 : 1;
  } finally {
    activeEngine = undefined;
    process.off("message", onControlMsg);
    process.off("disconnect", onDisconnect);
  }
}
