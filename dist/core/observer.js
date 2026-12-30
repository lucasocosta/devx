import { accumulateUsage, createEmptyUsageMetrics } from "./usage.js";
import { redactSecretsWithPatterns, redactSecretsInPayload } from "./redact.js";
const OBSERVER_KEEP_FIELDS = {
    type: true,
    timestamp: true,
    runId: true,
    workflowId: true,
    callPath: true,
    complexity: true,
    fromStage: true,
    resumedFromRunId: true,
    stageId: true,
    stageKind: true,
    agentId: true,
    reasoningEffort: true,
    status: true,
    verdict: true,
    verdictTarget: true,
    target: true,
    kind: true,
    action: true,
    aiCreditsStatus: true,
    usage: { aiCreditsStatus: true },
};
/**
 * Despachante resiliente de telemetria:
 * - traduz eventos do motor para eventos estruturados e redigidos de `RunObserver`;
 * - preserva ordem cronológica por observer sem bloquear o motor;
 * - isola erros (nunca derruba nem bloqueia o workflow);
 * - garante `flush()` com timeout protetor no encerramento.
 */
export class ObserverDispatcher {
    observers;
    workingDirectory;
    extraRedactPatterns;
    redactText;
    onWarning;
    flushTimeoutMs;
    queues = new Map();
    runId = "";
    workflowId = "";
    startedAtMs = 0;
    totalStages = 0;
    usage = createEmptyUsageMetrics();
    terminalEmitted = false;
    constructor(options) {
        this.observers = [...new Set(options.observers)];
        this.workingDirectory = options.workingDirectory;
        this.extraRedactPatterns = options.extraRedactPatterns;
        this.redactText = options.redactText;
        this.onWarning = options.onWarning ?? ((msg) => console.warn(msg));
        this.flushTimeoutMs = options.flushTimeoutMs ?? 5_000;
    }
    get active() {
        return this.observers.length > 0;
    }
    prepare(runId, workflowId) {
        this.runId = runId;
        this.workflowId = workflowId;
        this.startedAtMs = Date.now();
        this.terminalEmitted = false;
    }
    warn(observer, message, error) {
        try {
            const detail = error === undefined ? "" : ": " + (error instanceof Error ? error.message : String(error));
            const text = `[observer:${observer.name}] ${message}${detail}`;
            this.onWarning(redactSecretsWithPatterns(this.redactText?.(text) ?? text, this.extraRedactPatterns));
        }
        catch {
            // Um logger externo também pode falhar.
        }
    }
    dispatch(event) {
        if (!this.active)
            return;
        let sanitized;
        try {
            sanitized = redactSecretsInPayload(event, OBSERVER_KEEP_FIELDS, this.extraRedactPatterns, this.redactText);
        }
        catch (error) {
            for (const observer of this.observers)
                this.warn(observer, "Erro ao redigir evento", error);
            return;
        }
        for (const observer of this.observers) {
            const prev = this.queues.get(observer) ?? Promise.resolve();
            const next = prev.then(async () => {
                try {
                    await observer.onEvent(structuredClone(sanitized));
                }
                catch (err) {
                    this.warn(observer, `Erro ao processar evento "${sanitized.type}"`, err);
                }
            });
            this.queues.set(observer, next);
        }
    }
    onHarnessEvent(event) {
        if (!this.active || this.terminalEmitted)
            return;
        switch (event.type) {
            case "workflow.started": {
                this.runId = event.runId;
                this.workflowId = event.workflowId;
                this.startedAtMs = Date.parse(event.timestamp) || Date.now();
                this.totalStages = event.stages.length;
                this.usage = createEmptyUsageMetrics();
                this.terminalEmitted = false;
                this.dispatch({
                    type: "run.start",
                    timestamp: event.timestamp,
                    runId: this.runId,
                    workflowId: this.workflowId,
                    workingDirectory: this.workingDirectory,
                    workflowName: event.workflowName,
                    complexity: event.complexity,
                    task: event.task,
                    ...(event.fromStage ? { fromStage: event.fromStage } : {}),
                    ...(event.resumedInPlace ? { resumedInPlace: true } : {}),
                    ...(event.resumeCount ? { resumeCount: event.resumeCount } : {}),
                    ...(event.resumedFromRunId ? { resumedFromRunId: event.resumedFromRunId } : {}),
                });
                break;
            }
            case "stage.started": {
                if (!this.runId)
                    break;
                this.dispatch({
                    type: "stage.start",
                    timestamp: event.timestamp,
                    runId: this.runId,
                    workflowId: this.workflowId,
                    workingDirectory: this.workingDirectory,
                    ...(event.callPath ? { callPath: event.callPath } : {}),
                    stageId: event.stageId,
                    stageTitle: event.stageTitle,
                    ...(event.stageKind ? { stageKind: event.stageKind } : {}),
                    agentId: event.agentId,
                    attempt: event.attempt,
                    ...(event.model ? { model: event.model } : {}),
                    ...(event.reasoningEffort ? { reasoningEffort: event.reasoningEffort } : {}),
                });
                break;
            }
            case "stage.completed": {
                if (!this.runId)
                    break;
                const r = event.result;
                const callPath = event.callPath ?? r.callPath;
                this.dispatch({
                    type: "stage.complete",
                    timestamp: event.timestamp,
                    runId: this.runId,
                    workflowId: this.workflowId,
                    workingDirectory: this.workingDirectory,
                    ...(callPath ? { callPath } : {}),
                    stageId: r.stageId,
                    ...(r.stageKind ? { stageKind: r.stageKind } : {}),
                    agentId: r.agentId,
                    attempt: r.attempt,
                    status: r.status,
                    durationMs: r.durationMs,
                    ...(r.verdict ? { verdict: r.verdict } : {}),
                    ...(r.verdictTarget ? { verdictTarget: r.verdictTarget } : {}),
                    ...(r.error ? { error: r.error } : {}),
                });
                if (r.verdict && r.verdictTarget) {
                    this.dispatch({
                        type: "stage.verdict",
                        timestamp: event.timestamp,
                        runId: this.runId,
                        workflowId: this.workflowId,
                        workingDirectory: this.workingDirectory,
                        ...(callPath ? { callPath } : {}),
                        stageId: r.stageId,
                        attempt: r.attempt,
                        verdict: r.verdict,
                        target: r.verdictTarget,
                    });
                }
                break;
            }
            case "gate.resolved": {
                if (!this.runId)
                    break;
                this.dispatch({
                    type: "gate.decision",
                    timestamp: event.timestamp,
                    runId: this.runId,
                    workflowId: this.workflowId,
                    workingDirectory: this.workingDirectory,
                    ...(event.callPath ? { callPath: event.callPath } : {}),
                    stageId: event.stageId,
                    ...(event.kind ? { kind: event.kind } : {}),
                    action: event.decision.action,
                    ...(event.decision.feedback ? { feedback: event.decision.feedback } : {}),
                });
                break;
            }
            case "usage.recorded": {
                if (!this.runId)
                    break;
                this.usage = accumulateUsage(this.usage, event);
                this.dispatch({
                    type: "usage.recorded",
                    timestamp: event.timestamp,
                    runId: this.runId,
                    workflowId: this.workflowId,
                    workingDirectory: this.workingDirectory,
                    ...(event.callPath ? { callPath: event.callPath } : {}),
                    stageId: event.stageId,
                    agentId: event.agentId,
                    ...(event.model ? { model: event.model } : {}),
                    ...(event.aiCredits !== undefined ? { aiCredits: event.aiCredits } : {}),
                    aiCreditsStatus: event.aiCreditsStatus,
                    inputTokens: event.inputTokens,
                    outputTokens: event.outputTokens,
                    cacheReadTokens: event.cacheReadTokens,
                    reasoningTokens: event.reasoningTokens,
                });
                break;
            }
            case "workflow.completed": {
                this.emitTerminalFromState(event.state, event.timestamp);
                break;
            }
            default:
                break;
        }
    }
    emitTerminalFromState(state, timestamp) {
        if (!this.active || this.terminalEmitted)
            return;
        this.terminalEmitted = true;
        const runId = this.runId || state.runId;
        const workflowId = this.workflowId || state.workflowId;
        const endMs = state.finishedAt ? Date.parse(state.finishedAt) : Date.parse(timestamp) || Date.now();
        const startMs = this.startedAtMs || Date.parse(state.startedAt) || endMs;
        const durationMs = Math.max(0, endMs - startMs);
        // Copie somente métricas do contrato. Runtimes externos podem anexar campos não serializáveis.
        const safeUsage = createEmptyUsageMetrics();
        const usage = state.usage ?? this.usage;
        for (const key of Object.keys(safeUsage)) {
            if (key === "aiCreditsStatus")
                safeUsage[key] = usage[key] ?? safeUsage[key];
            else if (typeof usage[key] === "number")
                safeUsage[key] = usage[key];
        }
        if (state.status === "completed") {
            const completedStages = Object.values(state.stageStatuses).filter((s) => s === "completed").length;
            const totalStages = Math.max(this.totalStages, Object.keys(state.stageStatuses).length);
            this.dispatch({
                type: "run.complete",
                timestamp,
                runId,
                workflowId,
                workingDirectory: this.workingDirectory,
                status: "completed",
                durationMs,
                usage: safeUsage,
                completedStages,
                totalStages,
            });
        }
        else if (state.status === "blocked") {
            this.dispatch({
                type: "run.blocked",
                timestamp,
                runId,
                workflowId,
                workingDirectory: this.workingDirectory,
                status: "blocked",
                durationMs,
                usage: safeUsage,
                ...(state.blocker?.stageId ? { stageId: state.blocker.stageId } : {}),
                reason: state.blocker?.reason ?? state.stopReason ?? "Execução bloqueada.",
                ...(state.blocker?.actionRequired ? { actionRequired: state.blocker.actionRequired } : {}),
            });
        }
        else {
            this.dispatch({
                type: "run.failed",
                timestamp,
                runId,
                workflowId,
                workingDirectory: this.workingDirectory,
                status: state.status === "aborted" ? "aborted" : "failed",
                durationMs,
                usage: safeUsage,
                ...(state.stopReason ? { error: state.stopReason } : {}),
            });
        }
    }
    emitUncaughtFailure(error, aborted = false) {
        if (!this.active || this.terminalEmitted || !this.runId)
            return;
        this.terminalEmitted = true;
        const now = new Date().toISOString();
        const durationMs = this.startedAtMs ? Math.max(0, Date.now() - this.startedAtMs) : 0;
        this.dispatch({
            type: "run.failed",
            timestamp: now,
            runId: this.runId,
            workflowId: this.workflowId,
            workingDirectory: this.workingDirectory,
            status: aborted ? "aborted" : "failed",
            durationMs,
            usage: this.usage,
            error: error instanceof Error ? error.message : String(error),
        });
    }
    async flush() {
        if (!this.active)
            return;
        await Promise.all(this.observers.map(async (observer) => {
            let timer;
            const timeout = new Promise(resolve => {
                timer = setTimeout(() => {
                    this.warn(observer, `Timeout (${this.flushTimeoutMs}ms) ao aguardar flush().`);
                    resolve();
                }, this.flushTimeoutMs);
            });
            try {
                // Ambos compartilham o prazo. Mesmo um onEvent pendente não impede a chamada a flush.
                await Promise.race([this.queues.get(observer) ?? Promise.resolve(), timeout]);
                await Promise.race([Promise.resolve(observer.flush?.()), timeout]);
            }
            catch (error) {
                this.warn(observer, "Erro em flush()", error);
            }
            finally {
                clearTimeout(timer);
                this.queues.delete(observer);
            }
        }));
    }
}
//# sourceMappingURL=observer.js.map