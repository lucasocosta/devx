import type { EventScopeMeta, PermissionCategory, PermissionDecisionOutcome, PermissionDecisionRecord, PermissionPolicyConfig, PermissionPolicyMode, PermissionPromptHandler, PermissionPromptRequest, RuntimeSandboxConfig, SandboxMode } from "./types.js";
import { sanitizePermissionText } from "./permission-text.js";
export interface RuntimeSandboxPathGrant {
    path: string;
    deniedPath?: string;
    access?: "read" | "write" | "read-write" | string;
    rerunMayRepeatSideEffects?: boolean;
}
export interface RuntimePermissionRequestBase {
    toolCallId?: string;
    managedApprovalRequired?: boolean;
    canOfferSessionApproval?: boolean;
    requestSandboxBypass?: boolean;
    requestSandboxBypassReason?: string;
    requestSandboxPermissive?: boolean;
    sandboxPathGrant?: RuntimeSandboxPathGrant;
}
export interface RuntimePermissionFileEdit {
    before?: {
        path?: string;
    };
    after?: {
        path?: string;
    };
}
export type RuntimePermissionRequest = (RuntimePermissionRequestBase & {
    kind: "read";
    path: string;
    resolvedPath?: string;
    intention?: string;
}) | (RuntimePermissionRequestBase & {
    kind: "write";
    fileName: string;
    resolvedPath?: string;
    fileEdits?: RuntimePermissionFileEdit[];
    intention?: string;
}) | (RuntimePermissionRequestBase & {
    kind: "shell";
    fullCommandText: string;
    resolvedWorkingDirectory?: string;
    resolvedPaths?: Record<string, string>;
    intention?: string;
    warning?: string;
}) | (RuntimePermissionRequestBase & {
    kind: "url";
    url: string;
    redirectedFrom?: string;
    intention?: string;
}) | (RuntimePermissionRequestBase & {
    kind: "mcp";
    serverName: string;
    toolName: string;
    toolTitle?: string;
    args?: unknown;
}) | (RuntimePermissionRequestBase & {
    kind: "custom-tool";
    toolName: string;
    toolDescription?: string;
    args?: unknown;
}) | (RuntimePermissionRequestBase & {
    kind: "hook";
    toolName: string;
    hookMessage?: string;
    toolArgs?: unknown;
}) | (RuntimePermissionRequestBase & {
    kind: "memory";
    action?: string;
    direction?: "upvote" | "downvote" | string;
    scope?: "user" | "repository" | string;
    fact?: string;
}) | (RuntimePermissionRequestBase & {
    kind: "workflow";
    name?: string;
    operation?: string;
    maxAiCredits?: number;
    maxTotalSubagents?: number;
    maxConcurrentSubagents?: number;
    timeoutSeconds?: number;
    args?: unknown;
}) | (RuntimePermissionRequestBase & {
    kind: "extension-management" | "extension-launch" | "extension-env-access";
    extensionName?: string;
    operation?: string;
    environmentVariables?: string[];
    capabilities?: string[];
    args?: unknown;
}) | (RuntimePermissionRequestBase & {
    kind: "other";
    [key: string]: unknown;
});
export interface RuntimePermissionInvocation {
    sessionId: string;
    promptRequest?: {
        kind: string;
        managedApprovalRequired?: boolean;
        [key: string]: unknown;
    };
}
export type RuntimePermissionBaseResult = {
    kind: "approved";
} | {
    kind: "denied-by-rules";
    rules: readonly unknown[];
} | {
    kind: "denied-no-approval-rule-and-could-not-request-from-user";
} | {
    kind: "denied-interactively-by-user";
} | {
    kind: "denied-by-content-exclusion-policy";
    path: string;
    message: string;
} | {
    kind: "denied-by-permission-request-hook";
    message?: string;
    interrupt?: boolean;
} | {
    kind: "no-result";
} | {
    kind: "reject";
};
export type RuntimePermissionResult = RuntimePermissionBaseResult | {
    kind: "attributed";
    result: RuntimePermissionBaseResult;
    [key: string]: unknown;
};
export type RuntimePermissionHandler = (request: RuntimePermissionRequest, invocation: RuntimePermissionInvocation) => Promise<RuntimePermissionResult> | RuntimePermissionResult;
/** Alias legado mantido por compatibilidade. */
export type SdkPermissionInvocation = RuntimePermissionInvocation;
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
    private readonly extraPatterns;
    /** `secretEnv` são as variáveis que a configuração global declara como segredo, com qualquer valor. */
    constructor(secretEnv?: string[], extraRedactPatterns?: readonly RegExp[]);
    add(value?: string): void;
    collect(servers: unknown, env?: string[]): void;
    get active(): boolean;
    redact: (text: string) => string;
    sanitizeError(error: unknown): unknown;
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
export declare function describePermissionRequest(request: RuntimePermissionRequest, invocation: RuntimePermissionInvocation, workingDirectory: string, redact?: (value: string) => string): PermissionEvaluationDescriptor;
export interface EvaluatePermissionInput {
    protectedWrite?: boolean;
    protectedWriteReason?: string;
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
    sdkResult: RuntimePermissionResult;
    record: PermissionDecisionRecord;
    reason?: string;
}
export declare function evaluatePermissionRequest(input: EvaluatePermissionInput): Promise<EvaluatePermissionResult>;
/** Alias legado de `describePermissionRequest` mantido por compatibilidade. */
export declare const describeSdkPermissionRequest: typeof describePermissionRequest;
export declare function createPermissionHandler(options: {
    readOnlyFiles?: readonly string[];
    /** Diretórios internos do devx protegidos contra leitura/escrita pelo agente (ex.: live/inbox). */
    protectedDirs?: readonly string[];
    /** Arquivos internos secretos do devx protegidos contra leitura/escrita pelo agente (ex.: ui.token). */
    protectedSecretFiles?: readonly string[];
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
}): RuntimePermissionHandler;
/** Alias legado de `createPermissionHandler` mantido por compatibilidade. */
export declare const createSdkPermissionHandler: typeof createPermissionHandler;
