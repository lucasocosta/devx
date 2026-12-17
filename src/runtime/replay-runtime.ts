import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { HarnessEvent } from "../core/types.js";
import type {
  AgentRuntime,
  RuntimeModelInfo,
  StageRunRequest,
  StageRunResponse,
} from "./agent-runtime.js";

export interface RecordedStageInteraction {
  key: string;
  workflowId: string;
  stageId: string;
  attempt: number;
  agentId: string;
  requiredSkills: string[];
  events: HarnessEvent[];
  response: StageRunResponse;
}

export interface CassetteFile {
  version: 1;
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
export class RecordReplayRuntime implements AgentRuntime {
  readonly name: string;
  readonly scriptMode?: AgentRuntime["scriptMode"];
  private readonly mode: "record" | "replay";
  private readonly cassettePath: string;
  private readonly innerRuntime?: AgentRuntime;
  private recordedInteractions: RecordedStageInteraction[] = [];
  private replayMap = new Map<string, RecordedStageInteraction>();
  private loaded = false;

  constructor(options: RecordReplayRuntimeOptions) {
    this.mode = options.mode;
    this.scriptMode = options.mode === "replay" ? "blocked" : options.innerRuntime?.scriptMode;
    this.cassettePath = path.resolve(options.cassettePath);
    this.innerRuntime = options.innerRuntime;
    this.name = `cassette-${options.mode}`;

    if (this.mode === "record" && !this.innerRuntime) {
      throw new Error('RecordReplayRuntime exige innerRuntime para gravar');
    }
  }

  async start(): Promise<void> {
    if (this.mode === "record") {
      this.recordedInteractions = [];
      await this.innerRuntime?.start?.();
      this.loaded = true;
      return;
    }

    const raw = await readFile(this.cassettePath, "utf8");
    const cassette = JSON.parse(raw) as CassetteFile;
    this.replayMap.clear();
    for (const item of cassette.interactions) {
      this.replayMap.set(item.key, item);
    }
    this.loaded = true;
  }

  async listModels(): Promise<RuntimeModelInfo[]> {
    if (this.innerRuntime?.listModels) {
      return this.innerRuntime.listModels();
    }
    return [];
  }

  async executeStage(request: StageRunRequest): Promise<StageRunResponse> {
    const key = `${request.workflowId}:${request.stageId}#${request.attempt}`;

    if (this.mode === "record") {
      const capturedEvents: HarnessEvent[] = [];
      const response = await this.innerRuntime!.executeStage({
        ...request,
        emit: (event) => {
          capturedEvents.push(event);
          request.emit(event);
        },
      });

      this.recordedInteractions.push({
        key,
        workflowId: request.workflowId,
        stageId: request.stageId,
        attempt: request.attempt,
        agentId: request.agent.id,
        requiredSkills: request.requiredSkills.map((s) => s.metadata.name),
        events: capturedEvents,
        response,
      });

      return response;
    }

    if (!this.loaded) {
      await this.start();
    }

    const recorded = this.replayMap.get(key);
    if (!recorded) {
      throw new Error(
        `Gravação ausente para "${key}" em ${this.cassettePath}. Chaves disponíveis: ${Array.from(this.replayMap.keys()).join(", ")}`,
      );
    }

    for (const event of recorded.events) {
      if (event.type === "skill.invoked") {
        // Trigger lazy skill loading telemetry during replay as well.
        await request.skillProvider.readSkill(event.skillName, {
          signal: new AbortController().signal,
        });
      }
      request.emit(event);
    }

    return recorded.response;
  }

  async stop(): Promise<void> {
    if (this.mode === "record") {
      await this.innerRuntime?.stop?.();
      if (!this.loaded || !this.recordedInteractions.length) return;
      this.loaded = false;
      await mkdir(path.dirname(this.cassettePath), { recursive: true });
      const cassette: CassetteFile = {
        version: 1,
        recordedAt: new Date().toISOString(),
        interactions: this.recordedInteractions,
      };
      await writeFile(this.cassettePath, JSON.stringify(cassette, null, 2), "utf8");
    }
  }
}
