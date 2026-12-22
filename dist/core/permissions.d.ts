import type { PermissionHandler, PermissionRequest, PermissionRequestResult } from "@microsoft/copilot-sdk";
export type SdkPermissionInvocation = Parameters<PermissionHandler>[1];
import type { EventScopeMeta, PermissionCategory, PermissionDecisionOutcome, PermissionDecisionRecord, PermissionPolicyConfig, PermissionPolicyMode, PermissionPromptHandler, PermissionPromptRequest, RuntimeSandboxConfig, SandboxMode } from "./types.js";
import { sanitizePermissionText } from "./permission-text.js";
export { sanitizePermissionText };
export interface ResolvedPermissionPolicy {
    mode: PermissionPolicyMode;
    workingDirectory: string;
    allowRead?: string[];
    allowWrite: string[];
    allowShell: string[];
    allowUrl: string[];
    allowMcp: string[];
    allowScripts: string[];
    trustedWorkflows: string[];
}
export declare function hasConfiguredPermissionRules(policy: Pick<ResolvedPermissionPolicy, "allowRead" | "allowWrite" | "allowShell" | "allowUrl" | "allowMcp" | "allowScripts" | "trustedWorkflows">): boolean;
export declare function resolveFallbackPermissionMode(policy: ResolvedPermissionPolicy): PermissionPolicyMode;
export declare function resolvePermissionPolicy(config: PermissionPolicyConfig | undefined, workingDirectory: string, defaultMode?: PermissionPolicyMode): ResolvedPermissionPolicy;
export declare function resolveSandboxConfig(config: PermissionPolicyConfig | undefined, overrideMode?: SandboxMode): RuntimeSandboxConfig;
/** Per-run values stay in memory only. Filter before truncating or normalizing. */
export declare class SecretFilter {
    private readonly values;
    /** Valores curtos sem nome de segredo: só como palavra inteira. */
    private readonly words;
    /** `secretEnv` são as variáveis que a configuração global declara como segredo, com qualquer valor. */
    constructor(secretEnv?: string[]);
    add(value?: string): void;
    collect(servers: unknown, env?: string[]): void;
    get active(): boolean;
    redact: (text: string) => string;
    payload<T>(data: T): T;
}
export declare function permissionCategoryLabel(category: PermissionCategory): string;
export declare function permissionDecisionLabel(decision: PermissionDecisionOutcome): string;
/**
 * Checks whether `candidatePath` resolves inside `workingDirectory` (or equals it).
 */
export declare function isPathWithinWorkspace(candidatePath: string, workingDirectory: string): boolean;
/**
 * Safe glob/wildcard matcher supporting `*` and `**` without catastrophic backtracking.
 */
export declare function matchesPermissionPattern(value: string, pattern: string): boolean;
export declare class PermissionSessionMemory {
    private readonly approvedKeys;
    has(ruleKey: string): boolean;
    remember(ruleKey: string): void;
    list(): string[];
}
export interface PermissionEvaluationDescriptor {
    category: PermissionCategory;
    source: "sdk" | "devx";
    target: string;
    matchCandidates: string[];
    /** Grupos de candidatos que precisam ser todos cobertos pelas regras, um por arquivo alterado. */
    requiredCandidates?: string[][];
    summary: string;
    sessionRuleKey: string;
    /** Chaves que precisam estar todas aprovadas na sessão. Padrão: só `sessionRuleKey`. */
    sessionRuleKeys?: string[];
    sessionRuleLabel: string;
    details?: string[];
    managedApprovalRequired?: boolean;
    withinWorkspaceRead?: boolean;
    requireOnce?: boolean;
    noSession?: boolean;
}
export declare function describeSdkPermissionRequest(request: PermissionRequest, invocation: SdkPermissionInvocation, workingDirectory: string, redact?: (value: string) => string): PermissionEvaluationDescriptor;
export interface EvaluatePermissionInput {
    protectedWrite?: boolean;
    redact?: (value: string) => string;
    policy: ResolvedPermissionPolicy;
    memory: PermissionSessionMemory;
    descriptor: PermissionEvaluationDescriptor;
    context: {
        workflowId: string;
        stageId: string;
        stageTitle: string;
        agentId: string;
        attempt: number;
        scope?: EventScopeMeta;
    };
    interactive: boolean;
    handler?: PermissionPromptHandler;
    isAutopilotEnabled?: () => boolean;
    signal?: AbortSignal;
    onPromptRequested?: (request: PermissionPromptRequest) => void;
    onDecisionRecorded?: (record: PermissionDecisionRecord) => void;
}
export interface EvaluatePermissionResult {
    approved: boolean;
    aborted: boolean;
    decision: PermissionDecisionOutcome;
    sdkResult: PermissionRequestResult;
    record: PermissionDecisionRecord;
    reason?: string;
}
export declare function evaluatePermissionRequest(input: EvaluatePermissionInput): Promise<EvaluatePermissionResult>;
export declare function createSdkPermissionHandler(options: {
    readOnlyFiles?: readonly string[];
    redact?: (value: string) => string;
    policy: ResolvedPermissionPolicy;
    memory: PermissionSessionMemory;
    context: EvaluatePermissionInput["context"];
    interactive: boolean;
    handler?: PermissionPromptHandler;
    isAutopilotEnabled?: () => boolean;
    signal?: AbortSignal;
    onPromptRequested?: (request: PermissionPromptRequest) => void;
    onDecisionRecorded?: (record: PermissionDecisionRecord) => void;
    onAbortRequested?: (reason: string) => void;
}): PermissionHandler;
