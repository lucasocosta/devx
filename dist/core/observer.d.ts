import type { StageKind } from "./schemas.js";
import type { AiCreditsStatus, GateAction, GateKind, HarnessEvent, StageExecutionResult, TaskComplexity, UsageMetrics } from "./types.js";
export type RunObserverEventType = "run.start" | "stage.start" | "stage.complete" | "stage.verdict" | "gate.decision" | "usage.recorded" | "run.blocked" | "run.complete" | "run.failed";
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
export type RunObserverEvent = RunStartObserverEvent | StageStartObserverEvent | StageCompleteObserverEvent | StageVerdictObserverEvent | GateDecisionObserverEvent | UsageRecordedObserverEvent | RunBlockedObserverEvent | RunCompleteObserverEvent | RunFailedObserverEvent;
export interface RunObserver {
    readonly name: string;
    onEvent(event: RunObserverEvent): void | Promise<void>;
    flush?(): void | Promise<void>;
}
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
export declare class ObserverDispatcher {
    private readonly observers;
    private readonly workingDirectory;
    private readonly extraRedactPatterns?;
    private readonly redactText?;
    private readonly onWarning;
    private readonly flushTimeoutMs;
    private readonly queues;
    private runId;
    private workflowId;
    private startedAtMs;
    private totalStages;
    private usage;
    private terminalEmitted;
    constructor(options: ObserverDispatcherOptions);
    get active(): boolean;
    prepare(runId: string, workflowId: string): void;
    private warn;
    private dispatch;
    onHarnessEvent(event: HarnessEvent): void;
    private emitTerminalFromState;
    emitUncaughtFailure(error: unknown, aborted?: boolean): void;
    flush(): Promise<void>;
}
