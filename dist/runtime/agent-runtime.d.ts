import type { SkillProvider } from "@microsoft/copilot-sdk";
import type { AgentDefinition, LoadedSkill, McpServerDefinition, ReasoningEffort, ToolDefinition } from "../core/schemas.js";
import type { ScriptExecutor } from "../core/script-executor.js";
import type { LoadedProjectContext } from "../core/project-context.js";
import type { HarnessEvent } from "../core/types.js";
import type { SandboxContext } from "../sandbox/sandbox.js";
export interface StageRunRequest {
    workflowId: string;
    stageId: string;
    attempt: number;
    /** Root workflow for matching pre-composition recordings. */
    rootWorkflowId?: string;
    /** Deterministic call path inside a sub-workflow (e.g. "test#1/verify-and-test/test#1"). */
    callPath?: string;
    prompt: string;
    /** Seções de captura usadas para simular a estrutura da resposta sem executar um agente. */
    captureSections?: readonly string[];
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
    /**
     * Optional per-tool scriptRoot overrides (e.g. when a tool comes from an installed workflow bundle).
     * Keys are tool IDs; values are trusted root directories resolved by ToolRegistry.
     */
    customToolScriptRoots?: Record<string, string>;
    mcpServers?: Record<string, McpServerDefinition>;
    projectContext?: LoadedProjectContext;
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
