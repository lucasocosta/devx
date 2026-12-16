import { CopilotClient, type CopilotClientOptions, type CreateSessionOptions, type CustomAgentConfig, type PermissionHandler } from "@microsoft/copilot-sdk";
import type { AgentDefinition } from "../core/schemas.js";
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
}): CreateSessionOptions;
export declare class CopilotSdkRuntime implements AgentRuntime {
    readonly name = "copilot-sdk-2.0";
    private readonly options;
    private client?;
    private stopping?;
    private readonly active;
    constructor(options?: CopilotSdkRuntimeOptions);
    private connect;
    private withClient;
    start(): Promise<void>;
    listModels(): Promise<RuntimeModelInfo[]>;
    executeStage(request: StageRunRequest): Promise<StageRunResponse>;
    private runSession;
    stop(): Promise<void>;
    private closeClient;
}
