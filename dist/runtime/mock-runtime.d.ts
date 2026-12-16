import type { AgentRuntime, RuntimeModelInfo, StageRunRequest, StageRunResponse } from "./agent-runtime.js";
export interface ScriptedStageBehavior {
    output?: string;
    chunks?: string[];
    status?: "passed" | "failed";
    error?: string;
    /**
     * Simulates the model dynamically invoking optional skills via SkillProvider.readSkill()
     * at runtime!
     */
    invokeSkills?: string[];
    /**
     * Simulates tool execution events during the stage.
     */
    tools?: Array<{
        name: string;
        argsSummary?: string;
        success?: boolean;
        error?: string;
    }>;
    /**
     * Simulates subagent delegation events during the stage.
     */
    subagents?: Array<{
        name: string;
        displayName?: string;
        success?: boolean;
    }>;
    /**
     * Optional tiny delay (ms) for TUI animations in demo mode; defaults to 0ms in tests.
     */
    delayMs?: number;
    /**
     * Optional simulated AI credits spent by this stage in mock mode.
     */
    aiCredits?: number;
    inputTokens?: number;
    outputTokens?: number;
}
export type StageScriptHandler = ScriptedStageBehavior | ((request: StageRunRequest) => ScriptedStageBehavior | Promise<ScriptedStageBehavior>);
export interface MockAgentRuntimeOptions {
    /**
     * Keyed by `"stageId"` or `"stageId#attempt"` (e.g. `"test#1"` fails, `"test#2"` passes).
     */
    scripts?: Record<string, StageScriptHandler>;
    defaultDelayMs?: number;
    models?: RuntimeModelInfo[];
}
export declare class MockAgentRuntime implements AgentRuntime {
    readonly name = "mock-deterministic";
    readonly calls: StageRunRequest[];
    private readonly scripts;
    private readonly defaultDelayMs;
    private readonly models;
    constructor(options?: MockAgentRuntimeOptions);
    listModels(): Promise<RuntimeModelInfo[]>;
    executeStage(request: StageRunRequest): Promise<StageRunResponse>;
}
