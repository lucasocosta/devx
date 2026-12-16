import {
  CopilotClient,
  approveAll,
  type CopilotClientOptions,
  type CreateSessionOptions,
  type CustomAgentConfig,
  type PermissionHandler,
  type SessionEvent,
} from "@microsoft/copilot-sdk";
import type { AgentDefinition } from "../core/schemas.js";
import type {
  AgentRuntime,
  RuntimeModelInfo,
  StageRunRequest,
  StageRunResponse,
} from "./agent-runtime.js";

const standardEfforts = {
  supportsReasoningEffort: true,
  supportedReasoningEfforts: ["low", "medium", "high"],
  defaultReasoningEffort: "medium",
};
const extendedEfforts = {
  ...standardEfforts,
  supportedReasoningEfforts: [...standardEfforts.supportedReasoningEfforts, "xhigh"],
};

export const FALLBACK_COPILOT_MODELS: RuntimeModelInfo[] = [
  { id: "claude-sonnet-4.5", name: "Claude Sonnet 4.5", vendor: "Anthropic", ...standardEfforts },
  { id: "claude-opus-4.5", name: "Claude Opus 4.5", vendor: "Anthropic", ...standardEfforts },
  { id: "gpt-5.4", name: "GPT-5.4", vendor: "OpenAI", ...extendedEfforts },
  { id: "gpt-6-luna", name: "GPT-6 Luna", vendor: "OpenAI", ...extendedEfforts },
  { id: "gpt-5-mini", name: "GPT-5 mini", vendor: "OpenAI", supportsReasoningEffort: false },
];

export interface CopilotSdkRuntimeOptions {
  clientOptions?: CopilotClientOptions;
  defaultModel?: string;
  permissionHandler?: PermissionHandler;
  stageTimeoutMs?: number;
  /**
   * Optional factory for injecting a test double client during contract tests.
   */
  clientFactory?: () => CopilotClient;
}

export function mapAgentToCopilotCustomAgent(
  agent: AgentDefinition,
  preloadSkillNames: string[],
  modelOverride?: string,
): CustomAgentConfig {
  return {
    name: agent.id,
    displayName: agent.name,
    description: agent.description,
    prompt: agent.prompt,
    tools: agent.tools ?? null,
    skills: preloadSkillNames.length > 0 ? preloadSkillNames : undefined,
    model: modelOverride ?? agent.model,
    ...(agent.reasoning_effort && { reasoningEffort: agent.reasoning_effort }),
    maxToolTurns: agent.max_tool_turns,
  };
}

/**
 * Pure builder translating a workflow stage + lazily loaded agents/skills into
 * Microsoft Copilot SDK 2.0 CreateSessionOptions.
 *
 * Exported directly so unit/contract tests can verify exact SDK 2.0 option mapping
 * in milliseconds without spawning the CLI runtime.
 */
export function buildCopilotSessionOptions(
  request: StageRunRequest,
  options: {
    defaultModel?: string;
    permissionHandler?: PermissionHandler;
  } = {},
): CreateSessionOptions {
  const requiredSkillNames = request.requiredSkills.map((s) => s.metadata.name);

  const effectiveModel = request.model ?? request.agent.model ?? options.defaultModel;

  const requested = request.reasoningEffort ?? request.agent.reasoning_effort;
  const reasoningEffort = requested === "auto" ? undefined : requested;
  const primaryAgentConfig = mapAgentToCopilotCustomAgent(
    { ...request.agent, reasoning_effort: reasoningEffort },
    requiredSkillNames,
    effectiveModel,
  );
  const subagentConfigs = request.subagents.map((sub) =>
    mapAgentToCopilotCustomAgent(sub, sub.default_skills),
  );

  return {
    events: { streaming: true },
    clientName: "devx-harness",
    model: effectiveModel,
    ...(reasoningEffort && { reasoningEffort }),
    workingDirectory: request.sandbox.workingDirectory,
    enableConfigDiscovery: false,
    agents: {
      definitions: [primaryAgentConfig, ...subagentConfigs],
      selected: request.agent.id,
      includedBuiltinAgents: [],
    },
    skills: {
      enabled: true,
      includedBuiltinSkills: [],
      provider: request.skillProvider,
    },
    permissions: {
      onRequest: options.permissionHandler ?? approveAll,
    },
    systemMessage: {
      mode: "append",
      content: [
        `Você está executando a etapa "${request.stageId}" do workflow "${request.workflowId}" (tentativa ${request.attempt}).`,
        "Responda sempre em português do Brasil (PT-BR) — incluindo planos, resumos, análises, comentários de revisão e relatórios de teste — mantendo caminhos de arquivos, símbolos de código e comandos exatamente como existem no repositório.",
        requiredSkillNames.length > 0
          ? `Skills pré-carregadas sob demanda para esta etapa: ${requiredSkillNames.join(", ")}.`
          : "Nenhuma skill pré-carregada para esta etapa.",
        request.optionalSkillIds.length > 0
          ? `Skills opcionais adicionais disponíveis sob demanda via ferramenta de skill: ${request.optionalSkillIds.join(", ")}.`
          : "",
      ]
        .filter(Boolean)
        .join("\n"),
    },
  };
}

function stageTimeout(): number {
  const ms = Number(process.env.DEVX_STAGE_TIMEOUT_MS);
  return Number.isSafeInteger(ms) && ms > 0 && ms <= 2_147_483_647 ? ms : 600_000;
}

export class CopilotSdkRuntime implements AgentRuntime {
  readonly name = "copilot-sdk-2.0";
  private readonly options: CopilotSdkRuntimeOptions;
  private client?: Promise<CopilotClient>;
  private stopping?: Promise<void>;
  private readonly active = new Set<Promise<unknown>>();

  constructor(options: CopilotSdkRuntimeOptions = {}) {
    this.options = options;
  }

  private async connect(): Promise<CopilotClient> {
    const client = this.options.clientFactory
      ? this.options.clientFactory()
      : new CopilotClient(this.options.clientOptions ?? { mode: "coding-agent" });
    try {
      await client.start();
      return client;
    } catch (error) {
      await client.stop().catch(() => {});
      throw error;
    }
  }

  private async withClient<T>(operation: (client: CopilotClient) => Promise<T>): Promise<T> {
    while (this.stopping) await this.stopping;
    const ready = this.client ??= this.connect().catch((error) => {
      this.client = undefined;
      throw error;
    });
    const pending = ready.then(operation);
    this.active.add(pending);
    try {
      return await pending;
    } finally {
      this.active.delete(pending);
    }
  }

  start(): Promise<void> {
    return this.withClient(async () => {});
  }

  async listModels(): Promise<RuntimeModelInfo[]> {
    const models = await this.withClient((client) => client.listModels());
    return models.map((m) => ({
      id: m.id,
      name: m.name || m.id,
      vendor: m.vendor,
      supportsReasoningEffort: m.capabilities?.supports?.reasoningEffort ?? Boolean(m.supportedReasoningEfforts?.length),
      supportedReasoningEfforts: m.supportedReasoningEfforts,
      defaultReasoningEffort: m.defaultReasoningEffort,
    }));
  }

  executeStage(request: StageRunRequest): Promise<StageRunResponse> {
    return this.withClient((client) => this.runSession(client, request));
  }

  private async runSession(client: CopilotClient, request: StageRunRequest): Promise<StageRunResponse> {
    request.signal?.throwIfAborted();
    const sessionOptions = buildCopilotSessionOptions(request, {
      defaultModel: this.options.defaultModel,
      permissionHandler: this.options.permissionHandler,
    });

    const session = await client.createSession(sessionOptions);
    const invokedSkills = new Set<string>(request.requiredSkills.map((s) => s.metadata.name));
    const toolNames = new Map<string, string>();
    const seenUsageIds = new Set<string>();
    let streamedOutput = "";
    let sessionError: string | undefined;

    const onEvent = (event: SessionEvent) => {
      const now = event.timestamp || new Date().toISOString();
      switch (event.type) {
        case "assistant.message_delta": {
          const chunk = event.data.deltaContent;
          streamedOutput += chunk;
          request.emit({
            type: "agent.delta",
            timestamp: now,
            stageId: request.stageId,
            agentId: request.agent.id,
            content: chunk,
          });
          break;
        }
        case "assistant.message": {
          request.emit({
            type: "agent.message",
            timestamp: now,
            stageId: request.stageId,
            agentId: request.agent.id,
            content: event.data.content,
          });
          break;
        }
        case "tool.execution_start": {
          toolNames.set(event.data.toolCallId, event.data.toolName);
          request.emit({
            type: "tool.started",
            timestamp: now,
            stageId: request.stageId,
            agentId: request.agent.id,
            toolCallId: event.data.toolCallId,
            toolName: event.data.toolName,
            argsSummary:
              event.data.arguments !== undefined
                ? summarizeArgs(event.data.arguments)
                : undefined,
          });
          break;
        }
        case "tool.execution_complete": {
          request.emit({
            type: "tool.completed",
            timestamp: now,
            stageId: request.stageId,
            agentId: request.agent.id,
            toolCallId: event.data.toolCallId,
            toolName: toolNames.get(event.data.toolCallId) ?? "ferramenta",
            success: event.data.success,
            error: event.data.error?.message,
          });
          break;
        }
        case "skill.invoked": {
          invokedSkills.add(event.data.name);
          request.emit({
            type: "skill.invoked",
            timestamp: now,
            stageId: request.stageId,
            skillName: event.data.name,
            trigger: event.data.trigger ?? "agent-invoked",
          });
          break;
        }
        case "subagent.started": {
          request.emit({
            type: "subagent.started",
            timestamp: now,
            stageId: request.stageId,
            agentName: event.data.agentName,
            displayName: event.data.agentDisplayName,
          });
          break;
        }
        case "subagent.completed": {
          request.emit({
            type: "subagent.completed",
            timestamp: now,
            stageId: request.stageId,
            agentName: event.data.agentName,
            success: !event.data.cancelled,
          });
          break;
        }
        case "assistant.usage": {
          const usageId =
            event.data.accounting?.usageId || event.data.apiCallId || event.id;
          const sourceSessionId = event.data.accounting?.sourceSessionId || session.sessionId;
          if (usageId) {
            const key = JSON.stringify([sourceSessionId, usageId]);
            if (seenUsageIds.has(key)) break;
            seenUsageIds.add(key);
          }
          const nanoAiu = event.data.copilotUsage?.totalNanoAiu;
          const aiCredits =
            typeof nanoAiu === "number" && Number.isFinite(nanoAiu) && nanoAiu >= 0
              ? nanoAiu / 1_000_000_000
              : undefined;
          const aiCreditsStatus =
            aiCredits === undefined ? "unavailable" : event.data.aiCreditsStatus ?? "complete";
          request.emit({
            type: "usage.recorded",
            timestamp: now,
            stageId: request.stageId,
            agentId: event.agentId ?? request.agent.id,
            model: event.data.responseModel ?? event.data.model ?? request.model,
            usageId,
            sourceSessionId,
            aiCredits,
            aiCreditsStatus,
            premiumCost: event.data.cost,
            inputTokens: event.data.inputTokens ?? 0,
            outputTokens: event.data.outputTokens ?? 0,
            cacheReadTokens: event.data.cacheReadTokens ?? 0,
            reasoningTokens: event.data.reasoningTokens ?? 0,
          });
          break;
        }
        case "session.error": {
          sessionError = event.data.message;
          break;
        }
        default:
          break;
      }
    };

    const timeoutMs = request.timeoutMs ?? this.options.stageTimeoutMs ?? stageTimeout();
    let unsubscribe: (() => void) | undefined;
    const abort = () => { void session.abort().catch(() => {}); };
    request.signal?.addEventListener("abort", abort, { once: true });
    try {
      unsubscribe = session.on(onEvent);
      request.signal?.throwIfAborted();
      const response = await session.sendAndWait({ prompt: request.prompt }, timeoutMs);
      const finalContent = response?.data.content ?? streamedOutput;

      if (sessionError || !finalContent.trim()) {
        return {
          status: "failed",
          output: finalContent,
          invokedSkills: Array.from(invokedSkills),
          error: sessionError ?? "O agente não retornou uma resposta.",
        };
      }

      const explicitFail = /\bSTATUS:\s*FAIL\b/i.test(finalContent);
      return {
        status: explicitFail ? "failed" : "passed",
        output: finalContent,
        invokedSkills: Array.from(invokedSkills),
        error: explicitFail ? "O agente informou falha na etapa (STATUS: FAIL)" : undefined,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const timedOut = /timeout|timed out/i.test(message);
      if (timedOut) await session.abort?.().catch(() => {});
      return {
        status: "failed",
        output: streamedOutput,
        invokedSkills: Array.from(invokedSkills),
        error: timedOut
          ? `Tempo limite de ${timeoutMs} ms excedido na etapa "${request.stageId}". Ajuste DEVX_STAGE_TIMEOUT_MS.`
          : message,
      };
    } finally {
      request.signal?.removeEventListener("abort", abort);
      try {
        unsubscribe?.();
      } finally {
        await session.disconnect().catch(() => {});
      }
    }
  }

  async stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    if (!this.client) return;
    this.stopping = this.closeClient().finally(() => { this.stopping = undefined; });
    return this.stopping;
  }

  private async closeClient(): Promise<void> {
    await Promise.allSettled(this.active);
    const client = await this.client;
    this.client = undefined;
    const errors = await client?.stop();
    if (errors?.length) throw new AggregateError(errors, "Erro ao encerrar o cliente Copilot.");
  }
}

function summarizeArgs(args: unknown): string {
  try {
    const raw = JSON.stringify(args);
    return raw.length > 90 ? `${raw.slice(0, 87)}...` : raw;
  } catch {
    return "[args]";
  }
}
