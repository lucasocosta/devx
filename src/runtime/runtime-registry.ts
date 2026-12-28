import { RuntimeIdSchema } from "../core/schemas.js";
import type { AgentRuntime } from "./agent-runtime.js";
import { CopilotSdkRuntime, type CopilotSdkRuntimeOptions } from "./copilot-runtime.js";
import { MockAgentRuntime, type MockAgentRuntimeOptions } from "./mock-runtime.js";

export const DEFAULT_RUNTIME_ID = "copilot";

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

export class RuntimeRegistry {
  private readonly entries = new Map<string, RuntimeRegistration>();

  register(registration: RuntimeRegistration, options?: { overwrite?: boolean }): this {
    const id = RuntimeIdSchema.parse(registration.id);
    if (this.entries.has(id) && !options?.overwrite) {
      throw new Error(`Runtime "${id}" já está registrado.`);
    }
    this.entries.set(id, { ...registration, id });
    return this;
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  get(id: string): RuntimeRegistration | undefined {
    return this.entries.get(id);
  }

  listIds(): string[] {
    return Array.from(this.entries.keys()).sort();
  }

  list(): RuntimeRegistration[] {
    return this.listIds().map((id) => this.entries.get(id)!);
  }

  create(id: string = DEFAULT_RUNTIME_ID, options?: RuntimeFactoryOptions): AgentRuntime {
    const parsedId = RuntimeIdSchema.parse(id);
    const registration = this.entries.get(parsedId);
    if (!registration) {
      const available = this.listIds().join(", ") || "(nenhum)";
      throw new Error(`Runtime desconhecido "${parsedId}". Runtimes disponíveis: ${available}.`);
    }
    return registration.create(options);
  }
}

export function createDefaultRuntimeRegistry(): RuntimeRegistry {
  return new RuntimeRegistry()
    .register({
      id: "copilot",
      description: "Microsoft Copilot SDK 2.0",
      create: (options) => new CopilotSdkRuntime(options?.copilotOptions),
    })
    .register({
      id: "mock",
      description: "Runtime determinístico sem chamadas LLM",
      create: (options) =>
        new MockAgentRuntime({
          defaultDelayMs: options?.mockDelayMs ?? 0,
          ...(options?.mockOptions ?? {}),
        }),
    });
}
