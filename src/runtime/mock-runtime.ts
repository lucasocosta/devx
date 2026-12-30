import { formatElicitationAnswerSummary } from "../core/elicitation.js";
import type { ElicitationSchema } from "../core/types.js";
import { extractLegacyStatus } from "../core/verdict.js";
import {
  DEFAULT_FALLBACK_MODELS,
  type AgentRuntime,
  type RuntimeModelInfo,
  type StageRunRequest,
  type StageRunResponse,
} from "./agent-runtime.js";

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
  /** Quando definido, simula falha ao tentar retomar sessão anterior (dispara fallback para sessão nova). */
  failResume?: string;
  /** Callback opcional acionado quando steering imediato chega durante esta etapa no mock. */
  onSteer?: (prompt: string) => void;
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
  readonly receivedSteerings: Array<{ targetKey: string; prompt: string; stageId: string; attempt: number }> = [];
  private readonly scripts: Record<string, StageScriptHandler>;
  private readonly defaultDelayMs: number;
  private readonly models: RuntimeModelInfo[];
  private readonly mockSessions = new Set<string>();
  private readonly activeStages = new Map<
    string,
    { stageId: string; attempt: number; messages: string[]; onSteer?: (prompt: string) => void }
  >();
  private sessionCounter = 0;

  constructor(options: MockAgentRuntimeOptions = {}) {
    this.scripts = options.scripts ?? {};
    this.defaultDelayMs = options.defaultDelayMs ?? 0;
    this.models = options.models ?? DEFAULT_FALLBACK_MODELS;
  }

  fallbackModels(): RuntimeModelInfo[] {
    return [...this.models];
  }

  async listModels(): Promise<RuntimeModelInfo[]> {
    return [...this.models];
  }

  async steer(targetKey: string, prompt: string): Promise<boolean> {
    const entry = this.activeStages.get(targetKey);
    if (!entry) return false;
    entry.messages.push(prompt);
    this.receivedSteerings.push({
      targetKey,
      prompt,
      stageId: entry.stageId,
      attempt: entry.attempt,
    });
    entry.onSteer?.(prompt);
    return true;
  }

  async executeStage(request: StageRunRequest): Promise<StageRunResponse> {
    this.calls.push(request);

    const activeEntry = request.steeringKey
      ? { stageId: request.stageId, attempt: request.attempt, messages: [] as string[], onSteer: undefined as ((prompt: string) => void) | undefined }
      : undefined;
    if (request.steeringKey && activeEntry) {
      this.activeStages.set(request.steeringKey, activeEntry);
    }

    try {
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

      if (activeEntry && behavior.onSteer) {
        activeEntry.onSteer = behavior.onSteer;
        for (const msg of activeEntry.messages) {
          behavior.onSteer(msg);
        }
      }

    let sessionMode: StageRunResponse["sessionMode"] = "fresh";
    let sessionFallbackReason: string | undefined;
    let sdkSessionId: string;
    if (request.resumeSessionId) {
      if (behavior.failResume) {
        sessionMode = "resumed_fallback";
        sessionFallbackReason = behavior.failResume;
        sdkSessionId = `mock-session-${++this.sessionCounter}`;
      } else if (this.mockSessions.has(request.resumeSessionId)) {
        sessionMode = "resumed";
        sdkSessionId = request.resumeSessionId;
      } else {
        sessionMode = "resumed_fallback";
        sessionFallbackReason = `Sessão simulada "${request.resumeSessionId}" não encontrada.`;
        sdkSessionId = `mock-session-${++this.sessionCounter}`;
      }
    } else {
      sdkSessionId = `mock-session-${++this.sessionCounter}`;
    }
    this.mockSessions.add(sdkSessionId);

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

    const askUserAnswers: string[] = [];
    for (const q of behavior.askUser ?? []) {
      request.signal?.throwIfAborted();
      if ((request.readOnlyStrict && !request.readOnlyAllowAskUser) || !request.askUser || !request.onUserInputRequest) {
        return {
          status: "failed",
          output: "",
          invokedSkills: Array.from(invokedSkills),
          error: `A etapa "${request.stageId}" tentou usar ask_user, mas ask_user não está habilitado.`,
        };
      }
      try {
        const res = await request.onUserInputRequest({
          question: q.question,
          ...(q.choices ? { choices: q.choices } : {}),
          allowFreeform: q.allowFreeform !== false,
        });
        if (res.deferred) {
          return {
            status: "failed",
            output: "",
            invokedSkills: Array.from(invokedSkills),
            userInputFailure: "deferred",
            error: "Pergunta ao usuário adiada para resposta posterior.",
          };
        }
        if (res.cancelled) {
          return {
            status: "failed",
            output: "",
            invokedSkills: Array.from(invokedSkills),
            userInputFailure: "cancelled",
            error: "Pergunta ao usuário cancelada.",
          };
        }
        askUserAnswers.push(res.answer);
      } catch (err) {
        return {
          status: "failed",
          output: "",
          invokedSkills: Array.from(invokedSkills),
          userInputFailure: "failed",
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    const elicitationAnswers: string[] = [];
    for (const form of behavior.elicitation ?? []) {
      request.signal?.throwIfAborted();
      if ((request.readOnlyStrict && !request.readOnlyAllowAskUser) || !request.askUser || (request.askUserMode ?? "legacy") !== "elicitation" || !request.onElicitationRequest) {
        return {
          status: "failed",
          output: "",
          invokedSkills: Array.from(invokedSkills),
          error: `A etapa "${request.stageId}" tentou usar ask_user (elicitation), mas ask_user_mode="elicitation" não está habilitado.`,
        };
      }
      try {
        const res = await request.onElicitationRequest({
          message: form.message,
          requestedSchema: form.requestedSchema,
          mode: "form",
          ...(form.elicitationSource ? { elicitationSource: form.elicitationSource } : {}),
        });
        if (res.action === "defer") {
          return {
            status: "failed",
            output: "",
            invokedSkills: Array.from(invokedSkills),
            userInputFailure: "deferred",
            error: "Formulário adiado para preenchimento posterior.",
          };
        }
        const cleanFields = res.action === "accept" && res.content
          ? Object.fromEntries(Object.entries(res.content).filter(([, v]) => v !== undefined)) as Record<string, import("../core/types.js").ElicitationFieldValue>
          : undefined;
        elicitationAnswers.push(formatElicitationAnswerSummary(res.action, cleanFields));
      } catch (err) {
        return {
          status: "failed",
          output: "",
          invokedSkills: Array.from(invokedSkills),
          userInputFailure: "failed",
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    const chunks = behavior.chunks ?? (behavior.output ? [behavior.output] : []);
    let output = "";
    for (const chunk of chunks) {
      let rendered = askUserAnswers.length > 0
        ? chunk.replaceAll("{{ask_user_answers}}", () => askUserAnswers.join(" | "))
        : chunk;
      if (elicitationAnswers.length > 0 && rendered.includes("{{elicitation_answers}}")) {
        rendered = rendered.replaceAll("{{elicitation_answers}}", () => elicitationAnswers.join(" | "));
      }
      if (activeEntry && rendered.includes("{{live_steering}}")) {
        rendered = rendered.replaceAll("{{live_steering}}", () => activeEntry.messages.join(" | "));
      }
      output += rendered;
      request.emit({
        type: "agent.delta",
        timestamp: new Date().toISOString(),
        stageId: request.stageId,
        agentId: request.agent.id,
        content: rendered,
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
        status: behavior.status ?? (!request.verdictSpec && extractLegacyStatus(output) === "FAIL" ? "failed" : "passed"),
        output,
        invokedSkills: Array.from(invokedSkills),
        sdkSessionId,
        sessionMode,
        ...(sessionFallbackReason ? { sessionFallbackReason } : {}),
        sessionDetached: true,
        error: behavior.error,
      };
    } finally {
      if (request.steeringKey) {
        this.activeStages.delete(request.steeringKey);
      }
    }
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
      ...(request.mockParentVerdicts ?? []).map(line => `\n${line}`),
      ...(request.verdictSpec ? [`\n${request.verdictSpec.field}: ${request.verdictSpec.defaultValue}`] : []),
    ],
    status: "passed",
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
