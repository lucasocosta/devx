import type { StageKind } from "./schemas.js";
import type {
  AiCreditsStatus,
  GateAction,
  GateKind,
  HarnessEvent,
  StageExecutionResult,
  TaskComplexity,
  UsageMetrics,
  WorkflowRunState,
} from "./types.js";
import { accumulateUsage, createEmptyUsageMetrics } from "./usage.js";
import { redactSecretsWithPatterns, redactSecretsInPayload, type KeepFields } from "./redact.js";

export type RunObserverEventType =
  | "run.start"
  | "stage.start"
  | "stage.complete"
  | "stage.verdict"
  | "gate.decision"
  | "usage.recorded"
  | "run.blocked"
  | "run.complete"
  | "run.failed";

export interface RunObserverEventBase {
  type: RunObserverEventType;
  timestamp: string;
  runId: string;
  workflowId: string;
  workingDirectory: string;
  callPath?: string;
}

export interface RunStartObserverEvent extends RunObserverEventBase {
  type: "run.start";
  workflowName: string;
  complexity: TaskComplexity;
  task: string;
  fromStage?: string;
  resumedInPlace?: boolean;
  resumeCount?: number;
  resumedFromRunId?: string;
}

export interface StageStartObserverEvent extends RunObserverEventBase {
  type: "stage.start";
  stageId: string;
  stageTitle: string;
  stageKind?: StageKind;
  agentId: string;
  attempt: number;
  model?: string;
  reasoningEffort?: string;
}

export interface StageCompleteObserverEvent extends RunObserverEventBase {
  type: "stage.complete";
  stageId: string;
  stageKind?: StageKind;
  agentId: string;
  attempt: number;
  status: StageExecutionResult["status"];
  durationMs: number;
  verdict?: string;
  verdictTarget?: string;
  error?: string;
}

export interface StageVerdictObserverEvent extends RunObserverEventBase {
  type: "stage.verdict";
  stageId: string;
  attempt: number;
  verdict: string;
  target: string;
}

export interface GateDecisionObserverEvent extends RunObserverEventBase {
  type: "gate.decision";
  stageId: string;
  kind?: GateKind;
  action: GateAction;
  feedback?: string;
}

export interface UsageRecordedObserverEvent extends RunObserverEventBase {
  type: "usage.recorded";
  stageId: string;
  agentId: string;
  model?: string;
  aiCredits?: number;
  aiCreditsStatus: AiCreditsStatus;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  reasoningTokens: number;
}

export interface RunBlockedObserverEvent extends RunObserverEventBase {
  type: "run.blocked";
  status: "blocked";
  durationMs: number;
  usage: UsageMetrics;
  stageId?: string;
  reason: string;
  actionRequired?: string;
}

export interface RunCompleteObserverEvent extends RunObserverEventBase {
  type: "run.complete";
  status: "completed";
  durationMs: number;
  usage: UsageMetrics;
  completedStages: number;
  totalStages: number;
}

export interface RunFailedObserverEvent extends RunObserverEventBase {
  type: "run.failed";
  status: "failed" | "aborted";
  durationMs: number;
  usage: UsageMetrics;
  error?: string;
}

export type RunObserverEvent =
  | RunStartObserverEvent
  | StageStartObserverEvent
  | StageCompleteObserverEvent
  | StageVerdictObserverEvent
  | GateDecisionObserverEvent
  | UsageRecordedObserverEvent
  | RunBlockedObserverEvent
  | RunCompleteObserverEvent
  | RunFailedObserverEvent;

export interface RunObserver {
  readonly name: string;
  onEvent(event: RunObserverEvent): void | Promise<void>;
  flush?(): void | Promise<void>;
}

const OBSERVER_KEEP_FIELDS: KeepFields = {
  type: true,
  timestamp: true,
  runId: true,
  workflowId: true,
  callPath: true,
  complexity: true,
  fromStage: true,
  resumedFromRunId: true,
  stageId: true,
  stageKind: true,
  agentId: true,
  reasoningEffort: true,
  status: true,
  verdict: true,
  verdictTarget: true,
  target: true,
  kind: true,
  action: true,
  aiCreditsStatus: true,
  usage: { aiCreditsStatus: true },
};

export interface ObserverDispatcherOptions {
  observers: readonly RunObserver[];
  workingDirectory: string;
  extraRedactPatterns?: readonly RegExp[];
  redactText?: (text: string) => string;
  onWarning?: (message: string) => void;
  flushTimeoutMs?: number;
}

/**
 * Despachante resiliente de telemetria:
 * - traduz eventos do motor para eventos estruturados e redigidos de `RunObserver`;
 * - preserva ordem cronológica por observer sem bloquear o motor;
 * - isola erros (nunca derruba nem bloqueia o workflow);
 * - garante `flush()` com timeout protetor no encerramento.
 */
export class ObserverDispatcher {
  private readonly observers: readonly RunObserver[];
  private readonly workingDirectory: string;
  private readonly extraRedactPatterns?: readonly RegExp[];
  private readonly redactText?: (text: string) => string;
  private readonly onWarning: (message: string) => void;
  private readonly flushTimeoutMs: number;
  private readonly queues = new Map<RunObserver, Promise<void>>();
  private runId = "";
  private workflowId = "";
  private startedAtMs = 0;
  private totalStages = 0;
  private usage = createEmptyUsageMetrics();
  private terminalEmitted = false;

  constructor(options: ObserverDispatcherOptions) {
    this.observers = [...new Set(options.observers)];
    this.workingDirectory = options.workingDirectory;
    this.extraRedactPatterns = options.extraRedactPatterns;
    this.redactText = options.redactText;
    this.onWarning = options.onWarning ?? ((msg) => console.warn(msg));
    this.flushTimeoutMs = options.flushTimeoutMs ?? 5_000;
  }

  get active(): boolean {
    return this.observers.length > 0;
  }

  prepare(runId: string, workflowId: string): void {
    this.runId = runId;
    this.workflowId = workflowId;
    this.startedAtMs = Date.now();
    this.terminalEmitted = false;
  }

  private warn(observer: RunObserver, message: string, error?: unknown): void {
    try {
      const detail = error === undefined ? "" : ": " + (error instanceof Error ? error.message : String(error));
      const text = `[observer:${observer.name}] ${message}${detail}`;
      this.onWarning(redactSecretsWithPatterns(this.redactText?.(text) ?? text, this.extraRedactPatterns));
    } catch {
      // Um logger externo também pode falhar.
    }
  }

  private dispatch(event: RunObserverEvent): void {
    if (!this.active) return;
    let sanitized: RunObserverEvent;
    try {
      sanitized = redactSecretsInPayload(event, OBSERVER_KEEP_FIELDS, this.extraRedactPatterns, this.redactText);
    } catch (error) {
      for (const observer of this.observers) this.warn(observer, "Erro ao redigir evento", error);
      return;
    }
    for (const observer of this.observers) {
      const prev = this.queues.get(observer) ?? Promise.resolve();
      const next = prev.then(async () => {
        try {
          await observer.onEvent(structuredClone(sanitized));
        } catch (err) {
          this.warn(observer, `Erro ao processar evento "${sanitized.type}"`, err);
        }
      });
      this.queues.set(observer, next);
    }
  }

  onHarnessEvent(event: HarnessEvent): void {
    if (!this.active || this.terminalEmitted) return;
    switch (event.type) {
      case "workflow.started": {
        this.runId = event.runId;
        this.workflowId = event.workflowId;
        this.startedAtMs = Date.parse(event.timestamp) || Date.now();
        this.totalStages = event.stages.length;
        this.usage = createEmptyUsageMetrics();
        this.terminalEmitted = false;
        this.dispatch({
          type: "run.start",
          timestamp: event.timestamp,
          runId: this.runId,
          workflowId: this.workflowId,
          workingDirectory: this.workingDirectory,
          workflowName: event.workflowName,
          complexity: event.complexity,
          task: event.task,
          ...(event.fromStage ? { fromStage: event.fromStage } : {}),
          ...(event.resumedInPlace ? { resumedInPlace: true } : {}),
          ...(event.resumeCount ? { resumeCount: event.resumeCount } : {}),
          ...(event.resumedFromRunId ? { resumedFromRunId: event.resumedFromRunId } : {}),
        });
        break;
      }

      case "stage.started": {
        if (!this.runId) break;
        this.dispatch({
          type: "stage.start",
          timestamp: event.timestamp,
          runId: this.runId,
          workflowId: this.workflowId,
          workingDirectory: this.workingDirectory,
          ...(event.callPath ? { callPath: event.callPath } : {}),
          stageId: event.stageId,
          stageTitle: event.stageTitle,
          ...(event.stageKind ? { stageKind: event.stageKind } : {}),
          agentId: event.agentId,
          attempt: event.attempt,
          ...(event.model ? { model: event.model } : {}),
          ...(event.reasoningEffort ? { reasoningEffort: event.reasoningEffort } : {}),
        });
        break;
      }

      case "stage.completed": {
        if (!this.runId) break;
        const r = event.result;
        const callPath = event.callPath ?? r.callPath;
        this.dispatch({
          type: "stage.complete",
          timestamp: event.timestamp,
          runId: this.runId,
          workflowId: this.workflowId,
          workingDirectory: this.workingDirectory,
          ...(callPath ? { callPath } : {}),
          stageId: r.stageId,
          ...(r.stageKind ? { stageKind: r.stageKind } : {}),
          agentId: r.agentId,
          attempt: r.attempt,
          status: r.status,
          durationMs: r.durationMs,
          ...(r.verdict ? { verdict: r.verdict } : {}),
          ...(r.verdictTarget ? { verdictTarget: r.verdictTarget } : {}),
          ...(r.error ? { error: r.error } : {}),
        });
        if (r.verdict && r.verdictTarget) {
          this.dispatch({
            type: "stage.verdict",
            timestamp: event.timestamp,
            runId: this.runId,
            workflowId: this.workflowId,
            workingDirectory: this.workingDirectory,
            ...(callPath ? { callPath } : {}),
            stageId: r.stageId,
            attempt: r.attempt,
            verdict: r.verdict,
            target: r.verdictTarget,
          });
        }
        break;
      }

      case "gate.resolved": {
        if (!this.runId) break;
        this.dispatch({
          type: "gate.decision",
          timestamp: event.timestamp,
          runId: this.runId,
          workflowId: this.workflowId,
          workingDirectory: this.workingDirectory,
          ...(event.callPath ? { callPath: event.callPath } : {}),
          stageId: event.stageId,
          ...(event.kind ? { kind: event.kind } : {}),
          action: event.decision.action,
          ...(event.decision.feedback ? { feedback: event.decision.feedback } : {}),
        });
        break;
      }

      case "usage.recorded": {
        if (!this.runId) break;
        this.usage = accumulateUsage(this.usage, event);
        this.dispatch({
          type: "usage.recorded",
          timestamp: event.timestamp,
          runId: this.runId,
          workflowId: this.workflowId,
          workingDirectory: this.workingDirectory,
          ...(event.callPath ? { callPath: event.callPath } : {}),
          stageId: event.stageId,
          agentId: event.agentId,
          ...(event.model ? { model: event.model } : {}),
          ...(event.aiCredits !== undefined ? { aiCredits: event.aiCredits } : {}),
          aiCreditsStatus: event.aiCreditsStatus,
          inputTokens: event.inputTokens,
          outputTokens: event.outputTokens,
          cacheReadTokens: event.cacheReadTokens,
          reasoningTokens: event.reasoningTokens,
        });
        break;
      }

      case "workflow.completed": {
        this.emitTerminalFromState(event.state, event.timestamp);
        break;
      }

      default:
        break;
    }
  }

  private emitTerminalFromState(state: WorkflowRunState, timestamp: string): void {
    if (!this.active || this.terminalEmitted) return;
    this.terminalEmitted = true;
    const runId = this.runId || state.runId;
    const workflowId = this.workflowId || state.workflowId;
    const endMs = state.finishedAt ? Date.parse(state.finishedAt) : Date.parse(timestamp) || Date.now();
    const startMs = this.startedAtMs || Date.parse(state.startedAt) || endMs;
    const durationMs = Math.max(0, endMs - startMs);

    // Copie somente métricas do contrato. Runtimes externos podem anexar campos não serializáveis.
    const safeUsage = createEmptyUsageMetrics();
    const usage = state.usage ?? this.usage;
    for (const key of Object.keys(safeUsage) as (keyof UsageMetrics)[]) {
      if (key === "aiCreditsStatus") safeUsage[key] = usage[key] ?? safeUsage[key];
      else if (typeof usage[key] === "number") safeUsage[key] = usage[key];
    }
    if (state.status === "completed") {
      const completedStages = Object.values(state.stageStatuses).filter((s) => s === "completed").length;
      const totalStages = Math.max(this.totalStages, Object.keys(state.stageStatuses).length);
      this.dispatch({
        type: "run.complete",
        timestamp,
        runId,
        workflowId,
        workingDirectory: this.workingDirectory,
        status: "completed",
        durationMs,
        usage: safeUsage,
        completedStages,
        totalStages,
      });
    } else if (state.status === "blocked") {
      this.dispatch({
        type: "run.blocked",
        timestamp,
        runId,
        workflowId,
        workingDirectory: this.workingDirectory,
        status: "blocked",
        durationMs,
        usage: safeUsage,
        ...(state.blocker?.stageId ? { stageId: state.blocker.stageId } : {}),
        reason: state.blocker?.reason ?? state.stopReason ?? "Execução bloqueada.",
        ...(state.blocker?.actionRequired ? { actionRequired: state.blocker.actionRequired } : {}),
      });
    } else {
      this.dispatch({
        type: "run.failed",
        timestamp,
        runId,
        workflowId,
        workingDirectory: this.workingDirectory,
        status: state.status === "aborted" ? "aborted" : "failed",
        durationMs,
        usage: safeUsage,
        ...(state.stopReason ? { error: state.stopReason } : {}),
      });
    }
  }

  emitUncaughtFailure(error: unknown, aborted = false): void {
    if (!this.active || this.terminalEmitted || !this.runId) return;
    this.terminalEmitted = true;
    const now = new Date().toISOString();
    const durationMs = this.startedAtMs ? Math.max(0, Date.now() - this.startedAtMs) : 0;
    this.dispatch({
      type: "run.failed",
      timestamp: now,
      runId: this.runId,
      workflowId: this.workflowId,
      workingDirectory: this.workingDirectory,
      status: aborted ? "aborted" : "failed",
      durationMs,
      usage: this.usage,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  async flush(): Promise<void> {
    if (!this.active) return;
    await Promise.all(this.observers.map(async (observer) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<void>(resolve => {
        timer = setTimeout(() => {
          this.warn(observer, `Timeout (${this.flushTimeoutMs}ms) ao aguardar flush().`);
          resolve();
        }, this.flushTimeoutMs);
      });
      try {
        // Ambos compartilham o prazo. Mesmo um onEvent pendente não impede a chamada a flush.
        await Promise.race([this.queues.get(observer) ?? Promise.resolve(), timeout]);
        await Promise.race([Promise.resolve(observer.flush?.()), timeout]);
      } catch (error) {
        this.warn(observer, "Erro em flush()", error);
      } finally {
        clearTimeout(timer);
        this.queues.delete(observer);
      }
    }));
  }
}
