import { CopilotClient, type CopilotClientOptions, type CreateSessionOptions, type CustomAgentConfig, type PermissionHandler, type Tool, type ToolExposure, type ToolInvocation } from "@microsoft/copilot-sdk";
import { type AgentDefinition, type ToolDefinition } from "../core/schemas.js";
import { type ScriptExecutor } from "../core/script-executor.js";
import type { AgentRuntime, RuntimeModelInfo, StageRunRequest, StageRunResponse } from "./agent-runtime.js";
export declare const FALLBACK_COPILOT_MODELS: RuntimeModelInfo[];
export interface CopilotSdkRuntimeOptions {
    clientOptions?: CopilotClientOptions;
    defaultModel?: string;
    permissionHandler?: PermissionHandler;
    stageTimeoutMs?: number;
    /**
     * Optional factory for injecting a test double client during contract tests.
     */
    clientFactory?: () => CopilotClient;
}
export declare function mapAgentToCopilotCustomAgent(agent: AgentDefinition, preloadSkillNames: string[], modelOverride?: string): CustomAgentConfig;
export interface CopilotScriptToolContext {
    workingDirectory: string;
    scriptRoot?: string;
    workflowId: string;
    stageId: string;
    agentId: string;
    exposure: ToolExposure;
    scriptExecutor: ScriptExecutor;
    authorize?: (invocation: ToolInvocation) => Promise<boolean>;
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
    permissionHandler?: PermissionHandler;
    sourceEnv?: NodeJS.ProcessEnv;
}): CreateSessionOptions;
export declare class CopilotSdkRuntime implements AgentRuntime {
    readonly name = "copilot-sdk-2.0";
    private readonly options;
    private client?;
    private stopping?;
    private readonly active;
    private readonly activeSessions;
    constructor(options?: CopilotSdkRuntimeOptions);
    steer(targetKey: string, prompt: string): Promise<boolean>;
    private connect;
    private withClient;
    start(): Promise<void>;
    listModels(): Promise<RuntimeModelInfo[]>;
    executeStage(request: StageRunRequest): Promise<StageRunResponse>;
    private runSession;
    stop(): Promise<void>;
    private closeClient;
}
