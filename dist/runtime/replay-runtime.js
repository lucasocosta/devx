import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
/**
 * Record & Replay cassette runtime:
 * - In "record" mode, delegates to a real runtime (e.g., CopilotSdkRuntime) and saves
 *   all streaming events + responses into a JSON cassette file.
 * - In "replay" mode, replays recorded stages offline in milliseconds with zero network/LLM cost.
 */
export class RecordReplayRuntime {
    name;
    scriptMode;
    mode;
    cassettePath;
    innerRuntime;
    recordedInteractions = [];
    replayMap = new Map();
    loaded = false;
    replayVersion;
    constructor(options) {
        this.mode = options.mode;
        this.scriptMode = options.mode === "replay" ? "blocked" : options.innerRuntime?.scriptMode;
        this.cassettePath = path.resolve(options.cassettePath);
        this.innerRuntime = options.innerRuntime;
        this.name = options.mode === "record" && this.scriptMode === "mock"
            ? "mock-cassette-record"
            : `cassette-${options.mode}`;
        if (this.mode === "record" && !this.innerRuntime) {
            throw new Error('RecordReplayRuntime exige innerRuntime para gravar');
        }
    }
    async start() {
        this.loaded = false;
        if (this.mode === "record") {
            this.recordedInteractions = [];
            await this.innerRuntime?.start?.();
            this.loaded = true;
            return;
        }
        const raw = await readFile(this.cassettePath, "utf8");
        const cassette = JSON.parse(raw);
        if (cassette.version !== 1 && cassette.version !== 2) {
            throw new Error(`Versão de cassette não suportada (${String(cassette.version)}) em ${this.cassettePath}.`);
        }
        this.replayVersion = cassette.version;
        this.replayMap.clear();
        for (const item of cassette.interactions) {
            if (this.replayMap.has(item.key)) {
                throw new Error(`Chave duplicada "${item.key}" no cassette ${this.cassettePath}.`);
            }
            this.replayMap.set(item.key, item);
        }
        this.loaded = true;
    }
    async listModels() {
        if (this.innerRuntime?.listModels) {
            return this.innerRuntime.listModels();
        }
        return [];
    }
    async executeStage(request) {
        const key = request.callPath ?? `${request.workflowId}:${request.stageId}#${request.attempt}`;
        if (this.mode === "record") {
            if (this.recordedInteractions.some((item) => item.key === key)) {
                throw new Error(`Interação duplicada ao gravar cassette para "${key}".`);
            }
            const capturedEvents = [];
            const response = await this.innerRuntime.executeStage({
                ...request,
                emit: (event) => {
                    capturedEvents.push(event);
                    request.emit(event);
                },
            });
            this.recordedInteractions.push({
                key,
                ...(request.callPath ? { callPath: request.callPath } : {}),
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
        let recorded = this.replayMap.get(key);
        // Before composition these two built-ins ran the tester directly at the parent attempt.
        if (!recorded && this.replayVersion === 1 &&
            (request.rootWorkflowId === "feature" || request.rootWorkflowId === "sdd")) {
            const legacy = request.callPath?.match(/^test#(\d+)\/verify-and-test\/test#1$/);
            if (legacy)
                recorded = this.replayMap.get(`${request.rootWorkflowId}:test#${legacy[1]}`);
        }
        if (!recorded) {
            throw new Error(`Gravação ausente para "${key}" em ${this.cassettePath}. Chaves disponíveis: ${Array.from(this.replayMap.keys()).join(", ")}`);
        }
        for (const event of recorded.events) {
            request.signal?.throwIfAborted();
            if (event.type === "skill.invoked") {
                // Trigger lazy skill loading telemetry during replay as well.
                await request.skillProvider.readSkill(event.skillName, {
                    signal: request.signal ?? new AbortController().signal,
                });
            }
            request.emit(event);
        }
        return recorded.response;
    }
    async stop() {
        if (this.mode === "record") {
            await this.innerRuntime?.stop?.();
            if (!this.loaded || !this.recordedInteractions.length)
                return;
            this.loaded = false;
            await mkdir(path.dirname(this.cassettePath), { recursive: true });
            const hasScoped = this.recordedInteractions.some((i) => Boolean(i.callPath));
            const cassette = {
                version: hasScoped ? 2 : 1,
                recordedAt: new Date().toISOString(),
                interactions: this.recordedInteractions,
            };
            await writeFile(this.cassettePath, JSON.stringify(cassette, null, 2), "utf8");
        }
    }
}
//# sourceMappingURL=replay-runtime.js.map