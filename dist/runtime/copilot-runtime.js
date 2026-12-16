import { CopilotClient, approveAll, } from "@microsoft/copilot-sdk";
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
export function buildCopilotSessionOptions(request, options = {}) {
    const requiredSkillNames = request.requiredSkills.map((s) => s.metadata.name);
    const effectiveModel = request.model ?? request.agent.model ?? options.defaultModel;
    const requested = request.reasoningEffort ?? request.agent.reasoning_effort;
    const reasoningEffort = requested === "auto" ? undefined : requested;
    const primaryAgentConfig = mapAgentToCopilotCustomAgent({ ...request.agent, reasoning_effort: reasoningEffort }, requiredSkillNames, effectiveModel);
    const subagentConfigs = request.subagents.map((sub) => mapAgentToCopilotCustomAgent(sub, sub.default_skills));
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
    constructor(options = {}) {
        this.options = options;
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
        const sessionOptions = buildCopilotSessionOptions(request, {
            defaultModel: this.options.defaultModel,
            permissionHandler: this.options.permissionHandler,
        });
        const session = await client.createSession(sessionOptions);
        const invokedSkills = new Set(request.requiredSkills.map((s) => s.metadata.name));
        const toolStarts = new Map();
        const seenUsageIds = new Set();
        let streamedOutput = "";
        let sessionError;
        const onEvent = (event) => {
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
                    const args = sanitizeToolArgs(event.data.arguments);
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
                    const rawDetailed = event.data.result?.detailedContent ??
                        event.data.result?.content ??
                        event.data.error?.message;
                    const detailedOutput = typeof rawDetailed === "string" && rawDetailed.trim()
                        ? truncateOutput(rawDetailed, 8_000)
                        : undefined;
                    const resultSummary = summarizeToolResult(event.data.success, event.data.result?.content, fileEdits, event.data.error?.message);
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
                        error: event.data.error?.message,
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
                        error: event.data.error,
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
                case "session.error": {
                    if (event.agentId)
                        break;
                    sessionError = event.data.message;
                    break;
                }
                default:
                    break;
            }
        };
        const timeoutMs = request.timeoutMs ?? this.options.stageTimeoutMs ?? stageTimeout();
        let unsubscribe;
        const abort = () => { void session.abort().catch(() => { }); };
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
        }
        catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            const timedOut = /timeout|timed out/i.test(message);
            if (timedOut)
                await session.abort?.().catch(() => { });
            return {
                status: "failed",
                output: streamedOutput,
                invokedSkills: Array.from(invokedSkills),
                error: timedOut
                    ? `Tempo limite de ${timeoutMs} ms excedido na etapa "${request.stageId}". Ajuste DEVX_STAGE_TIMEOUT_MS.`
                    : message,
            };
        }
        finally {
            request.signal?.removeEventListener("abort", abort);
            try {
                unsubscribe?.();
            }
            finally {
                await session.disconnect().catch(() => { });
            }
        }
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