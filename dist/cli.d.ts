#!/usr/bin/env node
import { type ReasoningEffort, type ElicitationRequest, type ElicitationResponse, type GateDecision, type GovernancePolicy, type HumanApprovalRequest, type IntegrationProvider, type PermissionPolicyMode, type PermissionPromptRequest, type PermissionPromptResponse, type RunObserver, type SandboxMode, type ShellAuthRequest, type ShellAuthResponse, type TaskComplexity, type UserInputRequest, type UserInputResponse, type WorkflowRunState, type WorktreeFinalizeAction, type WorktreeFinalizeDecision, type WorktreeFinalizeRequest } from "./index.js";
export interface ParsedCliArgs {
    command: "tui" | "run" | "ui" | "list" | "validate" | "doctor" | "mcp" | "models" | "workflow" | "history" | "resume" | "worktree" | "help";
    subArgs?: string[];
    task?: string;
    resumeTarget?: string;
    workflowId?: string;
    complexity?: TaskComplexity;
    model?: string;
    effort?: ReasoningEffort | "auto";
    cwd: string;
    explicitCwd?: boolean;
    runtimeId?: string;
    mock: boolean;
    headless: boolean;
    nonInteractive?: boolean;
    autoApprove: boolean;
    force: boolean;
    all: boolean;
    json: boolean;
    includeSimulated: boolean;
    realOnly: boolean;
    limit?: number;
    days?: number;
    keep?: number;
    olderThanDays?: number;
    includeBlocked?: boolean;
    statusFilter?: WorkflowRunState["status"];
    initialArtifacts?: Record<string, string>;
    attachSpecs?: string[];
    fromStage?: string;
    feedback?: string;
    newRun?: boolean;
    includeOptionalStages?: string[];
    skipOptionalStages?: string[];
    maxAiCredits?: number;
    maxCalls?: number;
    permissionsMode?: PermissionPolicyMode;
    allowAll?: boolean;
    sandboxMode?: SandboxMode;
    worktree?: boolean;
    includeNested?: boolean;
    worktreeFinalize?: WorktreeFinalizeAction;
    trackChanges?: boolean;
    noProjectContext?: boolean;
    checkNetwork?: boolean;
    recordPath?: string;
    replayPath?: string;
    dryRun?: boolean;
    uiPort?: number;
    noOpen?: boolean;
    uiForeground?: boolean;
    uiServeBackground?: boolean;
}
export declare const CLI_EXIT_CODES: {
    readonly OK: 0;
    readonly ERROR: 1;
    readonly BLOCKED: 2;
};
export declare function exitCodeForWorkflowStatus(status?: WorkflowRunState["status"], options?: {
    emptyOk?: boolean;
}): number;
export declare function parseCliArgs(argv: string[], defaultCwd?: string): ParsedCliArgs;
/**
 * Opções de extensibilidade para distribuições downstream que empacotam o `devx` como biblioteca
 * sem precisar forkar `src/`. Todos os campos são opcionais e retrocompatíveis.
 */
export interface DevxCliExtensions {
    cliName?: string;
    version?: string;
    extraWorkflowDirs?: string[];
    extraAgentDirs?: string[];
    extraSkillDirs?: string[];
    extraToolDirs?: string[];
    observers?: readonly RunObserver[];
    governance?: GovernancePolicy;
    integrations?: IntegrationProvider[];
}
/** `onInterrupt` recebe o Ctrl+C digitado em um pedido, quando o terminal não gera SIGINT. */
export declare function createApprovalPrompt(onInterrupt?: () => void, redact?: (text: string) => string): {
    close: () => void;
    ask(request: HumanApprovalRequest, signal?: AbortSignal): Promise<GateDecision>;
    askWorktreeFinalize(request: WorktreeFinalizeRequest): Promise<WorktreeFinalizeDecision>;
    askUser(request: UserInputRequest, signal?: AbortSignal): Promise<UserInputResponse>;
    askElicitation(request: ElicitationRequest, signal?: AbortSignal): Promise<ElicitationResponse>;
    askPermission(request: PermissionPromptRequest, signal?: AbortSignal): Promise<PermissionPromptResponse>;
    askShellAuth(request: ShellAuthRequest, signal?: AbortSignal): Promise<ShellAuthResponse>;
};
export declare function runCli(argv: string[], extensions?: DevxCliExtensions): Promise<number>;
