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
export declare function serializeCassette(cassette: CassetteFile): string;
/** Aceita JSON Lines e o documento JSON único gravado até a v1.2.1. */
export declare function parseCassette(raw: string): CassetteFile;
/**
 * Converte um cassette JSON em um novo arquivo `.jsonl` ao lado do original, que é preservado.
 * O conteúdo não muda. A cópia é relida e comparada com o original antes de retornar.
 */
export declare function migrateCassette(file: string, options?: {
    dryRun?: boolean;
}): Promise<{
    source: string;
    target: string;
}>;
export interface RecordReplayRuntimeOptions {
    mode: "record" | "replay";
    cassettePath: string;
    innerRuntime?: AgentRuntime;
    extraRedactPatterns?: readonly RegExp[];
}
/**
 * Record & Replay cassette runtime:
 * - In "record" mode, delegates to a real runtime (e.g., CopilotSdkRuntime) and saves
 *   all streaming events + responses into a JSON Lines cassette file.
 * - In "replay" mode, replays recorded stages offline in milliseconds with zero network/LLM cost.
 */
export declare class RecordReplayRuntime implements AgentRuntime {
    readonly name: string;
    readonly scriptMode?: AgentRuntime["scriptMode"];
    private readonly extraRedactPatterns?;
    private readonly mode;
    private readonly cassettePath;
    private readonly innerRuntime?;
    private recordedInteractions;
    private inFlightRecordKeys;
    /** Credenciais obtidas em qualquer etapa: uma etapa seguinte também pode repeti-las. */
    private readonly obtainedSecrets;
    private replayMap;
    private loaded;
    private replayVersion?;
    constructor(options: RecordReplayRuntimeOptions);
    fallbackModels(): RuntimeModelInfo[];
    start(): Promise<void>;
    listModels(): Promise<RuntimeModelInfo[]>;
    steer(targetKey: string, prompt: string): Promise<boolean>;
    executeStage(request: StageRunRequest): Promise<StageRunResponse>;
    stop(): Promise<void>;
    private saveCassette;
}
