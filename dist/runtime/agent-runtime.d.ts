import type { SkillProvider } from "@microsoft/copilot-sdk";
import type { AgentDefinition, LoadedSkill, McpServerDefinition, ReasoningEffort, ToolDefinition } from "../core/schemas.js";
import type { ScriptExecutor } from "../core/script-executor.js";
import type { HarnessEvent } from "../core/types.js";
import type { SandboxContext } from "../sandbox/sandbox.js";
export interface StageRunRequest {
    workflowId: string;
    stageId: string;
    attempt: number;
    prompt: string;
    agent: AgentDefinition;
    subagents: AgentDefinition[];
    /**
     * Skills eagerly loaded on demand for this stage (stage.skills + agent.default_skills).
     */
    requiredSkills: LoadedSkill[];
    /**
     * Optional skill IDs exposed via the lazy SkillProvider so the model can invoke them on demand.
     */
    optionalSkillIds: string[];
    /**
     * Scoped lazy Copilot SDK 2.0 SkillProvider containing only this stage's allowed skills.
     */
    skillProvider: SkillProvider;
    customTools?: ToolDefinition[];
    mcpServers?: Record<string, McpServerDefinition>;
    scriptExecutor?: ScriptExecutor;
    sandbox: SandboxContext;
    model?: string;
    reasoningEffort?: ReasoningEffort | "auto";
    signal?: AbortSignal;
    timeoutMs?: number;
    emit: (event: HarnessEvent) => void;
}
export interface StageRunResponse {
    status: "passed" | "failed";
    output: string;
    invokedSkills: string[];
    error?: string;
}
export interface RuntimeModelInfo {
    id: string;
    name: string;
    vendor?: string;
    supportsReasoningEffort?: boolean;
    supportedReasoningEfforts?: string[];
    defaultReasoningEffort?: string;
    maxContextWindowTokens?: number;
}
export interface AgentRuntime {
    readonly name: string;
    readonly scriptMode?: "mock" | "blocked";
    start?(): Promise<void>;
    listModels?(): Promise<RuntimeModelInfo[]>;
    executeStage(request: StageRunRequest): Promise<StageRunResponse>;
    stop?(): Promise<void>;
}
