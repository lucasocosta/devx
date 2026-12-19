import { FALLBACK_COPILOT_MODELS } from "./copilot-runtime.js";
export class MockAgentRuntime {
    name = "mock-deterministic";
    scriptMode = "mock";
    calls = [];
    scripts;
    defaultDelayMs;
    models;
    constructor(options = {}) {
        this.scripts = options.scripts ?? {};
        this.defaultDelayMs = options.defaultDelayMs ?? 0;
        this.models = options.models ?? FALLBACK_COPILOT_MODELS;
    }
    async listModels() {
        return [...this.models];
    }
    async executeStage(request) {
        this.calls.push(request);
        const attemptKey = `${request.stageId}#${request.attempt}`;
        const qualifiedAttemptKey = `${request.workflowId}:${attemptKey}`;
        const qualifiedStageKey = `${request.workflowId}:${request.stageId}`;
        const handler = (request.callPath ? this.scripts[request.callPath] : undefined) ??
            this.scripts[qualifiedAttemptKey] ??
            this.scripts[qualifiedStageKey] ??
            this.scripts[attemptKey] ??
            this.scripts[request.stageId];
        const scopeToken = request.callPath ?? `${request.workflowId}-${request.stageId}-${request.attempt}`;
        const behavior = handler
            ? typeof handler === "function"
                ? await handler(request)
                : handler
            : buildDefaultMockBehavior(request);
        const delayMs = behavior.delayMs ?? this.defaultDelayMs;
        const invokedSkills = new Set(request.requiredSkills.map((s) => s.metadata.name));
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
            const tool = behavior.tools[i];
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
            if (delayMs > 0)
                await sleep(delayMs);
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
            if (delayMs > 0)
                await sleep(delayMs);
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
            if (delayMs > 0)
                await sleep(delayMs);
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
function buildDefaultMockBehavior(request) {
    const skillsLabel = request.requiredSkills.map((s) => s.metadata.name).join(", ") || "nenhuma";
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
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
//# sourceMappingURL=mock-runtime.js.map