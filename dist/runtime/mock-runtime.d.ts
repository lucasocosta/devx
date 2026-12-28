import type { ElicitationSchema } from "../core/types.js";
import { type AgentRuntime, type RuntimeModelInfo, type StageRunRequest, type StageRunResponse } from "./agent-runtime.js";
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
        toolTitle?: string;
        args?: unknown;
        argsSummary?: string;
        displayCommand?: string;
        readOnly?: boolean;
        mcpServer?: string;
        success?: boolean;
        durationMs?: number;
        resultSummary?: string;
        detailedOutput?: string;
        fileEdits?: Array<{
            kind: string;
            path: string;
        }>;
        error?: string;
    }>;
    /**
     * Simulates the agent calling `ask_user` before producing its final output.
     */
    askUser?: Array<{
        question: string;
        choices?: string[];
        allowFreeform?: boolean;
    }>;
    /**
     * Simulates the agent calling `ask_user` in `elicitation` mode with a structured form.
     */
    elicitation?: Array<{
        message: string;
        requestedSchema: ElicitationSchema;
        elicitationSource?: string;
    }>;
    /**
     * Optional simulated context window usage emitted during the stage.
     */
    contextWindow?: {
        currentTokens: number;
        tokenLimit: number;
        systemTokens?: number;
        toolDefinitionsTokens?: number;
        conversationTokens?: number;
        messagesLength?: number;
    };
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
    /** Quando definido, simula falha ao tentar retomar sessão anterior (dispara fallback para sessão nova). */
    failResume?: string;
    /** Callback opcional acionado quando steering imediato chega durante esta etapa no mock. */
    onSteer?: (prompt: string) => void;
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
    readonly scriptMode = "mock";
    readonly calls: StageRunRequest[];
    readonly receivedSteerings: Array<{
        targetKey: string;
        prompt: string;
        stageId: string;
        attempt: number;
    }>;
    private readonly scripts;
    private readonly defaultDelayMs;
    private readonly models;
    private readonly mockSessions;
    private readonly activeStages;
    private sessionCounter;
    constructor(options?: MockAgentRuntimeOptions);
    fallbackModels(): RuntimeModelInfo[];
    listModels(): Promise<RuntimeModelInfo[]>;
    steer(targetKey: string, prompt: string): Promise<boolean>;
    executeStage(request: StageRunRequest): Promise<StageRunResponse>;
}
