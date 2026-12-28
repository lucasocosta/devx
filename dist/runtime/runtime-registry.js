import { RuntimeIdSchema } from "../core/schemas.js";
import { CopilotSdkRuntime } from "./copilot-runtime.js";
import { MockAgentRuntime } from "./mock-runtime.js";
export const DEFAULT_RUNTIME_ID = "copilot";
export class RuntimeRegistry {
    entries = new Map();
    register(registration, options) {
        const id = RuntimeIdSchema.parse(registration.id);
        if (this.entries.has(id) && !options?.overwrite) {
            throw new Error(`Runtime "${id}" já está registrado.`);
        }
        this.entries.set(id, { ...registration, id });
        return this;
    }
    has(id) {
        return this.entries.has(id);
    }
    get(id) {
        return this.entries.get(id);
    }
    listIds() {
        return Array.from(this.entries.keys()).sort();
    }
    list() {
        return this.listIds().map((id) => this.entries.get(id));
    }
    create(id = DEFAULT_RUNTIME_ID, options) {
        const parsedId = RuntimeIdSchema.parse(id);
        const registration = this.entries.get(parsedId);
        if (!registration) {
            const available = this.listIds().join(", ") || "(nenhum)";
            throw new Error(`Runtime desconhecido "${parsedId}". Runtimes disponíveis: ${available}.`);
        }
        return registration.create(options);
    }
}
export function createDefaultRuntimeRegistry() {
    return new RuntimeRegistry()
        .register({
        id: "copilot",
        description: "Microsoft Copilot SDK 2.0",
        create: (options) => new CopilotSdkRuntime(options?.copilotOptions),
    })
        .register({
        id: "mock",
        description: "Runtime determinístico sem chamadas LLM",
        create: (options) => new MockAgentRuntime({
            defaultDelayMs: options?.mockDelayMs ?? 0,
            ...(options?.mockOptions ?? {}),
        }),
    });
}
//# sourceMappingURL=runtime-registry.js.map