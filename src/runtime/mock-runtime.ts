import type {
  AgentRuntime,
  RuntimeModelInfo,
  StageRunRequest,
  StageRunResponse,
} from "./agent-runtime.js";
import { FALLBACK_COPILOT_MODELS } from "./copilot-runtime.js";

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
    fileEdits?: Array<{ kind: string; path: string }>;
    error?: string;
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
  subagents?: Array<{ name: string; displayName?: string; success?: boolean }>;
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

export type StageScriptHandler =
  | ScriptedStageBehavior
  | ((request: StageRunRequest) => ScriptedStageBehavior | Promise<ScriptedStageBehavior>);

export interface MockAgentRuntimeOptions {
  /**
   * Keyed by `"stageId"` or `"stageId#attempt"` (e.g. `"test#1"` fails, `"test#2"` passes).
   */
  scripts?: Record<string, StageScriptHandler>;
  defaultDelayMs?: number;
  models?: RuntimeModelInfo[];
}

export class MockAgentRuntime implements AgentRuntime {
  readonly name = "mock-deterministic";
  readonly scriptMode = "mock";
  readonly calls: StageRunRequest[] = [];
  private readonly scripts: Record<string, StageScriptHandler>;
  private readonly defaultDelayMs: number;
  private readonly models: RuntimeModelInfo[];

  constructor(options: MockAgentRuntimeOptions = {}) {
    this.scripts = options.scripts ?? {};
    this.defaultDelayMs = options.defaultDelayMs ?? 0;
    this.models = options.models ?? FALLBACK_COPILOT_MODELS;
  }

  async listModels(): Promise<RuntimeModelInfo[]> {
    return [...this.models];
  }

  async executeStage(request: StageRunRequest): Promise<StageRunResponse> {
    this.calls.push(request);

    const attemptKey = `${request.stageId}#${request.attempt}`;
    const qualifiedAttemptKey = `${request.workflowId}:${attemptKey}`;
    const qualifiedStageKey = `${request.workflowId}:${request.stageId}`;
    const handler =
      (request.callPath ? this.scripts[request.callPath] : undefined) ??
      this.scripts[qualifiedAttemptKey] ??
      this.scripts[qualifiedStageKey] ??
      this.scripts[attemptKey] ??
      this.scripts[request.stageId];

    const scopeToken = request.callPath ?? `${request.workflowId}-${request.stageId}-${request.attempt}`;

    const behavior: ScriptedStageBehavior = handler
      ? typeof handler === "function"
        ? await handler(request)
        : handler
      : buildDefaultMockBehavior(request);

    const delayMs = behavior.delayMs ?? this.defaultDelayMs;
    const invokedSkills = new Set<string>(request.requiredSkills.map((s) => s.metadata.name));

    for (const skillName of behavior.invokeSkills ?? []) {
      const content = await request.skillProvider.readSkill(skillName, {
        signal: new AbortController().signal,
      });
      if (content !== null && content !== undefined) {
        invokedSkills.add(skillName);
        request.emit({
          type: "skill.invoked",
          timestamp: new Date().toISOString(),
          stageId: request.stageId,
          skillName,
          trigger: "agent-invoked",
        });
      }
    }

    for (let i = 0; i < (behavior.tools ?? []).length; i++) {
      const tool = behavior.tools![i]!;
      const toolCallId = `mock-tc-${scopeToken}-${i + 1}`;
      request.emit({
        type: "tool.started",
        timestamp: new Date().toISOString(),
        stageId: request.stageId,
        agentId: request.agent.id,
        toolCallId,
        toolName: tool.name,
        toolTitle: tool.toolTitle,
        args: tool.args,
        argsSummary: tool.argsSummary,
        displayCommand: tool.displayCommand,
        readOnly: tool.readOnly,
        mcpServer: tool.mcpServer,
      });
      if (delayMs > 0) await sleep(delayMs);
      request.emit({
        type: "tool.completed",
        timestamp: new Date().toISOString(),
        stageId: request.stageId,
        agentId: request.agent.id,
        toolCallId,
        toolName: tool.name,
        success: tool.success ?? true,
        durationMs: tool.durationMs ?? (delayMs > 0 ? delayMs : 12),
        resultSummary: tool.resultSummary,
        detailedOutput: tool.detailedOutput,
        fileEdits: tool.fileEdits,
        error: tool.error,
      });
    }

    for (const sub of behavior.subagents ?? []) {
      request.emit({
        type: "subagent.started",
        timestamp: new Date().toISOString(),
        stageId: request.stageId,
        agentName: sub.name,
        displayName: sub.displayName ?? sub.name,
      });
      if (delayMs > 0) await sleep(delayMs);
      request.emit({
        type: "subagent.completed",
        timestamp: new Date().toISOString(),
        stageId: request.stageId,
        agentName: sub.name,
        success: sub.success ?? true,
      });
    }

    const chunks = behavior.chunks ?? (behavior.output ? [behavior.output] : []);
    let output = "";
    for (const chunk of chunks) {
      output += chunk;
      request.emit({
        type: "agent.delta",
        timestamp: new Date().toISOString(),
        stageId: request.stageId,
        agentId: request.agent.id,
        content: chunk,
      });
      if (delayMs > 0) await sleep(delayMs);
    }

    request.emit({
      type: "agent.message",
      timestamp: new Date().toISOString(),
      stageId: request.stageId,
      agentId: request.agent.id,
      content: output,
    });

    request.emit({
      type: "usage.recorded",
      timestamp: new Date().toISOString(),
      stageId: request.stageId,
      agentId: request.agent.id,
      model: request.model ?? request.agent.model,
      usageId: `mock-usage-${scopeToken}`,
      aiCredits: behavior.aiCredits ?? 0.015,
      aiCreditsStatus: "complete",
      inputTokens: behavior.inputTokens ?? 850,
      outputTokens: behavior.outputTokens ?? 320,
      cacheReadTokens: 0,
      reasoningTokens: 0,
    });

    if (behavior.contextWindow) {
      request.emit({
        type: "context.updated",
        timestamp: new Date().toISOString(),
        stageId: request.stageId,
        agentId: request.agent.id,
        ...behavior.contextWindow,
      });
    }

    return {
      status: behavior.status ?? "passed",
      output,
      invokedSkills: Array.from(invokedSkills),
      error: behavior.error,
    };
  }
}

function buildDefaultMockBehavior(request: StageRunRequest): ScriptedStageBehavior {
  const skillsLabel =
    request.requiredSkills.map((s) => s.metadata.name).join(", ") || "nenhuma";
  return {
    tools: [
      {
        name: "workspace_inspect",
        argsSummary: `{"cwd":"${request.sandbox.workingDirectory}"}`,
        success: true,
      },
    ],
    chunks: [
      `[${request.agent.name}] Etapa "${request.stageId}" (tentativa ${request.attempt})\n`,
      `Skills carregadas: ${skillsLabel}\n`,
      ...(request.workflowId === "sdd" && request.stageId === "spec"
        ? ["## Objetivo\nSimular a tarefa.\n## Requisitos\nValidar o fluxo.\n## Casos Extremos\nEntrada vazia.\n## Critérios de Aceite\nEtapas concluídas.\n"]
        : (request.captureSections ?? []).map((titulo) => `${titulo}\nConteúdo simulado.\n`)),
      `Concluído com sucesso para o workflow "${request.workflowId}".`,
    ],
    status: "passed",
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
