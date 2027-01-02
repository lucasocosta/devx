import type { SessionWorktreeState, WorktreeApplyResult, WorktreeCheckpoint, WorktreeDiffStats, WorktreeDiffSummary } from "../core/types.js";
import type { CheckpointableSandbox, CheckpointMeta, SandboxContext, WorktreeValidationResult } from "./sandbox.js";
export interface GitWorktreeSandboxOptions {
    homeDir?: string;
    worktreesRoot?: string;
    runSlug?: string;
    runId?: string;
    maxPatchBytes?: number;
    existingWorktree?: SessionWorktreeState;
}
export interface GitWorktreeReadiness {
    gitInstalled: boolean;
    gitVersion?: string;
    isGitRepo: boolean;
    repoRoot?: string;
    hasHeadCommit: boolean;
    headCommit?: string;
    isClean: boolean;
    dirtyCount: number;
    error?: string;
}
export declare function resolveWorktreesRoot(homeDir?: string): string;
export declare function sanitizeTerminalDiffText(text: string): string;
export declare function stripDiffForStorage(diff: WorktreeDiffSummary): WorktreeDiffStats;
/** Histórico de repositórios internos guardado por --include-nested, inclusive o de uma aplicação interrompida. */
export declare function findNestedBackup(wt: SessionWorktreeState): Promise<string | undefined>;
export declare function checkGitWorktreeReadiness(workingDirectory: string): Promise<GitWorktreeReadiness>;
export declare class GitWorktreeSandbox implements CheckpointableSandbox {
    readonly kind: "git-worktree";
    private readonly worktreesRoot;
    private readonly worktreesBaseDir;
    private readonly worktreesRelativeSegments;
    private readonly runSlug;
    private readonly runId;
    private readonly maxPatchBytes;
    private readonly existingWorktree?;
    constructor(options?: GitWorktreeSandboxOptions);
    private resolveCanonicalWorktreesRoot;
    withRunLock<T>(operation: () => Promise<T>, originalRoot?: string): Promise<T>;
    prepare(workingDirectory: string): Promise<SandboxContext>;
    /**
     * Em modo worktree, dispose() NUNCA apaga uma worktree ativa ou mantida —
     * falhas, abortos e suspensões preservam o trabalho para inspeção ou `devx resume`.
     */
    dispose(_context: SandboxContext): Promise<void>;
    private assertSafeWorktree;
    private assertGitLink;
    /** Aceita como último checkpoint o commit "final" que uma queda impediu de registrar na sessão. */
    private adoptFinalCheckpoint;
    getHeadCommit(context: SandboxContext): Promise<string>;
    createCheckpoint(context: SandboxContext, meta: CheckpointMeta): Promise<WorktreeCheckpoint | null>;
    getStageDiff(context: SandboxContext, fromCommit: string, toCommit?: string): Promise<WorktreeDiffSummary>;
    getCumulativeDiff(context: SandboxContext): Promise<WorktreeDiffSummary>;
    private computeDiff;
    restoreCheckpoint(context: SandboxContext, commit: string): Promise<void>;
    /** Com `includeNested`, os arquivos de repositórios internos são aplicados como comuns, e cada .git é guardado fora da worktree. */
    applyToOriginal(context: SandboxContext, options?: {
        includeNested?: boolean;
        expectedOriginalHead?: string;
        expectedHeadCommit?: string;
    }): Promise<WorktreeApplyResult>;
    private applyLocked;
    private applyTree;
    keepBranch(context: SandboxContext, options?: {
        removeWorktreeDir?: boolean;
    }): Promise<void>;
    discard(context: SandboxContext, options?: {
        expectedHeadCommit?: string;
    }): Promise<void>;
    private recreateFromBranch;
    /** Commit da branch quando a pasta não existe, null sem a branch, ou undefined quando a pasta existe. */
    private findBranchWithoutFolder;
    /** Pasta que contém a worktree, conferida pelos metadados da sessão mesmo se a worktree não existir. */
    private managedParent;
    private removeWorktreeAndBranch;
    recordPendingChanges(context: SandboxContext): Promise<void>;
    validateExisting(context: SandboxContext): Promise<WorktreeValidationResult>;
}
/** Sem a pasta e sem a branch, não resta nada a aplicar ou descartar. */
export declare function isWorktreeGone(wt: SessionWorktreeState): Promise<boolean>;
/** Alterações que só existem na branch: com a pasta ausente, `apply` e `discard` a recriam a partir dela. */
export declare function hasRecoverableBranch(wt: SessionWorktreeState): Promise<boolean>;
export declare function createExistingWorktreeContext(worktree: SessionWorktreeState): SandboxContext;
