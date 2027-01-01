import { z } from "zod";
import { type JsonlLayout } from "./jsonl.js";
import type { ArtifactRecord, ContextWindowUsage, ForEachStageCheckpoint, GateAction, GateKind, GateMode, OptionalStageDefault, PendingReview, HarnessEvent, InterventionDelivery, ProducedArtifactRef, ProjectContextSourceRef, ReusableSessionEntry, RunAttachmentMetadata, RunBudget, SessionReuseMode, SessionWorktreeState, StageDecisionSnapshot, StageExecutionKind, StageExecutionResult, StageStatus, TaskComplexity, ToolFileEdit, UsageMetrics, PermissionDecisionRecord, RecordedApproval, UserInputRecord, WorkflowBlocker, WorkflowRunState, WorktreeStatus } from "./types.js";
export declare const SESSION_RECORD_VERSION = 1;
export declare const SessionIdSchema: z.ZodString;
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
    loadedSkills: Array<{
        id: string;
        trigger: string;
        fromCache: boolean;
    }>;
    invokedSkills: string[];
    subagents: SessionSubagentRecord[];
    tools: SessionToolCallRecord[];
    omittedTools?: number;
    toolCounts: {
        total: number;
        ok: number;
        error: number;
    };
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
export type SessionTimelineItem = {
    kind: "stage";
    id: string;
    stageKey: string;
} | {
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
    pendingJump?: {
        target: string;
        feedback: string;
        source?: string;
    };
    /** Pareceres ainda não atendidos que não cabem em pendingJump: os internos de sub-workflows e os anteriores a ele. */
    pendingReviews?: PendingReview[];
    timeline: SessionTimelineItem[];
    artifacts: Record<string, string>;
    artifactRecords: Record<string, ArtifactRecord>;
    /** Destinos aprovados a proteger no disco mesmo após invalidar as saídas de uma etapa. */
    publishedArtifactPaths?: string[];
    artifactsDir?: string;
    /** Arquivos já aprovados que uma etapa em andamento está regravando, com a cópia do conteúdo aprovado. */
    draftArtifacts?: Array<{
        key: string;
        relativePath: string;
        backupPath?: string;
    }>;
    attachments?: RunAttachmentMetadata[];
    projectContextSources?: ProjectContextSourceRef[];
    loadedAgents: string[];
    loadedSkills: string[];
    interventions: Array<{
        timestamp: string;
        stageId?: string;
        message: string;
        delivery?: InterventionDelivery;
    }>;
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
/** Uma linha por etapa, passo, evento, artefato e decisão. O cabeçalho guarda os demais campos. */
export declare const SESSION_JSONL: JsonlLayout;
/** Resultado da conversão do histórico JSON (até a v1.2.1) para JSON Lines. */
export interface SessionMigrationReport {
    dryRun: boolean;
    /** Sessões convertidas ou, com `dryRun`, prontas para converter. */
    migrated: string[];
    /** Arquivos mantidos como estavam. */
    failed: Array<{
        file: string;
        reason: string;
    }>;
    /** Cópias que se contradizem com a que vale para a sessão. `keptAs` é o nome da cópia preservada. */
    conflicts?: Array<{
        file: string;
        keptAs?: string;
    }>;
}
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
    initialArtifacts: Record<string, {
        path?: string;
        content?: string;
    }>;
    resumedFromRunId?: string;
    loadedArtifacts: Array<{
        key: string;
        source: "disk" | "snapshot";
        path?: string;
    }>;
}
export interface SessionStoreOptions {
    homeDir?: string;
    sessionsDir?: string;
    extraRedactPatterns?: readonly RegExp[];
}
export declare function isSimulatedRuntime(runtimeName: string): boolean;
export declare function normalizeWorkingDirectory(dir: string): string;
export declare function resolveSessionsDir(homeDir?: string): string;
/** Texto dos pareceres para quem recebe o primeiro passo do caminho. `itemId` identifica o item desse passo. */
export declare function describeReviews(reviews: PendingReview[], itemId?: string): string;
export declare function computeResumePoint(record: Pick<SessionRecord, "status" | "stages" | "stageRuns" | "artifactRecords" | "artifacts" | "worktree" | "pendingJump" | "blocker">): SessionResumePoint | undefined;
export declare function summarizeSessionRecord(record: SessionRecord): SessionSummary;
export declare function buildResumePlan(session: SessionRecord, options?: {
    fromStage?: string;
    workingDirectory?: string;
    overrideKeys?: string[];
    feedback?: string;
    homeDir?: string;
    worktreesRoot?: string;
    /** Quando true, força criar uma nova run (fork) ligada via resumedFromRunId em vez de continuar in-place. */
    newRun?: boolean;
}): Promise<ResumePlan>;
export declare function uniqueStageKey(base: string, keys: {
    has(key: string): boolean;
}, resumeCount?: number): string;
export declare class SessionRecorder {
    private readonly store;
    private readonly rawWorkingDirectory;
    private readonly defaultWorkingDirectory;
    private readonly defaultRuntimeName;
    private readonly defaultSandboxKind;
    private readonly continueSession?;
    private readonly redactText;
    private accumulatedDurationMs;
    private segmentStartedAtMs;
    private record;
    private stageRunByKey;
    private latestStageKeyById;
    private activeStageKeys;
    private pendingStageSkills;
    private stageGates;
    private stageTitles;
    private seenUsageIds;
    private timelineCounter;
    private pendingFlush?;
    private checkpointFailed;
    private saved?;
    private dirty;
    private warned;
    constructor(store: SessionStore, meta: {
        workingDirectory: string;
        runtimeName: string;
        sandboxKind: string;
        continueSession?: SessionRecord;
        redactText?: (text: string) => string;
    });
    get currentRecord(): SessionRecord | null;
    /** A última gravação que chegou ao disco pode ser retomada. A worktree precisa estar no commit registrado nela. */
    isResumableAt(headCommit?: string): boolean;
    private scheduleCheckpoint;
    private writeCheckpoints;
    private buildSnapshot;
    private truncateText;
    private pushTimelineEvent;
    private trackModel;
    onEvent(event: HarnessEvent): void;
    setStageDecisions(decisions: Record<string, StageDecisionSnapshot>): void;
    setDraftArtifacts(drafts: NonNullable<SessionRecord["draftArtifacts"]>): void;
    finalizeOnError(error: unknown, aborted?: boolean): Promise<void>;
    persistForm(event: Extract<HarnessEvent, {
        type: "user_input.resolved";
    }>, signal: AbortSignal): Promise<void>;
    flush(required?: boolean): Promise<void>;
}
export declare class SessionStore {
    readonly sessionsDir: string;
    readonly homeDir?: string;
    private readonly indexPath;
    private readonly lockPath;
    private readonly extraRedactPatterns;
    private writeQueue;
    constructor(options?: SessionStoreOptions);
    private enqueue;
    private sessionFilePath;
    private atomicWrite;
    private removeProtected;
    private writeIndex;
    /**
     * Obriga a refazer o índice se a gravação de um registro for interrompida. O marcador `.index-dirty`
     * das versões até a 1.2.1 não basta: elas o removem ao publicar o próprio índice, em index.json.
     */
    private invalidateIndex;
    private readHistoryFile;
    /** Arquivos da sessão no disco, com a data de alteração. */
    private statSession;
    /** Conteúdo validado ou o motivo da recusa. Falhas de E/S são lançadas: não provam que o arquivo é inválido. */
    private readFormat;
    /**
     * Registro que vale para a sessão. `undefined` indica registro ausente ou fora do contrato.
     *
     * Os dois formatos só coexistem após uma conversão interrompida, se uma versão antiga do devx gravou
     * depois da conversão ou se uma cópia foi restaurada. Vale o estado que contém o outro ou, se um deles
     * é inválido, o válido. Se os dois se contradizem, vale o mais recente, e `conflict` indica o outro.
     */
    private readRecord;
    /** IDs presentes no disco, em qualquer formato. */
    private sessionIdsOnDisk;
    /**
     * Muda se um dos arquivos da sessão for alterado, trocado ou tiver as permissões ajustadas. A versão
     * entra porque outra pode aceitar um registro que esta recusa.
     */
    private fileSignature;
    private cachedIndex;
    /**
     * Converte `<runId>.json` em `<runId>.jsonl`. O original só é removido depois que a cópia
     * gravada é relida e comparada com ele. Registros inválidos ou ilegíveis ficam intactos.
     * Se já existe um `.jsonl`, a cópia preterida só é removida se for igual ou um estado anterior
     * da que vale. Senão, ela é renomeada, sai do histórico e é excluída com a sessão.
     * Nenhum valor muda: a redação tem falsos positivos e o original não estaria mais disponível.
     */
    migrateLegacy(options?: {
        dryRun?: boolean;
    }): Promise<SessionMigrationReport>;
    private migrateLegacyUnsafe;
    private hasPendingWorktree;
    /** Tira um arquivo do histórico sem apagar o conteúdo. */
    private setAside;
    /** Nomes das cópias preservadas por `setAside`. Não altera arquivos. */
    listConflicts(): Promise<string[]>;
    /** As cópias preservadas saem primeiro: uma interrupção não as deixa sem a sessão. */
    private removeSessionFiles;
    /** Read-only preflight. Unlike list(), never silently repair a damaged index. */
    inspectIndex(workingDirectory: string): Promise<number>;
    /** IDs dos registros que não podem ser lidos. Não altera arquivos. */
    listUnreadable(): Promise<string[]>;
    /** Restos de gravações interrompidas, que podem guardar uma sessão inteira. Só quem tem a trava grava. */
    private removeTemporaryFilesUnsafe;
    /** Exige a trava de gravação: também converte registros legados e remove arquivos temporários. */
    private readIndexUnsafe;
    private rebuildIndexFromDiskUnsafe;
    createRecorder(meta: {
        workingDirectory: string;
        runtimeName: string;
        sandboxKind: string;
        continueSession?: SessionRecord;
        redactText?: (text: string) => string;
    }): SessionRecorder;
    redactText(text: string): string;
    save(record: SessionRecord, redactText?: (text: string) => string): Promise<void>;
    list(options?: ListSessionsOptions): Promise<SessionSummary[]>;
    resolveRunId(runIdOrPrefix: string): Promise<string | undefined>;
    /** Leitura estritamente somente leitura por ID exato (sem resolução de prefixo nem escrita em disco). */
    getExact(runId: string): Promise<SessionRecord | undefined>;
    get(runIdOrPrefix: string): Promise<SessionRecord | undefined>;
    stats(options?: SessionStatsOptions): Promise<SessionStats>;
    /** De um registro ilegível só se conhece o ID. */
    delete(runIdOrPrefix: string): Promise<Pick<SessionSummary, "runId"> & Partial<SessionSummary>>;
    prune(options?: PruneSessionsOptions): Promise<{
        removed: SessionSummary[];
        /** Sessões que seriam removidas, mas ainda têm worktree ou alterações na branch dela. */
        keptWorktrees: SessionSummary[];
        /** Sessões que seriam removidas, mas estão bloqueadas aguardando desbloqueio. */
        keptBlocked: SessionSummary[];
        remaining: number;
    }>;
}
