import { CopilotClient, type CopilotClientOptions, type CreateSessionOptions, type CustomAgentConfig, type PermissionHandler, type Tool, type ToolExposure, type ToolInvocation } from "@microsoft/copilot-sdk";
import { type AgentDefinition, type ToolDefinition } from "../core/schemas.js";
import { type RuntimePermissionHandler } from "../core/permissions.js";
import { type ScriptExecutor } from "../core/script-executor.js";
import { type AgentRuntime, type RuntimeModelInfo, type StageRunRequest, type StageRunResponse } from "./agent-runtime.js";
export interface ExperimentalRewindPreview {
    warning: string;
    eventId: string;
    fileCount: number;
    files: Array<{
        path: string;
        action?: string;
    }>;
}
export interface ExperimentalRewindOptions {
    sessionId: string;
    workingDirectory: string;
    eventId?: string;
    mode?: "conversation-only" | "conversation-and-files";
    confirmed?: boolean;
    nonInteractive?: boolean;
    autoApprove?: boolean;
    confirmRewind?: (preview: ExperimentalRewindPreview) => Promise<boolean> | boolean;
}
export interface ExperimentalRewindOutcome {
    rewound: boolean;
    outcome?: string;
    eventsRemoved?: number;
    restoredFiles?: string[];
    reason?: string;
}
export declare const FALLBACK_COPILOT_MODELS: RuntimeModelInfo[];
export declare function buildCopilotRuntimeEnv(allowEnv?: string[], sourceEnv?: NodeJS.ProcessEnv): Record<string, string>;
export interface CopilotSdkRuntimeOptions {
    clientOptions?: CopilotClientOptions;
    defaultModel?: string;
    permissionHandler?: PermissionHandler | RuntimePermissionHandler;
    stageTimeoutMs?: number;
    /**
     * Explicit allowlist of additional environment variable names to expose to the
     * spawned Copilot runtime process (blocked injection keys remain stripped).
     */
    allowEnv?: string[];
    /**
     * Optional environment map override (primarily for deterministic testing).
     */
    sourceEnv?: NodeJS.ProcessEnv;
    /**
     * Optional factory for injecting a test double client during contract tests.
     */
    clientFactory?: () => CopilotClient;
}
export declare function buildCopilotClientOptions(options?: Pick<CopilotSdkRuntimeOptions, "clientOptions" | "allowEnv" | "sourceEnv">): CopilotClientOptions;
export declare function mapAgentToCopilotCustomAgent(agent: AgentDefinition, preloadSkillNames: string[], modelOverride?: string): CustomAgentConfig;
export interface CopilotScriptToolContext {
    workingDirectory: string;
    scriptRoot?: string;
    workflowId: string;
    stageId: string;
    agentId: string;
    exposure: ToolExposure;
    scriptExecutor: ScriptExecutor;
    secretEnv?: string[];
    extraRedactPatterns?: readonly RegExp[];
    authorize?: (invocation: ToolInvocation, args: unknown) => Promise<boolean>;
    signal?: AbortSignal;
}
/**
 * Wraps a declarative TOML script tool into a Copilot SDK 2.0 Tool definition
 * backed by the injected ScriptExecutor (so mock/replay/timeout/env isolation apply).
 */
export declare function createCopilotScriptTool(tool: ToolDefinition, ctx: CopilotScriptToolContext): Tool<unknown>;
/**
 * Pure builder translating a workflow stage + lazily loaded agents/skills into
 * Microsoft Copilot SDK 2.0 CreateSessionOptions.
 *
 * Exported directly so unit/contract tests can verify exact SDK 2.0 option mapping
 * in milliseconds without spawning the CLI runtime.
 */
export declare function buildCopilotSessionOptions(request: StageRunRequest, options?: {
    defaultModel?: string;
    permissionHandler?: PermissionHandler | RuntimePermissionHandler;
    sourceEnv?: NodeJS.ProcessEnv;
}): CreateSessionOptions;
export declare class CopilotSdkRuntime implements AgentRuntime {
    readonly name = "copilot-sdk-2.0";
    private readonly options;
    private client?;
    private stopping?;
    /** Abortado por stop() para liberar criações de sessão pendentes. */
    private closing;
    private readonly active;
    private readonly activeSessions;
    constructor(options?: CopilotSdkRuntimeOptions);
    fallbackModels(): RuntimeModelInfo[];
    steer(targetKey: string, prompt: string): Promise<boolean>;
    private connect;
    private withClient;
    start(): Promise<void>;
    listModels(): Promise<RuntimeModelInfo[]>;
    executeStage(request: StageRunRequest): Promise<StageRunResponse>;
    private runSession;
    /**
     * Suporte opcional e experimental ao rewind do Copilot SDK 2.0.14.
     * Exige confirmação explícita do usuário e é sempre bloqueado em modo -y/não-interativo.
     */
    experimentalRewindSession(options: ExperimentalRewindOptions): Promise<ExperimentalRewindOutcome>;
    stop(): Promise<void>;
    private closeClient;
}
