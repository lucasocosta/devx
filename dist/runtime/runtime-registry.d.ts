import type { AgentRuntime } from "./agent-runtime.js";
import { type CopilotSdkRuntimeOptions } from "./copilot-runtime.js";
import { type MockAgentRuntimeOptions } from "./mock-runtime.js";
export declare const DEFAULT_RUNTIME_ID = "copilot";
export interface RuntimeFactoryOptions {
    /** Delay padrão (ms) ao instanciar o runtime `mock`. */
    mockDelayMs?: number;
    /** Opções avançadas repassadas ao runtime `mock`. */
    mockOptions?: MockAgentRuntimeOptions;
    /** Opções avançadas repassadas ao runtime `copilot`. */
    copilotOptions?: CopilotSdkRuntimeOptions;
    /** Opções adicionais específicas de runtimes customizados registrados pelo consumidor. */
    extra?: Record<string, unknown>;
}
export interface RuntimeRegistration {
    id: string;
    description?: string;
    create: (options?: RuntimeFactoryOptions) => AgentRuntime;
}
export declare class RuntimeRegistry {
    private readonly entries;
    register(registration: RuntimeRegistration, options?: {
        overwrite?: boolean;
    }): this;
    has(id: string): boolean;
    get(id: string): RuntimeRegistration | undefined;
    listIds(): string[];
    list(): RuntimeRegistration[];
    create(id?: string, options?: RuntimeFactoryOptions): AgentRuntime;
}
export declare function createDefaultRuntimeRegistry(): RuntimeRegistry;
