import type { LiveRunReader } from "../core/live-state.js";
import type { SessionStore } from "../core/session-store.js";
import type { WorktreeStatus } from "../core/types.js";
export interface UiWorktreeActionRequest {
    runId: string;
    action: "apply" | "discard";
    expectedHeadCommit: string;
    expectedOriginalHead?: string;
    confirmationBranch?: string;
    homeDir?: string;
    sessionStore: SessionStore;
    liveReader: LiveRunReader;
}
export type UiWorktreeActionResult = {
    ok: true;
    status: 200;
    action: "apply" | "discard";
    worktreeStatus: WorktreeStatus;
    branch: string;
    message: string;
} | {
    ok: false;
    status: 400 | 404 | 409;
    error: string;
    reason?: string;
    conflicts?: string[];
};
export declare function readOriginalRepoHead(originalRoot: string): Promise<string | undefined>;
/**
 * Executa finalização segura (`apply` ou `discard`) da worktree de uma sessão já encerrada:
 * - Rejeita execuções ainda ativas (`liveReader.getActive(runId)`).
 * - Serializa sob `GitWorktreeSandbox.withRunLock` e relê a sessão mais recente do disco.
 * - Detecta retomadas mais recentes compartilhando a mesma worktree (`409 superseded_by_resume`).
 * - Vincula a ação ao `expectedHeadCommit` (e `expectedOriginalHead` em `apply`) revisados pelo usuário.
 * - Exige digitação exata do nome da branch (`confirmationBranch`) para `discard`.
 * - Em conflito ou divergência, retorna `409` preservando worktree e checkpoints intactos.
 */
export declare function executeUiWorktreeAction(options: UiWorktreeActionRequest): Promise<UiWorktreeActionResult>;
