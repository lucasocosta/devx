import { CopilotClient, approveAll, defineTool, } from "@microsoft/copilot-sdk";
import { MCP_ENV_PLACEHOLDER, READ_ONLY_BUILTIN_TOOLS, } from "../core/schemas.js";
import { extractLegacyStatus } from "../core/verdict.js";
import { resolveMcpServerForSdk } from "../core/mcp-registry.js";
import { LocalScriptExecutor } from "../core/script-executor.js";
import { buildToolJsonSchema, toolIdError, validateToolArguments } from "../core/tool-registry.js";
const standardEfforts = {
    supportsReasoningEffort: true,
    supportedReasoningEfforts: ["low", "medium", "high"],
    defaultReasoningEffort: "medium",
};
const extendedEfforts = {
    ...standardEfforts,
    supportedReasoningEfforts: [...standardEfforts.supportedReasoningEfforts, "xhigh"],
};
export const FALLBACK_COPILOT_MODELS = [
    { id: "claude-sonnet-4.5", name: "Claude Sonnet 4.5", vendor: "Anthropic", maxContextWindowTokens: 200_000, ...standardEfforts },
    { id: "claude-opus-4.5", name: "Claude Opus 4.5", vendor: "Anthropic", maxContextWindowTokens: 200_000, ...standardEfforts },
    { id: "gpt-5.4", name: "GPT-5.4", vendor: "OpenAI", maxContextWindowTokens: 256_000, ...extendedEfforts },
    { id: "gpt-6-luna", name: "GPT-6 Luna", vendor: "OpenAI", maxContextWindowTokens: 256_000, ...extendedEfforts },
    { id: "gpt-5-mini", name: "GPT-5 mini", vendor: "OpenAI", maxContextWindowTokens: 128_000, supportsReasoningEffort: false },
];
export function mapAgentToCopilotCustomAgent(agent, preloadSkillNames, modelOverride) {
    return {
        name: agent.id,
        displayName: agent.name,
        description: agent.description,
        prompt: agent.prompt,
        tools: agent.tools ? [...agent.tools] : null,
        skills: preloadSkillNames.length > 0 ? preloadSkillNames : undefined,
        model: modelOverride ?? agent.model,
        ...(agent.reasoning_effort && { reasoningEffort: agent.reasoning_effort }),
        maxToolTurns: agent.max_tool_turns,
    };
}
function combineAbortSignals(a, b) {
    if (a && b)
        return AbortSignal.any([a, b]);
    return a ?? b;
}
/**
 * Wraps a declarative TOML script tool into a Copilot SDK 2.0 Tool definition
 * backed by the injected ScriptExecutor (so mock/replay/timeout/env isolation apply).
 */
export function createCopilotScriptTool(tool, ctx) {
    const error = toolIdError(tool.id);
    if (error)
        throw new Error(error);
    return defineTool(tool.id, {
        title: tool.title ?? tool.id,
        description: tool.description,
        parameters: buildToolJsonSchema(tool),
        exposure: ctx.exposure,
        defer: "never",
        ...(tool.read_only ? { idempotent: true } : {}),
        handler: async (rawArgs, invocation) => {
            const validation = validateToolArguments(tool, rawArgs);
            if (!validation.ok) {
                return {
                    resultType: "failure",
                    textResultForLlm: validation.error,
                    error: validation.error,
                };
            }
            const signal = combineAbortSignals(ctx.signal, invocation?.signal);
            if (signal?.aborted) {
                return {
                    resultType: "failure",
                    textResultForLlm: `Execução da tool "${tool.id}" cancelada.`,
                    error: "Execução cancelada.",
                };
            }
            const reportProgress = (message) => {
                try {
                    if (typeof invocation?.reportProgress !== "function")
                        return;
                    void Promise.resolve(invocation.reportProgress(message)).catch(() => { });
                }
                catch {
                    // Ignora falhas de reportProgress (opcional/experimental no SDK)
                }
            };
            const effectiveAgentId = invocation?.agentId ?? ctx.agentId;
            const stdinPayload = JSON.stringify({
                kind: "tool",
                toolId: tool.id,
                workflowId: ctx.workflowId,
                stageId: ctx.stageId,
                agentId: effectiveAgentId,
                workingDirectory: ctx.workingDirectory,
                args: validation.value,
            });
            reportProgress(`Executando tool "${tool.id}"...`);
            try {
                const res = await ctx.scriptExecutor.execute({
                    label: `tool:${tool.id}`,
                    command: tool.command,
                    script: tool.script,
                    scriptRoot: ctx.scriptRoot,
                    args: tool.args,
                    workingDirectory: ctx.workingDirectory,
                    stdin: stdinPayload,
                    timeoutMs: tool.timeout_ms,
                    allowEnv: tool.env,
                    extraEnv: {
                        DEVX_TOOL_ID: tool.id,
                        DEVX_WORKFLOW_ID: ctx.workflowId,
                        DEVX_STAGE_ID: ctx.stageId,
                        DEVX_AGENT_ID: effectiveAgentId,
                    },
                    signal,
                });
                if (res.timedOut) {
                    reportProgress(`Tool "${tool.id}" excedeu o tempo limite.`);
                    const msg = res.error ?? `Tool "${tool.id}" excedeu o limite de ${tool.timeout_ms}ms.`;
                    return {
                        resultType: "timeout",
                        textResultForLlm: msg,
                        error: msg,
                    };
                }
                if (res.aborted || signal?.aborted) {
                    reportProgress(`Tool "${tool.id}" cancelada.`);
                    const message = `Execução da tool "${tool.id}" cancelada.`;
                    return { resultType: "failure", textResultForLlm: message, error: message };
                }
                if (res.error || res.exitCode !== 0) {
                    reportProgress(`Tool "${tool.id}" falhou.`);
                    const detail = [
                        res.error,
                        res.stderr.trim() ? `stderr:\n${res.stderr.trim()}` : "",
                        res.stdout.trim() ? `stdout:\n${res.stdout.trim()}` : "",
                    ]
                        .filter(Boolean)
                        .join("\n\n");
                    const message = detail || `Tool "${tool.id}" falhou (exit ${res.exitCode ?? "null"}).`;
                    return {
                        resultType: "failure",
                        textResultForLlm: message,
                        error: res.error ?? message,
                    };
                }
                reportProgress(`Tool "${tool.id}" concluída.`);
                const out = res.stdout.trim();
                return out || "ok";
            }
            catch (err) {
                reportProgress(`Tool "${tool.id}" falhou.`);
                const message = err instanceof Error ? err.message : String(err);
                return {
                    resultType: "failure",
                    textResultForLlm: `Erro ao executar tool "${tool.id}": ${message}`,
                    error: message,
                };
            }
        },
    });
}
/**
 * Pure builder translating a workflow stage + lazily loaded agents/skills into
 * Microsoft Copilot SDK 2.0 CreateSessionOptions.
 *
 * Exported directly so unit/contract tests can verify exact SDK 2.0 option mapping
 * in milliseconds without spawning the CLI runtime.
 */
export function buildCopilotSessionOptions(request, options = {}) {
    const requiredSkillNames = request.requiredSkills.map((s) => s.metadata.name);
    const effectiveModel = request.model ?? request.agent.model ?? options.defaultModel;
    const requested = request.reasoningEffort ?? request.agent.reasoning_effort;
    const reasoningEffort = requested === "auto" ? undefined : requested;
    const effectiveMaxToolTurns = request.maxToolTurns ?? request.agent.max_tool_turns;
    const primaryAgentConfig = mapAgentToCopilotCustomAgent({
        ...request.agent,
        reasoning_effort: reasoningEffort,
        ...(effectiveMaxToolTurns !== undefined ? { max_tool_turns: effectiveMaxToolTurns } : {}),
    }, requiredSkillNames, effectiveModel);
    const subagentConfigs = request.subagents.map((sub) => mapAgentToCopilotCustomAgent(sub, sub.default_skills));
    const readOnlyStrict = Boolean(request.readOnlyStrict);
    const effectiveSubagentConfigs = readOnlyStrict ? [] : subagentConfigs;
    const seenToolIds = new Set();
    const customTools = [];
    if (!readOnlyStrict) {
        for (const tool of request.customTools ?? []) {
            if (seenToolIds.has(tool.id))
                continue;
            seenToolIds.add(tool.id);
            customTools.push(tool);
        }
    }
    let toolDefs;
    if (customTools.length > 0) {
        const customToolIds = customTools.map((t) => t.id);
        const isRestrictedAgent = Array.isArray(primaryAgentConfig.tools);
        const exposure = isRestrictedAgent ? "explicit" : "automatic";
        if (isRestrictedAgent && primaryAgentConfig.tools) {
            primaryAgentConfig.tools = Array.from(new Set([...primaryAgentConfig.tools, ...customToolIds]));
        }
        const executor = request.scriptExecutor ?? new LocalScriptExecutor();
        toolDefs = customTools.map((tool) => createCopilotScriptTool(tool, {
            workingDirectory: request.sandbox.workingDirectory,
            scriptRoot: request.customToolScriptRoots?.[tool.id],
            workflowId: request.workflowId,
            stageId: request.stageId,
            agentId: request.agent.id,
            exposure,
            scriptExecutor: executor,
            signal: request.signal,
        }));
    }
    const mcpEntries = readOnlyStrict ? [] : Object.entries(request.mcpServers ?? {});
    if (mcpEntries.length > 0) {
        const resolvedMcp = {};
        for (const [serverId, serverDef] of mcpEntries) {
            resolvedMcp[serverId] = resolveMcpServerForSdk(serverId, serverDef, {
                workingDirectory: request.sandbox.workingDirectory,
                sourceEnv: options.sourceEnv,
            });
        }
        primaryAgentConfig.mcpServers = resolvedMcp;
        if (primaryAgentConfig.tools) {
            const allowed = new Set(primaryAgentConfig.tools);
            for (const [id, server] of mcpEntries) {
                for (const tool of server.tools ?? ["*"])
                    allowed.add(`${id}/${tool}`);
            }
            primaryAgentConfig.tools = [...allowed];
        }
    }
    for (const agent of [primaryAgentConfig, ...effectiveSubagentConfigs]) {
        if (agent.tools)
            agent.tools = agent.tools.filter(name => name !== "ask_user");
    }
    let readOnlyAllowedTools;
    if (readOnlyStrict) {
        const baseAllowed = (primaryAgentConfig.tools ?? []).filter((name) => READ_ONLY_BUILTIN_TOOLS.has(name));
        if (!baseAllowed.length)
            throw new Error("Branch somente leitura exige ferramentas de leitura explícitas.");
        readOnlyAllowedTools = Array.from(new Set(baseAllowed));
        primaryAgentConfig.tools = [...readOnlyAllowedTools];
    }
    else if (request.askUser && request.onUserInputRequest && Array.isArray(primaryAgentConfig.tools)) {
        primaryAgentConfig.tools = Array.from(new Set([...primaryAgentConfig.tools, "ask_user"]));
    }
    let sdkUserInputHandler;
    if (!readOnlyStrict && request.askUser && request.onUserInputRequest) {
        const callback = request.onUserInputRequest;
        sdkUserInputHandler = async (sdkReq) => {
            const choices = Array.isArray(sdkReq.choices) && sdkReq.choices.length > 0
                ? sdkReq.choices
                : undefined;
            const allowFreeform = sdkReq.allowFreeform !== false;
            const res = await callback({
                question: sdkReq.question,
                ...(choices ? { choices } : {}),
                allowFreeform,
                requestId: sdkReq.requestId,
            });
            if (res.cancelled) {
                throw new Error("Pergunta ao usuário cancelada.");
            }
            return {
                answer: res.answer,
                wasFreeform: res.wasFreeform,
            };
        };
    }
    const effectivePermissionHandler = readOnlyStrict
        ? (permReq) => {
            if (permReq.kind === "read") {
                return { kind: "approved" };
            }
            return { kind: "denied-by-rules", rules: [] };
        }
        : (options.permissionHandler ?? approveAll);
    const readOnlyToolSet = readOnlyAllowedTools
        ? new Set([...readOnlyAllowedTools, ...(request.optionalSkillIds.length > 0 ? ["skill"] : [])])
        : undefined;
    const readOnlyAvailableTools = readOnlyAllowedTools
        ? [
            ...readOnlyAllowedTools.map((name) => `builtin:${name}`),
            ...(request.optionalSkillIds.length > 0 ? ["builtin:skill"] : []),
        ]
        : undefined;
    const sessionTools = readOnlyAvailableTools
        ? { availableTools: readOnlyAvailableTools }
        : toolDefs && toolDefs.length > 0
            ? { definitions: toolDefs }
            : undefined;
    const { backgroundCompactionThreshold, bufferExhaustionThreshold } = request.infiniteSessions ?? {};
    if (backgroundCompactionThreshold !== undefined && bufferExhaustionThreshold !== undefined &&
        backgroundCompactionThreshold >= bufferExhaustionThreshold) {
        throw new RangeError("backgroundCompactionThreshold deve ser menor que bufferExhaustionThreshold.");
    }
    const infiniteSessions = request.infiniteSessions
        ? {
            ...(request.infiniteSessions.enabled !== undefined
                ? { enabled: request.infiniteSessions.enabled }
                : {}),
            ...(request.infiniteSessions.backgroundCompactionThreshold !== undefined
                ? { backgroundCompactionThreshold: request.infiniteSessions.backgroundCompactionThreshold }
                : {}),
            ...(request.infiniteSessions.bufferExhaustionThreshold !== undefined
                ? { bufferExhaustionThreshold: request.infiniteSessions.bufferExhaustionThreshold }
                : {}),
        }
        : undefined;
    const hasInfiniteSessions = Boolean(infiniteSessions && Object.keys(infiniteSessions).length > 0);
    return {
        events: { streaming: true },
        clientName: "devx-harness",
        model: effectiveModel,
        ...(reasoningEffort && { reasoningEffort }),
        ...(effectiveMaxToolTurns !== undefined ? { execution: { maxToolTurns: effectiveMaxToolTurns } } : {}),
        ...(hasInfiniteSessions ? { state: { infiniteSessions } } : {}),
        workingDirectory: request.sandbox.workingDirectory,
        enableConfigDiscovery: false,
        agents: {
            definitions: [primaryAgentConfig, ...effectiveSubagentConfigs],
            selected: request.agent.id,
            includedBuiltinAgents: [],
        },
        ...(sessionTools ? { tools: sessionTools } : {}),
        skills: {
            enabled: true,
            includedBuiltinSkills: [],
            provider: request.skillProvider,
        },
        permissions: {
            onRequest: effectivePermissionHandler,
        },
        ...(readOnlyToolSet
            ? {
                hooks: {
                    handlers: {
                        onPreToolUse(input) {
                            if (!readOnlyToolSet.has(input.toolName)) {
                                return { permissionDecision: "deny" };
                            }
                        },
                    },
                },
            }
            : sdkUserInputHandler
                ? {
                    hooks: {
                        handlers: {
                            onPreToolUse(input, invocation) {
                                if (input.toolName === "ask_user" && (input.agentId || input.parentAgentId || input.sessionId !== invocation.sessionId)) {
                                    return { permissionDecision: "deny" };
                                }
                            },
                        },
                    },
                    interaction: {
                        askUserVariant: "legacy",
                        onUserInputRequest: sdkUserInputHandler,
                    },
                }
                : {}),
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
                customTools.length > 0
                    ? `Tools customizadas disponíveis nesta etapa: ${customTools.map((t) => t.id).join(", ")}.`
                    : "",
                sdkUserInputHandler
                    ? "A ferramenta nativa `ask_user` está disponível nesta etapa para esclarecer dúvidas reais ou solicitar decisões/dispensas ao usuário sem inventar respostas."
                    : "",
                mcpEntries.length > 0
                    ? `Servidores MCP configurados nesta etapa: ${mcpEntries.map(([id]) => id).join(", ")}.`
                    : "",
                request.projectContext?.promptBlock ? `\n${request.projectContext.promptBlock}` : "",
            ]
                .filter(Boolean)
                .join("\n"),
        },
    };
}
function stageTimeout() {
    const ms = Number(process.env.DEVX_STAGE_TIMEOUT_MS);
    return Number.isSafeInteger(ms) && ms > 0 && ms <= 2_147_483_647 ? ms : 600_000;
}
export class CopilotSdkRuntime {
    name = "copilot-sdk-2.0";
    options;
    client;
    stopping;
    active = new Set();
    activeSessions = new Map();
    constructor(options = {}) {
        this.options = options;
    }
    async steer(targetKey, prompt) {
        const entry = this.activeSessions.get(targetKey);
        if (!entry || entry.lifetime.signal.aborted)
            return false;
        if (typeof entry.session.send !== "function")
            return false;
        const { signal } = entry.lifetime;
        let close;
        const closed = new Promise((resolve) => { close = () => resolve(false); });
        signal.addEventListener("abort", close, { once: true });
        try {
            return await Promise.race([
                closed,
                entry.session.send({ prompt, mode: "immediate" }).then(() => !signal.aborted),
            ]);
        }
        catch {
            return false;
        }
        finally {
            signal.removeEventListener("abort", close);
        }
    }
    async connect() {
        const client = this.options.clientFactory
            ? this.options.clientFactory()
            : new CopilotClient(this.options.clientOptions ?? { mode: "coding-agent" });
        try {
            await client.start();
            return client;
        }
        catch (error) {
            await client.stop().catch(() => { });
            throw error;
        }
    }
    async withClient(operation) {
        while (this.stopping)
            await this.stopping;
        const ready = this.client ??= this.connect().catch((error) => {
            this.client = undefined;
            throw error;
        });
        const pending = ready.then(operation);
        this.active.add(pending);
        try {
            return await pending;
        }
        finally {
            this.active.delete(pending);
        }
    }
    start() {
        return this.withClient(async () => { });
    }
    async listModels() {
        const models = await this.withClient((client) => client.listModels());
        return models.map((m) => ({
            id: m.id,
            name: m.name || m.id,
            vendor: m.vendor,
            supportsReasoningEffort: m.capabilities?.supports?.reasoningEffort ?? Boolean(m.supportedReasoningEfforts?.length),
            supportedReasoningEfforts: m.supportedReasoningEfforts,
            defaultReasoningEffort: m.defaultReasoningEffort,
            maxContextWindowTokens: typeof m.capabilities?.limits?.max_context_window_tokens === "number" &&
                m.capabilities.limits.max_context_window_tokens > 0
                ? m.capabilities.limits.max_context_window_tokens
                : undefined,
        }));
    }
    executeStage(request) {
        return this.withClient((client) => this.runSession(client, request));
    }
    async runSession(client, request) {
        request.signal?.throwIfAborted();
        const toolsController = new AbortController();
        const activeTimeoutMs = request.timeoutMs ?? this.options.stageTimeoutMs ?? stageTimeout();
        const humanWaitBudgetMs = request.userInputTimeoutMs ?? 1_800_000;
        let remainingActiveMs = activeTimeoutMs;
        let remainingHumanMs = humanWaitBudgetMs;
        let activeStartedAt;
        let humanStartedAt;
        let activeHandle;
        let humanHandle;
        let activeTimedOut = false;
        let humanTimedOut = false;
        let waiting = 0;
        let inputFailure;
        let rejectRun;
        const interrupted = new Promise((_, reject) => { rejectRun = reject; });
        let activeSession;
        let activeSteeringEntry;
        const deactivateSteering = () => {
            if (activeSteeringEntry) {
                activeSteeringEntry.lifetime.abort();
            }
            if (request.steeringKey && this.activeSessions.get(request.steeringKey) === activeSteeringEntry) {
                this.activeSessions.delete(request.steeringKey);
            }
        };
        const interrupt = (reason) => {
            if (toolsController.signal.aborted)
                return;
            deactivateSteering();
            rejectRun(reason);
            toolsController.abort(reason);
            void activeSession?.abort?.().catch(() => { });
        };
        const clearTimers = () => {
            if (activeHandle)
                clearTimeout(activeHandle);
            if (humanHandle)
                clearTimeout(humanHandle);
            activeHandle = undefined;
            humanHandle = undefined;
        };
        const startActiveTimer = () => {
            if (activeHandle || activeTimedOut || humanTimedOut)
                return;
            activeStartedAt = Date.now();
            activeHandle = setTimeout(() => {
                activeTimedOut = true;
                interrupt(new Error("Timeout"));
            }, Math.max(1, remainingActiveMs));
        };
        const pauseActiveForHuman = () => {
            if (activeHandle) {
                clearTimeout(activeHandle);
                activeHandle = undefined;
            }
            if (activeStartedAt !== undefined) {
                remainingActiveMs = Math.max(0, remainingActiveMs - (Date.now() - activeStartedAt));
                activeStartedAt = undefined;
            }
            if (!humanHandle && !activeTimedOut && !humanTimedOut) {
                humanStartedAt = Date.now();
                humanHandle = setTimeout(() => {
                    humanTimedOut = true;
                    inputFailure = "failed";
                    interrupt(new Error("Timeout"));
                }, Math.max(1, remainingHumanMs));
            }
        };
        const resumeActiveAfterHuman = () => {
            if (humanHandle) {
                clearTimeout(humanHandle);
                humanHandle = undefined;
            }
            if (humanStartedAt !== undefined) {
                remainingHumanMs = Math.max(0, remainingHumanMs - (Date.now() - humanStartedAt));
                humanStartedAt = undefined;
            }
            if (!activeTimedOut && !humanTimedOut) {
                startActiveTimer();
            }
        };
        const wrappedUserInput = request.askUser && request.onUserInputRequest
            ? async (userReq) => {
                const signal = toolsController.signal;
                signal.throwIfAborted();
                if (++waiting === 1)
                    pauseActiveForHuman();
                try {
                    const answer = await Promise.race([
                        request.onUserInputRequest({
                            ...userReq, signal, question: redact(userReq.question),
                            ...(userReq.choices ? { choices: userReq.choices.map(redact) } : {}),
                        }),
                        interrupted,
                    ]);
                    signal.throwIfAborted();
                    if (answer.cancelled) {
                        inputFailure = "cancelled";
                        throw new Error("Pergunta ao usuário cancelada.");
                    }
                    return answer;
                }
                catch (error) {
                    if (!signal.aborted) {
                        inputFailure ??= "failed";
                        interrupt(error);
                    }
                    throw error;
                }
                finally {
                    if (--waiting === 0 && !signal.aborted)
                        resumeActiveAfterHuman();
                }
            }
            : request.onUserInputRequest;
        const sessionOptions = buildCopilotSessionOptions({
            ...request,
            onUserInputRequest: wrappedUserInput,
            signal: combineAbortSignals(request.signal, toolsController.signal),
        }, {
            defaultModel: this.options.defaultModel,
            permissionHandler: this.options.permissionHandler,
        });
        // O SDK pode repetir URLs, argumentos ou cabeçalhos em diagnósticos.
        const secrets = new Set();
        for (const match of JSON.stringify(request.mcpServers ?? {}).matchAll(MCP_ENV_PLACEHOLDER)) {
            const value = process.env[match[1]];
            if (value)
                secrets.add(value);
        }
        const values = [...secrets].sort((a, b) => b.length - a.length);
        const redact = (message) => values.reduce((text, secret) => text.replaceAll(secret, "[oculto]"), message);
        let sessionMode = "fresh";
        let sessionFallbackReason;
        if (request.resumeSessionId && !request.readOnlyStrict && typeof client.resumeSession === "function") {
            try {
                const { sessionId: _omitId, name: _omitName, cloud: _omitCloud, filesystem: _omitFs, instructions: _omitInst, ...baseOptions } = sessionOptions;
                const resumeOptions = {
                    ...baseOptions,
                    continuePendingWork: false,
                };
                activeSession = await client.resumeSession(request.resumeSessionId, resumeOptions);
                sessionMode = "resumed";
            }
            catch (resumeErr) {
                sessionMode = "resumed_fallback";
                const rawReason = resumeErr instanceof Error ? resumeErr.message : String(resumeErr);
                sessionFallbackReason = redact(rawReason).replaceAll(request.resumeSessionId, "[sessão]");
            }
        }
        if (!activeSession)
            request.signal?.throwIfAborted();
        const session = activeSession ??
            (await client.createSession(sessionOptions).catch((error) => {
                if (!values.length)
                    throw error;
                throw new Error(redact(error instanceof Error ? error.message : String(error)));
            }));
        activeSession = session;
        const invokedSkills = new Set(request.requiredSkills.map((s) => s.metadata.name));
        const toolStarts = new Map();
        const seenUsageIds = new Set();
        let streamedOutput = "";
        let sessionError;
        const onEvent = (event) => {
            if (toolsController.signal.aborted)
                return;
            const now = event.timestamp || new Date().toISOString();
            switch (event.type) {
                case "assistant.message_delta": {
                    if (event.agentId)
                        break;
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
                    if (event.agentId)
                        break;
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
                    const args = event.data.toolName === "ask_user" ? undefined : sanitizeToolArgs(event.data.arguments);
                    toolStarts.set(event.data.toolCallId, {
                        name: event.data.toolName,
                        startedAtMs: Date.now(),
                    });
                    request.emit({
                        type: "tool.started",
                        timestamp: now,
                        stageId: request.stageId,
                        agentId: event.agentId ?? request.agent.id,
                        toolCallId: event.data.toolCallId,
                        toolName: event.data.toolName,
                        toolTitle: event.data.toolTitle,
                        args,
                        argsSummary: args === undefined ? undefined : summarizeArgs(args),
                        displayCommand: event.data.shellToolInfo?.displayCommand,
                        readOnly: event.data.readOnly,
                        mcpServer: event.data.mcpServerDisplayName ?? event.data.mcpServerName,
                    });
                    break;
                }
                case "tool.execution_complete": {
                    const started = toolStarts.get(event.data.toolCallId);
                    toolStarts.delete(event.data.toolCallId);
                    const durationMs = started ? Math.max(0, Date.now() - started.startedAtMs) : undefined;
                    const fileEdits = event.data.fileEdits?.map((e) => ({
                        kind: String(e.kind),
                        path: e.path,
                    }));
                    const toolError = event.data.error?.message ? redact(event.data.error.message) : undefined;
                    const rawDetailed = started?.name === "ask_user" ? undefined :
                        event.data.result?.detailedContent ??
                            event.data.result?.content ??
                            toolError;
                    const detailedOutput = typeof rawDetailed === "string" && rawDetailed.trim()
                        ? truncateOutput(redact(rawDetailed), 8_000)
                        : undefined;
                    const resultSummary = summarizeToolResult(event.data.success, started?.name !== "ask_user" && event.data.result?.content ? redact(event.data.result.content) : undefined, fileEdits, toolError);
                    request.emit({
                        type: "tool.completed",
                        timestamp: now,
                        stageId: request.stageId,
                        agentId: event.agentId ?? request.agent.id,
                        toolCallId: event.data.toolCallId,
                        toolName: started?.name ?? "ferramenta",
                        success: event.data.success,
                        durationMs,
                        resultSummary,
                        detailedOutput,
                        fileEdits,
                        error: toolError,
                    });
                    break;
                }
                case "session.usage_info": {
                    if (Number.isFinite(event.data.currentTokens) && event.data.currentTokens >= 0 &&
                        Number.isFinite(event.data.tokenLimit) &&
                        event.data.tokenLimit > 0) {
                        request.emit({
                            type: "context.updated",
                            timestamp: now,
                            stageId: request.stageId,
                            agentId: event.agentId ?? request.agent.id,
                            currentTokens: event.data.currentTokens,
                            tokenLimit: event.data.tokenLimit,
                            systemTokens: event.data.systemTokens,
                            toolDefinitionsTokens: event.data.toolDefinitionsTokens,
                            conversationTokens: event.data.conversationTokens,
                            messagesLength: event.data.messagesLength,
                        });
                    }
                    break;
                }
                case "session.compaction_complete": {
                    request.emit({
                        type: "context.compacted",
                        timestamp: now,
                        stageId: request.stageId,
                        agentId: event.agentId ?? request.agent.id,
                        currentTokens: event.data.postCompactionTokens,
                        tokenLimit: event.data.targetPromptTokenLimit,
                        conversationTokens: event.data.conversationTokens,
                        systemTokens: event.data.systemTokens,
                        success: event.data.success,
                        error: event.data.error ? redact(event.data.error) : undefined,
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
                        toolCallId: event.data.toolCallId,
                        displayName: event.data.agentDisplayName,
                    });
                    break;
                }
                case "subagent.failed":
                case "subagent.completed": {
                    request.emit({
                        type: "subagent.completed",
                        timestamp: now,
                        stageId: request.stageId,
                        agentName: event.data.agentName,
                        toolCallId: event.data.toolCallId,
                        success: event.type === "subagent.completed" && !event.data.cancelled,
                    });
                    break;
                }
                case "assistant.usage": {
                    const usageId = event.data.accounting?.usageId || event.data.apiCallId || event.id;
                    const sourceSessionId = event.data.accounting?.sourceSessionId || session.sessionId;
                    if (usageId) {
                        const key = JSON.stringify([sourceSessionId, usageId]);
                        if (seenUsageIds.has(key))
                            break;
                        seenUsageIds.add(key);
                    }
                    const nanoAiu = event.data.copilotUsage?.totalNanoAiu;
                    const aiCredits = typeof nanoAiu === "number" && Number.isFinite(nanoAiu) && nanoAiu >= 0
                        ? nanoAiu / 1_000_000_000
                        : undefined;
                    const aiCreditsStatus = aiCredits === undefined ? "unavailable" : event.data.aiCreditsStatus ?? "complete";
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
                case "session.idle": {
                    if (event.agentId)
                        break;
                    deactivateSteering();
                    break;
                }
                case "session.error": {
                    if (event.agentId)
                        break;
                    deactivateSteering();
                    sessionError = redact(event.data.message);
                    break;
                }
                default:
                    break;
            }
        };
        const timeoutMs = activeTimeoutMs;
        const sdkTimeoutMs = request.askUser && request.onUserInputRequest
            ? Math.min(2_147_483_647, activeTimeoutMs + humanWaitBudgetMs)
            : activeTimeoutMs;
        let unsubscribe;
        const abort = () => interrupt(request.signal?.reason);
        request.signal?.addEventListener("abort", abort, { once: true });
        let result;
        let sessionDetached = false;
        try {
            unsubscribe = session.on(onEvent);
            request.signal?.throwIfAborted();
            if (request.askUser && request.onUserInputRequest) {
                startActiveTimer();
            }
            if (request.steeringKey) {
                activeSteeringEntry = { session, lifetime: new AbortController() };
                this.activeSessions.set(request.steeringKey, activeSteeringEntry);
            }
            const response = await Promise.race([
                interrupted,
                session.sendAndWait({ prompt: request.prompt }, sdkTimeoutMs),
            ]);
            deactivateSteering();
            if (waiting) {
                inputFailure = "failed";
                throw new Error("Sessão encerrada durante ask_user.");
            }
            toolsController.signal.throwIfAborted();
            const finalContent = response?.data.content ?? streamedOutput;
            if (sessionError || !finalContent.trim()) {
                result = {
                    status: "failed",
                    output: finalContent,
                    invokedSkills: Array.from(invokedSkills),
                    error: sessionError ?? "O agente não retornou uma resposta.",
                };
            }
            else {
                const explicitFail = !request.verdictSpec && extractLegacyStatus(finalContent) === "FAIL";
                result = {
                    status: explicitFail ? "failed" : "passed",
                    output: finalContent,
                    invokedSkills: Array.from(invokedSkills),
                    error: explicitFail ? "O agente informou falha na etapa (STATUS: FAIL)" : undefined,
                };
            }
        }
        catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            const timedOut = activeTimedOut || humanTimedOut || (!inputFailure && /timeout|timed out/i.test(message));
            if (timedOut || waiting)
                interrupt(err);
            result = {
                status: "failed",
                output: streamedOutput,
                invokedSkills: Array.from(invokedSkills),
                ...(inputFailure ? { userInputFailure: inputFailure } : {}),
                error: humanTimedOut
                    ? `Tempo limite de espera por resposta humana (${humanWaitBudgetMs} ms) excedido na etapa "${request.stageId}".`
                    : timedOut
                        ? `Tempo limite de ${timeoutMs} ms excedido na etapa "${request.stageId}". Ajuste DEVX_STAGE_TIMEOUT_MS.`
                        : redact(message),
            };
        }
        finally {
            deactivateSteering();
            clearTimers();
            if (waiting)
                interrupt(new Error("Sessão encerrada."));
            toolsController.abort();
            request.signal?.removeEventListener("abort", abort);
            try {
                unsubscribe?.();
            }
            finally {
                try {
                    await session.disconnect();
                    sessionDetached = true;
                }
                catch {
                    sessionDetached = false;
                }
            }
        }
        return {
            ...result,
            sdkSessionId: session.sessionId,
            sessionMode,
            ...(sessionFallbackReason ? { sessionFallbackReason } : {}),
            sessionDetached,
        };
    }
    async stop() {
        if (this.stopping)
            return this.stopping;
        if (!this.client)
            return;
        this.stopping = this.closeClient().finally(() => { this.stopping = undefined; });
        return this.stopping;
    }
    async closeClient() {
        await Promise.allSettled(this.active);
        const client = await this.client;
        this.client = undefined;
        const errors = await client?.stop();
        if (errors?.length)
            throw new AggregateError(errors, "Erro ao encerrar o cliente Copilot.");
    }
}
function summarizeArgs(args) {
    try {
        const raw = JSON.stringify(args);
        return raw.length > 90 ? `${raw.slice(0, 87)}...` : raw;
    }
    catch {
        return "[args]";
    }
}
function sanitizeToolArgs(value, depth = 0) {
    if (value === null || value === undefined)
        return value;
    if (typeof value === "string") {
        return value.length > 400 ? `${value.slice(0, 397)}...` : value;
    }
    if (typeof value === "number" || typeof value === "boolean")
        return value;
    if (depth >= 3)
        return "[...]";
    if (Array.isArray(value)) {
        return value.slice(0, 20).map((item) => sanitizeToolArgs(item, depth + 1));
    }
    if (typeof value === "object") {
        const out = {};
        const entries = Object.entries(value).slice(0, 16);
        for (const [k, v] of entries) {
            out[k] = /password|passwd|secret|api[_-]?key|authorization|access[_-]?token|^token$/i.test(k)
                ? "[redacted]" : sanitizeToolArgs(v, depth + 1);
        }
        return out;
    }
    return String(value);
}
function truncateOutput(text, maxChars) {
    if (text.length <= maxChars)
        return text;
    return `${text.slice(0, maxChars)}\n… (truncado, ${text.length} caracteres no total)`;
}
function summarizeToolResult(success, content, fileEdits, error) {
    if (!success) {
        return error ? error.replace(/\s+/g, " ").slice(0, 120) : "falhou";
    }
    if (fileEdits && fileEdits.length > 0) {
        return fileEdits.length === 1
            ? `${fileEdits[0].kind}: ${fileEdits[0].path}`
            : `${fileEdits.length} arquivos alterados`;
    }
    if (content) {
        const firstLine = content
            .split("\n")
            .map((l) => l.trim())
            .find((l) => l.length > 0);
        if (firstLine) {
            return firstLine.length > 120 ? `${firstLine.slice(0, 117)}...` : firstLine;
        }
    }
    return undefined;
}
//# sourceMappingURL=copilot-runtime.js.map