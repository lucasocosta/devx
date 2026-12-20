import type {
  SessionWorktreeState,
  WorktreeApplyResult,
  WorktreeCheckpoint,
  WorktreeDiffSummary,
} from "../core/types.js";

export type SandboxKind = "local" | "git-worktree" | "kubernetes";

export interface SandboxContext {
  kind: SandboxKind;
  sandboxId: string;
  workingDirectory: string;
  originalWorkingDirectory?: string;
  readonly: boolean;
  worktree?: SessionWorktreeState;
  metadata?: Record<string, string>;
}

export interface CheckpointMeta {
  stageId: string;
  stageName: string;
  callPath?: string;
  attempt: number;
  beforeCommit?: string;
}

export interface WorktreeValidationResult {
  ok: boolean;
  reason?: string;
  currentHead?: string;
}

/**
 * Modular execution environment abstraction.
 * Starts with LocalSandbox (Windows/Linux/macOS) and supports GitWorktreeSandbox
 * for isolated Git worktrees and KubernetesSandbox for ephemeral K8s pods.
 */
export interface ExecutionSandbox {
  readonly kind: SandboxKind;
  prepare(workingDirectory: string): Promise<SandboxContext>;
  dispose(context: SandboxContext): Promise<void>;
}

export interface CheckpointableSandbox extends ExecutionSandbox {
  createCheckpoint(
    context: SandboxContext,
    meta: CheckpointMeta,
  ): Promise<WorktreeCheckpoint | null>;
  getHeadCommit(context: SandboxContext): Promise<string>;
  getStageDiff(
    context: SandboxContext,
    fromCommit: string,
    toCommit?: string,
  ): Promise<WorktreeDiffSummary>;
  getCumulativeDiff(context: SandboxContext): Promise<WorktreeDiffSummary>;
  restoreCheckpoint(context: SandboxContext, commit: string): Promise<void>;
  applyToOriginal(context: SandboxContext): Promise<WorktreeApplyResult>;
  keepBranch(
    context: SandboxContext,
    options?: { removeWorktreeDir?: boolean },
  ): Promise<void>;
  discard(context: SandboxContext): Promise<void>;
  recordPendingChanges?(context: SandboxContext): Promise<void>;
  validateExisting(context: SandboxContext): Promise<WorktreeValidationResult>;
}

export function isCheckpointableSandbox(
  sandbox: ExecutionSandbox,
): sandbox is CheckpointableSandbox {
  return (
    typeof (sandbox as Partial<CheckpointableSandbox>).createCheckpoint === "function" &&
    typeof (sandbox as Partial<CheckpointableSandbox>).restoreCheckpoint === "function" &&
    typeof (sandbox as Partial<CheckpointableSandbox>).getCumulativeDiff === "function"
  );
}
