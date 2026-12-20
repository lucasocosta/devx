import type { HarnessEvent, RunAttachmentMetadata } from "../core/types.js";
import type { AgentRuntime, RuntimeModelInfo, StageRunRequest, StageRunResponse } from "./agent-runtime.js";
export interface RecordedStageInteraction {
    key: string;
    callPath?: string;
    workflowId: string;
    stageId: string;
    attempt: number;
    agentId: string;
    requiredSkills: string[];
    attachments?: RunAttachmentMetadata[];
    events: HarnessEvent[];
    response: StageRunResponse;
}
export interface CassetteFile {
    version: 1 | 2 | 3;
    recordedAt: string;
    interactions: RecordedStageInteraction[];
}
export interface RecordReplayRuntimeOptions {
    mode: "record" | "replay";
    cassettePath: string;
    innerRuntime?: AgentRuntime;
}
/**
 * Record & Replay cassette runtime:
 * - In "record" mode, delegates to a real runtime (e.g., CopilotSdkRuntime) and saves
 *   all streaming events + responses into a JSON cassette file.
 * - In "replay" mode, replays recorded stages offline in milliseconds with zero network/LLM cost.
 */
export declare class RecordReplayRuntime implements AgentRuntime {
    readonly name: string;
    readonly scriptMode?: AgentRuntime["scriptMode"];
    private readonly mode;
    private readonly cassettePath;
    private readonly innerRuntime?;
    private recordedInteractions;
    private inFlightRecordKeys;
    private replayMap;
    private loaded;
    private replayVersion?;
    constructor(options: RecordReplayRuntimeOptions);
    start(): Promise<void>;
    listModels(): Promise<RuntimeModelInfo[]>;
    steer(targetKey: string, prompt: string): Promise<boolean>;
    executeStage(request: StageRunRequest): Promise<StageRunResponse>;
    stop(): Promise<void>;
}
