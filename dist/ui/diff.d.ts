import type { SessionRecord } from "../core/session-store.js";
import type { WorktreeStatus } from "../core/types.js";
export interface UiDiffCheckpointOption {
    id: string;
    stageId: string;
    filesChanged: number;
    insertions: number;
    deletions: number;
}
export interface UiDiffLine {
    kind: "hunk" | "add" | "del" | "ctx";
    text: string;
}
export interface UiDiffFile {
    path: string;
    status: "added" | "modified" | "deleted" | "binary";
    insertions: number;
    deletions: number;
    binary?: boolean;
    sensitive?: boolean;
    omittedReason?: string;
    lines: UiDiffLine[];
}
export interface UiRunDiffResponse {
    available: boolean;
    reason?: string;
    scope: "total" | "checkpoint";
    checkpointId?: string;
    asOf?: string;
    headCommit?: string;
    originalHeadCommit?: string;
    worktreeBranch?: string;
    worktreeStatus?: WorktreeStatus;
    checkpoints: UiDiffCheckpointOption[];
    summary: {
        filesChanged: number;
        insertions: number;
        deletions: number;
    };
    files: UiDiffFile[];
    truncated: boolean;
}
/**
 * Calcula o diff somente leitura entre commits imutáveis de checkpoints da worktree da sessão.
 * Nunca escreve objetos no Git, nunca altera índice e nunca aceita caminhos ou revisões arbitrárias.
 */
export declare function computeSafeUiRunDiff(options: {
    session: SessionRecord | undefined;
    scope: "total" | "checkpoint";
    checkpointId?: string;
    redact: (text: string) => string;
}): Promise<UiRunDiffResponse>;
