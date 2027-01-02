export type UiJobStatus = "starting" | "running" | "aborting" | "completed" | "blocked" | "failed" | "aborted";
export interface UiSupervisedJobPublic {
    jobId: string;
    mode: "run" | "resume";
    canonicalRoot: string;
    repoName: string;
    workflowId: string;
    worktree: boolean;
    autopilot: boolean;
    status: UiJobStatus;
    runId?: string;
    createdAt: string;
    finishedAt?: string;
    error?: string;
}
export interface UiRunSupervisorOptions {
    homeDir: string;
    liveDir: string;
    authToken: string;
    cliEntryPath?: string;
    /** Permite disparar filhos em modo `--mock` (exclusivamente para testes automatizados). */
    allowMockRuns?: boolean;
    /** Se falso, bloqueia piloto automático (`approve-all`) no supervisor e propaga ao worker filho. */
    autopilotAllowed?: boolean;
    promptTimeoutMs?: number;
}
export declare function isValidClientRequestId(id: string): boolean;
/**
 * Supervisiona exclusivamente subprocessos criados por esta instância do `devx ui`:
 * - Nunca mata PIDs lidos de snapshots em disco.
 * - Impõe limites de concorrência global e por projeto (mais restrito sem worktree).
 * - Envia payload e abort apenas via IPC, drenando stdout/stderr em memória limitada.
 * - Escala aborto limpo: IPC `abort` → SIGTERM (5s) → SIGKILL (+3s).
 */
export declare class UiRunSupervisor {
    private readonly options;
    private readonly jobs;
    private readonly jobByClientRequest;
    constructor(options: UiRunSupervisorOptions);
    get activeCount(): number;
    listJobs(): UiSupervisedJobPublic[];
    listActiveJobs(): UiSupervisedJobPublic[];
    getJob(jobId: string): UiSupervisedJobPublic | undefined;
    hasClientRequest(clientRequestId: string): boolean;
    isRunSupervised(runId: string): boolean;
    getActiveJobForRun(runId: string): UiSupervisedJobPublic | undefined;
    private pruneOldJobs;
    private checkConcurrency;
    startJob(params: {
        mode: "run" | "resume";
        canonicalRoot: string;
        workflowId: string;
        expectedRevision?: string;
        task?: string;
        worktree: boolean;
        autopilot?: boolean;
        resumeRunId?: string;
        feedback?: string;
        clientRequestId?: string;
        mock?: boolean;
    }): {
        ok: true;
        job: UiSupervisedJobPublic;
        reused: boolean;
    } | {
        ok: false;
        status: 400 | 409 | 500;
        error: string;
    };
    abortByRunOrJobId(runOrJobId: string): {
        ok: true;
        job: UiSupervisedJobPublic;
    } | {
        ok: false;
        status: 409;
        error: string;
    };
    setAutopilotByRunOrJobId(runOrJobId: string, enabled: boolean): {
        ok: true;
        job: UiSupervisedJobPublic;
    } | {
        ok: false;
        status: 403 | 409 | 500;
        error: string;
    };
    closeAll(graceMs?: number): Promise<void>;
}
