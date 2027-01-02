import { type GovernancePolicy } from "../core/governance.js";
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
export type UiWorkerParentMessage = {
    type: "start";
    payload: UiWorkerStartPayload;
} | {
    type: "abort";
} | {
    type: "autopilot";
    enabled: boolean;
};
export type UiWorkerChildMessage = {
    type: "started";
    jobId: string;
    runId: string;
    instanceId?: string;
} | {
    type: "autopilot";
    jobId: string;
    runId?: string;
    enabled: boolean;
} | {
    type: "finished";
    jobId: string;
    runId?: string;
    status: string;
    error?: string;
};
/**
 * Ponto de entrada interno do subprocesso supervisionado pela Torre de Controle (`devx __ui-worker`).
 * - Recebe todos os parâmetros exclusivamente via IPC (nunca via argv ou variáveis de ambiente).
 * - Revalida caminho canônico, dono do diretório e revisão SHA-256 do workflow TOML antes de executar.
 * - Executa sempre em modo `webOnlyInteractive: true` e `worktreeFinalize: "keep"` (sem ler stdin nem auto-aprovar).
 * - Escuta `{ type: "abort" }` e desconexão do canal IPC (`disconnect`) para encerrar limpo via `AbortController`.
 */
export declare function runUiSupervisedWorker(workerOptions?: {
    governance?: GovernancePolicy;
}): Promise<number>;
