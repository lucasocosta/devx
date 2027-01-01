import type { AiCreditsStatus, HarnessEvent, StageExecutionKind, StageStatus, TaskComplexity, UsageMetrics, WorkflowRunState } from "./types.js";
export declare const LIVE_SNAPSHOT_VERSION: 1;
export declare const LOCAL_BOOT_ID: string | undefined;
export declare const LOCAL_MACHINE_ID: string;
export declare const LOCAL_PID_SPACE: string;
export declare function isProcessFromDeadMachineOrBoot(identity: {
    pid: number;
    host: string;
    pidSpace?: string;
    machineId?: string;
    bootId?: string;
}, env?: {
    host?: string;
    pidSpace?: string;
    machineId?: string;
    bootId?: string;
    isPidLive?: (pid: number) => boolean;
}): boolean;
export interface LiveStageSnapshot {
    key: string;
    id: string;
    title: string;
    kind?: StageExecutionKind;
    status: StageStatus;
    attempt: number;
    callPath?: string;
    isNested?: boolean;
    agentId?: string;
    model?: string;
    startedAt?: string;
    finishedAt?: string;
    durationMs?: number;
    verdict?: string;
    verdictTarget?: string;
    contextPercent?: number;
    currentAction?: string;
    error?: string;
}
export type LivePendingHumanKind = "gate" | "ask_user" | "elicitation" | "permission" | "shell_auth";
export interface LivePendingHuman {
    requestId: string;
    kind: LivePendingHumanKind;
    stageId: string;
    stageTitle: string;
    summary: string;
    choices?: string[];
    allowSkip?: boolean;
    requestedAt: string;
}
export interface LiveArtifactSummary {
    key: string;
    relativePath?: string;
    stageId?: string;
}
export interface LiveRunSnapshot {
    version: typeof LIVE_SNAPSHOT_VERSION;
    runId: string;
    instanceId: string;
    pid: number;
    pidSpace?: string;
    host: string;
    startedAt: string;
    updatedAt: string;
    heartbeatAt: string;
    workingDirectory: string;
    repoName: string;
    workflowId: string;
    workflowName: string;
    task: string;
    complexity: TaskComplexity;
    runtimeName?: string;
    sandboxKind?: string;
    worktreeBranch?: string;
    status: WorkflowRunState["status"];
    currentStageId?: string;
    stages: LiveStageSnapshot[];
    stagesTruncated?: number;
    nestedStagesTruncated?: number;
    artifactsTruncated?: number;
    pendingHuman?: LivePendingHuman;
    /** Lista completa de pendências humanas ativas (evita sobrescrita quando há pedidos concorrentes). */
    pendingHumans?: LivePendingHuman[];
    blocker?: {
        stageId?: string;
        reason: string;
        actionRequired?: string;
    };
    usage: {
        aiCredits: number;
        aiCreditsStatus: AiCreditsStatus;
        calls: number;
        inputTokens: number;
        outputTokens: number;
    };
    artifacts: LiveArtifactSummary[];
}
export declare function resolveLiveDir(homeDir?: string): string;
export interface LiveRunPublisherOptions {
    liveDir?: string;
    homeDir?: string;
    workingDirectory: string;
    runtimeName?: string;
    sandboxKind?: string;
    worktreeBranch?: string;
    extraRedactPatterns?: readonly RegExp[];
    redactText?: (text: string) => string;
    debounceMs?: number;
    heartbeatMs?: number;
}
/**
 * Projeta eventos `HarnessEvent` em um arquivo JSON atômico isolado por instância em
 * `~/.devx/live/<runId>--<instanceId>.json`. Falhas de E/S nunca interferem na execução.
 */
export declare class LiveRunPublisher {
    readonly liveDir: string;
    readonly instanceId: string;
    private readonly workingDirectory;
    private readonly runtimeName?;
    private readonly sandboxKind?;
    private readonly extraRedactPatterns?;
    private readonly redactText?;
    private readonly debounceMs;
    private readonly heartbeatMs;
    private snapshot?;
    private seededUsage?;
    private usage;
    private activeToolCallByStage;
    private pendingHumansByKey;
    private rawToPublicStageKey;
    private publicToRawCallPath;
    private nestedStageSeq;
    private debounceTimer?;
    private heartbeatTimer?;
    private dirty;
    private writing?;
    private closed;
    private worktreeBranch?;
    constructor(options: LiveRunPublisherOptions);
    get currentSnapshot(): LiveRunSnapshot | undefined;
    get filePath(): string | undefined;
    setWorktreeBranch(branch: string | undefined): void;
    seedUsage(usage: UsageMetrics | undefined): void;
    private syncPendingHumans;
    private setPendingHumanEntry;
    private deletePendingHumanEntry;
    private deletePendingHumanByPredicate;
    setShellAuthPending(info: {
        requestId: string;
        stageId: string;
        stageTitle: string;
        program?: string;
    }): void;
    clearShellAuthPending(requestId: string): void;
    private sanitizeText;
    private sanitizeCompact;
    private summarizeToolAction;
    private resolvePublicStageKey;
    onEvent(event: HarnessEvent): void;
    private findStage;
    private ensureStage;
    private trimNestedStages;
    private startHeartbeat;
    private stopHeartbeat;
    private scheduleFlush;
    private enqueueWrite;
    private drainWrites;
    flush(): Promise<void>;
    close(): Promise<void>;
}
export interface LiveRunReaderOptions {
    liveDir?: string;
    homeDir?: string;
    staleMs?: number;
    pruneStale?: boolean;
}
export declare function isValidLiveSnapshot(value: unknown): value is LiveRunSnapshot;
export declare class LiveRunReader {
    readonly liveDir: string;
    private readonly staleMs;
    private readonly pruneStale;
    constructor(options?: LiveRunReaderOptions);
    listActive(nowMs?: number): Promise<LiveRunSnapshot[]>;
    getActive(runId: string, nowMs?: number): Promise<LiveRunSnapshot | undefined>;
}
