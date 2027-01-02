import { redactSecrets, redactSecretsInPayload } from "./redact.js";
import { LiveRunPublisher, resolveLiveDir } from "./live-state.js";
import { LiveSteerWatcher } from "./live-steer.js";
import { buildAskUserInboxRequest, buildElicitationInboxRequest, buildGateInboxRequest, buildPermissionInboxRequest, materializeElicitationResponse, materializeGateDecision, materializePermissionResponse, materializeUserInputResponse, raceHandlerWithInbox, waitForInboxOnly, } from "./live-inbox.js";
import { constants } from "node:fs";
import { lstat, mkdir, open, rm } from "node:fs/promises";
import { stripVTControlCharacters } from "node:util";
import path from "node:path";
import { statusLabels, complexityLabels } from "./labels.js";
import { MAX_ATTACHMENTS_PER_RUN, toAttachmentMetadata, verifyAttachments } from "./attachments.js";
import { formatElicitationActionLabel, formatElicitationAnswerSummary, normalizeElicitationSchema, validateElicitationResponse, } from "./elicitation.js";
import { budgetUsage, accumulateUsage, createEmptyUsageMetrics, formatPtBrNumber, mergeUsageMetrics } from "./usage.js";
import { findMissingRequiredSections, formatRelativeArtifactPath, readArtifactBytesIfExists, readArtifactFileIfExists, publishParallelArtifacts, resolveWorkspaceArtifactPath, slugifyTask, writeWorkspaceArtifact, } from "./artifacts.js";
import { PublishedFiles, restoreApprovedFile } from "./published-files.js";
import { randomBytes, randomUUID } from "node:crypto";
import { artifactProducers, ArtifactKeySchema, READ_ONLY_BUILTIN_TOOLS } from "./schemas.js";
import { RESERVED_TRANSITION_TARGETS, chooseDefaultMockVerdict, extractLegacyStatus, stripNonDirectiveLines, extractStageVerdict, possibleVerdicts, } from "./verdict.js";
import { aggregateForEachOutputs, computeForEachFingerprint, forEachCheckpointKey, formatCompletedItemsSummary, hashItemExports, parseAndOrderForEachItems, persistedText, sha256Hex, } from "./for-each.js";
import { keyedDigest, loadHistoryKey } from "./history-key.js";
import { createPermissionHandler, evaluatePermissionRequest, PermissionSessionMemory, SecretFilter, resolveFallbackPermissionMode, resolvePermissionPolicy, resolveSandboxConfig, sanitizePermissionText, } from "./permissions.js";
import { MAX_WORKFLOW_DEPTH } from "./workflow-registry.js";
import { BlockedScriptExecutor, LocalScriptExecutor, MockScriptExecutor } from "./script-executor.js";
import { isCheckpointableSandbox } from "../sandbox/sandbox.js";
import { GitWorktreeSandbox, stripDiffForStorage } from "../sandbox/git-worktree-sandbox.js";
import { LocalSandbox } from "../sandbox/local-sandbox.js";
import { loadDevxConfig } from "./config.js";
import { GovernanceViolationError, assertModelAllowedByGovernance, assertPermissionModeAllowedByGovernance, getGovernanceRedactPatterns, isPermissionModeBlockedByGovernance, resolveGovernedBudget, } from "./governance.js";
import { ObserverDispatcher } from "./observer.js";
import { discoverProjectContext } from "./project-context.js";
import { describeReviews, normalizeWorkingDirectory } from "./session-store.js";
const DEFER_VALIDATION = "Não consigo validar agora";
const REJECT_VALIDATION = "Não, encontrei um problema";
function stripAttemptNumbers(callPath) {
    return callPath.replace(/#\d+(?=\/|$)/g, "");
}
function extractBlockerDetails(output, defaultReason, verdictField = "VERDICT", redact = redactSecrets) {
    const lines = stripNonDirectiveLines(output);
    const escapedField = verdictField.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const directivePattern = new RegExp(`^(?:#|[*_]*(?:STATUS|${escapedField}|MOTIVO|A[CÇ][AÃ]O|DESBLOQUEIO)\\b)`, "i");
    const rawReason = lines.findLast((line) => /^MOTIVO:\s*\S/i.test(line))?.replace(/^MOTIVO:\s*/i, "").trim() ??
        lines.find((line) => !directivePattern.test(line))?.trim() ??
        defaultReason;
    const rawAction = lines
        .findLast((line) => /^(?:A[CÇ][AÃ]O|DESBLOQUEIO):\s*\S/i.test(line))
        ?.replace(/^(?:A[CÇ][AÃ]O|DESBLOQUEIO):\s*/i, "")
        .trim();
    const reason = redact(rawReason) || defaultReason;
    const actionRequired = rawAction ? redact(rawAction) : undefined;
    return { reason, ...(actionRequired ? { actionRequired } : {}) };
}
// Check freshness without deleting pre-existing workspace files or rejected drafts.
async function fileVersion(file) {
    try {
        const stat = await lstat(file, { bigint: true });
        return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
    }
    catch (error) {
        if (error.code === "ENOENT")
            return undefined;
        throw error;
    }
}
export function collectDeliveredInputKeys(template, stageInputs, artifacts, artifactRecords) {
    const keys = new Set();
    for (const match of template.matchAll(/\{\{(?:artifacts|artifact_paths)\.([a-zA-Z0-9_-]+)\}\}/g)) {
        const key = match[1];
        if (match[0].startsWith("{{artifact_paths.")) {
            const record = artifactRecords?.[key];
            if (record?.relativePath || record?.path)
                keys.add(key);
        }
        else if (Object.hasOwn(artifacts, key))
            keys.add(key);
    }
    for (const input of stageInputs ?? []) {
        if (template.includes(`{{artifacts.${input.key}}}`) || template.includes(`{{artifact_paths.${input.key}}}`))
            continue;
        const record = artifactRecords?.[input.key];
        const hasContent = record?.content !== undefined ||
            (Object.hasOwn(artifacts, input.key) && artifacts[input.key] !== undefined);
        if (hasContent) {
            keys.add(input.key);
        }
    }
    return Array.from(keys).sort();
}
export function renderPromptTemplate(template, context) {
    const cleanInput = (value) => stripVTControlCharacters(value).replace(/[\p{Cc}\p{Cf}\s]+/gu, " ");
    const formattedUserInputs = (context.userInputs ?? [])
        .map((entry, idx) => {
        const origin = entry.mode === "elicitation"
            ? `formulário · ${entry.action ? formatElicitationActionLabel(entry.action) : "respondido"}`
            : entry.wasFreeform
                ? "resposta livre"
                : "opção selecionada";
        return `${idx + 1}. [${entry.stageId}] ${cleanInput(entry.question)} -> ${cleanInput(entry.answer)} (${origin})`;
    })
        .join("\n");
    const fields = {
        task: context.task,
        workflow_name: context.workflowName,
        complexity: context.complexity,
        artifacts_dir: context.artifactsDir ?? "",
        feedback: context.feedback ?? "",
        interventions: context.interventions.join("\n- "),
        user_inputs: formattedUserInputs,
    };
    let rendered = template.replace(/\{\{(task|workflow_name|complexity|artifacts_dir|feedback|interventions|user_inputs|artifacts\.([a-zA-Z0-9_-]+)|artifact_paths\.([a-zA-Z0-9_-]+))\}\}/g, (_, field, artifact, artifactPathKey) => {
        if (artifact) {
            return Object.hasOwn(context.artifacts, artifact)
                ? context.artifacts[artifact]
                : "(ainda não produzido)";
        }
        if (artifactPathKey) {
            const record = context.artifactRecords?.[artifactPathKey];
            return record?.relativePath ?? record?.path ?? "(em memória)";
        }
        return fields[field] ?? "";
    });
    if (context.stageInputs && context.stageInputs.length > 0) {
        const inputBlocks = [];
        for (const input of context.stageInputs) {
            const explicitInline = template.includes(`{{artifacts.${input.key}}}`);
            const explicitPath = template.includes(`{{artifact_paths.${input.key}}}`);
            if (explicitInline || explicitPath)
                continue;
            const record = context.artifactRecords?.[input.key];
            const content = record?.content ?? (Object.hasOwn(context.artifacts, input.key) ? context.artifacts[input.key] : undefined);
            if (content === undefined)
                continue;
            const heading = input.label ?? input.key;
            const refPath = record?.relativePath ?? record?.path;
            if (input.inject === "path" && refPath) {
                inputBlocks.push(`- **${heading}** (\`${input.key}\`): \`${refPath}\` — leia sob demanda com \`view\` quando necessário.`);
            }
            else {
                const pathHint = refPath ? ` (\`${refPath}\`)` : "";
                inputBlocks.push(`### ${heading}${pathHint}\n${content}`);
            }
        }
        if (inputBlocks.length > 0) {
            rendered += `\n\n## Artefatos de Entrada\n${inputBlocks.join("\n\n")}`;
        }
    }
    if (context.stageOutputs && context.stageOutputs.length > 0) {
        const outputHints = [];
        for (const { output, relativePath } of context.stageOutputs) {
            if (output.mode === "file" && relativePath) {
                const sectionsHint = output.required_sections.length > 0
                    ? ` (seções obrigatórias: ${output.required_sections.join(", ")})`
                    : "";
                outputHints.push(`- Crie/atualize o arquivo \`${relativePath}\` (artefato \`${output.key}\`)${output.description ? `: ${output.description}` : ""}${sectionsHint}.`);
            }
            else if (output.mode === "capture" && output.required_sections.length > 0) {
                // Input artifacts can have the same headings as the requested response.
                outputHints.push(`- Inclua obrigatoriamente as seções na sua resposta (artefato \`${output.key}\`): ${output.required_sections.join(", ")}.`);
            }
        }
        if (outputHints.length > 0) {
            rendered += `\n\n## Artefatos Esperados\n${outputHints.join("\n")}`;
        }
    }
    if (context.feedback && !template.includes("{{feedback}}")) {
        rendered += `\n\n## Feedback de Revisão\n${context.feedback}`;
    }
    if (context.interventions.length > 0 && !template.includes("{{interventions}}")) {
        rendered += `\n\n## Orientações do Desenvolvedor\n- ${context.interventions.join("\n- ")}`;
    }
    if (context.verdictHint && context.verdictHint.values.length > 0) {
        const fieldPrefix = `${context.verdictHint.field}:`;
        if (!template.toUpperCase().includes(fieldPrefix.toUpperCase())) {
            rendered += `\n\n## Veredito Esperado\nEncerre sua resposta com uma linha isolada, depois de uma linha em branco, no formato \`${context.verdictHint.field}: <valor>\` usando um dos valores válidos: ${context.verdictHint.values.join(", ")}.`;
        }
    }
    return rendered.trim();
}
function isUsableSessionId(id) {
    return !!id?.trim() && !id.includes("[REDACTED]") && !id.includes("[oculto]") && redactSecrets(id) === id;
}
function announcedSkills(skills, names) {
    return skills.map(skill => {
        const name = names.get(path.basename(skill.directory));
        return name && name !== skill.metadata.name ? { ...skill, metadata: { ...skill.metadata, name } } : skill;
    });
}
function announcedNames(ids, names) {
    return ids.flatMap(id => names.get(id) ?? []);
}
export class WorkflowEngine {
    homeDir;
    workflowRegistry;
    agentRegistry;
    skillRegistry;
    toolRegistry;
    mcpRegistry;
    runtime;
    scriptExecutor;
    sandbox;
    integrations;
    sessionStore;
    liveStateDir;
    observers;
    governance;
    extraRedactPatterns;
    listeners = new Set();
    pendingInterventions = [];
    activeStageId;
    activeRecorder;
    activeObserver;
    activeLivePublisher;
    activeSecrets;
    activeAgentRunCount = 0;
    activeParallelCount = 0;
    activeAutopilotSupported = false;
    autopilotListeners = new Set();
    activeSteeringTarget;
    constructor(deps) {
        this.homeDir = deps.homeDir;
        this.workflowRegistry = deps.workflowRegistry;
        this.agentRegistry = deps.agentRegistry;
        this.skillRegistry = deps.skillRegistry;
        this.toolRegistry = deps.toolRegistry;
        this.mcpRegistry = deps.mcpRegistry;
        this.runtime = deps.runtime;
        this.scriptExecutor = deps.runtime.scriptMode === "blocked"
            ? new BlockedScriptExecutor()
            : deps.scriptExecutor ?? (deps.runtime.scriptMode === "mock" ? new MockScriptExecutor() : new LocalScriptExecutor());
        this.sandbox = deps.sandbox ?? new LocalSandbox();
        this.integrations = deps.integrations ?? [];
        this.sessionStore = deps.sessionStore;
        this.liveStateDir = deps.liveStateDir;
        this.observers = deps.observers ? [...deps.observers] : [];
        this.governance = deps.governance;
        this.extraRedactPatterns = getGovernanceRedactPatterns(deps.governance);
    }
    /**
     * Atualiza o estado de Piloto automático no snapshot live e, quando ativado,
     * libera imediatamente permissões elegíveis aguardando na Web Inbox.
     */
    notifyAutopilotState(enabled) {
        const effective = Boolean(enabled && !isPermissionModeBlockedByGovernance(this.governance, "approve-all"));
        this.activeLivePublisher?.setAutopilotState(effective, this.activeAutopilotSupported);
        if (effective) {
            for (const listener of [...this.autopilotListeners]) {
                try {
                    listener(true);
                }
                catch {
                    // Ignora falha individual de ouvinte já encerrado
                }
            }
        }
    }
    subscribe(listener) {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }
    /**
     * Allows a developer to inject mid-run guidance/feedback while a workflow executes.
     * When a single non-parallel agent stage is actively running and the runtime supports
     * immediate steering, delivers the prompt live in the current turn; otherwise queues it
     * for the next stage/attempt without duplicating or losing messages.
     */
    async intervene(message, options) {
        const trimmed = message.trim();
        if (!trimmed)
            return undefined;
        if (options?.abortIf?.())
            return undefined;
        const target = this.activeAgentRunCount === 1 &&
            this.activeParallelCount === 0 &&
            this.activeSteeringTarget &&
            typeof this.runtime.steer === "function"
            ? this.activeSteeringTarget
            : undefined;
        if (target) {
            // Serializa os envios e registra o fallback antes de preparar a próxima etapa.
            const delivery = (target.tail ?? Promise.resolve()).then(async () => {
                // Revalida após a fila de steering (ex.: HITL aberto enquanto aguardava a vez).
                if (options?.abortIf?.())
                    return undefined;
                let delivered = false;
                if (this.activeSteeringTarget === target) {
                    const closed = new Promise((resolve) => { target.cancel = () => resolve(false); });
                    try {
                        delivered = await Promise.race([closed, this.runtime.steer(target.key, trimmed)]);
                    }
                    catch {
                        // Um envio rejeitado permanece disponível para a próxima etapa.
                    }
                    finally {
                        target.cancel = undefined;
                    }
                }
                if (!delivered) {
                    if (options?.abortIf?.())
                        return undefined;
                    this.pendingInterventions.push(trimmed);
                }
                const result = delivered ? "immediate" : "queued";
                this.emit({
                    type: "human.intervention",
                    timestamp: new Date().toISOString(),
                    stageId: target.stageId,
                    message: trimmed,
                    delivery: result,
                });
                return result;
            });
            target.tail = delivery.then(() => { }, () => { });
            return delivery;
        }
        if (options?.abortIf?.())
            return undefined;
        this.pendingInterventions.push(trimmed);
        this.emit({
            type: "human.intervention",
            timestamp: new Date().toISOString(),
            stageId: this.activeStageId,
            message: trimmed,
            delivery: "queued",
        });
        return "queued";
    }
    emit(event) {
        this.activeRecorder?.onEvent(event);
        this.activeObserver?.onHarnessEvent(event);
        this.activeLivePublisher?.onEvent(event);
        if (!this.listeners.size)
            return;
        const visible = this.activeSecrets?.payload(event) ?? event;
        for (const listener of this.listeners) {
            listener(visible);
        }
    }
    running = false;
    memoryKey = randomBytes(32);
    storedKey;
    /** Resumo das entradas que ainda contêm segredos. As lidas do histórico já vêm mascaradas e ficam de fora. */
    async digestSecretSources(sources, resumed = {}) {
        const secret = Object.entries(sources).filter(([, text]) => persistedText(text, this.activeSecrets?.redact) !== text);
        if (!secret.length)
            return {};
        const stored = this.activeRecorder || Object.values(resumed).some(checkpoint => checkpoint.secretSources);
        const key = stored ? await (this.storedKey ??= loadHistoryKey(this.homeDir)) : this.memoryKey;
        return Object.fromEntries(secret.map(([name, text]) => [name, keyedDigest(key, name, text)]));
    }
    async run(options) {
        if (this.running)
            throw new Error("Já existe uma execução em andamento.");
        this.running = true;
        const sandbox = options.sandboxOverride ?? this.sandbox;
        let recorder;
        let livePublisher;
        const runSecrets = new SecretFilter(options.permissions?.secret_env, this.extraRedactPatterns);
        this.activeSecrets = runSecrets;
        const pendingRunId = `run-${randomUUID().slice(0, 8)}`;
        const observerDispatcher = this.observers.length > 0
            ? new ObserverDispatcher({
                observers: this.observers,
                workingDirectory: path.resolve(options.workingDirectory),
                extraRedactPatterns: this.extraRedactPatterns,
                redactText: runSecrets.redact,
            })
            : undefined;
        observerDispatcher?.prepare(options.continueRunId ?? pendingRunId, options.workflowId ?? "auto");
        this.activeObserver = observerDispatcher;
        const execute = async () => {
            const sourceId = options.continueRunId ?? options.resumedFromRunId;
            const previous = sourceId ? await this.sessionStore?.get(sourceId) : undefined;
            if (options.continueRunId && (!previous || previous.runId !== options.continueRunId)) {
                throw new Error("Sessão indisponível para retomada na mesma execução.");
            }
            if (this.sessionStore && options.recordHistory !== false) {
                recorder = this.sessionStore.createRecorder({
                    workingDirectory: options.workingDirectory,
                    runtimeName: this.runtime.name,
                    sandboxKind: sandbox.kind,
                    continueSession: options.continueRunId ? previous : undefined,
                    redactText: runSecrets.active ? runSecrets.redact : undefined,
                });
            }
            this.activeRecorder = recorder;
            const resolvedLiveDir = this.liveStateDir ??
                (this.sessionStore && options.recordHistory !== false
                    ? this.homeDir || this.sessionStore.homeDir
                        ? resolveLiveDir(this.homeDir ?? this.sessionStore.homeDir)
                        : path.basename(this.sessionStore.sessionsDir) === "sessions"
                            ? path.join(path.dirname(this.sessionStore.sessionsDir), "live")
                            : path.join(this.sessionStore.sessionsDir, ".live")
                    : undefined);
            if (resolvedLiveDir) {
                livePublisher = new LiveRunPublisher({
                    liveDir: resolvedLiveDir,
                    workingDirectory: options.workingDirectory,
                    runtimeName: this.runtime.name,
                    sandboxKind: sandbox.kind,
                    extraRedactPatterns: this.extraRedactPatterns,
                    redactText: runSecrets.redact,
                });
            }
            this.activeLivePublisher = livePublisher;
            return this.runWorkflow(options, pendingRunId, previous);
        };
        try {
            return sandbox instanceof GitWorktreeSandbox
                ? await sandbox.withRunLock(execute, path.resolve(options.workingDirectory))
                : await execute();
        }
        catch (error) {
            const aborted = options.signal?.aborted || (error instanceof Error && error.name === "AbortError");
            const safe = runSecrets.sanitizeError(error);
            observerDispatcher?.emitUncaughtFailure(safe, aborted);
            await recorder?.finalizeOnError(safe, aborted);
            throw safe;
        }
        finally {
            await observerDispatcher?.flush();
            await livePublisher?.close();
            this.activeObserver = undefined;
            this.activeLivePublisher = undefined;
            this.activeSecrets = undefined;
            this.activeRecorder = undefined;
            this.pendingInterventions.length = 0;
            this.activeAgentRunCount = 0;
            this.activeParallelCount = 0;
            this.activeAutopilotSupported = false;
            this.autopilotListeners.clear();
            this.activeSteeringTarget = undefined;
            this.running = false;
        }
    }
    /** A sessão e as que ela retomou, da mais recente para a mais antiga, enquanto estiverem no histórico. */
    async *resumeChain(session) {
        const seen = new Set();
        for (let current = session; current && !seen.has(current.runId);) {
            seen.add(current.runId);
            yield current;
            current = current.resumedFromRunId
                ? await this.sessionStore?.get(current.resumedFromRunId).catch(() => undefined) : undefined;
        }
    }
    /** Etapa que produziu, em alguma sessão da cadeia, o artefato que a retomada carregou. Vazio se o usuário o forneceu. */
    async artifactProducer(session, key) {
        let loaded;
        for await (const item of this.resumeChain(session)) {
            const record = item.artifactRecords[key];
            if (!record || item.workflowId !== session.workflowId)
                return undefined;
            if (loaded && (loaded.relativePath ? record.relativePath !== loaded.relativePath : record.content !== loaded.content))
                return undefined;
            if (record.stageId || record.source !== "preloaded")
                return record.stageId;
            loaded = record;
        }
        return undefined;
    }
    /**
     * Uma versão antiga que veio de outra retomada não dispensa a etapa que será refeita nem a aprovação dela.
     * Só os achados de uma etapa com veredito também servem às etapas anteriores a ela.
     */
    async isStaleArtifact(previous, workflow, fromStage, key) {
        if (!fromStage || previous?.workflowId !== workflow.id)
            return false;
        const producer = await this.artifactProducer(previous, key);
        const stageIdx = workflow.stages.findIndex(stage => stage.id === producer);
        return stageIdx > workflow.stages.findIndex(stage => stage.id === fromStage) && !workflow.stages[stageIdx].on;
    }
    /** Artefatos do plano de retomada que a execução vai de fato carregar. */
    async usableResumeArtifacts(previous, plan, workflowId = previous.workflowId) {
        await this.workflowRegistry.ensureDiscovered();
        const workflow = this.workflowRegistry.getEntry(workflowId)?.workflow;
        const usable = [];
        for (const artifact of plan.loadedArtifacts) {
            if (!workflow || !await this.isStaleArtifact(previous, workflow, plan.fromStage, artifact.key))
                usable.push(artifact);
        }
        return usable;
    }
    /** Soma a cadeia de retomadas: sessões sem teto não guardam o consumo das anteriores. */
    async accumulatedUsage(session) {
        let usage;
        for await (const item of this.resumeChain(session)) {
            const own = budgetUsage(item.usage, item.budget);
            usage = usage ? mergeUsageMetrics(own, usage) : own;
            if (item.budget?.previousUsage)
                break;
        }
        return usage;
    }
    async runWorkflow(options, pendingRunId, previous) {
        const startedAt = new Date().toISOString();
        let enrichedTask = options.task;
        if (options.issueId && this.integrations.length > 0) {
            for (const provider of this.integrations) {
                if (!provider.fetchIssue)
                    continue;
                const issue = await provider.fetchIssue(options.issueId);
                enrichedTask = `[${issue.source.toUpperCase()} ${issue.id}] ${issue.title}\n\n${issue.description}\n\nTarefa do desenvolvedor: ${options.task}`;
                break;
            }
        }
        const selection = await this.workflowRegistry.selectWorkflow(enrichedTask, {
            workflowId: options.workflowId,
            complexityOverride: options.complexityOverride,
        });
        const workflow = selection.workflow;
        if (options.continueRunId && previous && (previous.status === "completed" || workflow.id !== previous.workflowId)) {
            options = { ...options, continueRunId: undefined, resumedFromRunId: previous.runId };
        }
        const runId = options.continueRunId ?? pendingRunId;
        this.activeObserver?.prepare(runId, workflow.id);
        const workflowEntry = selection.entry ?? this.workflowRegistry.getEntry(workflow.id);
        const release = await this.workflowRegistry.retainForRun(workflowEntry);
        try {
            return await this.executeSelection(options, selection, workflowEntry, enrichedTask, runId, startedAt, previous);
        }
        finally {
            await release?.().catch(() => { }); // Cleanup must not mask execution errors.
        }
    }
    /** Confere na sessão retomada se a aprovação obrigatória da etapa já foi decidida. */
    async wasApprovalSettled(session, stage, approval) {
        for await (const current of this.resumeChain(session)) {
            if (current.workflowId !== session.workflowId || current.complexity !== session.complexity)
                return false;
            const prior = current.stages.find(item => item.id === stage.id);
            if (!prior || (prior.status !== "completed" && prior.status !== "skipped"))
                return false;
            if (prior.mandatoryApprovals) {
                const recorded = prior.mandatoryApprovals.find(({ id }) => id === approvalIdentity(approval));
                if (!recorded)
                    return false;
                // A sessão só conclui a etapa depois de pedir a aprovação, a não ser que o fluxo a dispense. Se ele
                // já não a dispensa do mesmo modo, exija a decisão registrada.
                if (recorded.bypasses?.every(item => approval.bypasses.includes(item)) ?? true)
                    return true;
                if (prior.status === "completed")
                    return this.hasRecordedApproval(current, approval);
                continue;
            }
            if (prior.kind && prior.kind !== stage.kind)
                return false;
            // Em um sub-workflow, a marcação antiga não diz qual aprovação havia. Exija a decisão registrada.
            if (stage.kind !== "workflow")
                return prior.gateAllowSkip === false;
            if (prior.status === "completed")
                return this.hasRecordedApproval(current, approval);
        }
        return false;
    }
    /** Procura a decisão tomada nesta mesma aprovação e, se ela fica em um lote, em todos os itens dele. */
    async hasRecordedApproval(session, approval) {
        const place = (callPath) => forEachCheckpointKey(callPath).replace(/\/item\[[^/]*\]/g, "");
        const batch = session.stageRuns.findLast(run => run.status === "completed" && run.forEachProgress &&
            approval.callPath.startsWith(`${place(run.callPath ?? run.stageId)}/`))?.forEachProgress;
        const decided = new Map();
        for await (const current of this.resumeChain(session)) {
            if (current.workflowId !== session.workflowId || current.complexity !== session.complexity)
                break;
            const latest = new Map();
            for (const { kind, action, stageId, callPath = stageId } of current.decisions) {
                if (kind !== "optional_stage" && place(callPath) === approval.callPath)
                    latest.set(forEachCheckpointKey(callPath), action);
            }
            for (const [key, action] of latest)
                if (!decided.has(key))
                    decided.set(key, action);
            // Itens reaproveitados foram decididos em sessões anteriores.
            if (!batch?.reused || decided.size >= batch.total)
                break;
        }
        return (batch ? decided.size >= batch.total : decided.has(approval.callPath)) &&
            [...decided.values()].every(action => action === "approve");
    }
    async executeSelection(options, selection, workflowEntry, enrichedTask, runId, startedAt, previous) {
        const workflow = selection.workflow;
        // Validate references lazily (uses discovered IDs only, without reading full files).
        const refCheck = await this.workflowRegistry.validateReferences(workflow, this.agentRegistry, this.skillRegistry, this.toolRegistry, {
            mcpRegistry: this.mcpRegistry, entry: workflowEntry,
            // Simulado, um script ausente passaria por concluído. Na execução real, a própria etapa falha.
            ...(this.runtime.scriptMode === "mock" && this.scriptExecutor instanceof MockScriptExecutor && !this.scriptExecutor.hasHandlers
                ? { scriptsFrom: normalizeWorkingDirectory(options.workingDirectory) } : {}),
        });
        if (!refCheck.valid) {
            throw new Error(`Workflow "${workflow.id}" com referências inválidas:\n  - ${refCheck.errors.join("\n  - ")}`);
        }
        if (options.attachments && options.attachments.length > MAX_ATTACHMENTS_PER_RUN) {
            throw new Error(`Limite máximo de ${MAX_ATTACHMENTS_PER_RUN} anexos por execução excedido (recebidos: ${options.attachments.length}).`);
        }
        if (options.attachments?.length) {
            options = { ...options, attachments: await verifyAttachments(options.attachments, options.workingDirectory) };
        }
        const attachmentMetadata = options.attachments?.length
            ? options.attachments.map(toAttachmentMetadata)
            : undefined;
        const stageStatuses = {};
        for (const stage of workflow.stages) {
            stageStatuses[stage.id] = "pending";
        }
        // A group is private to this execution; history resumes rebuild it from artifacts.
        const initialReusableSessions = Object.fromEntries(Object.entries(options.initialReusableSessions ?? {})
            .filter(([key]) => !key.startsWith("session-group:")));
        // Sessões antigas guardam a tentativa do pai na chave; a mais recente prevalece.
        const initialForEachCheckpoints = Object.fromEntries(Object.entries(options.initialForEachCheckpoints ?? {})
            .map(([key, checkpoint]) => [forEachCheckpointKey(key), checkpoint]));
        const state = {
            runId,
            ...(options.initialUserInputs?.length ? { userInputs: [...options.initialUserInputs] } : {}),
            ...(attachmentMetadata ? { attachments: attachmentMetadata } : {}),
            ...(Object.keys(initialForEachCheckpoints).length > 0
                ? { forEachCheckpoints: structuredClone(initialForEachCheckpoints) }
                : {}),
            ...(Object.keys(initialReusableSessions).length > 0
                ? { reusableSessions: structuredClone(initialReusableSessions) }
                : {}),
            ...(options.resumedFromRunId ? { resumedFromRunId: options.resumedFromRunId } : {}),
            task: enrichedTask,
            workflowId: workflow.id,
            workflowName: workflow.name,
            complexity: selection.complexity,
            status: "running",
            stageStatuses,
            stageResults: [],
            artifacts: {},
            artifactRecords: {},
            loadHistory: [],
            usage: createEmptyUsageMetrics(),
            startedAt,
        };
        const stageIndexById = new Map();
        workflow.stages.forEach((s, idx) => stageIndexById.set(s.id, idx));
        const includeOptionalSet = new Set(options.includeOptionalStages ?? []);
        const skipOptionalSet = new Set(options.skipOptionalStages ?? []);
        for (const id of includeOptionalSet) {
            if (skipOptionalSet.has(id)) {
                throw new Error(`Etapa opcional "${id}" informada simultaneamente em --run-optional e --skip-optional.`);
            }
        }
        for (const id of new Set([...includeOptionalSet, ...skipOptionalSet])) {
            const st = workflow.stages.find((s) => s.id === id);
            if (!st) {
                const available = workflow.stages.filter((s) => s.optional).map((s) => s.id).join(", ") || "(nenhuma)";
                throw new Error(`Etapa opcional desconhecida "${id}" no workflow "${workflow.id}". Etapas opcionais: ${available}`);
            }
            if (!st.optional) {
                throw new Error(`A etapa "${id}" do workflow "${workflow.id}" não é opcional.`);
            }
            if (skipOptionalSet.has(id) && options.fromStage === id && !options.automaticResume) {
                throw new Error(`Conflito: --from-stage "${id}" não pode ser combinado com --skip-optional "${id}".`);
            }
        }
        const initialReviews = (options.initialPendingReviews ?? []).filter(({ path: [step] }) => (stageIndexById.get(step.stage) ?? -1) >= (stageIndexById.get(options.fromStage ?? "") ?? 0));
        // O plano de retomada também descreve esses pareceres em initialFeedback. Aqui eles seguem à parte, até serem atendidos.
        const describedReviews = describeReviews(initialReviews.filter(({ path: [step] }) => step.stage === options.fromStage));
        const initialFeedback = describedReviews
            ? options.initialFeedback?.replace(describedReviews, () => "").trim() : options.initialFeedback;
        const resumedInPlace = Boolean(options.continueRunId);
        const initialUsageKeys = [...new Set([...(previous?.usageKeys ?? []), ...(options.initialUsageKeys ?? [])])];
        let startCursor = 0;
        if (options.fromStage !== undefined) {
            const targetIdx = stageIndexById.get(options.fromStage);
            if (targetIdx === undefined) {
                const available = workflow.stages.map((s) => s.id).join(", ");
                throw new Error(`Etapa inicial desconhecida "${options.fromStage}" no workflow "${workflow.id}". Etapas disponíveis: ${available}`);
            }
            for (const item of workflow.stages.slice(0, targetIdx)) {
                for (const approval of this.workflowRegistry.findMandatoryApprovals(workflowEntry, [item], [selection.complexity])) {
                    if (previous?.workflowId !== workflow.id || previous.complexity !== selection.complexity ||
                        !(await this.wasApprovalSettled(previous, item, approval))) {
                        throw new Error(`--from-stage não pode pular a aprovação obrigatória "${approval.path}". ` +
                            `Para que ela seja pedida, comece por --from-stage ${item.id}.`);
                    }
                }
            }
            startCursor = targetIdx;
        }
        if (resumedInPlace && previous) {
            state.resumeCount = (previous.resumeCount ?? 0) + 1;
            state.usage = structuredClone(previous.usage);
            this.activeLivePublisher?.seedUsage(state.usage);
            if (previous.resumedFromRunId)
                state.resumedFromRunId = previous.resumedFromRunId;
            for (let i = 0; i < startCursor; i++) {
                const st = workflow.stages[i];
                stageStatuses[st.id] = previous.stages.find(p => p.id === st.id)?.status === "completed"
                    ? "completed" : "skipped";
            }
        }
        const workflowTreeNeedsArtifactsDir = (entry, wf, visited = new Set()) => {
            const idKey = entry?.nodeKey ?? entry?.filePath ?? wf.id;
            if (visited.has(idKey))
                return false;
            visited.add(idKey);
            if (Boolean(wf.artifacts) ||
                wf.stages.some((s) => Boolean(s.for_each) ||
                    (s.kind === "parallel" && s.gate === "approval") ||
                    s.outputs.some((out) => Boolean(out.path) || out.mode === "file") ||
                    s.branches.some((b) => b.outputs.some((out) => Boolean(out.path))))) {
                return true;
            }
            for (const stage of wf.stages) {
                if (stage.kind === "workflow" && stage.workflow) {
                    const child = this.workflowRegistry.resolveChildWorkflowEntry(entry, stage.workflow);
                    if (child && workflowTreeNeedsArtifactsDir(child, child.workflow, visited)) {
                        return true;
                    }
                }
            }
            return false;
        };
        const workflowTreeHasAgents = (entry, wf, visited = new Set()) => {
            const idKey = entry?.nodeKey ?? entry?.filePath ?? wf.id;
            if (visited.has(idKey))
                return false;
            visited.add(idKey);
            for (const stage of wf.stages) {
                if (stage.kind === "agent" || stage.kind === "parallel")
                    return true;
                if (stage.kind === "workflow" && stage.workflow) {
                    const child = this.workflowRegistry.resolveChildWorkflowEntry(entry, stage.workflow);
                    if (child && workflowTreeHasAgents(child, child.workflow, visited))
                        return true;
                }
            }
            return false;
        };
        if (options.maxTotalSteps !== undefined && (!Number.isSafeInteger(options.maxTotalSteps) || options.maxTotalSteps <= 0)) {
            throw new Error("maxTotalSteps deve ser um número inteiro positivo.");
        }
        const rawMaxAiCredits = options.maxAiCredits ?? workflow.budget?.max_ai_credits ?? previous?.budget?.maxAiCredits;
        const rawMaxCalls = options.maxCalls ?? workflow.budget?.max_calls ?? previous?.budget?.maxCalls;
        if (rawMaxAiCredits !== undefined &&
            (!Number.isFinite(rawMaxAiCredits) || rawMaxAiCredits <= 0)) {
            throw new Error("maxAiCredits deve ser um número positivo.");
        }
        if (rawMaxCalls !== undefined &&
            (!Number.isSafeInteger(rawMaxCalls) || rawMaxCalls <= 0)) {
            throw new Error("maxCalls deve ser um número inteiro positivo.");
        }
        const governedBudget = resolveGovernedBudget(this.governance, {
            maxAiCredits: rawMaxAiCredits,
            maxCalls: rawMaxCalls,
        });
        const resolvedMaxAiCredits = governedBudget.maxAiCredits;
        const resolvedMaxCalls = governedBudget.maxCalls;
        assertModelAllowedByGovernance(this.governance, options.modelOverride, "modelOverride");
        assertModelAllowedByGovernance(this.governance, options.defaultModel, "defaultModel");
        for (const [agent, model] of Object.entries(options.agentModelOverrides ?? {})) {
            assertModelAllowedByGovernance(this.governance, model, `agent_models.${agent}`);
        }
        assertPermissionModeAllowedByGovernance(this.governance, options.permissions?.mode ?? "ask", "permissions.mode");
        let priorBudgetUsage;
        if (previous && (resolvedMaxAiCredits !== undefined || resolvedMaxCalls !== undefined)) {
            if (!resumedInPlace)
                priorBudgetUsage = await this.accumulatedUsage(previous);
            else {
                priorBudgetUsage = previous.budget?.previousUsage;
                if (!priorBudgetUsage && previous.resumedFromRunId && previous.resumedFromRunId !== previous.runId) {
                    const parent = await this.sessionStore?.get(previous.resumedFromRunId);
                    if (parent)
                        priorBudgetUsage = await this.accumulatedUsage(parent);
                }
            }
        }
        const resolvedBudget = resolvedMaxAiCredits !== undefined || resolvedMaxCalls !== undefined
            ? {
                ...(priorBudgetUsage ? { previousUsage: structuredClone(priorBudgetUsage) } : {}),
                ...(resolvedMaxAiCredits !== undefined ? { maxAiCredits: resolvedMaxAiCredits } : {}),
                ...(resolvedMaxCalls !== undefined ? { maxCalls: resolvedMaxCalls } : {}),
            }
            : undefined;
        if (resolvedBudget) {
            state.budget = resolvedBudget;
        }
        const sandbox = options.sandboxOverride ?? this.sandbox;
        const sandboxCtx = await sandbox.prepare(options.workingDirectory);
        const originalWorkingDirectory = sandboxCtx.originalWorkingDirectory ?? path.resolve(options.workingDirectory);
        const checkpointSandbox = isCheckpointableSandbox(sandbox) && sandboxCtx.worktree?.enabled
            ? sandbox
            : undefined;
        if (sandboxCtx.worktree) {
            state.worktree = structuredClone(sandboxCtx.worktree);
            this.activeLivePublisher?.setWorktreeBranch(sandboxCtx.worktree.branch);
        }
        const isSimulatedRuntime = (this.runtime.scriptMode === "mock" && this.scriptExecutor instanceof MockScriptExecutor) ||
            this.runtime.scriptMode === "blocked";
        const permissionPolicy = resolvePermissionPolicy(options.permissions, sandboxCtx.workingDirectory);
        const autopilotBlockedByGovernance = isPermissionModeBlockedByGovernance(this.governance, "approve-all");
        // All surfaces share one FIFO, including concurrent requests of different kinds.
        let tail = Promise.resolve();
        let activeHumanPromptCount = 0;
        function enqueue(signal, action) {
            const result = tail.then(async () => {
                activeHumanPromptCount += 1;
                try {
                    if (!signal)
                        return await action();
                    signal.throwIfAborted();
                    let cancel;
                    const cancelled = new Promise((_, reject) => {
                        cancel = () => reject(signal.reason);
                        signal.addEventListener("abort", cancel, { once: true });
                    });
                    try {
                        return await Promise.race([action(), cancelled]);
                    }
                    finally {
                        signal.removeEventListener("abort", cancel);
                    }
                }
                finally {
                    activeHumanPromptCount = Math.max(0, activeHumanPromptCount - 1);
                }
            });
            tail = result.then(() => { }, () => { });
            if (!signal)
                return result;
            // Uma solicitação ainda na fila também precisa encerrar no instante do aborto.
            return new Promise((resolve, reject) => {
                const abort = () => reject(signal.reason);
                if (signal.aborted)
                    abort();
                else
                    signal.addEventListener("abort", abort, { once: true });
                result.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
            });
        }
        const { permissionHandler, userInputHandler, elicitationHandler, shellAuthHandler, mcpLoginHandler, isAutopilotEnabled, onAutopilotActivated } = options;
        const livePub = this.activeLivePublisher;
        const allowWebAutopilot = Boolean(options.supervisedByUi && !autopilotBlockedByGovernance && onAutopilotActivated);
        this.activeAutopilotSupported = allowWebAutopilot;
        if (options.supervisedByUi && livePub) {
            livePub.setSupervised(true);
        }
        if (livePub) {
            livePub.setAutopilotState(Boolean(!autopilotBlockedByGovernance && isAutopilotEnabled?.()), allowWebAutopilot);
        }
        const isWebOnlyInteractive = Boolean(options.webOnlyInteractive && livePub && !options.autoApprove);
        const webInboxMeta = (options.enableWebInbox || isWebOnlyInteractive) && livePub && !options.autoApprove
            ? {
                runId,
                instanceId: livePub.instanceId,
                workflowId: workflow.id,
                workflowName: workflow.name,
                workingDirectory: options.workingDirectory,
                extraRedactPatterns: this.extraRedactPatterns,
                redactText: this.activeSecrets?.redact,
            }
            : undefined;
        const resolveInboxAuthToken = async () => {
            if (options.webInboxAuthToken)
                return options.webInboxAuthToken;
            if (!livePub)
                return undefined;
            const tokenPath = path.join(path.dirname(livePub.liveDir), "ui.token");
            try {
                const pre = await lstat(tokenPath);
                if (pre.isSymbolicLink() || !pre.isFile() || pre.size > 1024)
                    return undefined;
                const flags = constants.O_RDONLY |
                    (constants.O_NOFOLLOW ?? 0) |
                    (process.platform !== "win32" ? (constants.O_NONBLOCK ?? 0) : 0);
                const handle = await open(tokenPath, flags);
                try {
                    const st = await handle.stat();
                    if (!st.isFile() || st.size > 1024)
                        return undefined;
                    if (process.platform !== "win32") {
                        const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
                        if (st.nlink !== 1 || (uid !== undefined && st.uid !== uid) || (st.mode & 0o077) !== 0) {
                            return undefined;
                        }
                    }
                    const raw = (await handle.readFile({ encoding: "utf8" })).trim();
                    return /^[a-fA-F0-9]{64}$/.test(raw) ? raw : undefined;
                }
                finally {
                    await handle.close();
                }
            }
            catch {
                return undefined;
            }
        };
        const rawApprovalHandler = options.approvalHandler;
        const webOnlyTimeoutMs = options.webOnlyPromptTimeoutMs;
        const emitWebOnlyTerminalNotice = (stageId, code, detail) => {
            this.emit({
                type: "runtime.warning",
                timestamp: new Date().toISOString(),
                ...(stageId ? { stageId } : {}),
                code,
                message: `${detail} Retome no terminal com: devx resume ${runId}`,
            });
        };
        const wrappedApprovalHandler = isWebOnlyInteractive && webInboxMeta && livePub
            ? (req, signal) => enqueue(signal, async () => {
                const authToken = await resolveInboxAuthToken();
                const inboxReq = buildGateInboxRequest(webInboxMeta, req);
                const res = await waitForInboxOnly({
                    liveDir: livePub.liveDir,
                    inboxRequest: inboxReq,
                    upstreamSignal: signal,
                    timeoutMs: webOnlyTimeoutMs,
                    authToken,
                    materializeWebResponse: (submission) => materializeGateDecision(req, submission),
                });
                if (res.ok)
                    return res.response;
                const detail = res.detail ?? "Aprovação indisponível pela Web UI.";
                emitWebOnlyTerminalNotice(req.stageId, "web_only_terminal_required", detail);
                return {
                    action: "abort",
                    feedback: `${detail} Retome no terminal com: devx resume ${runId}`,
                };
            })
            : rawApprovalHandler
                ? webInboxMeta && livePub
                    ? (req, signal) => enqueue(signal, async () => {
                        const authToken = await resolveInboxAuthToken();
                        // Fail-closed: sem ui.token válido (0600), usa exclusivamente o terminal!
                        if (!authToken) {
                            return rawApprovalHandler(req, signal);
                        }
                        const inboxReq = buildGateInboxRequest(webInboxMeta, req);
                        const { response } = await raceHandlerWithInbox({
                            liveDir: livePub.liveDir,
                            inboxRequest: inboxReq,
                            upstreamSignal: signal,
                            authToken,
                            terminalHandler: (termSignal) => rawApprovalHandler(req, termSignal),
                            materializeWebResponse: (submission) => materializeGateDecision(req, submission),
                        });
                        return response;
                    })
                    : rawApprovalHandler
                : undefined;
        options = {
            ...options,
            ...(isWebOnlyInteractive
                ? {
                    approvalHandler: wrappedApprovalHandler,
                    worktreeFinalize: "keep",
                    worktreeFinalizeHandler: undefined,
                }
                : {}),
            ...(autopilotBlockedByGovernance
                ? { isAutopilotEnabled: () => false }
                : isAutopilotEnabled
                    ? { isAutopilotEnabled: () => {
                            const enabled = isAutopilotEnabled();
                            if (!enabled)
                                assertPermissionModeAllowedByGovernance(this.governance, resolveFallbackPermissionMode(permissionPolicy), "retorno do piloto automático");
                            return enabled;
                        } }
                    : {}),
            permissionHandler: isWebOnlyInteractive && webInboxMeta && livePub
                ? ((req, signal) => enqueue(signal, async () => {
                    // Se o piloto foi ativado enquanto o pedido aguardava na fila, libera permissões não gerenciadas imediatamente.
                    if (!autopilotBlockedByGovernance && !req.managedApprovalRequired && isAutopilotEnabled?.()) {
                        assertPermissionModeAllowedByGovernance(this.governance, "approve-all", "piloto automático");
                        return { action: "approve_autopilot" };
                    }
                    const authToken = await resolveInboxAuthToken();
                    const inboxReq = buildPermissionInboxRequest(webInboxMeta, req, undefined, {
                        allowAutopilot: allowWebAutopilot,
                    });
                    const res = await waitForInboxOnly({
                        liveDir: livePub.liveDir,
                        inboxRequest: inboxReq,
                        upstreamSignal: signal,
                        timeoutMs: webOnlyTimeoutMs,
                        authToken,
                        onExternalResolve: allowWebAutopilot && !req.managedApprovalRequired && !inboxReq.webReplyBlocked
                            ? (resolveNow) => {
                                const onToggle = (enabled) => {
                                    if (enabled && !autopilotBlockedByGovernance) {
                                        resolveNow({ action: "approve_autopilot" });
                                    }
                                };
                                this.autopilotListeners.add(onToggle);
                                return () => {
                                    this.autopilotListeners.delete(onToggle);
                                };
                            }
                            : undefined,
                        materializeWebResponse: (submission) => materializePermissionResponse(req, submission, { allowAutopilot: allowWebAutopilot }),
                    });
                    if (res.ok) {
                        if (res.response.action === "approve_autopilot") {
                            assertPermissionModeAllowedByGovernance(this.governance, "approve-all", "piloto automático");
                            onAutopilotActivated?.();
                        }
                        return res.response;
                    }
                    emitWebOnlyTerminalNotice(req.stageId, "web_only_permission_terminal_required", res.detail ?? "Permissão exige aprovação interativa no terminal.");
                    return { action: "deny" };
                }))
                : permissionHandler && ((req, signal) => enqueue(signal, async () => {
                    let source = "terminal";
                    let response;
                    if (webInboxMeta && livePub) {
                        const authToken = await resolveInboxAuthToken();
                        if (authToken) {
                            const raced = await raceHandlerWithInbox({
                                liveDir: livePub.liveDir,
                                inboxRequest: buildPermissionInboxRequest(webInboxMeta, req),
                                upstreamSignal: signal,
                                authToken,
                                terminalHandler: (termSignal) => permissionHandler(req, termSignal),
                                materializeWebResponse: (submission) => materializePermissionResponse(req, submission),
                            });
                            source = raced.source;
                            response = raced.response;
                        }
                        else {
                            response = await permissionHandler(req, signal);
                        }
                    }
                    else {
                        response = await permissionHandler(req, signal);
                    }
                    if (response.action === "approve_autopilot") {
                        assertPermissionModeAllowedByGovernance(this.governance, "approve-all", "piloto automático");
                        if (source === "terminal") {
                            onAutopilotActivated?.();
                        }
                    }
                    return response;
                })),
            userInputHandler: isWebOnlyInteractive && webInboxMeta && livePub
                ? ((req, signal) => enqueue(signal, async () => {
                    const authToken = await resolveInboxAuthToken();
                    const inboxReq = buildAskUserInboxRequest(webInboxMeta, req);
                    const res = await waitForInboxOnly({
                        liveDir: livePub.liveDir,
                        inboxRequest: inboxReq,
                        upstreamSignal: signal,
                        timeoutMs: webOnlyTimeoutMs,
                        authToken,
                        materializeWebResponse: (submission) => materializeUserInputResponse(req, submission),
                    });
                    if (res.ok)
                        return res.response;
                    emitWebOnlyTerminalNotice(req.stageId, "web_only_ask_user_deferred", res.detail ?? "Pergunta pausada para resposta no terminal.");
                    return { answer: "", wasFreeform: false, deferred: true };
                }))
                : userInputHandler && ((req, signal) => enqueue(signal, async () => {
                    if (webInboxMeta && livePub) {
                        const authToken = await resolveInboxAuthToken();
                        if (authToken) {
                            const inboxReq = buildAskUserInboxRequest(webInboxMeta, req);
                            const raced = await raceHandlerWithInbox({
                                liveDir: livePub.liveDir,
                                inboxRequest: inboxReq,
                                upstreamSignal: signal,
                                authToken,
                                terminalHandler: (termSignal) => userInputHandler(req, termSignal),
                                materializeWebResponse: (submission) => materializeUserInputResponse(req, submission),
                            });
                            return raced.response;
                        }
                    }
                    return userInputHandler(req, signal);
                })),
            elicitationHandler: isWebOnlyInteractive && webInboxMeta && livePub
                ? (async (req, signal) => {
                    activeHumanPromptCount += 1;
                    try {
                        const authToken = await resolveInboxAuthToken();
                        const inboxReq = buildElicitationInboxRequest(webInboxMeta, req);
                        const res = await waitForInboxOnly({
                            liveDir: livePub.liveDir,
                            inboxRequest: inboxReq,
                            upstreamSignal: signal,
                            timeoutMs: webOnlyTimeoutMs,
                            authToken,
                            materializeWebResponse: (submission) => materializeElicitationResponse(req, submission),
                        });
                        if (res.ok)
                            return res.response;
                        emitWebOnlyTerminalNotice(req.stageId, "web_only_elicitation_deferred", res.detail ?? "Formulário exige preenchimento no terminal.");
                        return { action: "defer" };
                    }
                    finally {
                        activeHumanPromptCount = Math.max(0, activeHumanPromptCount - 1);
                    }
                })
                : elicitationHandler && (async (req, signal) => {
                    activeHumanPromptCount += 1;
                    try {
                        if (webInboxMeta && livePub) {
                            const authToken = await resolveInboxAuthToken();
                            if (authToken) {
                                const inboxReq = buildElicitationInboxRequest(webInboxMeta, req);
                                const raced = await raceHandlerWithInbox({
                                    liveDir: livePub.liveDir,
                                    inboxRequest: inboxReq,
                                    upstreamSignal: signal,
                                    authToken,
                                    terminalHandler: (termSignal) => elicitationHandler(req, termSignal),
                                    materializeWebResponse: (submission) => materializeElicitationResponse(req, submission),
                                });
                                return raced.response;
                            }
                        }
                        return await elicitationHandler(req, signal);
                    }
                    finally {
                        activeHumanPromptCount = Math.max(0, activeHumanPromptCount - 1);
                    }
                }),
            shellAuthHandler: isWebOnlyInteractive
                ? ((req) => {
                    emitWebOnlyTerminalNotice(req.stageId, "web_only_shell_auth_blocked", `Autenticação de shell (${req.program}) exige terminal interativo.`);
                    return { action: "cancel" };
                })
                : shellAuthHandler && ((req, signal) => enqueue(signal, () => shellAuthHandler(req, signal))),
            // A fila só ordena os pedidos: a resposta é a do handler, e o cancelamento equivale a recusar o login.
            mcpLoginHandler: isWebOnlyInteractive
                ? ((server) => {
                    emitWebOnlyTerminalNotice(undefined, "web_only_mcp_login_blocked", `Login OAuth do servidor MCP "${server}" exige terminal interativo.`);
                    return Promise.resolve(false);
                })
                : mcpLoginHandler && ((server, origin, signal) => new Promise((resolve, reject) => {
                    enqueue(signal, () => {
                        const answer = mcpLoginHandler(server, origin, signal);
                        answer.then(resolve, reject);
                        return answer;
                    }).catch(() => resolve(false));
                })),
        };
        const sandboxConfig = options.sandboxConfig ?? resolveSandboxConfig(options.permissions);
        const interactivePermissions = Boolean(options.permissionHandler && !options.autoApprove);
        const enforceLocalTrust = !isSimulatedRuntime || Boolean(options.permissions?.mode);
        let preparing = true;
        const runSecrets = this.activeSecrets;
        const shared = {
            enqueue,
            runId,
            runSlug: slugifyTask(runSecrets.redact(options.task), runId),
            enrichedTask,
            complexity: selection.complexity,
            options,
            sandboxCtx,
            permissionPolicy,
            permissionMemory: new PermissionSessionMemory(),
            secrets: runSecrets,
            sandboxConfig,
            interactivePermissions,
            enforceLocalTrust,
            approvalHandler: wrappedApprovalHandler ??
                (options.autoApprove
                    ? () => ({ action: "approve" })
                    : () => {
                        throw new Error("A etapa exige aprovação humana. Informe approvalHandler ou autoApprove: true.");
                    }),
            seenUsageIds: new Set(initialUsageKeys),
            forEachCheckpoints: new Map(Object.entries(initialForEachCheckpoints).map(([k, v]) => [k, structuredClone(v)])),
            reusableSessions: new Map(Object.entries(initialReusableSessions).map(([k, v]) => [k, structuredClone(v)])),
            rootState: state,
            budget: resolvedBudget,
            runtimeStarted: false,
            maxTotalSteps: options.maxTotalSteps ?? Infinity,
            totalStepsExecuted: 0,
            activeStack: [workflowEntry?.nodeKey ?? workflowEntry?.filePath ?? workflow.id],
        };
        const discardSessionGroups = () => {
            for (const key of shared.reusableSessions.keys()) {
                if (!key.startsWith("session-group:"))
                    continue;
                shared.reusableSessions.delete(key);
                if (state.reusableSessions)
                    delete state.reusableSessions[key];
                this.emit({ type: "session.reusable_updated", timestamp: new Date().toISOString(), stageKey: key, entry: undefined });
            }
        };
        const isHitlActive = () => activeHumanPromptCount > 0 || Boolean(livePub?.hasPendingHuman);
        const steerWatcher = webInboxMeta && livePub
            ? new LiveSteerWatcher({
                liveDir: livePub.liveDir,
                runId,
                instanceId: livePub.instanceId,
                resolveAuthToken: resolveInboxAuthToken,
                isHumanPromptActive: isHitlActive,
                onSteer: async (message) => {
                    const delivery = await this.intervene(message, { abortIf: isHitlActive });
                    return delivery ? { delivery, stageId: this.activeStageId } : undefined;
                },
            })
            : undefined;
        if (steerWatcher && livePub) {
            livePub.setSteeringEnabled(true);
            steerWatcher.start();
        }
        try {
            if (resumedInPlace && previous?.worktree?.enabled &&
                previous.worktree.worktreePath !== sandboxCtx.worktree?.worktreePath) {
                throw new Error("A retomada requer a worktree da sessão original.");
            }
            const candidate = resumedInPlace ? (options.continueArtifactsDir ?? previous?.artifactsDir) : undefined;
            if (candidate !== undefined && previous) {
                const original = previous.worktree?.worktreePath ?? previous.workingDirectory;
                const sameRoot = normalizeWorkingDirectory(sandboxCtx.workingDirectory) === normalizeWorkingDirectory(original);
                const toRel = (value) => {
                    if (!value || value.split(/[\\/]/).includes("..") || value.includes("{{"))
                        return undefined;
                    if (!path.isAbsolute(value))
                        return value;
                    for (const root of sameRoot ? [original, sandboxCtx.workingDirectory] : [original]) {
                        const rel = path.relative(root, value);
                        if (rel && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
                            return rel;
                    }
                    return undefined;
                };
                const invalid = () => new Error("Caminho de artefato inválido na retomada (artifacts.dir).");
                const relative = toRel(candidate);
                if (!relative)
                    throw invalid();
                if (previous.artifactsDir) {
                    const prevRelative = toRel(previous.artifactsDir);
                    if (!prevRelative ||
                        path.resolve(sandboxCtx.workingDirectory, relative) !== path.resolve(sandboxCtx.workingDirectory, prevRelative)) {
                        throw invalid();
                    }
                }
                const dir = await resolveWorkspaceArtifactPath(relative, {
                    runId, runSlug: shared.runSlug, workflowId: workflow.id, workingDirectory: sandboxCtx.workingDirectory,
                }, "artifacts.dir");
                if (path.isAbsolute(dir.relativePath) ||
                    path.resolve(sandboxCtx.workingDirectory, relative) !== dir.absolutePath)
                    throw invalid();
                await mkdir(dir.absolutePath, { recursive: true });
                shared.artifactsDir = dir.absolutePath;
                shared.relativeArtifactsDir = dir.relativePath;
            }
            const preloadedEvents = [];
            const resolvePrevious = (file) => path.resolve(sandboxCtx.workingDirectory, file);
            const restored = new Map();
            const adopted = new Set(Object.values(options.initialArtifacts ?? {})
                .map(spec => typeof spec === "string" ? spec : spec.path).filter(file => file !== undefined).map(resolvePrevious));
            for (const draft of previous?.draftArtifacts ?? []) {
                if (!draft.backupPath)
                    continue;
                // A sessão anterior caiu com um rascunho sem aprovação no lugar do arquivo aprovado.
                const file = resolvePrevious(draft.relativePath);
                const backup = resolvePrevious(draft.backupPath);
                const content = await readArtifactBytesIfExists(backup, sandboxCtx.workingDirectory);
                if (content === undefined)
                    continue;
                if (!adopted.has(file)) {
                    await restoreApprovedFile(file, content, sandboxCtx.workingDirectory, () => path.resolve(path.dirname(backup), "../../rascunhos", draft.key, path.basename(file)));
                    restored.set(file, content.toString("utf8"));
                }
                await rm(backup, { force: true });
            }
            if (options.initialArtifacts) {
                for (const [key, spec] of Object.entries(options.initialArtifacts)) {
                    ArtifactKeySchema.parse(key);
                    const normalized = typeof spec === "string" ? { path: spec } : spec;
                    if (typeof spec !== "string" && await this.isStaleArtifact(previous, workflow, options.fromStage, key))
                        continue;
                    let content;
                    let resolvedPath;
                    let relativePath;
                    if (normalized.path) {
                        resolvedPath = path.resolve(sandboxCtx.workingDirectory, normalized.path);
                        try {
                            const loaded = await readArtifactFileIfExists(resolvedPath, sandboxCtx.workingDirectory);
                            if (loaded === undefined)
                                throw new Error("Arquivo não encontrado.");
                            content = loaded;
                        }
                        catch (error) {
                            const reason = error instanceof Error ? error.message : String(error);
                            throw new Error(`Não foi possível ler o artefato pré-carregado "${key}" em "${normalized.path}": ${reason}`);
                        }
                        relativePath = formatRelativeArtifactPath(resolvedPath, sandboxCtx.workingDirectory);
                    }
                    else if (typeof normalized.content === "string") {
                        content = normalized.content;
                        const file = previous?.artifactRecords[key]?.relativePath;
                        if (file && restored.get(resolvePrevious(file)) === content) {
                            resolvedPath = resolvePrevious(file);
                            relativePath = formatRelativeArtifactPath(resolvedPath, sandboxCtx.workingDirectory);
                        }
                    }
                    else {
                        throw new Error(`Artefato pré-carregado "${key}" deve informar path ou content.`);
                    }
                    if (!content.trim())
                        throw new Error(`Artefato pré-carregado "${key}" está vazio.`);
                    for (const producer of workflow.stages) {
                        const output = producer.outputs.find((out) => out.key === key);
                        if (!output)
                            continue;
                        const missing = findMissingRequiredSections(content, output.required_sections);
                        if (missing.length) {
                            throw new Error(`Artefato pré-carregado "${key}" não contém as seções obrigatórias: ${missing.join(", ")}.`);
                        }
                    }
                    const prevArt = previous?.workflowId === workflow.id ? previous.artifactRecords[key] : undefined;
                    const sameAsPrevious = Boolean(prevArt &&
                        ((relativePath && prevArt.relativePath === relativePath) ||
                            (!normalized.path && prevArt.content === content)));
                    state.artifacts[key] = content;
                    state.artifactRecords[key] = {
                        key,
                        content,
                        path: resolvedPath,
                        relativePath,
                        source: "preloaded",
                        ...(sameAsPrevious && prevArt?.stageId ? { stageId: prevArt.stageId } : {}),
                    };
                    preloadedEvents.push({ key, path: resolvedPath, relativePath });
                }
            }
            if (!shared.artifactsDir && workflowTreeNeedsArtifactsDir(workflowEntry, workflow)) {
                const dirTemplate = workflow.artifacts?.dir ?? ".devx/specs/{{run_slug}}";
                const resolveDir = () => resolveWorkspaceArtifactPath(dirTemplate, {
                    runId, runSlug: shared.runSlug, workflowId: workflow.id, workingDirectory: sandboxCtx.workingDirectory,
                }, "artifacts.dir");
                let resolvedDir = await resolveDir();
                if (dirTemplate.includes("{{run_slug}}")) {
                    // Reserve a fresh directory even for concurrent runs of the same task.
                    await mkdir(path.dirname(resolvedDir.absolutePath), { recursive: true });
                    try {
                        await mkdir(resolvedDir.absolutePath);
                    }
                    catch (error) {
                        if (error.code !== "EEXIST")
                            throw error;
                        shared.runSlug += `-${runId}`;
                        resolvedDir = await resolveDir();
                        await mkdir(resolvedDir.absolutePath, { recursive: true });
                    }
                }
                shared.artifactsDir = resolvedDir.absolutePath;
                shared.relativeArtifactsDir = resolvedDir.relativePath;
            }
            if (shared.artifactsDir) {
                state.artifactsDir = shared.artifactsDir;
            }
            // O plano pode ter sido alterado, ou o arquivo editado entre o plano e a leitura.
            // A autoridade vem do registro persistido e da versão efetivamente carregada.
            const initialDecisions = {};
            if (resumedInPlace && previous && previous.complexity === selection.complexity &&
                normalizeWorkingDirectory(originalWorkingDirectory) === normalizeWorkingDirectory(previous.workingDirectory)) {
                let cutoff = startCursor;
                for (const key of new Set([...Object.keys(previous.artifactRecords), ...Object.keys(state.artifactRecords)])) {
                    const old = previous.artifactRecords[key];
                    const current = state.artifactRecords[key];
                    if (old && old.content === current?.content && typeof options.initialArtifacts?.[key] !== "string")
                        continue;
                    cutoff = Math.min(cutoff, old?.stageId ? stageIndexById.get(old.stageId) ?? 0 : 0);
                }
                for (const { id } of workflow.stages.slice(0, cutoff)) {
                    const decision = previous.stageDecisions?.[id];
                    if (options.initialStageDecisions?.[id] && stageStatuses[id] === "completed" &&
                        decision?.status === "passed" && decision.autoApproved === false &&
                        (!decision.gateAction || decision.gateAction === "approve"))
                        initialDecisions[id] = { ...decision };
                }
            }
            state.stageDecisions = initialDecisions;
            if (!options.disableProjectContext && workflowTreeHasAgents(workflowEntry, workflow)) {
                const loadedContext = await discoverProjectContext(sandboxCtx.workingDirectory, options.projectContext ?? (await loadDevxConfig(options.workingDirectory, this.homeDir)).config.project_context);
                if (loadedContext.sources.length > 0) {
                    shared.projectContext = loadedContext;
                    state.projectContextSources = loadedContext.sources.map((s) => ({
                        relativePath: s.relativePath,
                        chars: s.chars,
                        originalChars: s.originalChars,
                        truncated: s.truncated,
                        origin: s.origin,
                    }));
                }
            }
            this.emit({
                type: "workflow.started",
                timestamp: startedAt,
                runId,
                ...(state.artifactsDir ? { artifactsDir: state.artifactsDir } : {}),
                ...(resumedInPlace ? {
                    resumedInPlace: true, resumeCount: state.resumeCount,
                    initialStageStatuses: { ...stageStatuses }, initialStageDecisions: structuredClone(initialDecisions),
                } : {}),
                ...(resumedInPlace && initialFeedback ? { resumeFeedback: initialFeedback } : {}),
                ...(options.resumedFromRunId ? { resumedFromRunId: options.resumedFromRunId } : {}),
                ...(options.fromStage ? { fromStage: options.fromStage } : {}),
                usageKeys: initialUsageKeys,
                userInputs: state.userInputs?.slice(),
                ...(state.forEachCheckpoints ? { forEachCheckpoints: structuredClone(state.forEachCheckpoints) } : {}),
                ...(state.reusableSessions ? { reusableSessions: structuredClone(state.reusableSessions) } : {}),
                ...(initialFeedback && options.fromStage ? { pendingJump: { target: options.fromStage, feedback: initialFeedback } } : {}),
                ...(initialReviews.length ? { pendingReviews: structuredClone(initialReviews) } : {}),
                workingDirectory: originalWorkingDirectory,
                runtimeName: this.runtime.name,
                sandboxKind: sandbox.kind,
                ...(sandboxCtx.worktree ? { worktree: structuredClone(sandboxCtx.worktree) } : {}),
                workflowId: workflow.id,
                workflowName: workflow.name,
                complexity: selection.complexity,
                task: enrichedTask,
                ...(resolvedBudget ? { budget: resolvedBudget } : {}),
                ...(state.attachments ? { attachments: state.attachments } : {}),
                ...(state.projectContextSources ? { projectContextSources: state.projectContextSources } : {}),
                stages: workflow.stages.map((s) => {
                    // Inclui as aprovações dos sub-workflows, para que a retomada também as reconheça.
                    const approvals = this.workflowRegistry.findMandatoryApprovals(workflowEntry, [s], [selection.complexity]);
                    return {
                        id: s.id,
                        title: s.title,
                        agent: s.kind === "script"
                            ? "script"
                            : s.kind === "workflow"
                                ? (s.workflow ?? "workflow")
                                : s.kind === "parallel"
                                    ? "parallel"
                                    : (s.agent ?? "agent"),
                        gate: s.gate,
                        gateAllowSkip: s.gate_allow_skip && !approvals.length,
                        mandatoryApprovals: approvals.map(approval => ({
                            id: approvalIdentity(approval), ...(approval.bypasses.length ? { bypasses: approval.bypasses } : {}),
                        })),
                        kind: s.kind,
                        ...(s.optional ? { optional: true, optionalDefault: s.optional_default ?? "skip" } : {}),
                    };
                }),
            });
            for (const item of preloadedEvents) {
                this.emit({
                    type: "artifact.saved",
                    timestamp: new Date().toISOString(),
                    key: item.key,
                    stageId: state.artifactRecords[item.key]?.stageId,
                    path: item.path,
                    relativePath: item.relativePath,
                    source: "preloaded",
                    content: state.artifacts[item.key],
                });
            }
            // Trabalho deixado por outra etapa na sessão anterior não pertence à etapa que vai começar.
            if (checkpointSandbox && sandboxCtx.worktree && previous?.worktree?.pendingTree) {
                const owner = previous.stageRuns.findLast(run => !run.parentStageKey);
                if (owner?.stageId !== options.fromStage) {
                    const checkpoint = await checkpointSandbox.createCheckpoint(sandboxCtx, {
                        stageId: owner?.stageId ?? "retomada",
                        stageName: owner?.stageTitle ?? "Alterações da sessão anterior",
                        attempt: owner?.attempt ?? 1,
                    });
                    state.worktree = structuredClone(sandboxCtx.worktree);
                    if (checkpoint)
                        this.emit({
                            type: "worktree.checkpoint", timestamp: checkpoint.createdAt, checkpoint, headCommit: checkpoint.afterCommit,
                        });
                }
            }
            const publishedFiles = new PublishedFiles(sandboxCtx.workingDirectory, async (drafts) => {
                const recorder = this.activeRecorder;
                recorder?.setDraftArtifacts(drafts.map(({ file, key, backupFile }) => ({
                    key,
                    relativePath: formatRelativeArtifactPath(file, sandboxCtx.workingDirectory),
                    ...(backupFile ? { backupPath: formatRelativeArtifactPath(backupFile, sandboxCtx.workingDirectory) } : {}),
                })));
                // Sem este registro, uma queda faria a retomada tomar o rascunho por aprovado. Se nenhuma sessão pode ser
                // retomada, por não ter chegado ao disco ou por estar atrás da worktree, a falha segue como aviso.
                const headCommit = sandboxCtx.worktree?.headCommit;
                const required = drafts.length > 0 &&
                    Boolean(recorder?.isResumableAt(headCommit) || previous && previous.worktree?.headCommit === headCommit);
                await recorder?.flush(required).catch(cause => {
                    const files = drafts.map(({ file }) => `"${formatRelativeArtifactPath(file, sandboxCtx.workingDirectory)}"`).join(", ");
                    throw new Error(`Não foi possível gravar o histórico antes de refazer ${files}. O conteúdo aprovado foi mantido. ` +
                        `Verifique o espaço em disco e continue com devx resume ${runId}.`, { cause });
                });
            });
            // Uma retomada só carrega os artefatos das etapas anteriores à inicial. Os que ela vai refazer
            // podem ter sido aprovados em qualquer sessão da cadeia.
            if (previous?.workflowId === workflow.id) {
                const checked = new Set();
                for await (const session of this.resumeChain(previous)) {
                    if (session.workflowId !== workflow.id)
                        break;
                    for (const draft of session.draftArtifacts ?? [])
                        if (!draft.backupPath)
                            checked.add(draft.relativePath);
                    const paths = Object.values(session.artifactRecords).map(record => record.relativePath);
                    for (const relativePath of [...paths, ...(session.publishedArtifactPaths ?? [])]) {
                        if (!relativePath || checked.has(relativePath))
                            continue;
                        checked.add(relativePath);
                        const content = await readArtifactFileIfExists(resolvePrevious(relativePath), sandboxCtx.workingDirectory).catch(() => undefined);
                        if (content?.trim())
                            publishedFiles.publish(resolvePrevious(relativePath), content);
                    }
                }
            }
            for (const record of Object.values(state.artifactRecords)) {
                if (record.path)
                    publishedFiles.publish(record.path, record.content);
            }
            // Uma queda na primeira etapa não pode deixar a sessão sem os artefatos recebidos.
            await this.activeRecorder?.flush();
            preparing = false;
            let savedReviews = initialReviews;
            const rootResult = await this.executeWorkflowFrame(shared, {
                workflow,
                workflowEntry,
                isRoot: true,
                depth: 0,
                startCursor,
                stageStatuses,
                stageResults: state.stageResults,
                artifacts: state.artifacts,
                artifactRecords: state.artifactRecords,
                preloadedCount: preloadedEvents.length,
                skipInternalGates: false,
                publishedFiles,
                initialFeedback,
                reviews: initialReviews,
                onReviews: reviews => {
                    if (JSON.stringify(reviews) === JSON.stringify(savedReviews))
                        return;
                    savedReviews = reviews;
                    shared.reviewsChanged = true;
                    this.emit({ type: "reviews.updated", timestamp: new Date().toISOString(), reviews: structuredClone(reviews) });
                },
            });
            state.status = rootResult.status;
            if (rootResult.status === "blocked" && rootResult.blocker) {
                state.blocker = rootResult.blocker;
            }
            if (state.status !== "completed") {
                discardSessionGroups();
                state.stopReason =
                    rootResult.blocker?.reason ||
                        rootResult.error ||
                        (state.status === "blocked"
                            ? "Execução bloqueada aguardando desbloqueio."
                            : state.status === "aborted"
                                ? "Execução interrompida."
                                : "Execução sem conclusão.");
            }
            // Finalização explícita da worktree apenas quando o workflow concluir com sucesso.
            // Em falha, aborto ou exceção, a worktree permanece intacta ("active") para inspeção ou `devx resume`.
            if (state.status === "completed" && checkpointSandbox && sandboxCtx.worktree) {
                options.signal?.throwIfAborted();
                const finalDiff = await checkpointSandbox.getCumulativeDiff(sandboxCtx);
                const finalDiffStats = stripDiffForStorage(finalDiff);
                sandboxCtx.worktree.finalDiffSummary = finalDiffStats;
                const finalizeWithAction = async (action, removeWorktreeDir) => {
                    options.signal?.throwIfAborted();
                    if (action === "apply") {
                        const applyRes = await checkpointSandbox.applyToOriginal(sandboxCtx);
                        if (!applyRes.applied) {
                            return { done: false, applyError: applyRes };
                        }
                        this.emit({
                            type: "worktree.finalized",
                            timestamp: new Date().toISOString(),
                            action: "apply",
                            status: "applied",
                            diffSummary: finalDiffStats,
                        });
                        return { done: true };
                    }
                    if (action === "discard") {
                        await checkpointSandbox.discard(sandboxCtx);
                        this.emit({
                            type: "worktree.finalized",
                            timestamp: new Date().toISOString(),
                            action: "discard",
                            status: "discarded",
                            diffSummary: finalDiffStats,
                        });
                        return { done: true };
                    }
                    try {
                        await checkpointSandbox.keepBranch(sandboxCtx, { removeWorktreeDir });
                    }
                    catch (error) {
                        if (!removeWorktreeDir)
                            throw error;
                        return { done: false, applyError: { applied: false, reason: error instanceof Error ? error.message : String(error) } };
                    }
                    this.emit({
                        type: "worktree.finalized",
                        timestamp: new Date().toISOString(),
                        action: "keep",
                        status: "kept",
                        diffSummary: finalDiffStats,
                    });
                    return { done: true };
                };
                if (options.worktreeFinalizeHandler && !options.autoApprove) {
                    let lastApplyError;
                    let finalized = false;
                    for (let tries = 0; tries < 5 && !finalized; tries += 1) {
                        const req = {
                            runId,
                            workflowId: workflow.id,
                            workflowName: workflow.name,
                            originalRoot: sandboxCtx.worktree.originalRoot,
                            worktreePath: sandboxCtx.worktree.worktreePath,
                            branch: sandboxCtx.worktree.branch,
                            baseCommit: sandboxCtx.worktree.baseCommit,
                            headCommit: sandboxCtx.worktree.headCommit,
                            diffSummary: finalDiff,
                            ...(lastApplyError ? { lastApplyError } : {}),
                        };
                        const decision = await options.worktreeFinalizeHandler(req, options.signal);
                        options.signal?.throwIfAborted();
                        const outcome = await finalizeWithAction(decision.action, decision.removeWorktreeDir);
                        if (outcome.done) {
                            finalized = true;
                        }
                        else {
                            lastApplyError = outcome.applyError;
                        }
                    }
                    if (!finalized) {
                        await finalizeWithAction("keep");
                    }
                }
                else {
                    const action = options.worktreeFinalize ?? "keep";
                    const outcome = await finalizeWithAction(action);
                    if (!outcome.done && outcome.applyError) {
                        this.emit({
                            type: "runtime.warning",
                            timestamp: new Date().toISOString(),
                            code: "worktree_apply_conflict",
                            message: outcome.applyError.reason ?? "Conflito ao aplicar worktree; branch preservada.",
                        });
                        await checkpointSandbox.keepBranch(sandboxCtx);
                        this.emit({
                            type: "worktree.finalized",
                            timestamp: new Date().toISOString(),
                            action: "keep",
                            status: "kept",
                            diffSummary: finalDiffStats,
                            reason: outcome.applyError.reason,
                        });
                    }
                }
                state.worktree = structuredClone(sandboxCtx.worktree);
            }
            else if (sandboxCtx.worktree) {
                await checkpointSandbox?.recordPendingChanges?.(sandboxCtx);
                state.worktree = structuredClone(sandboxCtx.worktree);
            }
        }
        catch (error) {
            discardSessionGroups();
            const record = this.activeRecorder?.currentRecord;
            if (record && checkpointSandbox && sandboxCtx.worktree?.status === "active") {
                await checkpointSandbox.recordPendingChanges?.(sandboxCtx).catch(() => { });
                record.worktree = structuredClone(sandboxCtx.worktree);
            }
            throw error;
        }
        finally {
            livePub?.setSteeringEnabled(false);
            await steerWatcher?.stop();
            this.activeStageId = undefined;
            state.currentStageId = undefined;
            state.finishedAt = new Date().toISOString();
            try {
                if (shared.runtimeStarted || (preparing && workflowTreeHasAgents(workflowEntry, workflow))) {
                    await this.runtime.stop?.();
                }
            }
            catch (error) {
                // O encerramento não muda o resultado nem substitui o erro original da execução.
                this.emit({
                    type: "runtime.warning",
                    timestamp: new Date().toISOString(),
                    code: "runtime_stop_failed",
                    message: shared.secrets.redact(redactSecrets(`Falha ao encerrar o runtime: ${describeError(error)}`)),
                });
            }
            finally {
                await sandbox.dispose(sandboxCtx);
            }
        }
        const completedEvent = {
            type: "workflow.completed",
            timestamp: state.finishedAt,
            state,
        };
        this.activeRecorder?.onEvent(completedEvent);
        await this.activeRecorder?.flush();
        this.activeLivePublisher?.onEvent(completedEvent);
        await this.activeLivePublisher?.close();
        const visible = this.listeners.size ? runSecrets.payload(completedEvent) : completedEvent;
        for (const listener of this.listeners) {
            listener(visible);
        }
        for (const provider of this.integrations) {
            if (!provider.publishWorkflowSummary)
                continue;
            await provider.publishWorkflowSummary({
                issueId: options.issueId,
                workflowId: workflow.id,
                summary: buildRunSummary(state),
                status: state.status === "completed" || state.status === "blocked" || state.status === "failed" || state.status === "aborted"
                    ? state.status
                    : "failed",
                artifacts: state.artifacts,
            });
        }
        this.activeObserver?.onHarnessEvent(completedEvent);
        return state;
    }
    async executeWorkflowFrame(shared, frame) {
        const cwd = shared.sandboxCtx.workingDirectory;
        const publishedFiles = frame.publishedFiles ?? new PublishedFiles(cwd);
        try {
            return await this.runWorkflowFrame(shared, { ...frame, publishedFiles });
        }
        finally {
            // Falha, aborto ou exceção: nenhum rascunho fica no lugar do arquivo aprovado.
            await publishedFiles.discard(this.draftCopyPath(shared, frame)).catch(error => this.emit({
                type: "runtime.warning",
                timestamp: new Date().toISOString(),
                code: "artifact_restore_failed",
                message: `Não foi possível restaurar o artefato aprovado: ${error instanceof Error ? error.message : String(error)}`,
            }));
        }
    }
    draftCopyPath(shared, frame) {
        const id = randomUUID().slice(0, 8);
        return (key, file) => shared.artifactsDir && path.join(shared.artifactsDir, frame.frameArtifactsSubdir ?? path.join(".calls", shared.runId), "rascunhos", id, key, path.basename(file));
    }
    async runWorkflowFrame(shared, frame) {
        const { workflow, workflowEntry, isRoot, depth, stageStatuses, stageResults, artifacts, artifactRecords, skipInternalGates, publishedFiles, } = frame;
        const discardDrafts = () => publishedFiles.discard(this.draftCopyPath(shared, frame));
        const { options, sandboxCtx, approvalHandler, seenUsageIds, rootState } = shared;
        if (frame.itemBudget && workflow.stages.some(s => s.for_each)) {
            throw new Error(`for_each aninhado não é permitido no workflow "${workflow.id}".`);
        }
        assertModelAllowedByGovernance(this.governance, workflow.default_model, `workflow "${workflow.id}"`);
        if (this.governance?.allowedModels) {
            for (const stage of workflow.stages) {
                assertModelAllowedByGovernance(this.governance, stage.model, `etapa "${stage.id}"`);
                for (const branch of stage.branches ?? []) {
                    assertModelAllowedByGovernance(this.governance, branch.model, `branch "${branch.id}" da etapa "${stage.id}"`);
                }
            }
        }
        const workflowScriptRoot = workflowEntry?.scriptRoot;
        const { agentRegistry: scopedAgentRegistry, skillRegistry: scopedSkillRegistry, toolRegistry: scopedToolRegistry, } = this.workflowRegistry.resolveScopedRegistries(workflowEntry, {
            agentRegistry: this.agentRegistry,
            skillRegistry: this.skillRegistry,
            toolRegistry: this.toolRegistry,
        });
        const stageIndexById = new Map();
        workflow.stages.forEach((s, idx) => stageIndexById.set(s.id, idx));
        const stageDecisions = isRoot ? { ...rootState.stageDecisions } : {};
        const agentModel = (id) => options.agentModelOverrides && Object.hasOwn(options.agentModelOverrides, id)
            ? options.agentModelOverrides[id]
            : undefined;
        const stageAttempts = new Map();
        const correctingFormat = new Set();
        const feedbackByStage = new Map();
        // Parecer que manda refazer uma etapa. Se ela falhar antes de concluir, as tentativas seguintes ainda precisam
        // dele, assim como os itens restantes de um lote (próprio ou aninhado).
        const reviewFeedback = new Map();
        const setReviewFeedback = (stageId, feedback) => {
            feedbackByStage.set(stageId, feedback);
            reviewFeedback.set(stageId, feedback);
        };
        if (options.fromStage && frame.initialFeedback) {
            setReviewFeedback(options.fromStage, frame.initialFeedback);
        }
        let terminalFailure = false;
        const skipSatisfiedStages = isRoot ? (options.skipSatisfiedStages ?? true) : false;
        const autoSkippedStages = new Set();
        const producedKeys = new Set();
        const outputOwners = new Map();
        // Resposta de uma tentativa que falhou, exposta como artefato, e o registro aprovado que ela substituiu.
        const failureOutputs = new Map();
        const claimOutput = (absolutePath, stageId, key) => {
            if (frameArtifactsDir) {
                const relative = path.relative(frameArtifactsDir, absolutePath);
                const first = relative.split(path.sep)[0];
                if (!relative || first === ".calls" || (!isRoot && (first === ".." || path.isAbsolute(relative)))) {
                    throw new Error(`Saída "${key}" da etapa "${stageId}" invade um diretório reservado ou fica fora do diretório do sub-workflow: ${absolutePath}`);
                }
            }
            const owner = `${stageId}:${key}`;
            const previous = outputOwners.get(absolutePath);
            if (previous && previous !== owner) {
                throw new Error(`Caminho de saída duplicado entre "${previous}" e "${owner}": ${absolutePath}`);
            }
            outputOwners.set(absolutePath, owner);
        };
        let startCursor = frame.startCursor;
        let cursor = 0;
        let frameStatus = "running";
        let frameBlocker;
        let lastStageOutput = "";
        let lastOutputKey;
        let lastOutputTruncated = false;
        const truncatedKeys = new Set();
        let lastStageError;
        const frameArtifactsDir = shared.artifactsDir && frame.frameArtifactsSubdir
            ? path.join(shared.artifactsDir, frame.frameArtifactsSubdir)
            : shared.artifactsDir;
        const frameRelativeArtifactsDir = frameArtifactsDir
            ? formatRelativeArtifactPath(frameArtifactsDir, sandboxCtx.workingDirectory)
            : undefined;
        const groupSessionKey = (group) => `session-group:${JSON.stringify([frame.callPathPrefix ?? "", workflow.id, group])}`;
        // Verificados antes do salto para que o parecer fique registrado e chegue à retomada.
        const skippedApproval = (first, targetIdx) => {
            const [approval] = this.workflowRegistry.findMandatoryApprovals(workflowEntry, workflow.stages.slice(first, Math.max(first, targetIdx)), [shared.complexity]);
            return approval && `O salto para "${workflow.stages[targetIdx].id}" não pode ignorar a aprovação obrigatória "${approval.path}".`;
        };
        const jumpLimit = (targetIdx, first = cursor + 1) => {
            const target = workflow.stages[targetIdx];
            const approval = skippedApproval(first, targetIdx);
            if (approval)
                return approval;
            if (shared.totalStepsExecuted >= shared.maxTotalSteps) {
                return `Limite global de etapas (${shared.maxTotalSteps}) excedido durante o workflow "${workflow.id}".`;
            }
            return (stageAttempts.get(target.id) ?? 0) >= target.max_attempts
                ? `Etapa "${target.id}" atingiu o limite de tentativas (${target.max_attempts}/${target.max_attempts}).`
                : undefined;
        };
        // Pareceres ainda não atendidos: os desta execução, os recebidos da etapa pai e os dos sub-workflows
        // das etapas daqui. Cada mudança chega à raiz e à sessão na hora, para que uma queda não os perca.
        const inherited = new Set(frame.reviews);
        let reviews = [...inherited];
        // O workflow pode ter mudado desde a sessão anterior. Sem a etapa que devia atendê-los, valem para todas daqui.
        const frameFeedback = [
            frame.feedback, describeReviews(reviews.filter(({ path: [step] }) => !stageIndexById.has(step.stage)), frame.itemId),
        ].filter(Boolean).join("\n\n") || undefined;
        // Na raiz, a sessão já registra o último retorno em pendingJump.
        let jump;
        if (options.fromStage && frame.initialFeedback) {
            jump = { path: [{ stage: options.fromStage }], feedback: frame.initialFeedback };
            reviews.push(jump);
        }
        const setReviews = (next) => {
            reviews = next;
            frame.onReviews(isRoot ? next.filter(review => review !== jump) : next);
        };
        // Chamada junto do evento que conclui a etapa: se o processo cair antes dele, ela será refeita com o parecer.
        const settleReview = (stageId) => {
            reviewFeedback.delete(stageId);
            if (reviews.some(review => review.path[0].stage === stageId)) {
                setReviews(reviews.filter(review => review.path[0].stage !== stageId));
            }
        };
        const requireReview = (target, feedback) => {
            jump = { path: [{ stage: target }], feedback };
            shared.reviewsChanged = true;
            setReviews([...reviews.filter(review => review.path.length > 1 || review.path[0].stage !== target), jump]);
        };
        // A etapa cumpriu os retornos feitos aqui. Se voltar a rodar, ainda deve atender os da etapa pai e os do sub-workflow dela.
        const dropOwnReview = (stageId) => {
            reviewFeedback.delete(stageId);
            reviews = reviews.filter(review => review.path.length > 1 || inherited.has(review) || review.path[0].stage !== stageId);
        };
        const isInnerReview = ({ path: [step, ...rest] }, stageId, itemId) => rest.length > 0 && step.stage === stageId &&
            (itemId === undefined || step.item === undefined || persistedText(step.item) === persistedText(itemId));
        const returnTo = (targetIdx, feedback, blocked) => {
            if (targetIdx > cursor) {
                // Se esta etapa voltar a rodar, ainda deve atender os pareceres do sub-workflow dela.
                const { id } = workflow.stages[cursor];
                reviewFeedback.delete(id);
                setReviews(reviews.filter(review => review.path.length > 1 || review.path[0].stage !== id));
                return {};
            }
            const target = workflow.stages[targetIdx].id;
            requireReview(target, feedback);
            if (!blocked)
                for (const candidate of workflow.stages.slice(targetIdx)) {
                    stageStatuses[candidate.id] = "pending";
                    delete stageDecisions[candidate.id];
                }
            return { transition: { statuses: { ...stageStatuses }, invalidated: [], feedback, target } };
        };
        options.signal?.throwIfAborted();
        while (cursor < workflow.stages.length) {
            if (shared.reviewsChanged) {
                shared.reviewsChanged = false;
                await this.activeRecorder?.flush();
            }
            options.signal?.throwIfAborted();
            const stage = workflow.stages[cursor];
            const checkpointKey = frame.callPathPrefix ? `${frame.callPathPrefix}/${stage.id}` : stage.id;
            const sessionHandleKey = stage.session_group
                ? groupSessionKey(stage.session_group)
                : checkpointKey;
            const clearCheckpoint = (key) => {
                const old = shared.forEachCheckpoints.get(key);
                if (!old)
                    return;
                shared.forEachCheckpoints.delete(key);
                if (rootState.forEachCheckpoints)
                    delete rootState.forEachCheckpoints[key];
                this.emit({
                    type: "for_each.checkpoint", timestamp: new Date().toISOString(),
                    stageId: old.stageId, stageKey: key, checkpoint: { ...old, completedItems: [] },
                });
            };
            const batchKey = (stageId) => forEachCheckpointKey(frame.callPathPrefix ? `${frame.callPathPrefix}/${stageId}` : stageId);
            // Inclui os lotes aninhados nos sub-workflows chamados pela etapa.
            const clearStageCheckpoints = (stageId) => {
                const own = batchKey(stageId);
                for (const key of [...shared.forEachCheckpoints.keys()]) {
                    if (key === own || key.startsWith(own + "/"))
                        clearCheckpoint(key);
                }
            };
            const invalidateFrom = (target) => {
                for (const candidate of workflow.stages.slice(target))
                    clearStageCheckpoints(candidate.id);
            };
            const stageAgentLabel = stage.kind === "script"
                ? "script"
                : stage.kind === "workflow"
                    ? (stage.workflow ?? "workflow")
                    : stage.kind === "parallel"
                        ? "parallel"
                        : (stage.agent ?? "agent");
            const displayTitle = frame.titlePrefix ? `${frame.titlePrefix} › ${stage.title}` : stage.title;
            const previousActiveStageId = this.activeStageId;
            this.activeStageId = isRoot ? stage.id : (frame.rootStageId ?? stage.id);
            if (isRoot) {
                rootState.currentStageId = stage.id;
            }
            try {
                if (isRoot && cursor < startCursor) {
                    autoSkippedStages.add(stage.id);
                    if (stageStatuses[stage.id] === "completed" || stageStatuses[stage.id] === "skipped") {
                        cursor += 1;
                        continue;
                    }
                    stageStatuses[stage.id] = "skipped";
                    const skippedResult = {
                        stageId: stage.id,
                        stageKind: stage.kind,
                        agentId: stageAgentLabel,
                        ...(stage.kind === "workflow" ? { childWorkflowId: stage.workflow } : {}),
                        status: "skipped",
                        output: `Etapa pulada porque a execução começou a partir de "${options.fromStage}"`,
                        attempt: 0,
                        loadedAgents: [],
                        loadedSkills: [],
                        invokedSkills: [],
                        durationMs: 0,
                    };
                    stageResults.push(skippedResult);
                    this.emit({
                        type: "stage.completed",
                        timestamp: new Date().toISOString(),
                        result: skippedResult,
                    });
                    cursor += 1;
                    continue;
                }
                startCursor = 0; // Backward transitions must execute previously skipped stages.
                const stageCanAutoSkip = stage.kind === "agent" ||
                    (stage.kind === "workflow" &&
                        !this.workflowRegistry.workflowTreeHasScriptsOrHooks(this.workflowRegistry.resolveChildWorkflowEntry(workflowEntry, stage.workflow), undefined, true));
                if (isRoot &&
                    stageCanAutoSkip && stage.gate_allow_skip && !stage.on && !stage.ask_user &&
                    stage.before.length === 0 &&
                    stage.after.length === 0 &&
                    skipSatisfiedStages &&
                    frame.preloadedCount > 0 &&
                    options.fromStage !== stage.id &&
                    !options.includeOptionalStages?.includes(stage.id) &&
                    !autoSkippedStages.has(stage.id) &&
                    !feedbackByStage.has(stage.id) &&
                    !reviews.some(review => isInnerReview(review, stage.id)) &&
                    (stageAttempts.get(stage.id) ?? 0) === 0) {
                    const expectedKeys = stage.outputs.length > 0
                        ? stage.outputs.filter((o) => o.required).map((o) => o.key)
                        : stage.artifact_key
                            ? [stage.artifact_key]
                            : [];
                    if (expectedKeys.length > 0 && expectedKeys.every((k) => artifactRecords[k]?.source === "preloaded")) {
                        autoSkippedStages.add(stage.id);
                        stageStatuses[stage.id] = "skipped";
                        const producedArtifacts = expectedKeys.map((k) => ({
                            key: k,
                            path: artifactRecords[k]?.path,
                            relativePath: artifactRecords[k]?.relativePath,
                        }));
                        const skippedResult = {
                            stageId: stage.id,
                            stageKind: stage.kind,
                            agentId: stageAgentLabel,
                            ...(stage.kind === "workflow" ? { childWorkflowId: stage.workflow } : {}),
                            status: "skipped",
                            output: `Etapa pulada porque os artefatos já foram fornecidos: ${expectedKeys.join(", ")}`,
                            attempt: 0,
                            loadedAgents: [],
                            loadedSkills: [],
                            invokedSkills: [],
                            durationMs: 0,
                            producedArtifacts,
                        };
                        stageResults.push(skippedResult);
                        this.emit({
                            type: "stage.completed",
                            timestamp: new Date().toISOString(),
                            result: skippedResult,
                        });
                        cursor += 1;
                        continue;
                    }
                }
                if (stage.when_complexity &&
                    stage.when_complexity.length > 0 &&
                    !stage.when_complexity.includes(shared.complexity)) {
                    const skippedScope = isRoot
                        ? {}
                        : {
                            callPath: `${frame.callPathPrefix}/${stage.id}#0`,
                            rootStageId: frame.rootStageId,
                            parentStageKey: frame.parentStageKey,
                        };
                    stageStatuses[stage.id] = "skipped";
                    const skippedResult = {
                        stageId: stage.id,
                        stageKind: stage.kind,
                        agentId: stageAgentLabel,
                        ...(stage.kind === "workflow" ? { childWorkflowId: stage.workflow } : {}),
                        ...skippedScope,
                        status: "skipped",
                        output: `Etapa pulada porque a complexidade "${shared.complexity}" não está em [${stage.when_complexity.join(", ")}]`,
                        attempt: 0,
                        loadedAgents: [],
                        loadedSkills: [],
                        invokedSkills: [],
                        durationMs: 0,
                    };
                    stageResults.push(skippedResult);
                    this.emit({
                        type: "stage.completed",
                        timestamp: new Date().toISOString(),
                        ...skippedScope,
                        result: skippedResult,
                    });
                    cursor += 1;
                    continue;
                }
                if (stage.optional &&
                    (stageAttempts.get(stage.id) ?? 0) === 0) {
                    const preGateScope = isRoot
                        ? {}
                        : {
                            callPath: `${frame.callPathPrefix}/${stage.id}#0`,
                            rootStageId: frame.rootStageId,
                            parentStageKey: frame.parentStageKey,
                        };
                    const optionalDefault = stage.optional_default ?? "skip";
                    let optionalAction = "run";
                    let skipReason = "Etapa opcional pulada pelo usuário.";
                    let abortFeedback;
                    const currentOptionalPath = stripAttemptNumbers(isRoot ? stage.id : `${frame.callPathPrefix}/${stage.id}`);
                    const normalizedBlockedPath = options.resumeBlockedCallPath
                        ? stripAttemptNumbers(options.resumeBlockedCallPath)
                        : undefined;
                    const isResumingBlockedOptional = Boolean((isRoot && options.resumeBlockedStageId === stage.id) ||
                        (normalizedBlockedPath &&
                            (normalizedBlockedPath === currentOptionalPath ||
                                normalizedBlockedPath.startsWith(`${currentOptionalPath}/`))));
                    if ((isRoot && options.fromStage === stage.id && !options.automaticResume) || isResumingBlockedOptional) {
                        optionalAction = "run";
                    }
                    else if (isRoot && options.includeOptionalStages?.includes(stage.id)) {
                        optionalAction = "run";
                    }
                    else if (isRoot && options.skipOptionalStages?.includes(stage.id)) {
                        optionalAction = "skip";
                        skipReason = "Etapa opcional pulada via --skip-optional.";
                    }
                    else if (skipInternalGates || options.autoApprove) {
                        if (optionalDefault === "skip") {
                            optionalAction = "skip";
                            skipReason = "Etapa opcional pulada pelo padrão (optional_default = skip).";
                        }
                        else {
                            optionalAction = "run";
                        }
                    }
                    else {
                        stageStatuses[stage.id] = "awaiting_approval";
                        rootState.status = "awaiting_approval";
                        const previewLines = [];
                        if (stage.description)
                            previewLines.push(stage.description);
                        const targetDesc = stage.kind === "script"
                            ? `Script: ${stage.script ?? stage.command?.join(" ") ?? "script"}`
                            : stage.kind === "workflow"
                                ? `Sub-workflow: ${stage.workflow}`
                                : `Agente: ${stage.agent}`;
                        previewLines.push(targetDesc);
                        if (stage.skills.length > 0) {
                            previewLines.push(`Skills: ${stage.skills.join(", ")}`);
                        }
                        if (stage.custom_tools.length > 0) {
                            previewLines.push(`Tools: ${stage.custom_tools.join(", ")}`);
                        }
                        if (stage.mcp_servers.length > 0) {
                            previewLines.push(`MCP: ${stage.mcp_servers.join(", ")}`);
                        }
                        if (stage.outputs.length > 0) {
                            previewLines.push(`Artefatos previstos: ${stage.outputs.map((o) => o.key).join(", ")}`);
                        }
                        else if (stage.artifact_key) {
                            previewLines.push(`Artefato previsto: ${stage.artifact_key}`);
                        }
                        previewLines.push(`Padrão automático (-y / CI): ${optionalDefault === "run" ? "executar" : "pular"}`);
                        const optionalRequest = {
                            kind: "optional_stage",
                            stageKind: stage.kind,
                            optionalDefault,
                            workflowId: workflow.id,
                            stageId: stage.id,
                            stageTitle: displayTitle,
                            agentId: stageAgentLabel,
                            attempt: 0,
                            ...preGateScope,
                            summary: stage.optional_message ??
                                `Etapa opcional "${displayTitle}". Deseja executá-la agora?`,
                            output: previewLines.join("\n"),
                            loadedSkills: [],
                        };
                        this.emit({
                            type: "gate.requested",
                            timestamp: new Date().toISOString(),
                            ...preGateScope,
                            request: optionalRequest,
                        });
                        const decision = await waitForApproval(approvalHandler, optionalRequest, options.signal);
                        this.emit({
                            type: "gate.resolved",
                            timestamp: new Date().toISOString(),
                            ...preGateScope,
                            stageId: stage.id,
                            kind: "optional_stage",
                            decision,
                        });
                        rootState.status = "running";
                        stageStatuses[stage.id] = "pending";
                        if (decision.action === "abort") {
                            optionalAction = "abort";
                            abortFeedback = decision.feedback;
                        }
                        else if (decision.action === "skip") {
                            optionalAction = "skip";
                            skipReason = decision.feedback?.trim()
                                ? `Etapa opcional pulada pelo usuário (${decision.feedback.trim()}).`
                                : "Etapa opcional pulada pelo usuário.";
                        }
                        else {
                            optionalAction = "run";
                            if (decision.feedback?.trim()) {
                                setReviewFeedback(stage.id, [feedbackByStage.get(stage.id), decision.feedback.trim()].filter(Boolean).join("\n\n"));
                            }
                        }
                    }
                    if (optionalAction === "abort") {
                        stageStatuses[stage.id] = "pending";
                        frameStatus = "aborted";
                        lastStageError = abortFeedback ?? "Execução abortada na etapa opcional.";
                        break;
                    }
                    if (optionalAction === "skip") {
                        feedbackByStage.delete(stage.id);
                        settleReview(stage.id);
                        stageStatuses[stage.id] = "skipped";
                        const skippedResult = {
                            stageId: stage.id,
                            stageKind: stage.kind,
                            agentId: stageAgentLabel,
                            ...(stage.kind === "workflow" ? { childWorkflowId: stage.workflow } : {}),
                            ...preGateScope,
                            status: "skipped",
                            gateAction: "skip",
                            output: skipReason,
                            attempt: 0,
                            loadedAgents: [],
                            loadedSkills: [],
                            invokedSkills: [],
                            durationMs: 0,
                        };
                        stageResults.push(skippedResult);
                        this.emit({
                            type: "stage.completed",
                            timestamp: new Date().toISOString(),
                            ...preGateScope,
                            result: skippedResult,
                        });
                        cursor += 1;
                        continue;
                    }
                }
                if (frame.itemBudget && frame.itemBudget.remaining <= 0) {
                    frameStatus = "failed";
                    lastStageError = `Limite local de etapas do item (${frame.itemBudget.limit}) excedido durante o sub-workflow "${workflow.id}".`;
                    break;
                }
                if (shared.totalStepsExecuted >= shared.maxTotalSteps) {
                    frameStatus = "failed";
                    lastStageError = `Limite global de etapas (${shared.maxTotalSteps}) excedido durante o workflow "${workflow.id}".`;
                    break;
                }
                if (stage.kind !== "script") {
                    const budgetErr = checkBudgetExceeded(shared);
                    if (budgetErr) {
                        terminalFailure = true;
                        frameStatus = "failed";
                        stageStatuses[stage.id] = "failed";
                        lastStageError = budgetErr;
                        const attemptNum = (stageAttempts.get(stage.id) ?? 0) + 1;
                        const failCallPath = isRoot ? undefined : `${frame.callPathPrefix}/${stage.id}#${attemptNum}`;
                        const failScope = isRoot
                            ? {}
                            : {
                                callPath: failCallPath,
                                rootStageId: frame.rootStageId,
                                parentStageKey: frame.parentStageKey,
                            };
                        const budgetResult = {
                            stageId: stage.id,
                            stageKind: stage.kind,
                            agentId: stage.agent ?? stage.workflow ?? stage.kind,
                            ...failScope,
                            status: "failed",
                            output: "",
                            attempt: attemptNum,
                            loadedAgents: [],
                            loadedSkills: [],
                            invokedSkills: [],
                            durationMs: 0,
                            error: budgetErr,
                        };
                        stageResults.push(budgetResult);
                        this.emit({
                            type: "stage.completed",
                            timestamp: new Date().toISOString(),
                            ...failScope,
                            result: budgetResult,
                        });
                        break;
                    }
                }
                shared.totalStepsExecuted += 1;
                if (frame.itemBudget)
                    frame.itemBudget.remaining--;
                const attempt = (stageAttempts.get(stage.id) ?? 0) + 1;
                if (attempt > stage.max_attempts) {
                    frameStatus = "failed";
                    stageStatuses[stage.id] = "failed";
                    lastStageError = `Etapa "${stage.id}" atingiu o limite de tentativas (${stage.max_attempts}/${stage.max_attempts}).`;
                    break;
                }
                stageAttempts.set(stage.id, attempt);
                stageStatuses[stage.id] = "running";
                if (stageDecisions[stage.id]) {
                    delete stageDecisions[stage.id];
                    if (isRoot)
                        this.activeRecorder?.setStageDecisions(stageDecisions);
                }
                const stageCallPath = isRoot ? undefined : `${frame.callPathPrefix}/${stage.id}#${attempt}`;
                const stageScope = isRoot
                    ? {}
                    : {
                        callPath: stageCallPath,
                        rootStageId: frame.rootStageId,
                        parentStageKey: frame.parentStageKey,
                    };
                // Consumir o handle antes de qualquer hook, validação ou envio desta tentativa.
                const existingHandle = shared.reusableSessions.get(sessionHandleKey);
                if (existingHandle) {
                    shared.reusableSessions.delete(sessionHandleKey);
                    if (rootState.reusableSessions)
                        delete rootState.reusableSessions[sessionHandleKey];
                    this.emit({
                        type: "session.reusable_updated", timestamp: new Date().toISOString(),
                        ...stageScope, stageKey: sessionHandleKey, entry: undefined,
                    });
                    await this.activeRecorder?.flush(true);
                }
                const stageStartMs = Date.now();
                const stageLoadedAgents = [];
                const stageLoadedSkills = [];
                const recordLoaded = (event) => {
                    if (event.kind === "skill" && stageLoadedSkills.includes(event.id))
                        return;
                    const scopedEvent = { ...event, ...stageScope };
                    rootState.loadHistory.push(scopedEvent);
                    if (event.kind === "agent" && !stageLoadedAgents.includes(event.id)) {
                        stageLoadedAgents.push(event.id);
                    }
                    if (event.kind === "skill") {
                        stageLoadedSkills.push(event.id);
                    }
                    this.emit({
                        type: "resource.loaded",
                        timestamp: scopedEvent.timestamp,
                        ...stageScope,
                        resource: scopedEvent,
                    });
                };
                const interventionsSnapshot = stage.kind === "workflow" || stage.kind === "parallel" ? [] : this.pendingInterventions.splice(0);
                let interventionsSent = false;
                const ownFeedback = [
                    frameFeedback, feedbackByStage.get(stage.id),
                    describeReviews(reviews.filter(review => inherited.has(review) && review.path.length === 1 && review.path[0].stage === stage.id), frame.itemId),
                ].filter(Boolean).join("\n\n") || undefined;
                // No sub-workflow, o parecer interno vai só para a etapa que deve atendê-lo.
                const feedback = [ownFeedback, describeReviews(reviews.filter(review => isInnerReview(review, stage.id)))]
                    .filter(Boolean).join("\n\n") || undefined;
                feedbackByStage.delete(stage.id);
                const artifactPathCtx = {
                    artifactsDir: frameArtifactsDir,
                    runId: shared.runId,
                    runSlug: shared.runSlug,
                    workflowId: workflow.id,
                    stageId: stage.id,
                    workingDirectory: sandboxCtx.workingDirectory,
                };
                // Recheck path handoffs after intervening stages may have changed the workspace.
                const inputsToRecheck = stage.kind === "parallel"
                    ? stage.branches.flatMap((b) => b.inputs.map((input) => ({ input, template: b.prompt_template })))
                    : stage.inputs.map((input) => ({ input, template: stage.prompt_template }));
                for (const { input, template } of inputsToRecheck) {
                    const record = artifactRecords[input.key];
                    if (record?.path &&
                        (input.inject === "path" ||
                            (template?.includes(`{{artifact_paths.${input.key}}}`) ?? false))) {
                        const content = await readArtifactFileIfExists(record.path, sandboxCtx.workingDirectory);
                        if (content !== record.content) {
                            throw new Error(`Artefato "${input.key}" alterado ou removido após validação: ${record.relativePath}.`);
                        }
                    }
                }
                const resolvedOutputs = [];
                const stageOutputsToResolve = stage.kind === "parallel"
                    ? stage.branches.flatMap((branch) => branch.outputs)
                    : stage.outputs;
                // Um veredito inválido ou um hook pode reprovar a exportação mesmo sem gate.
                const separateDrafts = (stage.kind === "workflow" && (stage.on || stage.gate === "approval")) ||
                    (stage.kind === "parallel" && stage.gate === "approval");
                for (const out of stageOutputsToResolve) {
                    const pathTemplate = out.path ?? (frameArtifactsDir ? `{{artifacts_dir}}/${out.key}.md` : undefined);
                    if (pathTemplate) {
                        const resolved = await resolveWorkspaceArtifactPath(pathTemplate, artifactPathCtx, `${stage.id}.outputs.${out.key}`);
                        claimOutput(resolved.absolutePath, stage.id, out.key);
                        let draftAbsolutePath;
                        let draftRelativePath;
                        if (separateDrafts && shared.artifactsDir) {
                            const draftRel = path.posix.join(".calls", shared.runId, `${stage.id}-${attempt}-export`, out.key, path.basename(resolved.absolutePath));
                            const draftResolved = await resolveWorkspaceArtifactPath(`{{artifacts_dir}}/${draftRel}`, artifactPathCtx, `${stage.id}.outputs.${out.key}.draft`);
                            draftAbsolutePath = draftResolved.absolutePath;
                            draftRelativePath = draftResolved.relativePath;
                        }
                        resolvedOutputs.push({ output: out, ...resolved, draftAbsolutePath, draftRelativePath });
                    }
                    else {
                        resolvedOutputs.push({ output: out });
                    }
                }
                const directOutputs = resolvedOutputs.flatMap(({ output, absolutePath, draftAbsolutePath }) => absolutePath && !draftAbsolutePath && stage.kind !== "parallel" ? [{ key: output.key, file: absolutePath }] : []);
                if (frameArtifactsDir && !resolvedOutputs.length && (stage.kind === "agent" || stage.artifact_key)) {
                    const key = stage.artifact_key ?? stage.id;
                    directOutputs.push({ key, file: path.join(frameArtifactsDir, `${key}.md`) });
                }
                for (const { key, file } of directOutputs) {
                    // A cópia só serve à retomada. Na worktree ela apareceria no diff, e o histórico já guarda o conteúdo.
                    const backup = isRoot && frameArtifactsDir && !sandboxCtx.worktree && this.activeRecorder
                        ? path.join(frameArtifactsDir, ".calls", shared.runId, "aprovados", key, path.basename(file))
                        : undefined;
                    await publishedFiles.open(file, key, backup);
                }
                const sandbox = options.sandboxOverride ?? this.sandbox;
                const checkpointSandbox = isRoot && isCheckpointableSandbox(sandbox) && sandboxCtx.worktree?.enabled
                    ? sandbox
                    : undefined;
                let stageBeforeCommit;
                if (checkpointSandbox) {
                    stageBeforeCommit = await checkpointSandbox.getHeadCommit(sandboxCtx);
                }
                // Validate required declared inputs before invoking agent, script, parallel, or sub-workflow
                const missingInputsSet = new Set(stage.inputs
                    .filter((inp) => inp.required && (!Object.hasOwn(artifacts, inp.key) || !artifacts[inp.key]?.trim()))
                    .map((inp) => inp.key));
                if (stage.for_each && (!Object.hasOwn(artifacts, stage.for_each) || !artifacts[stage.for_each]?.trim())) {
                    missingInputsSet.add(stage.for_each);
                }
                if (stage.kind === "parallel") {
                    for (const branch of stage.branches) {
                        for (const inp of branch.inputs) {
                            if (inp.required && (!Object.hasOwn(artifacts, inp.key) || !artifacts[inp.key]?.trim())) {
                                missingInputsSet.add(inp.key);
                            }
                        }
                    }
                }
                const missingInputs = Array.from(missingInputsSet);
                let permissionAborted = false;
                const { secrets } = shared;
                const permissionController = new AbortController();
                const stageSignal = options.signal
                    ? AbortSignal.any([options.signal, permissionController.signal])
                    : permissionController.signal;
                const recordPermissionDecision = (record) => {
                    rootState.permissionDecisions ??= [];
                    rootState.permissionDecisions.push(record);
                    this.emit({
                        type: "permission.resolved",
                        timestamp: record.timestamp,
                        ...stageScope,
                        stageId: stage.id,
                        record,
                    });
                };
                const checkLocalTrust = async (descriptor) => {
                    if (!shared.enforceLocalTrust) {
                        return { ok: true };
                    }
                    options.signal?.throwIfAborted();
                    const evaluated = await evaluatePermissionRequest({
                        policy: shared.permissionPolicy,
                        memory: shared.permissionMemory,
                        descriptor,
                        context: {
                            workflowId: workflow.id,
                            stageId: stage.id,
                            stageTitle: displayTitle,
                            agentId: stageAgentLabel,
                            attempt,
                            scope: stageScope,
                        },
                        interactive: shared.interactivePermissions,
                        handler: options.permissionHandler,
                        isAutopilotEnabled: options.isAutopilotEnabled,
                        signal: options.signal,
                        onPromptRequested: (request) => {
                            this.emit({
                                type: "permission.requested",
                                timestamp: new Date().toISOString(),
                                ...stageScope,
                                request,
                            });
                        },
                        onDecisionRecorded: recordPermissionDecision,
                    });
                    if (evaluated.aborted) {
                        permissionAborted = true;
                        return {
                            ok: false,
                            aborted: true,
                            error: evaluated.reason ?? "Execução abortada ao avaliar permissão.",
                        };
                    }
                    if (!evaluated.approved) {
                        return {
                            ok: false,
                            aborted: false,
                            error: evaluated.reason ?? `Permissão negada para "${descriptor.summary}".`,
                        };
                    }
                    return { ok: true };
                };
                let formatError = false;
                const runHooks = async (phase, hooks, getContext) => {
                    for (let i = 0; i < hooks.length; i++) {
                        const hook = hooks[i];
                        const hookContext = getContext();
                        const displayCmd = hook.script
                            ? [hook.script, ...hook.args].join(" ")
                            : [...(hook.command ?? []), ...hook.args].join(" ");
                        secrets.collect({}, hook.env);
                        const safeDisplayCmd = sanitizePermissionText(displayCmd, secrets.redact);
                        const trust = await checkLocalTrust({
                            category: "hook",
                            source: "devx",
                            target: `${phase}:${hook.name} (${safeDisplayCmd})`,
                            matchCandidates: [
                                hook.name,
                                `hook:${hook.name}`,
                                `${phase}:${hook.name}`,
                                ...(hook.script ? [hook.script] : []),
                                ...(hook.command?.[0] ? [hook.command[0]] : []),
                                displayCmd,
                            ],
                            summary: `Executar hook ${phase} "${hook.name}": ${safeDisplayCmd}`,
                            sessionRuleKey: JSON.stringify(["hook", phase, hook]),
                            sessionRuleLabel: `hook ${phase} "${hook.name}"`,
                            details: [
                                ...(hook.env.length > 0 ? [`Variáveis permitidas (nomes): ${hook.env.join(", ")}`] : []),
                            ],
                        });
                        if (!trust.ok) {
                            return { ok: false, error: trust.error, denied: true };
                        }
                        const callPrefixToken = stageCallPath ?? `${stage.id}-${attempt}`;
                        const toolCallId = `hook-${phase}-${callPrefixToken}-${i + 1}${hookContext.suffix ? `-${hookContext.suffix}` : ""}`;
                        const label = `hook:${phase}:${stage.id}:${hook.name}#${attempt}`;
                        this.emit({
                            type: "tool.started",
                            timestamp: new Date().toISOString(),
                            ...stageScope,
                            stageId: stage.id,
                            agentId: stageAgentLabel,
                            toolCallId,
                            toolName: "hook",
                            toolTitle: `${phase}: ${hook.name}`,
                            displayCommand: safeDisplayCmd,
                        });
                        const hookElapsedMs = Math.max(0, Date.now() - (Date.parse(rootState.startedAt) || Date.now()));
                        const stdinPayload = JSON.stringify({
                            kind: "hook",
                            phase,
                            hookName: hook.name,
                            runId: rootState.runId,
                            workflowId: workflow.id,
                            stageId: stage.id,
                            attempt,
                            startedAt: rootState.startedAt,
                            elapsedMs: hookElapsedMs,
                            usage: { ...(rootState.usage ?? createEmptyUsageMetrics()) },
                            task: shared.enrichedTask,
                            workingDirectory: sandboxCtx.workingDirectory,
                            artifactsDir: frameRelativeArtifactsDir ?? null,
                            ...(hookContext.output !== undefined ? { output: hookContext.output } : {}),
                            ...(hookContext.verdict !== undefined ? { verdict: hookContext.verdict, verdictTarget: hookContext.verdictTarget ?? null } : {}),
                            artifacts: hookContext.artifacts,
                            artifactPaths: hookContext.artifactPaths,
                            ...(hookContext.outputTargets ? { outputTargets: hookContext.outputTargets } : {}),
                            ...(hookContext.producedArtifacts ? { producedArtifacts: hookContext.producedArtifacts } : {}),
                            userInputs: rootState.userInputs ?? [],
                            feedback: feedback ?? null,
                            interventions: interventionsSnapshot,
                            stageDecisions: { ...stageDecisions },
                        });
                        options.signal?.throwIfAborted();
                        const execRes = secrets.payload(await this.scriptExecutor.execute({
                            label,
                            command: hook.command,
                            script: hook.script,
                            scriptRoot: workflowScriptRoot,
                            args: hook.args,
                            workingDirectory: sandboxCtx.workingDirectory,
                            stdin: stdinPayload,
                            timeoutMs: hook.timeout_ms,
                            allowEnv: hook.env,
                            extraEnv: {
                                DEVX_RUN_ID: rootState.runId,
                                DEVX_WORKFLOW_ID: workflow.id,
                                DEVX_STAGE_ID: stage.id,
                                DEVX_ATTEMPT: String(attempt),
                                DEVX_HOOK_PHASE: phase,
                                DEVX_HOOK_NAME: hook.name,
                                ...(frameRelativeArtifactsDir ? { DEVX_ARTIFACTS_DIR: frameRelativeArtifactsDir } : {}),
                            },
                            signal: options.signal,
                        }));
                        options.signal?.throwIfAborted();
                        const ok = execRes.exitCode === 0 && !execRes.timedOut && !execRes.aborted && !execRes.error;
                        const combinedDetail = [execRes.stdout.trim(), execRes.stderr.trim()].filter(Boolean).join("\n---\n");
                        this.emit({
                            type: "tool.completed",
                            timestamp: new Date().toISOString(),
                            ...stageScope,
                            stageId: stage.id,
                            agentId: stageAgentLabel,
                            toolCallId,
                            toolName: "hook",
                            success: ok,
                            durationMs: execRes.durationMs,
                            resultSummary: ok
                                ? (redactSecrets(execRes.stdout).split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, 120) ?? "ok")
                                : execRes.error,
                            detailedOutput: combinedDetail || undefined,
                            error: ok ? undefined : execRes.error,
                        });
                        if (ok && phase === "after") {
                            const refreshed = await refreshCandidates(`hook after "${hook.name}"`);
                            if (refreshed.error)
                                return { ok: false, error: refreshed.error };
                            if (stage.on && refreshed.changed) {
                                const before = resolvedVerdict;
                                const verdict = evaluateVerdict(verdictText);
                                if (!verdict.ok)
                                    return verdict;
                                if (before !== resolvedVerdict) {
                                    return { ok: false, error: `Hook after "${hook.name}" alterou o veredito da etapa "${stage.id}".` };
                                }
                            }
                        }
                        if (!ok) {
                            // Only retry a rejected report, never a permission denial or an explicit test failure.
                            const report = hookContext.artifacts.test_report;
                            if (phase === "after" && stage.kind === "workflow" && stage.workflow === "verify-and-test" &&
                                execRes.exitCode === 1 && report && extractLegacyStatus(report) !== "FAIL" &&
                                /STATUS: PASS/i.test(execRes.stderr)) {
                                formatError = true;
                            }
                            return {
                                ok: false,
                                error: `Hook ${phase} "${hook.name}" falhou: ${execRes.error ?? `exit ${execRes.exitCode ?? "null"}`}`,
                            };
                        }
                    }
                    return { ok: true };
                };
                const buildDeclaredInputContext = () => {
                    const inputArtifacts = {};
                    const inputArtifactPaths = {};
                    for (const inp of stage.inputs) {
                        const rec = artifactRecords[inp.key];
                        const refPath = rec?.relativePath ?? rec?.path;
                        if (refPath)
                            inputArtifactPaths[inp.key] = refPath;
                        if (inp.inject !== "path" || !refPath) {
                            const content = rec?.content ?? artifacts[inp.key];
                            if (content !== undefined)
                                inputArtifacts[inp.key] = content;
                        }
                    }
                    const outputTargets = {};
                    for (const entry of resolvedOutputs) {
                        const target = entry.draftRelativePath ?? entry.relativePath;
                        if (target)
                            outputTargets[entry.output.key] = target;
                    }
                    return { inputArtifacts, inputArtifactPaths, outputTargets };
                };
                const previousFiles = new Map();
                const snapshotOutputFiles = async () => {
                    for (const entry of resolvedOutputs) {
                        if (entry.output.mode === "file" && entry.absolutePath) {
                            const version = await fileVersion(entry.absolutePath);
                            if (version !== undefined)
                                previousFiles.set(entry.absolutePath, version);
                        }
                    }
                };
                let childFrameResult;
                // Pareceres que o sub-workflow não chegou a atender nesta tentativa.
                let childReview;
                const childReviews = (itemId) => ({
                    itemId: itemId ?? frame.itemId,
                    reviews: reviews.filter(review => isInnerReview(review, stage.id, itemId))
                        .map(review => ({ ...review, path: review.path.slice(1) })),
                    onReviews: (next) => setReviews([
                        ...reviews.filter(review => !isInnerReview(review, stage.id, itemId)),
                        ...next.map(review => ({ ...review, path: [{ stage: stage.id, ...(itemId ? { item: itemId } : {}) }, ...review.path] })),
                    ]),
                });
                // Com um parecer interno pendente, a retomada também precisa da orientação que esta etapa já devia atender.
                const keepBatchFeedback = () => {
                    const pending = reviewFeedback.get(stage.id);
                    return childReview && pending && !reviews.some(({ path }) => path.length === 1 && path[0].stage === stage.id)
                        ? returnTo(cursor, pending, true) : {};
                };
                const noteChildReview = (itemId) => {
                    childReview = describeReviews(reviews.filter(review => isInnerReview(review, stage.id, itemId)));
                };
                let childAborted = false;
                let childBlocked = false;
                let childBlocker;
                let deferredUserInput;
                let scriptTruncated = false;
                let stageDeliveredInputs;
                let stageForEachProgress;
                let stageParallelBranches;
                const parallelOutputsByKey = new Map();
                let reusableSessionKey;
                let reusableSessionFingerprint;
                const stageUserInputs = [];
                const childKey = (key) => stage.outputs.find(out => out.key === key)?.from ?? key;
                const verdictSource = stage.verdict_from && childKey(stage.verdict_from);
                const stageVerdictField = stage.verdict_field ?? "VERDICT";
                const stageVerdictKeys = stage.on ? Object.keys(stage.on) : [];
                const stageVerdictSpec = stage.on
                    ? {
                        field: stageVerdictField,
                        values: stageVerdictKeys,
                        defaultValue: chooseDefaultMockVerdict(stage.on),
                    }
                    : undefined;
                // O contrato do pai só complementa as respostas padrão dos mocks. Não afeta o
                // tratamento de STATUS: FAIL, prompts, scripts reais ou respostas programadas.
                const parentVerdicts = frame.mockVerdicts?.filter(({ key }) => {
                    if (key)
                        return artifactProducers([stage], key).length > 0;
                    if (Object.values(stage.on ?? {}).some(target => target.trim() === "complete"))
                        return true;
                    return !workflow.stages.slice(cursor + 1).some(next => !next.optional &&
                        (!next.when_complexity?.length || next.when_complexity.includes(shared.complexity)));
                });
                const mockParentVerdicts = (capture) => parentVerdicts
                    ?.filter(({ key, field }) => (!key || key === capture) && field.toLowerCase() !== stageVerdictSpec?.field.toLowerCase())
                    .map(({ field, defaultValue }) => `${field}: ${defaultValue}`);
                const capture = stage.outputs.find(out => out.mode === "capture");
                const captureKey = stage.outputs.length ? capture?.key : stage.artifact_key ?? (stage.kind === "agent" ? stage.id : undefined);
                let runtimeResponse = { status: "failed", output: "", invokedSkills: [] };
                if (missingInputs.length > 0) {
                    runtimeResponse = {
                        status: "failed",
                        output: "",
                        invokedSkills: [],
                        error: `Artefato(s) de entrada obrigatório(s) ausente(s) na etapa "${stage.id}": ${missingInputs.join(", ")}.`,
                    };
                }
                else if (stage.kind === "workflow") {
                    const childId = stage.workflow;
                    const childEntry = this.workflowRegistry.resolveChildWorkflowEntry(workflowEntry, childId);
                    if (!childEntry) {
                        throw new Error(`Etapa "${stage.id}" referencia sub-workflow inexistente "${childId}".`);
                    }
                    const childIdentity = childEntry.nodeKey ?? childEntry.filePath ?? childEntry.workflow.id;
                    if (shared.activeStack.includes(childIdentity)) {
                        throw new Error(`Ciclo de workflows detectado em execução na etapa "${stage.id}" ("${childId}").`);
                    }
                    if (depth + 1 > MAX_WORKFLOW_DEPTH) {
                        throw new Error(`Profundidade máxima de sub-workflows (${MAX_WORKFLOW_DEPTH}) excedida na etapa "${stage.id}" ("${childId}").`);
                    }
                    this.emit({
                        type: "stage.started",
                        timestamp: new Date().toISOString(),
                        ...stageScope,
                        stageId: stage.id,
                        stageTitle: displayTitle,
                        gate: skipInternalGates && stage.gate_allow_skip ? "none" : stage.gate,
                        stageKind: "workflow",
                        agentId: childId,
                        childWorkflowId: childId,
                        attempt,
                        requiredSkills: [],
                        optionalSkills: [],
                        subagents: [],
                    });
                    const { inputArtifacts, inputArtifactPaths, outputTargets } = buildDeclaredInputContext();
                    const beforeRes = stage.before.length > 0
                        ? await runHooks("before", stage.before, () => ({
                            artifacts: inputArtifacts,
                            artifactPaths: inputArtifactPaths,
                            outputTargets,
                        }))
                        : { ok: true };
                    if (!beforeRes.ok) {
                        runtimeResponse = { status: "failed", output: "", invokedSkills: [], error: beforeRes.error };
                    }
                    else if (stage.for_each) {
                        const baseChildArtifacts = {};
                        const baseChildArtifactRecords = {};
                        for (const inp of stage.inputs) {
                            const targetKey = inp.as ?? inp.key;
                            const rec = artifactRecords[inp.key];
                            if (rec) {
                                baseChildArtifacts[targetKey] = rec.content;
                                baseChildArtifactRecords[targetKey] = {
                                    ...rec,
                                    key: targetKey,
                                    source: rec.source === "preloaded" ? "stage-capture" : rec.source,
                                };
                            }
                            else if (Object.hasOwn(artifacts, inp.key)) {
                                baseChildArtifacts[targetKey] = artifacts[inp.key];
                            }
                        }
                        stageDeliveredInputs = Array.from(new Set([stage.for_each, ...Object.keys(baseChildArtifacts)])).sort();
                        let orderedItems;
                        try {
                            orderedItems = parseAndOrderForEachItems(artifacts[stage.for_each], {
                                artifactKey: stage.for_each,
                                maxItems: stage.max_items ?? 20,
                            });
                        }
                        catch (parseErr) {
                            runtimeResponse = {
                                status: "failed",
                                output: "",
                                invokedSkills: [],
                                error: parseErr instanceof Error ? parseErr.message : String(parseErr),
                            };
                            orderedItems = undefined;
                        }
                        if (orderedItems) {
                            const signature = (entry, depthLeft) => sha256Hex(JSON.stringify([
                                entry.workflow,
                                depthLeft > 0 && entry.workflow.stages.map(s => {
                                    const child = s.workflow && this.workflowRegistry.resolveChildWorkflowEntry(entry, s.workflow);
                                    return child ? signature(child, depthLeft - 1) : null;
                                }),
                            ]));
                            // Na retomada, tarefa, lista e entradas podem vir do histórico, já com os segredos ocultos.
                            const rawList = artifacts[stage.for_each];
                            const list = persistedText(rawList, secrets.redact);
                            let listItems = orderedItems;
                            if (list !== rawList) {
                                try {
                                    listItems = parseAndOrderForEachItems(list, { artifactKey: stage.for_each, maxItems: stage.max_items ?? 20 });
                                }
                                catch {
                                    listItems = []; // A própria lista já entra na assinatura.
                                }
                            }
                            const childWorkflowSignature = sha256Hex(JSON.stringify({
                                workflow: signature(childEntry, MAX_WORKFLOW_DEPTH - depth),
                                stage, complexity: shared.complexity, task: persistedText(shared.enrichedTask, secrets.redact),
                                // O histórico guarda o caminho real do projeto, que pode diferir do informado (link, nome curto do Windows).
                                list, cwd: normalizeWorkingDirectory(sandboxCtx.workingDirectory),
                            }));
                            const fingerprint = computeForEachFingerprint({
                                stageId: stage.id,
                                childWorkflowId: childEntry.workflow.id,
                                childWorkflowSignature,
                                items: listItems,
                                parentInputs: Object.fromEntries(Object.entries(baseChildArtifacts).map(([key, content]) => [key, persistedText(content, secrets.redact)])),
                            });
                            const secretSources = await this.digestSecretSources({
                                task: shared.enrichedTask, list: rawList,
                                ...Object.fromEntries(Object.entries(baseChildArtifacts).map(([key, content]) => [`input:${key}`, content])),
                            }, options.initialForEachCheckpoints);
                            const forEachKey = batchKey(stage.id);
                            const existingCheckpoint = shared.forEachCheckpoints.get(forEachKey);
                            const reusableCompleted = existingCheckpoint && existingCheckpoint.fingerprint === fingerprint &&
                                Object.entries(secretSources).every(([name, digest]) => existingCheckpoint.secretSources?.[name] === digest)
                                ? existingCheckpoint.completedItems
                                : [];
                            const completedById = new Map();
                            const requiredExports = stage.outputs.length
                                ? stage.outputs.filter(o => o.required).map(o => o.from ?? o.key)
                                : ["__output__"];
                            for (const entry of reusableCompleted) {
                                const item = orderedItems[completedById.size];
                                // Sem saídas declaradas, a resposta do item pode ser vazia (ex.: script silencioso).
                                if (!item || persistedText(entry.id) !== persistedText(item.id) ||
                                    entry.exportsHash !== hashItemExports(entry.exports, secrets.redact) ||
                                    Object.values(entry.exports).some(value => (stage.outputs.length > 0 && !value.trim()) || value.endsWith(" caracteres truncados no histórico]")) ||
                                    requiredExports.some(key => !Object.hasOwn(entry.exports, key)))
                                    break;
                                completedById.set(item.id, entry);
                            }
                            const saveCompleted = () => {
                                const checkpoint = {
                                    stageId: stage.id,
                                    fingerprint,
                                    ...(Object.keys(secretSources).length ? { secretSources } : {}),
                                    completedItems: orderedItems
                                        .filter((it) => completedById.has(it.id))
                                        .map((it) => completedById.get(it.id)),
                                };
                                shared.forEachCheckpoints.set(forEachKey, checkpoint);
                                rootState.forEachCheckpoints ??= {};
                                rootState.forEachCheckpoints[forEachKey] = structuredClone(checkpoint);
                                this.emit({
                                    type: "for_each.checkpoint",
                                    timestamp: new Date().toISOString(),
                                    ...stageScope,
                                    stageId: stage.id,
                                    stageKey: forEachKey,
                                    checkpoint: structuredClone(checkpoint),
                                });
                            };
                            if (existingCheckpoint && completedById.size !== existingCheckpoint.completedItems.length) {
                                // Os itens íntegros antes do primeiro inválido continuam valendo, mesmo se o próximo falhar.
                                if (completedById.size)
                                    saveCompleted();
                                else
                                    clearCheckpoint(forEachKey);
                            }
                            const parentKey = stageCallPath ?? `${stage.id}#${attempt}`;
                            const childSubdir = path.posix.join(frame.frameArtifactsSubdir ?? path.posix.join(".calls", shared.runId), `${stage.id}-${attempt}`);
                            let reusedCount = 0;
                            let failedItemError;
                            let failedItemId;
                            let blockedItemId;
                            const itemStepBudget = stage.max_item_steps ?? 10;
                            shared.activeStack.push(childIdentity);
                            try {
                                for (let idx = 0; idx < orderedItems.length; idx++) {
                                    options.signal?.throwIfAborted();
                                    const item = orderedItems[idx];
                                    if (completedById.has(item.id)) {
                                        reusedCount += 1;
                                        continue;
                                    }
                                    const itemLimit = checkBudgetExceeded(shared);
                                    if (itemLimit) {
                                        terminalFailure = true;
                                        failedItemId = item.id;
                                        failedItemError = itemLimit;
                                        break;
                                    }
                                    const completedSoFar = orderedItems
                                        .slice(0, idx)
                                        .filter((prev) => completedById.has(prev.id))
                                        .map((prev) => ({ id: prev.id, title: prev.title }));
                                    const itemArtifacts = {
                                        ...baseChildArtifacts,
                                        item: item.serialized,
                                        item_id: item.id,
                                        item_title: item.title ?? item.id,
                                        item_index: String(idx + 1),
                                        item_total: String(orderedItems.length),
                                        completed_items: formatCompletedItemsSummary(completedSoFar),
                                    };
                                    const itemArtifactRecords = {
                                        ...baseChildArtifactRecords,
                                        item: { key: "item", content: item.serialized, stageId: stage.id, source: "stage-capture" },
                                        item_id: { key: "item_id", content: item.id, stageId: stage.id, source: "stage-capture" },
                                        item_title: { key: "item_title", content: item.title ?? item.id, stageId: stage.id, source: "stage-capture" },
                                        item_index: { key: "item_index", content: String(idx + 1), stageId: stage.id, source: "stage-capture" },
                                        item_total: { key: "item_total", content: String(orderedItems.length), stageId: stage.id, source: "stage-capture" },
                                        completed_items: {
                                            key: "completed_items",
                                            content: itemArtifacts.completed_items,
                                            stageId: stage.id,
                                            source: "stage-capture",
                                        },
                                    };
                                    const itemStatuses = {};
                                    for (const cs of childEntry.workflow.stages)
                                        itemStatuses[cs.id] = "pending";
                                    const blockedItemTarget = options.resumeBlockedItemId &&
                                        attempt === 1 &&
                                        (!options.resumeBlockedCallPath ||
                                            stripAttemptNumbers(options.resumeBlockedCallPath).startsWith(`${stripAttemptNumbers(parentKey)}/item[${options.resumeBlockedItemId}]/`))
                                        ? options.resumeBlockedItemId
                                        : undefined;
                                    const itemFeedback = blockedItemTarget
                                        ? item.id === blockedItemTarget
                                            ? ownFeedback
                                            : undefined
                                        : ownFeedback;
                                    const itemResult = await this.executeWorkflowFrame(shared, {
                                        workflow: childEntry.workflow,
                                        workflowEntry: childEntry,
                                        isRoot: false,
                                        depth: depth + 1,
                                        startCursor: 0,
                                        stageStatuses: itemStatuses,
                                        stageResults: [],
                                        artifacts: itemArtifacts,
                                        artifactRecords: itemArtifactRecords,
                                        preloadedCount: 0,
                                        feedback: itemFeedback,
                                        ...childReviews(item.id),
                                        skipInternalGates: skipInternalGates || stage.gates === "skip",
                                        callPathPrefix: `${parentKey}/item[${item.id}]/${childEntry.workflow.id}`,
                                        titlePrefix: `${displayTitle} [${idx + 1}/${orderedItems.length} ${item.id}]`,
                                        rootStageId: frame.rootStageId ?? stage.id,
                                        parentStageKey: parentKey,
                                        frameArtifactsSubdir: path.posix.join(childSubdir, `item-${idx + 1}-${item.id}`),
                                        itemBudget: { remaining: itemStepBudget, limit: itemStepBudget, fingerprint },
                                    });
                                    if (itemResult.terminalFailure)
                                        terminalFailure = true;
                                    noteChildReview(item.id);
                                    if (itemResult.status === "blocked") {
                                        childBlocked = true;
                                        blockedItemId = item.id;
                                        childBlocker = itemResult.blocker
                                            ? { ...itemResult.blocker, itemId: itemResult.blocker.itemId ?? item.id }
                                            : {
                                                stageId: stage.id,
                                                callPath: `${parentKey}/item[${item.id}]/${childEntry.workflow.id}`,
                                                itemId: item.id,
                                                source: "verdict",
                                                reason: redactSecrets(itemResult.error ?? `Sub-workflow "${childId}" bloqueado no item "${item.id}".`),
                                                createdAt: new Date().toISOString(),
                                            };
                                        failedItemError = childBlocker.reason;
                                        break;
                                    }
                                    if (itemResult.status === "aborted") {
                                        childAborted = true;
                                        failedItemId = item.id;
                                        failedItemError =
                                            itemResult.error ?? `Sub-workflow "${childId}" abortado no item "${item.id}".`;
                                        break;
                                    }
                                    if (itemResult.status !== "completed") {
                                        failedItemId = item.id;
                                        failedItemError =
                                            itemResult.error ?? `Sub-workflow "${childId}" falhou no item "${item.id}".`;
                                        break;
                                    }
                                    // Valida e extrai apenas saídas realmente produzidas em producedKeys.
                                    const itemExports = {};
                                    let exportMissingErr;
                                    for (const out of stage.outputs) {
                                        const sourceKey = out.from ?? out.key;
                                        const produced = itemResult.producedKeys.has(sourceKey);
                                        const value = produced ? (itemResult.artifacts[sourceKey] ?? "") : "";
                                        if (!produced || !value.trim()) {
                                            if (out.required) {
                                                exportMissingErr = `Item "${item.id}" do for_each ("${stage.id}") não produziu a saída obrigatória "${sourceKey}" em "${childId}".`;
                                                break;
                                            }
                                            continue;
                                        }
                                        itemExports[sourceKey] = value;
                                    }
                                    if (exportMissingErr) {
                                        failedItemId = item.id;
                                        failedItemError = exportMissingErr;
                                        break;
                                    }
                                    if (stage.outputs.length === 0) {
                                        itemExports.__output__ = itemResult.output;
                                    }
                                    completedById.set(item.id, {
                                        id: item.id,
                                        ...(item.title ? { title: item.title } : {}),
                                        exports: itemExports,
                                        exportsHash: hashItemExports(itemExports, secrets.redact),
                                        completedAt: new Date().toISOString(),
                                    });
                                    saveCompleted();
                                    await this.activeRecorder?.flush(true);
                                }
                            }
                            finally {
                                shared.activeStack.pop();
                            }
                            stageForEachProgress = {
                                total: orderedItems.length,
                                completed: completedById.size,
                                reused: reusedCount,
                                ...(blockedItemId ? { blockedItemId } : failedItemId ? { failedItemId } : {}),
                            };
                            if (failedItemError) {
                                runtimeResponse = {
                                    status: "failed",
                                    output: "",
                                    invokedSkills: [],
                                    error: failedItemError,
                                };
                            }
                            else {
                                const aggregatedArtifacts = {};
                                const aggregatedProducedKeys = new Set();
                                for (const out of stage.outputs) {
                                    const sourceKey = out.from ?? out.key;
                                    const entries = [];
                                    for (const item of orderedItems) {
                                        const done = completedById.get(item.id);
                                        const value = done?.exports[sourceKey];
                                        if (value !== undefined && value.trim()) {
                                            entries.push({ id: item.id, title: item.title, value });
                                        }
                                    }
                                    if (entries.length > 0) {
                                        aggregatedArtifacts[out.key] = aggregateForEachOutputs(entries, {
                                            asJson: out.path?.trim().toLowerCase().endsWith(".json"),
                                        });
                                        aggregatedProducedKeys.add(out.key);
                                    }
                                }
                                const summaryOutput = stage.outputs.length > 0
                                    ? Object.values(aggregatedArtifacts).join("\n\n---\n\n")
                                    : aggregateForEachOutputs(orderedItems.map((item) => ({
                                        id: item.id,
                                        title: item.title,
                                        value: completedById.get(item.id)?.exports.__output__ ?? "",
                                    })));
                                childFrameResult = {
                                    terminalFailure: false,
                                    status: "completed",
                                    output: summaryOutput,
                                    producedKeys: aggregatedProducedKeys,
                                    artifacts: aggregatedArtifacts,
                                    artifactRecords: {},
                                };
                                runtimeResponse = {
                                    status: "passed",
                                    output: summaryOutput,
                                    invokedSkills: [],
                                };
                            }
                        }
                    }
                    else {
                        const childArtifacts = {};
                        const childArtifactRecords = {};
                        for (const inp of stage.inputs) {
                            const targetKey = inp.as ?? inp.key;
                            const rec = artifactRecords[inp.key];
                            if (rec) {
                                childArtifacts[targetKey] = rec.content;
                                childArtifactRecords[targetKey] = {
                                    ...rec,
                                    key: targetKey,
                                    // Inputs forwarded from parent are NOT CLI preloads.
                                    source: rec.source === "preloaded" ? "stage-capture" : rec.source,
                                };
                            }
                            else if (Object.hasOwn(artifacts, inp.key)) {
                                childArtifacts[targetKey] = artifacts[inp.key];
                            }
                        }
                        stageDeliveredInputs = Object.keys(childArtifacts).sort();
                        const childStatuses = {};
                        for (const cs of childEntry.workflow.stages)
                            childStatuses[cs.id] = "pending";
                        const parentKey = stageCallPath ?? `${stage.id}#${attempt}`;
                        const childSubdir = path.posix.join(frame.frameArtifactsSubdir ?? path.posix.join(".calls", shared.runId), `${stage.id}-${attempt}`);
                        shared.activeStack.push(childIdentity);
                        try {
                            childFrameResult = await this.executeWorkflowFrame(shared, {
                                workflow: childEntry.workflow,
                                workflowEntry: childEntry,
                                isRoot: false,
                                depth: depth + 1,
                                startCursor: 0,
                                stageStatuses: childStatuses,
                                stageResults: [],
                                artifacts: childArtifacts,
                                artifactRecords: childArtifactRecords,
                                preloadedCount: 0,
                                feedback: ownFeedback,
                                mockVerdicts: this.runtime.scriptMode === "mock" || this.scriptExecutor instanceof MockScriptExecutor ? [
                                    ...(parentVerdicts ?? []).map(v => ({ ...v, key: v.key && childKey(v.key) })),
                                    ...(stageVerdictSpec ? [{ ...stageVerdictSpec, key: verdictSource }] : []),
                                ] : undefined,
                                ...childReviews(),
                                skipInternalGates: skipInternalGates || stage.gates === "skip",
                                callPathPrefix: `${parentKey}/${childEntry.workflow.id}`,
                                titlePrefix: displayTitle,
                                rootStageId: frame.rootStageId ?? stage.id,
                                parentStageKey: parentKey,
                                itemBudget: frame.itemBudget,
                                frameArtifactsSubdir: childSubdir,
                            });
                        }
                        finally {
                            shared.activeStack.pop();
                        }
                        terminalFailure = childFrameResult.terminalFailure;
                        noteChildReview();
                        if (childFrameResult.status === "blocked") {
                            childBlocked = true;
                            childBlocker = childFrameResult.blocker ?? {
                                stageId: stage.id,
                                callPath: `${parentKey}/${childEntry.workflow.id}`,
                                source: "verdict",
                                reason: redactSecrets(childFrameResult.error ?? `Sub-workflow "${childId}" bloqueado.`),
                                createdAt: new Date().toISOString(),
                            };
                            runtimeResponse = {
                                status: "failed",
                                output: childFrameResult.output,
                                invokedSkills: [],
                                error: childBlocker.reason,
                            };
                        }
                        else if (childFrameResult.status === "aborted") {
                            childAborted = true;
                            runtimeResponse = {
                                status: "failed",
                                output: childFrameResult.output,
                                invokedSkills: [],
                                error: childFrameResult.error ?? `Sub-workflow "${childId}" abortado.`,
                            };
                        }
                        else if (childFrameResult.status === "completed") {
                            runtimeResponse = {
                                status: "passed",
                                output: childFrameResult.output,
                                invokedSkills: [],
                            };
                        }
                        else {
                            runtimeResponse = {
                                status: "failed",
                                output: childFrameResult.output,
                                invokedSkills: [],
                                error: childFrameResult.error ?? `Sub-workflow "${childId}" falhou.`,
                            };
                        }
                    }
                }
                else if (stage.kind === "script") {
                    this.emit({
                        type: "stage.started",
                        timestamp: new Date().toISOString(),
                        ...stageScope,
                        stageId: stage.id,
                        stageTitle: displayTitle,
                        gate: skipInternalGates && stage.gate_allow_skip ? "none" : stage.gate,
                        stageKind: "script",
                        agentId: "script",
                        attempt,
                        requiredSkills: [],
                        optionalSkills: [],
                        subagents: [],
                    });
                    const { inputArtifacts, inputArtifactPaths, outputTargets } = buildDeclaredInputContext();
                    const beforeRes = stage.before.length > 0
                        ? await runHooks("before", stage.before, () => ({
                            artifacts: inputArtifacts,
                            artifactPaths: inputArtifactPaths,
                            outputTargets,
                        }))
                        : { ok: true };
                    if (!beforeRes.ok) {
                        runtimeResponse = { status: "failed", output: "", invokedSkills: [], error: beforeRes.error };
                    }
                    else {
                        // A file prepared by before is input to the script, not proof of script output.
                        await snapshotOutputFiles();
                        const displayCmd = stage.script
                            ? [stage.script, ...stage.args].join(" ")
                            : [...(stage.command ?? []), ...stage.args].join(" ");
                        secrets.collect({}, stage.env);
                        const safeDisplayCmd = sanitizePermissionText(displayCmd, secrets.redact);
                        const scriptTrust = await checkLocalTrust({
                            category: "script",
                            source: "devx",
                            target: `${stage.id} (${safeDisplayCmd})`,
                            matchCandidates: [
                                stage.id,
                                `script:${stage.id}`,
                                ...(stage.script ? [stage.script] : []),
                                ...(stage.command?.[0] ? [stage.command[0]] : []),
                                displayCmd,
                            ],
                            summary: `Executar script da etapa "${stage.id}": ${safeDisplayCmd}`,
                            sessionRuleKey: `devx:script:${workflow.id}:${stage.id}`,
                            sessionRuleLabel: `script da etapa "${stage.id}"`,
                            details: [
                                ...(stage.env.length > 0 ? [`Variáveis permitidas (nomes): ${stage.env.join(", ")}`] : []),
                            ],
                        });
                        if (!scriptTrust.ok) {
                            runtimeResponse = { status: "failed", output: "", invokedSkills: [], error: scriptTrust.error };
                        }
                        else {
                            interventionsSnapshot.push(...this.pendingInterventions.splice(0));
                            const scriptElapsedMs = Math.max(0, Date.now() - (Date.parse(rootState.startedAt) || Date.now()));
                            const stdinPayload = JSON.stringify({
                                kind: "stage",
                                runId: rootState.runId,
                                workflowId: workflow.id,
                                stageId: stage.id,
                                attempt,
                                startedAt: rootState.startedAt,
                                elapsedMs: scriptElapsedMs,
                                usage: { ...(rootState.usage ?? createEmptyUsageMetrics()) },
                                task: shared.enrichedTask,
                                workingDirectory: sandboxCtx.workingDirectory,
                                artifactsDir: frameRelativeArtifactsDir ?? null,
                                artifacts: inputArtifacts,
                                artifactPaths: inputArtifactPaths,
                                outputTargets,
                                userInputs: rootState.userInputs ?? [],
                                feedback: feedback ?? null,
                                interventions: interventionsSnapshot,
                                stageDecisions: { ...stageDecisions },
                            });
                            const toolCallId = `script-${stageCallPath ?? `${stage.id}-${attempt}`}`;
                            this.emit({
                                type: "tool.started",
                                timestamp: new Date().toISOString(),
                                ...stageScope,
                                stageId: stage.id,
                                agentId: "script",
                                toolCallId,
                                toolName: "script",
                                displayCommand: safeDisplayCmd,
                            });
                            options.signal?.throwIfAborted();
                            interventionsSent = true;
                            const execRes = secrets.payload(await this.scriptExecutor.execute({
                                label: `${stage.id}#${attempt}`,
                                command: stage.command,
                                script: stage.script,
                                scriptRoot: workflowScriptRoot,
                                args: stage.args,
                                workingDirectory: sandboxCtx.workingDirectory,
                                stdin: stdinPayload,
                                timeoutMs: stage.timeout_ms,
                                allowEnv: stage.env,
                                extraEnv: {
                                    DEVX_RUN_ID: rootState.runId,
                                    DEVX_WORKFLOW_ID: workflow.id,
                                    DEVX_STAGE_ID: stage.id,
                                    DEVX_ATTEMPT: String(attempt),
                                    ...(frameRelativeArtifactsDir ? { DEVX_ARTIFACTS_DIR: frameRelativeArtifactsDir } : {}),
                                },
                                captureSections: capture?.required_sections,
                                mockParentVerdicts: mockParentVerdicts(captureKey),
                                verdictSpec: stageVerdictSpec
                                    ? { field: stageVerdictSpec.field, defaultValue: stageVerdictSpec.defaultValue }
                                    : undefined,
                                signal: options.signal,
                            }));
                            options.signal?.throwIfAborted();
                            scriptTruncated = Boolean(execRes.truncated);
                            const ok = execRes.exitCode === 0 && !execRes.timedOut && !execRes.aborted && !execRes.error;
                            const combinedDetail = [execRes.stdout.trim(), execRes.stderr.trim()].filter(Boolean).join("\n---\n");
                            this.emit({
                                type: "tool.completed",
                                timestamp: new Date().toISOString(),
                                ...stageScope,
                                stageId: stage.id,
                                agentId: "script",
                                toolCallId,
                                toolName: "script",
                                success: ok,
                                durationMs: execRes.durationMs,
                                resultSummary: ok
                                    ? (redactSecrets(execRes.stdout).split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, 120) ?? "exit 0")
                                    : execRes.error,
                                detailedOutput: combinedDetail || undefined,
                                error: ok ? undefined : execRes.error,
                            });
                            runtimeResponse = {
                                status: ok ? "passed" : "failed",
                                output: execRes.stdout,
                                invokedSkills: [],
                                error: ok ? undefined : (execRes.error ?? `Script falhou (exit ${execRes.exitCode ?? "null"}).`),
                            };
                        }
                    }
                }
                else if (stage.kind === "parallel") {
                    this.emit({
                        type: "stage.started",
                        timestamp: new Date().toISOString(),
                        ...stageScope,
                        stageId: stage.id,
                        stageTitle: displayTitle,
                        gate: skipInternalGates && stage.gate_allow_skip ? "none" : stage.gate,
                        stageKind: "parallel",
                        agentId: "parallel",
                        attempt,
                        requiredSkills: [],
                        optionalSkills: [],
                        subagents: [],
                    });
                    if (stage.before.length || stage.after.length) {
                        throw new Error("Etapa paralela somente leitura não aceita hooks de shell.");
                    }
                    options.signal?.throwIfAborted();
                    if (!shared.runtimeStarted) {
                        shared.runtimeStarted = true;
                        await startRuntime(this.runtime, options.signal);
                    }
                    options.signal?.throwIfAborted();
                    const effortForParallel = async (agent, branchEffortOverride, model) => {
                        const perAgent = options.agentEffortOverrides;
                        const eff = options.reasoningEffortOverride ??
                            branchEffortOverride ??
                            workflow.default_reasoning_effort ??
                            (perAgent && Object.hasOwn(perAgent, agent.id) ? perAgent[agent.id] : undefined) ??
                            agent.reasoning_effort ??
                            options.defaultReasoningEffort;
                        if (!eff || eff === "auto")
                            return undefined;
                        const list = (shared.catalog ??= (await this.runtime.listModels?.().catch(() => [])) ?? []);
                        const info = list.find((m) => m.id === model);
                        if (info && (info.supportsReasoningEffort === false ||
                            (info.supportedReasoningEfforts?.length && !info.supportedReasoningEfforts.includes(eff)))) {
                            return undefined;
                        }
                        return eff;
                    };
                    const parentKey = stageCallPath ?? `${stage.id}#${attempt}`;
                    const groupController = new AbortController();
                    const forwardParentAbort = () => groupController.abort(options.signal?.reason);
                    options.signal?.addEventListener("abort", forwardParentAbort, { once: true });
                    const concurrency = Math.min(stage.concurrency ?? 2, stage.branches.length);
                    const branchOutcomes = new Array(stage.branches.length);
                    let parallelBudgetExceeded = false;
                    let nextIndex = 0;
                    let reservedCalls = 0;
                    const runBranchWorker = async () => {
                        while (true) {
                            // Cada ramo em preparação reserva uma chamada até terminar.
                            if (reservedCalls && shared.budget?.maxCalls !== undefined &&
                                budgetUsage(rootState.usage, shared.budget).calls + reservedCalls >= shared.budget.maxCalls)
                                return;
                            const idx = nextIndex++;
                            if (idx >= stage.branches.length)
                                return;
                            const branch = stage.branches[idx];
                            const branchOut = branch.outputs[0];
                            const branchCallPath = `${parentKey}/${branch.id}#1`;
                            const branchScope = {
                                callPath: branchCallPath,
                                rootStageId: frame.rootStageId ?? stage.id,
                                parentStageKey: parentKey,
                            };
                            const branchStartMs = Date.now();
                            if (groupController.signal.aborted) {
                                branchOutcomes[idx] = {
                                    id: branch.id,
                                    agentId: branch.agent,
                                    status: "aborted",
                                    deliveredInputs: [],
                                    output: "",
                                    outputKey: branchOut.key,
                                    invokedSkills: [],
                                    error: "Cancelado após falha ou aborto em branch irmão.",
                                };
                                continue;
                            }
                            const budgetErr = checkBudgetExceeded(shared);
                            if (budgetErr) {
                                parallelBudgetExceeded = true;
                                branchOutcomes[idx] = {
                                    id: branch.id,
                                    agentId: branch.agent,
                                    status: "failed",
                                    deliveredInputs: [],
                                    output: "",
                                    outputKey: branchOut.key,
                                    invokedSkills: [],
                                    error: budgetErr,
                                };
                                groupController.abort(new Error(budgetErr));
                                continue;
                            }
                            const localLimit = frame.itemBudget && frame.itemBudget.remaining <= 0;
                            if (localLimit || shared.totalStepsExecuted >= shared.maxTotalSteps) {
                                const budgetErr = localLimit ? "Limite local de etapas do item excedido." : `Limite global de etapas (${shared.maxTotalSteps}) excedido no branch paralelo "${branch.id}".`;
                                branchOutcomes[idx] = {
                                    id: branch.id,
                                    agentId: branch.agent,
                                    status: "failed",
                                    deliveredInputs: [],
                                    output: "",
                                    outputKey: branchOut.key,
                                    invokedSkills: [],
                                    error: budgetErr,
                                };
                                groupController.abort(new Error(budgetErr));
                                continue;
                            }
                            if (frame.itemBudget)
                                frame.itemBudget.remaining--;
                            shared.totalStepsExecuted += 1;
                            // Isolamento estrito de contexto: branch só enxerga os artefatos declarados em branch.inputs!
                            const branchArtifacts = {};
                            const branchArtifactRecords = {};
                            for (const inp of branch.inputs) {
                                const rec = artifactRecords[inp.key];
                                if (rec) {
                                    branchArtifacts[inp.key] = rec.content;
                                    branchArtifactRecords[inp.key] = rec;
                                }
                                else if (Object.hasOwn(artifacts, inp.key)) {
                                    branchArtifacts[inp.key] = artifacts[inp.key];
                                }
                            }
                            let branchDelivered = [];
                            const promptKeys = collectDeliveredInputKeys(branch.prompt_template, branch.inputs, branchArtifacts, branchArtifactRecords);
                            reservedCalls++;
                            try {
                                const branchLoaded = (resource) => {
                                    const scoped = { ...resource, stageId: branch.id, ...branchScope };
                                    rootState.loadHistory.push(scoped);
                                    const ids = resource.kind === "skill" ? stageLoadedSkills : stageLoadedAgents;
                                    if (!ids.includes(resource.id))
                                        ids.push(resource.id);
                                    this.emit({ type: "resource.loaded", timestamp: resource.timestamp, ...branchScope, resource: scoped });
                                };
                                const branchAgent = await scopedAgentRegistry.loadAgent(branch.agent, {
                                    stageId: stage.id,
                                    trigger: "stage-required",
                                    onLoaded: branchLoaded,
                                });
                                if (!branchAgent.tools?.length || branchAgent.tools.some(t => !READ_ONLY_BUILTIN_TOOLS.has(t)) ||
                                    branchAgent.custom_tools.length || branchAgent.mcp_servers.length) {
                                    throw new Error(`Branch "${branch.id}" exige agente somente leitura.`);
                                }
                                const branchModel = options.modelOverride ??
                                    branch.model ??
                                    workflow.default_model ??
                                    agentModel(branchAgent.id) ??
                                    branchAgent.model ??
                                    options.defaultModel;
                                assertModelAllowedByGovernance(this.governance, branchModel, `branch "${branch.id}" da etapa "${stage.id}"`, true);
                                const branchEffort = await effortForParallel(branchAgent, branch.reasoning_effort, branchModel);
                                const branchRequiredSkillIds = Array.from(new Set([...branch.skills, ...branchAgent.default_skills]));
                                const branchRequiredSkills = [];
                                for (const skillId of branchRequiredSkillIds) {
                                    const loaded = await scopedSkillRegistry.loadSkill(skillId, {
                                        stageId: stage.id,
                                        trigger: branch.skills.includes(skillId) ? "stage-required" : "agent-default",
                                        onLoaded: branchLoaded,
                                    });
                                    branchRequiredSkills.push(loaded);
                                }
                                const branchAllowedSkillIds = Array.from(new Set([...branchRequiredSkillIds, ...branch.optional_skills]));
                                const branchSkillProvider = scopedSkillRegistry.createScopedSkillProvider({
                                    stageId: stage.id,
                                    allowedSkillIds: branchAllowedSkillIds,
                                    requiredSkills: branchRequiredSkills,
                                    onLoaded: branchLoaded,
                                });
                                const branchNames = await branchSkillProvider.announcedNames();
                                this.emit({
                                    type: "stage.started",
                                    timestamp: new Date().toISOString(),
                                    ...branchScope,
                                    stageId: branch.id,
                                    stageTitle: `${branch.title} · ${displayTitle}`,
                                    gate: "none",
                                    stageKind: "agent",
                                    agentId: branchAgent.id,
                                    model: branchModel,
                                    reasoningEffort: branchEffort,
                                    attempt: 1,
                                    requiredSkills: branchRequiredSkillIds,
                                    optionalSkills: branch.optional_skills,
                                    subagents: [],
                                });
                                const branchResolvedOut = resolvedOutputs.find((entry) => entry.output.key === branchOut.key);
                                const branchPrompt = renderPromptTemplate(branch.prompt_template, {
                                    task: shared.enrichedTask,
                                    workflowName: workflow.name,
                                    complexity: shared.complexity,
                                    artifacts: branchArtifacts,
                                    artifactRecords: branchArtifactRecords,
                                    artifactsDir: frameRelativeArtifactsDir,
                                    stageInputs: branch.inputs,
                                    stageOutputs: branchResolvedOut
                                        ? [{ output: branchResolvedOut.output, relativePath: branchResolvedOut.relativePath }]
                                        : [],
                                    interventions: [],
                                });
                                groupController.signal.throwIfAborted();
                                const lateLimit = checkBudgetExceeded(shared);
                                if (lateLimit) {
                                    parallelBudgetExceeded = true;
                                    throw new Error(lateLimit);
                                }
                                branchDelivered = promptKeys;
                                const branchIsolated = branch.isolated ?? stage.isolated ?? false;
                                const branchMaxToolTurns = branch.max_tool_turns ?? branchAgent.max_tool_turns;
                                this.activeAgentRunCount += 1;
                                let branchRes;
                                try {
                                    branchRes = await this.runtime.executeStage({
                                        signal: groupController.signal,
                                        workflowId: workflow.id,
                                        stageId: branch.id,
                                        attempt: 1,
                                        callPath: branchCallPath,
                                        rootWorkflowId: rootState.workflowId,
                                        prompt: branchPrompt,
                                        captureSections: branchOut.required_sections,
                                        mockParentVerdicts: mockParentVerdicts(branchOut.key),
                                        readOnlyStrict: true,
                                        isAutopilotEnabled: options.isAutopilotEnabled,
                                        permissionPolicy: options.permissions,
                                        extraRedactPatterns: this.extraRedactPatterns,
                                        sandboxConfig: shared.sandboxConfig,
                                        ...(branchMaxToolTurns !== undefined ? { maxToolTurns: branchMaxToolTurns } : {}),
                                        ...(options.infiniteSessions ? { infiniteSessions: options.infiniteSessions } : {}),
                                        agent: { ...branchAgent, ...(this.governance?.allowedModels ? { model: branchModel } : {}), reasoning_effort: branchEffort },
                                        subagents: [],
                                        requiredSkills: announcedSkills(branchRequiredSkills, branchNames),
                                        optionalSkillIds: announcedNames(branch.optional_skills, branchNames),
                                        skillProvider: branchSkillProvider,
                                        projectContext: branchIsolated ? undefined : shared.projectContext,
                                        scriptExecutor: this.scriptExecutor,
                                        sandbox: sandboxCtx,
                                        model: branchModel,
                                        reasoningEffort: branchEffort,
                                        emit: (event) => {
                                            if (event.type === "usage.recorded") {
                                                if (event.usageId) {
                                                    const key = JSON.stringify([event.sourceSessionId || null, event.usageId]);
                                                    if (seenUsageIds.has(key))
                                                        return;
                                                    seenUsageIds.add(key);
                                                }
                                                rootState.usage = accumulateUsage(rootState.usage ?? createEmptyUsageMetrics(), event);
                                            }
                                            this.emit(secrets.payload({ ...event, ...branchScope }));
                                        },
                                    });
                                }
                                finally {
                                    this.activeAgentRunCount = Math.max(0, this.activeAgentRunCount - 1);
                                }
                                branchRes = secrets.payload(branchRes);
                                let bStatus = branchRes.userInputFailure === "deferred"
                                    ? "blocked"
                                    : groupController.signal.aborted && branchRes.status !== "passed"
                                        ? "aborted"
                                        : branchRes.status;
                                let bError = branchRes.error;
                                if (bStatus === "passed") {
                                    const missingSec = findMissingRequiredSections(branchRes.output, branchOut.required_sections);
                                    if (!branchRes.output.trim()) {
                                        bStatus = "failed";
                                        bError = `Branch "${branch.id}" retornou saída vazia para "${branchOut.key}".`;
                                    }
                                    else if (missingSec.length > 0) {
                                        bStatus = "failed";
                                        bError = `Branch "${branch.id}" ("${branchOut.key}") sem seções obrigatórias: ${missingSec.join(", ")}.`;
                                    }
                                }
                                branchOutcomes[idx] = {
                                    id: branch.id,
                                    agentId: branchAgent.id,
                                    status: bStatus,
                                    deliveredInputs: branchDelivered,
                                    output: branchRes.output,
                                    outputKey: branchOut.key,
                                    invokedSkills: branchRes.invokedSkills,
                                    ...(bError ? { error: bError } : {}),
                                };
                                this.emit({
                                    type: "stage.completed",
                                    timestamp: new Date().toISOString(),
                                    ...branchScope,
                                    result: {
                                        stageId: branch.id,
                                        stageKind: "agent",
                                        agentId: branchAgent.id,
                                        ...branchScope,
                                        status: bStatus,
                                        output: branchRes.output,
                                        attempt: 1,
                                        loadedAgents: [branchAgent.id],
                                        loadedSkills: branchRequiredSkillIds,
                                        invokedSkills: branchRes.invokedSkills,
                                        deliveredInputs: branchDelivered,
                                        sessionMode: "fresh",
                                        durationMs: Date.now() - branchStartMs,
                                        ...(bError ? { error: bError } : {}),
                                    },
                                });
                                if (bStatus !== "passed") {
                                    groupController.abort(new Error(bError ?? `Branch "${branch.id}" falhou.`));
                                }
                            }
                            catch (err) {
                                if (err instanceof GovernanceViolationError)
                                    throw err;
                                const errMsg = secrets.redact(err instanceof Error ? err.message : String(err));
                                const bStatus = groupController.signal.aborted ? "aborted" : "failed";
                                branchOutcomes[idx] = {
                                    id: branch.id,
                                    agentId: branch.agent,
                                    status: bStatus,
                                    deliveredInputs: branchDelivered,
                                    output: "",
                                    outputKey: branchOut.key,
                                    invokedSkills: [],
                                    error: errMsg,
                                };
                                this.emit({
                                    type: "stage.completed",
                                    timestamp: new Date().toISOString(),
                                    ...branchScope,
                                    result: {
                                        stageId: branch.id,
                                        stageKind: "agent",
                                        agentId: branch.agent,
                                        ...branchScope,
                                        status: bStatus,
                                        output: "",
                                        attempt: 1,
                                        loadedAgents: [],
                                        loadedSkills: [],
                                        invokedSkills: [],
                                        deliveredInputs: branchDelivered,
                                        sessionMode: "fresh",
                                        durationMs: Date.now() - branchStartMs,
                                        error: errMsg,
                                    },
                                });
                                groupController.abort(err);
                            }
                            finally {
                                reservedCalls--;
                            }
                        }
                    };
                    this.activeParallelCount += 1;
                    try {
                        const settled = await Promise.allSettled(Array.from({ length: concurrency }, () => runBranchWorker().catch(error => {
                            groupController.abort(error);
                            throw error;
                        })));
                        const rejected = settled.find(result => result.status === "rejected");
                        if ((rejected || options.signal?.aborted) && checkpointSandbox && stageBeforeCommit) {
                            await checkpointSandbox.restoreCheckpoint(sandboxCtx, stageBeforeCommit);
                            this.emit({ type: "worktree.reverted", timestamp: new Date().toISOString(), ...stageScope,
                                stageId: stage.id, targetCommit: stageBeforeCommit, reason: "Bloco paralelo interrompido" });
                        }
                        if (rejected)
                            throw rejected.reason;
                    }
                    finally {
                        this.activeParallelCount = Math.max(0, this.activeParallelCount - 1);
                        options.signal?.removeEventListener("abort", forwardParentAbort);
                    }
                    if (parallelBudgetExceeded) {
                        terminalFailure = true;
                    }
                    stageParallelBranches = branchOutcomes.map((b) => ({
                        id: b.id,
                        agentId: b.agentId,
                        status: b.status,
                        deliveredInputs: b.deliveredInputs,
                        ...(b.error ? { error: b.error } : {}),
                    }));
                    stageDeliveredInputs = Array.from(new Set(branchOutcomes.flatMap((b) => b.deliveredInputs))).sort();
                    if (options.signal?.aborted) {
                        childAborted = true;
                        runtimeResponse = {
                            status: "failed",
                            output: "",
                            invokedSkills: [],
                            error: "Etapa paralela abortada pelo desenvolvedor.",
                        };
                    }
                    else {
                        const blockedBranch = branchOutcomes.find((b) => b.status === "blocked");
                        const failedBranches = branchOutcomes.filter((b) => b.status !== "passed");
                        if (blockedBranch) {
                            if (checkpointSandbox && stageBeforeCommit) {
                                await checkpointSandbox.restoreCheckpoint(sandboxCtx, stageBeforeCommit);
                                if (sandboxCtx.worktree)
                                    rootState.worktree = structuredClone(sandboxCtx.worktree);
                                this.emit({
                                    type: "worktree.reverted",
                                    timestamp: new Date().toISOString(),
                                    ...stageScope,
                                    stageId: stage.id,
                                    targetCommit: stageBeforeCommit,
                                    reason: "Bloco paralelo bloqueado — revertido ao checkpoint anterior",
                                });
                            }
                            childBlocked = true;
                            childBlocker = {
                                stageId: stage.id,
                                callPath: `${parentKey}/${blockedBranch.id}#1`,
                                source: "user_input",
                                reason: redactSecrets(blockedBranch.error ?? `Branch "${blockedBranch.id}" bloqueado aguardando entrada.`),
                                createdAt: new Date().toISOString(),
                            };
                            runtimeResponse = {
                                status: "failed",
                                output: "",
                                invokedSkills: [],
                                error: childBlocker.reason,
                            };
                        }
                        else if (failedBranches.length > 0) {
                            const details = failedBranches
                                .map((b) => `${b.id}: ${b.error ?? b.status}`)
                                .join(" | ");
                            runtimeResponse = {
                                status: "failed",
                                output: "",
                                invokedSkills: [],
                                error: `Etapa paralela "${stage.id}" falhou: ${details}`,
                            };
                        }
                        else {
                            for (const b of branchOutcomes) {
                                parallelOutputsByKey.set(b.outputKey, b.output);
                            }
                            const combinedOutput = branchOutcomes
                                .map((b) => `## Branch ${b.id} (${b.outputKey})\n\n${b.output.trim()}`)
                                .join("\n\n");
                            runtimeResponse = {
                                status: "passed",
                                output: combinedOutput,
                                invokedSkills: Array.from(new Set(branchOutcomes.flatMap((b) => b.invokedSkills))),
                            };
                        }
                    }
                }
                else {
                    // 1. Load primary agent + stage subagents STRICTLY ON DEMAND.
                    const primaryAgent = await scopedAgentRegistry.loadAgent(stage.agent, {
                        stageId: stage.id,
                        trigger: "stage-required",
                        onLoaded: recordLoaded,
                    });
                    options.signal?.throwIfAborted();
                    const ensureRuntime = async () => {
                        if (!shared.runtimeStarted) {
                            shared.runtimeStarted = true; // stop also cleans up a partially started runtime.
                            await startRuntime(this.runtime, options.signal);
                        }
                        options.signal?.throwIfAborted();
                    };
                    // Publish the declared scope at stage start, but only read tool/MCP bodies after preflight.
                    const customToolIds = [...new Set([...stage.custom_tools, ...primaryAgent.custom_tools])];
                    const loadedCustomTools = [];
                    const customToolScriptRoots = {};
                    const loadCustomTools = async () => {
                        for (const toolId of customToolIds) {
                            options.signal?.throwIfAborted();
                            const trigger = stage.custom_tools.includes(toolId) ? "stage-required" : "agent-default";
                            try {
                                if (!scopedToolRegistry)
                                    throw new Error("Nenhum registro de tools foi configurado.");
                                loadedCustomTools.push(await scopedToolRegistry.loadTool(toolId, {
                                    stageId: stage.id, trigger, onLoaded: recordLoaded,
                                }));
                                const toolScriptRoot = scopedToolRegistry.getScriptRoot(toolId);
                                if (toolScriptRoot) {
                                    customToolScriptRoots[toolId] = toolScriptRoot;
                                }
                            }
                            catch (err) {
                                const detail = err instanceof Error ? err.message : String(err);
                                throw new Error(`Etapa "${stage.id}", agente "${primaryAgent.id}", tool "${toolId}": ${detail}`, { cause: err });
                            }
                        }
                    };
                    const mcpServerIds = [...new Set([...stage.mcp_servers, ...primaryAgent.mcp_servers])];
                    const loadedMcpServers = {};
                    const loadMcpServers = async () => {
                        for (const mcpId of mcpServerIds) {
                            options.signal?.throwIfAborted();
                            const trigger = stage.mcp_servers.includes(mcpId) ? "stage-required" : "agent-default";
                            try {
                                if (!this.mcpRegistry)
                                    throw new Error("Nenhum registro de servidores MCP foi configurado.");
                                loadedMcpServers[mcpId] = await this.mcpRegistry.loadServer(mcpId, {
                                    stageId: stage.id, trigger, onLoaded: recordLoaded,
                                });
                            }
                            catch (err) {
                                const detail = err instanceof Error ? err.message : String(err);
                                throw new Error(`Etapa "${stage.id}", agente "${primaryAgent.id}", MCP "${mcpId}": ${detail}`, { cause: err });
                            }
                        }
                    };
                    if (!stage.before.length) {
                        await loadCustomTools();
                        await loadMcpServers();
                        await ensureRuntime();
                    }
                    const effectiveModel = options.modelOverride ??
                        stage.model ??
                        workflow.default_model ??
                        agentModel(primaryAgent.id) ??
                        primaryAgent.model ??
                        options.defaultModel;
                    assertModelAllowedByGovernance(this.governance, effectiveModel, `etapa "${stage.id}"`, true);
                    const effortFor = async (agent, model) => {
                        const perAgent = options.agentEffortOverrides;
                        const effort = options.reasoningEffortOverride ?? stage.reasoning_effort ??
                            workflow.default_reasoning_effort ??
                            (perAgent && Object.hasOwn(perAgent, agent.id) ? perAgent[agent.id] : undefined) ??
                            agent.reasoning_effort ?? options.defaultReasoningEffort;
                        if (!effort || effort === "auto")
                            return undefined;
                        if (shared.runtimeStarted && model && this.runtime.listModels) {
                            shared.catalog ??= await this.runtime.listModels().catch(() => []);
                            const info = shared.catalog.find((item) => item.id === model);
                            if (info?.supportsReasoningEffort === false ||
                                (info?.supportedReasoningEfforts && !info.supportedReasoningEfforts.includes(effort))) {
                                return undefined;
                            }
                        }
                        return effort;
                    };
                    let reasoningEffort = await effortFor(primaryAgent, effectiveModel);
                    const loadedSubagents = [];
                    for (const subId of stage.subagents) {
                        const sub = await scopedAgentRegistry.loadAgent(subId, {
                            stageId: stage.id,
                            trigger: "stage-required",
                            onLoaded: recordLoaded,
                        });
                        const model = options.modelOverride ?? agentModel(sub.id) ?? sub.model ?? options.defaultModel ??
                            (this.governance?.allowedModels ? effectiveModel : undefined);
                        assertModelAllowedByGovernance(this.governance, model, `subagente "${sub.id}" na etapa "${stage.id}"`, true);
                        loadedSubagents.push({ ...sub, model, reasoning_effort: await effortFor(sub, model ?? effectiveModel) });
                    }
                    // 2. Load required skills (stage.skills + agent.default_skills) STRICTLY ON DEMAND.
                    const requiredSkillIds = Array.from(new Set([...stage.skills, ...primaryAgent.default_skills]));
                    const requiredSkills = [];
                    for (const skillId of requiredSkillIds) {
                        const trigger = stage.skills.includes(skillId) ? "stage-required" : "agent-default";
                        const loadedSkill = await scopedSkillRegistry.loadSkill(skillId, {
                            stageId: stage.id,
                            trigger,
                            onLoaded: recordLoaded,
                        });
                        requiredSkills.push(loadedSkill);
                    }
                    // 3. Optional skills stay UNLOADED until the runtime/agent invokes them via SkillProvider!
                    const allowedSkillIds = Array.from(new Set([
                        ...requiredSkillIds,
                        ...stage.optional_skills,
                        ...loadedSubagents.flatMap((sub) => sub.default_skills),
                    ]));
                    const skillProvider = scopedSkillRegistry.createScopedSkillProvider({
                        stageId: stage.id,
                        allowedSkillIds,
                        requiredSkills,
                        onLoaded: recordLoaded,
                    });
                    const names = await skillProvider.announcedNames();
                    const runtimeRequiredSkills = announcedSkills(requiredSkills, names);
                    const runtimeSubagents = loadedSubagents.map(sub => ({
                        ...sub,
                        default_skills: announcedNames(sub.default_skills, names),
                    }));
                    this.emit({
                        type: "stage.started",
                        timestamp: new Date().toISOString(),
                        ...stageScope,
                        stageId: stage.id,
                        stageTitle: displayTitle,
                        gate: skipInternalGates && stage.gate_allow_skip ? "none" : stage.gate,
                        stageKind: "agent",
                        agentId: primaryAgent.id,
                        model: effectiveModel,
                        reasoningEffort,
                        attempt,
                        requiredSkills: requiredSkillIds,
                        optionalSkills: stage.optional_skills,
                        subagents: loadedSubagents.map((s) => s.id),
                        ...(customToolIds.length > 0 ? { customTools: customToolIds } : {}),
                        ...(mcpServerIds.length > 0 ? { mcpServers: mcpServerIds } : {}),
                    });
                    const { inputArtifacts, inputArtifactPaths, outputTargets } = buildDeclaredInputContext();
                    const beforeRes = stage.before.length > 0
                        ? await runHooks("before", stage.before, () => ({
                            artifacts: inputArtifacts,
                            artifactPaths: inputArtifactPaths,
                            outputTargets,
                        }))
                        : { ok: true };
                    if (!beforeRes.ok) {
                        runtimeResponse = { status: "failed", output: "", invokedSkills: [], error: beforeRes.error };
                    }
                    else {
                        await snapshotOutputFiles();
                        if (stage.before.length) {
                            await loadCustomTools();
                            await loadMcpServers();
                        }
                        // listModels can itself start the SDK. Resolve capabilities only after preflight.
                        if (!shared.runtimeStarted) {
                            await ensureRuntime();
                            reasoningEffort = await effortFor(primaryAgent, effectiveModel);
                            for (const sub of loadedSubagents) {
                                sub.reasoning_effort = await effortFor(sub, sub.model ?? effectiveModel);
                            }
                        }
                        // Include live guidance received during stage.started or preflight.
                        interventionsSnapshot.push(...this.pendingInterventions.splice(0));
                        stageDeliveredInputs = collectDeliveredInputKeys(stage.prompt_template, stage.inputs, artifacts, artifactRecords);
                        const prompt = renderPromptTemplate(stage.prompt_template, {
                            task: shared.enrichedTask,
                            workflowName: workflow.name,
                            complexity: shared.complexity,
                            artifacts,
                            artifactRecords,
                            artifactsDir: frameRelativeArtifactsDir,
                            stageInputs: stage.inputs,
                            stageOutputs: resolvedOutputs.map((entry) => ({
                                output: entry.output,
                                relativePath: entry.relativePath,
                            })),
                            feedback,
                            interventions: interventionsSnapshot,
                            userInputs: stage.isolated ? [] : rootState.userInputs,
                            verdictHint: stageVerdictSpec
                                ? { field: stageVerdictSpec.field, values: stageVerdictSpec.values }
                                : undefined,
                        });
                        const isTester = primaryAgent.role === "tester";
                        const askUserMode = stage.ask_user ? (stage.ask_user_mode ?? "legacy") : undefined;
                        const onUserInputRequest = stage.ask_user && askUserMode === "legacy"
                            ? async (runtimeReq) => {
                                options.signal?.throwIfAborted();
                                const signal = runtimeReq.signal ? AbortSignal.any([runtimeReq.signal, stageSignal]) : stageSignal;
                                signal?.throwIfAborted();
                                if (options.autoApprove || !options.userInputHandler) {
                                    throw new Error(`A etapa "${stage.id}" solicitou resposta humana via ask_user, mas o modo atual não possui entrada interativa (ex.: -y ou sem handler).`);
                                }
                                const clean = (text) => stripVTControlCharacters(text)
                                    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, "").trim();
                                const question = clean(runtimeReq.question);
                                const choices = runtimeReq.choices?.map(value => clean(value).replace(/\s*\n\s*/g, " "));
                                if (!question || choices?.some(value => !value) || (!runtimeReq.allowFreeform && !choices?.length)) {
                                    throw new Error("Pergunta ou opções inválidas para ask_user.");
                                }
                                if (isTester && choices?.length && !choices.includes(DEFER_VALIDATION)) {
                                    choices.push(DEFER_VALIDATION);
                                }
                                const reqId = `ui-${randomUUID().slice(0, 8)}`;
                                const userRequest = {
                                    id: reqId,
                                    workflowId: workflow.id,
                                    stageId: stage.id,
                                    stageTitle: displayTitle,
                                    agentId: stageAgentLabel,
                                    attempt,
                                    ...stageScope,
                                    question,
                                    ...(choices?.length
                                        ? { choices }
                                        : {}),
                                    allowFreeform: runtimeReq.allowFreeform,
                                };
                                this.emit({
                                    type: "user_input.requested",
                                    timestamp: new Date().toISOString(),
                                    ...stageScope,
                                    request: userRequest,
                                });
                                const response = await options.userInputHandler(userRequest, signal);
                                signal?.throwIfAborted();
                                options.signal?.throwIfAborted();
                                if (response.deferred) {
                                    const record = {
                                        id: reqId,
                                        timestamp: new Date().toISOString(),
                                        workflowId: workflow.id,
                                        stageId: stage.id,
                                        attempt,
                                        ...stageScope,
                                        question: userRequest.question,
                                        ...(userRequest.choices ? { choices: userRequest.choices } : {}),
                                        answer: "(pergunta adiada para resposta posterior)",
                                        wasFreeform: false,
                                        mode: "legacy",
                                        action: "defer",
                                    };
                                    stageUserInputs.push(record);
                                    rootState.userInputs ??= [];
                                    rootState.userInputs.push(record);
                                    this.emit({
                                        type: "user_input.resolved",
                                        timestamp: record.timestamp,
                                        ...stageScope,
                                        stageId: stage.id,
                                        record,
                                    });
                                    await this.activeRecorder?.flush(true);
                                    signal?.throwIfAborted();
                                    deferredUserInput = {
                                        question: userRequest.question,
                                        actionRequired: "Forneça a resposta ao retomar a sessão com `devx resume <runId> --feedback \"...\"`.",
                                    };
                                    return { answer: record.answer, wasFreeform: false, deferred: true, record };
                                }
                                if (response.cancelled) {
                                    return response;
                                }
                                const cleanAnswer = clean(response.answer);
                                if (!cleanAnswer) {
                                    throw new Error(`Resposta vazia recebida para ask_user na etapa "${stage.id}".`);
                                }
                                if (typeof response.wasFreeform !== "boolean" || (response.wasFreeform ? !userRequest.allowFreeform : !choices?.includes(cleanAnswer))) {
                                    throw new Error(`Resposta de ask_user não corresponde às opções permitidas na etapa "${stage.id}".`);
                                }
                                const record = {
                                    id: reqId,
                                    timestamp: new Date().toISOString(),
                                    workflowId: workflow.id,
                                    stageId: stage.id,
                                    attempt,
                                    ...stageScope,
                                    question: userRequest.question,
                                    ...(userRequest.choices ? { choices: userRequest.choices } : {}),
                                    answer: cleanAnswer,
                                    wasFreeform: response.wasFreeform,
                                };
                                stageUserInputs.push(record);
                                rootState.userInputs ??= [];
                                rootState.userInputs.push(record);
                                this.emit({
                                    type: "user_input.resolved",
                                    timestamp: record.timestamp,
                                    ...stageScope,
                                    stageId: stage.id,
                                    record,
                                });
                                // Persiste antes de devolver a resposta ao SDK para garantir durabilidade.
                                await this.activeRecorder?.flush(true);
                                signal?.throwIfAborted();
                                if (isTester && cleanAnswer === DEFER_VALIDATION) {
                                    deferredUserInput = {
                                        question: `Validação manual adiada: ${userRequest.question}`,
                                        actionRequired: "Retome a verificação quando puder confirmar o resultado.",
                                    };
                                    return { answer: cleanAnswer, wasFreeform: response.wasFreeform, deferred: true, record };
                                }
                                return {
                                    answer: cleanAnswer,
                                    wasFreeform: response.wasFreeform,
                                    record,
                                };
                            }
                            : undefined;
                        const onElicitationRequest = stage.ask_user && askUserMode === "elicitation"
                            ? async (runtimeReq) => {
                                options.signal?.throwIfAborted();
                                const signal = runtimeReq.signal ? AbortSignal.any([runtimeReq.signal, stageSignal]) : stageSignal;
                                signal?.throwIfAborted();
                                if (runtimeReq.url !== undefined || (runtimeReq.mode && runtimeReq.mode !== "form")) {
                                    return { action: "decline" };
                                }
                                if (options.autoApprove || !options.elicitationHandler) {
                                    throw new Error(`A etapa "${stage.id}" solicitou preenchimento de formulário via ask_user (elicitation), mas o modo atual não possui entrada interativa (ex.: -y ou sem handler).`);
                                }
                                const handler = options.elicitationHandler;
                                return shared.enqueue(signal, async () => {
                                    const clean = (text) => stripVTControlCharacters(text)
                                        .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, "").trim();
                                    const message = clean(runtimeReq.message).slice(0, 4096);
                                    if (!message) {
                                        throw new Error("Mensagem vazia no pedido de formulário (elicitation).");
                                    }
                                    const requestedSchema = normalizeElicitationSchema(runtimeReq.requestedSchema);
                                    const reqId = `el-${randomUUID().slice(0, 8)}`;
                                    const elicitationRequest = {
                                        id: reqId,
                                        workflowId: workflow.id,
                                        stageId: stage.id,
                                        stageTitle: displayTitle,
                                        agentId: stageAgentLabel,
                                        attempt,
                                        ...stageScope,
                                        message,
                                        requestedSchema,
                                        ...(runtimeReq.elicitationSource ? { elicitationSource: clean(runtimeReq.elicitationSource) } : {}),
                                    };
                                    this.emit({
                                        type: "elicitation.requested",
                                        timestamp: new Date().toISOString(),
                                        ...stageScope,
                                        request: elicitationRequest,
                                    });
                                    const response = await handler(elicitationRequest, signal);
                                    signal?.throwIfAborted();
                                    options.signal?.throwIfAborted();
                                    const validation = validateElicitationResponse(requestedSchema, response);
                                    if (!validation.ok) {
                                        throw new Error(`Resposta inválida no formulário da etapa "${stage.id}": ${validation.error}`);
                                    }
                                    const record = {
                                        id: reqId,
                                        timestamp: new Date().toISOString(),
                                        workflowId: workflow.id,
                                        stageId: stage.id,
                                        attempt,
                                        ...stageScope,
                                        question: elicitationRequest.message,
                                        answer: formatElicitationAnswerSummary(validation.action, validation.action === "accept" ? validation.content : undefined),
                                        wasFreeform: true,
                                        mode: "elicitation",
                                        action: validation.action,
                                        ...(validation.action === "accept" ? { fields: validation.content } : {}),
                                    };
                                    const event = {
                                        type: "user_input.resolved",
                                        timestamp: record.timestamp,
                                        ...stageScope,
                                        stageId: stage.id,
                                        record,
                                    };
                                    if (this.activeRecorder)
                                        await this.activeRecorder.persistForm(event, signal);
                                    signal.throwIfAborted();
                                    stageUserInputs.push(record);
                                    rootState.userInputs ??= [];
                                    rootState.userInputs.push(record);
                                    this.activeLivePublisher?.onEvent(event);
                                    for (const listener of this.listeners)
                                        listener(event);
                                    if (validation.action === "defer") {
                                        deferredUserInput = {
                                            question: elicitationRequest.message,
                                            actionRequired: "Retome a sessão quando tiver os dados solicitados pelo formulário.",
                                        };
                                    }
                                    return {
                                        action: validation.action,
                                        ...(validation.action === "accept" ? { content: validation.content } : {}),
                                        record,
                                    };
                                });
                            }
                            : undefined;
                        // Validação de confiança para custom_tools e mcp_servers locais antes de iniciar a sessão do agente.
                        secrets.collect(loadedMcpServers, loadedCustomTools.flatMap(tool => tool.env));
                        let localTrustFailure;
                        for (const tool of stage.read_only ? [] : loadedCustomTools) {
                            const displayToolCmd = tool.script
                                ? [tool.script, ...tool.args].join(" ")
                                : [...(tool.command ?? []), ...tool.args].join(" ");
                            const safeToolCmd = sanitizePermissionText(displayToolCmd, secrets.redact);
                            const toolTrust = await checkLocalTrust({
                                category: "custom-tool",
                                source: "devx",
                                target: tool.id,
                                matchCandidates: [
                                    tool.id,
                                    `tool:${tool.id}`,
                                    ...(tool.script ? [tool.script] : []),
                                    ...(tool.command?.[0] ? [tool.command[0]] : []),
                                    displayToolCmd,
                                ],
                                summary: `Autorizar ferramenta customizada "${tool.id}" (${safeToolCmd})`,
                                sessionRuleKey: JSON.stringify(["custom-tool", tool, customToolScriptRoots[tool.id]]),
                                sessionRuleLabel: `ferramenta customizada "${tool.id}"`,
                                details: [
                                    ...(tool.env.length > 0 ? [`Variáveis permitidas (nomes): ${tool.env.join(", ")}`] : []),
                                ],
                            });
                            if (!toolTrust.ok) {
                                localTrustFailure = toolTrust.error;
                                break;
                            }
                        }
                        if (!localTrustFailure) {
                            for (const [serverId, serverDef] of stage.read_only ? [] : Object.entries(loadedMcpServers)) {
                                const detail = "url" in serverDef
                                    ? `URL: ${sanitizePermissionText(serverDef.url, secrets.redact)}`
                                    : `Comando: ${sanitizePermissionText([serverDef.command, ...serverDef.args].join(" "), secrets.redact)}`;
                                const mcpTrust = await checkLocalTrust({
                                    category: "mcp",
                                    source: "devx",
                                    target: serverId,
                                    matchCandidates: [serverId, `${serverId}/*`],
                                    summary: `Conectar servidor MCP "${serverId}"`,
                                    sessionRuleKey: JSON.stringify(["mcp", serverId, serverDef]),
                                    sessionRuleLabel: `servidor MCP "${serverId}"`,
                                    details: [detail],
                                });
                                if (!mcpTrust.ok) {
                                    localTrustFailure = mcpTrust.error;
                                    break;
                                }
                            }
                        }
                        if (localTrustFailure) {
                            runtimeResponse = { status: "failed", output: "", invokedSkills: [], error: localTrustFailure };
                        }
                        else {
                            const effectiveMaxToolTurns = stage.max_tool_turns ?? primaryAgent.max_tool_turns;
                            const requiredSkillPrompt = stage.session_group || stage.read_only
                                ? runtimeRequiredSkills.map(skill => `Skill obrigatória ${skill.metadata.name}:\n${skill.body}`).join("\n\n")
                                : "";
                            let resumeSessionId;
                            if ((stage.reuse_session || stage.session_group) && !stage.isolated) {
                                reusableSessionKey = sessionHandleKey;
                                const sessionDirectory = normalizeWorkingDirectory(sandboxCtx.workingDirectory);
                                reusableSessionFingerprint = sha256Hex(JSON.stringify({
                                    workingDirectory: sessionDirectory,
                                    workflowId: workflow.id,
                                    stageId: stage.session_group ? null : stage.id,
                                    ...(!stage.session_group && stage.read_only !== undefined ? { readOnly: stage.read_only } : {}),
                                    agentId: primaryAgent.id,
                                    item: frame.itemBudget?.fingerprint,
                                    model: effectiveModel ?? null,
                                    reasoningEffort: reasoningEffort ?? null,
                                    maxToolTurns: effectiveMaxToolTurns ?? null,
                                    agent: primaryAgent,
                                    subagents: loadedSubagents,
                                    requiredSkills: stage.session_group ? null : requiredSkills,
                                    optionalSkills: stage.session_group ? null : [...stage.optional_skills].sort(),
                                    customTools: loadedCustomTools,
                                    mcpServers: loadedMcpServers,
                                    askUser: stage.session_group ? null : Boolean(stage.ask_user),
                                    askUserMode: stage.session_group ? null : askUserMode ?? null,
                                    attachments: rootState.attachments,
                                    tools: primaryAgent.tools ?? null,
                                    permissions: { ...shared.permissionPolicy, workingDirectory: sessionDirectory },
                                    sandboxConfig: shared.sandboxConfig,
                                    sandboxKind: sandboxCtx.kind,
                                    trackFileChanges: Boolean(options.trackFileChanges && !sandboxCtx.worktree),
                                }));
                                if (existingHandle?.stageKey === reusableSessionKey &&
                                    isUsableSessionId(existingHandle.sessionId) &&
                                    existingHandle.fingerprint === reusableSessionFingerprint) {
                                    resumeSessionId = existingHandle.sessionId;
                                }
                            }
                            // A failed verification may leave a report on disk before it is published.
                            const protectedFiles = new Map();
                            if (primaryAgent.role === "developer" || isTester) {
                                for (const key of ["tasks", "test_report"]) {
                                    const file = artifactRecords[key]?.path;
                                    if (file && !resolvedOutputs.some(out => out.absolutePath === file)) {
                                        protectedFiles.set(file, await fileVersion(file));
                                    }
                                }
                                if (primaryAgent.role === "developer") {
                                    for (const owner of workflow.stages) {
                                        if (owner.id === stage.id)
                                            continue;
                                        for (const out of owner.outputs) {
                                            if (out.key !== "test_report" || (!out.path && !frameArtifactsDir))
                                                continue;
                                            const { absolutePath } = await resolveWorkspaceArtifactPath(out.path ?? "{{artifacts_dir}}/test_report.md", { ...artifactPathCtx, stageId: owner.id });
                                            protectedFiles.set(absolutePath, await fileVersion(absolutePath));
                                        }
                                    }
                                }
                            }
                            // Protege SEMPRE o estado/credenciais da UI (~/.devx/live, ui.token, ui.json), mesmo sem histórico/livePublisher.
                            const liveProtectedDir = this.activeLivePublisher?.liveDir ??
                                this.liveStateDir ??
                                resolveLiveDir(this.homeDir ?? this.sessionStore?.homeDir);
                            const sdkPermissionHandler = createPermissionHandler({
                                readOnlyFiles: [...protectedFiles.keys()],
                                protectedDirs: [liveProtectedDir],
                                protectedSecretFiles: [
                                    path.join(path.dirname(liveProtectedDir), "ui.token"),
                                    path.join(path.dirname(liveProtectedDir), "ui.json"),
                                ],
                                policy: shared.permissionPolicy,
                                memory: shared.permissionMemory,
                                context: {
                                    workflowId: workflow.id,
                                    stageId: stage.id,
                                    stageTitle: displayTitle,
                                    agentId: stageAgentLabel,
                                    attempt,
                                    scope: stageScope,
                                },
                                interactive: shared.interactivePermissions,
                                handler: options.permissionHandler,
                                isAutopilotEnabled: options.isAutopilotEnabled,
                                signal: stageSignal,
                                redact: secrets.redact,
                                onPromptRequested: (request) => {
                                    this.emit({
                                        type: "permission.requested",
                                        timestamp: new Date().toISOString(),
                                        ...stageScope,
                                        request,
                                    });
                                },
                                onDecisionRecorded: recordPermissionDecision,
                                onAbortRequested: () => {
                                    permissionAborted = true;
                                    permissionController.abort();
                                },
                            });
                            const onShellAuthenticationRequest = async (runtimeReq) => {
                                if (options.autoApprove || !options.shellAuthHandler) {
                                    return { action: "cancel" };
                                }
                                const signal = runtimeReq.signal ? AbortSignal.any([runtimeReq.signal, stageSignal]) : stageSignal;
                                if (signal?.aborted) {
                                    return { action: "cancel" };
                                }
                                const shellReq = {
                                    id: `auth-${randomUUID().slice(0, 8)}`,
                                    requestId: runtimeReq.requestId,
                                    workflowId: workflow.id,
                                    stageId: stage.id,
                                    stageTitle: displayTitle,
                                    agentId: stageAgentLabel,
                                    attempt,
                                    ...stageScope,
                                    program: sanitizePermissionText(runtimeReq.program, secrets.redact),
                                    prompt: sanitizePermissionText(runtimeReq.prompt, secrets.redact),
                                    inputKind: runtimeReq.inputKind,
                                    command: sanitizePermissionText(runtimeReq.command, secrets.redact),
                                    cwd: sanitizePermissionText(runtimeReq.cwd, secrets.redact),
                                };
                                this.activeLivePublisher?.setShellAuthPending({
                                    requestId: shellReq.id,
                                    stageId: stage.id,
                                    stageTitle: displayTitle,
                                    program: shellReq.program,
                                });
                                try {
                                    const res = await options.shellAuthHandler(shellReq, signal);
                                    if (signal?.aborted)
                                        return { action: "cancel" };
                                    if (res.action === "accept" && runtimeReq.inputKind !== "confirm")
                                        secrets.add(res.value);
                                    return res;
                                }
                                catch {
                                    return { action: "cancel" };
                                }
                                finally {
                                    this.activeLivePublisher?.clearShellAuthPending(shellReq.id);
                                }
                            };
                            options.signal?.throwIfAborted();
                            const steeringKey = `${shared.runId}:${stageCallPath ?? `${stage.id}#${attempt}`}:${randomUUID().slice(0, 8)}`;
                            this.activeAgentRunCount += 1;
                            this.activeSteeringTarget =
                                this.activeParallelCount === 0 && this.activeAgentRunCount === 1
                                    ? { key: steeringKey, stageId: stage.id }
                                    : undefined;
                            interventionsSent = true;
                            try {
                                runtimeResponse = await this.runtime.executeStage({
                                    signal: stageSignal,
                                    workflowId: workflow.id,
                                    stageId: stage.id,
                                    attempt,
                                    callPath: stageCallPath,
                                    rootWorkflowId: rootState.workflowId,
                                    prompt: stage.session_group
                                        ? `Etapa atual: ${stage.id}. Tentativa: ${attempt}. O contrato e as instruções abaixo governam esta chamada; instruções de etapas anteriores são apenas histórico.\n${requiredSkillPrompt}\n${prompt}`
                                        : stage.read_only ? `${requiredSkillPrompt}\n${prompt}` : prompt,
                                    readOnlyStrict: stage.read_only || undefined,
                                    readOnlyAllowAskUser: stage.read_only ? stage.ask_user : undefined,
                                    captureSections: capture?.required_sections,
                                    mockParentVerdicts: mockParentVerdicts(captureKey),
                                    verdictSpec: stageVerdictSpec,
                                    askUser: stage.ask_user || undefined,
                                    askUserMode,
                                    onUserInputRequest,
                                    onElicitationRequest,
                                    ...(!stage.isolated && options.attachments?.length ? { attachments: await verifyAttachments(options.attachments, options.workingDirectory) } : {}),
                                    onMcpLogin: options.mcpLoginHandler,
                                    onSecret: (value) => secrets.add(value),
                                    onShellAuthenticationRequest,
                                    permissionHandler: sdkPermissionHandler,
                                    permissionPolicy: options.permissions,
                                    extraRedactPatterns: this.extraRedactPatterns,
                                    sandboxConfig: shared.sandboxConfig,
                                    interactiveHumanWait: shared.interactivePermissions ||
                                        Boolean(options.shellAuthHandler && !options.autoApprove) ||
                                        Boolean(onElicitationRequest),
                                    steeringKey,
                                    ...(effectiveMaxToolTurns !== undefined ? { maxToolTurns: effectiveMaxToolTurns } : {}),
                                    ...(options.infiniteSessions ? { infiniteSessions: options.infiniteSessions } : {}),
                                    ...(options.trackFileChanges && !sandboxCtx.worktree ? { trackFileChanges: true } : {}),
                                    resumeSessionId,
                                    agent: { ...primaryAgent, reasoning_effort: reasoningEffort,
                                        ...(this.governance?.allowedModels ? { model: effectiveModel } : {}),
                                        ...(stage.read_only ? { tools: (primaryAgent.tools ?? ["view", "grep", "glob"]).filter(tool => ["view", "grep", "glob"].includes(tool)) } : {}),
                                    },
                                    subagents: runtimeSubagents,
                                    requiredSkills: runtimeRequiredSkills,
                                    optionalSkillIds: stage.read_only ? [] : announcedNames(stage.optional_skills, names),
                                    skillProvider,
                                    customTools: loadedCustomTools.length > 0 ? loadedCustomTools : undefined,
                                    customToolScriptRoots: Object.keys(customToolScriptRoots).length > 0 ? customToolScriptRoots : undefined,
                                    mcpServers: Object.keys(loadedMcpServers).length > 0 ? loadedMcpServers : undefined,
                                    projectContext: stage.isolated ? undefined : shared.projectContext,
                                    scriptExecutor: this.scriptExecutor,
                                    sandbox: sandboxCtx,
                                    model: effectiveModel,
                                    reasoningEffort,
                                    emit: (event) => {
                                        if (event.type === "usage.recorded") {
                                            if (event.usageId) {
                                                const key = JSON.stringify([event.sourceSessionId || null, event.usageId]);
                                                if (seenUsageIds.has(key))
                                                    return;
                                                seenUsageIds.add(key);
                                            }
                                            rootState.usage = accumulateUsage(rootState.usage ?? createEmptyUsageMetrics(), event);
                                        }
                                        const scoped = isRoot ? event : { ...event, ...stageScope };
                                        this.emit(secrets.payload(scoped));
                                    },
                                });
                                runtimeResponse = secrets.payload(runtimeResponse);
                                // Sem sessão aberta (ex.: tempo esgotado ao criá-la), o prompt não chegou ao agente.
                                if (runtimeResponse.status === "failed" && !runtimeResponse.sdkSessionId)
                                    interventionsSent = false;
                            }
                            catch (error) {
                                if (!permissionAborted) {
                                    if (secrets.active)
                                        throw secrets.sanitizeError(error);
                                    throw error;
                                }
                                runtimeResponse = { status: "failed", output: "", invokedSkills: [], error: "Execução abortada pelo usuário." };
                            }
                            finally {
                                permissionController.abort();
                                if (this.activeSteeringTarget?.key === steeringKey) {
                                    const target = this.activeSteeringTarget;
                                    this.activeSteeringTarget = undefined;
                                    target.cancel?.();
                                    await target.tail;
                                }
                                this.activeAgentRunCount = Math.max(0, this.activeAgentRunCount - 1);
                            }
                            // Shell commands can bypass per-file SDK permission requests.
                            for (const [file, version] of protectedFiles) {
                                if (await fileVersion(file) !== version) {
                                    throw new Error(`Etapa "${stage.id}" alterou um artefato protegido: ${formatRelativeArtifactPath(file, sandboxCtx.workingDirectory)}. Restaure o arquivo antes de retomar.`);
                                }
                            }
                            if (runtimeResponse.userInputs?.length && stageUserInputs.length === 0) {
                                for (const rec of runtimeResponse.userInputs) {
                                    stageUserInputs.push(rec);
                                    rootState.userInputs ??= [];
                                    rootState.userInputs.push(rec);
                                }
                            }
                            if (isTester && stageUserInputs.some(input => input.answer === DEFER_VALIDATION)) {
                                runtimeResponse.userInputFailure = "deferred";
                                runtimeResponse.error = "Validação manual adiada. Retome a verificação quando puder confirmar o resultado.";
                            }
                            else if (isTester && !runtimeResponse.userInputFailure &&
                                stageUserInputs.some(input => input.answer === REJECT_VALIDATION)) {
                                runtimeResponse.status = "failed";
                                runtimeResponse.error = "Validação manual reprovada pelo usuário.";
                            }
                            if (stageUserInputs.length > 0 && !runtimeResponse.userInputs) {
                                runtimeResponse = { ...runtimeResponse, userInputs: [...stageUserInputs] };
                            }
                        }
                    }
                }
                // Hook before, entrada ausente, recusa de confiança ou sessão não aberta: a orientação segue para a próxima tentativa.
                if (!interventionsSent)
                    this.pendingInterventions.unshift(...interventionsSnapshot);
                if (permissionAborted) {
                    childAborted = true;
                    terminalFailure = true;
                }
                if (runtimeResponse.userInputFailure === "cancelled")
                    childAborted = true;
                if (runtimeResponse.userInputFailure === "deferred")
                    childBlocked = true;
                if (runtimeResponse.userInputFailure)
                    terminalFailure = true;
                if (!childAborted && !childBlocked)
                    options.signal?.throwIfAborted();
                const finishBlocked = async (blockerInput, verdictMeta) => {
                    const diagnosticPaths = new Set(blockerInput.diagnosticPaths ?? []);
                    const baseCopy = this.draftCopyPath(shared, frame);
                    await publishedFiles.discard((key, file) => {
                        const copy = baseCopy(key, file);
                        if (copy)
                            diagnosticPaths.add(formatRelativeArtifactPath(copy, sandboxCtx.workingDirectory));
                        return copy;
                    });
                    for (const { output, absolutePath, relativePath } of resolvedOutputs) {
                        if (output.mode !== "file" || !absolutePath || !relativePath || publishedFiles.isPublished(absolutePath))
                            continue;
                        const currentVer = await fileVersion(absolutePath);
                        if (currentVer && (!previousFiles.has(absolutePath) || previousFiles.get(absolutePath) !== currentVer)) {
                            diagnosticPaths.add(relativePath);
                        }
                    }
                    const redactBlockerText = (text) => redactSecrets(shared.secrets.redact(text));
                    const blocker = {
                        ...blockerInput,
                        reason: redactBlockerText(blockerInput.reason),
                        ...(blockerInput.actionRequired
                            ? { actionRequired: redactBlockerText(blockerInput.actionRequired) }
                            : {}),
                        ...(diagnosticPaths.size > 0 ? { diagnosticPaths: Array.from(diagnosticPaths) } : {}),
                        createdAt: blockerInput.createdAt ?? new Date().toISOString(),
                    };
                    const durationMs = Date.now() - stageStartMs;
                    stageStatuses[stage.id] = "blocked";
                    const blockedResult = {
                        stageId: stage.id,
                        stageKind: stage.kind,
                        agentId: stageAgentLabel,
                        ...(stage.kind === "workflow" ? { childWorkflowId: stage.workflow } : {}),
                        ...stageScope,
                        status: "blocked",
                        output: redactBlockerText(runtimeResponse.output),
                        attempt,
                        loadedAgents: stageLoadedAgents,
                        loadedSkills: stageLoadedSkills,
                        invokedSkills: runtimeResponse.invokedSkills,
                        durationMs,
                        ...(verdictMeta ? { verdict: verdictMeta.verdict, verdictTarget: verdictMeta.target } : {}),
                        ...(stageUserInputs.length > 0 ? { userInputs: stageUserInputs } : {}),
                        ...(stageDeliveredInputs && stageDeliveredInputs.length > 0 ? { deliveredInputs: stageDeliveredInputs } : {}),
                        ...(stageForEachProgress ? { forEachProgress: stageForEachProgress } : {}),
                        ...(stageParallelBranches ? { parallelBranches: stageParallelBranches } : {}),
                        ...(runtimeResponse.changePreview ? { changePreview: runtimeResponse.changePreview } : {}),
                        blocker,
                        error: blocker.reason,
                    };
                    stageResults.push(blockedResult);
                    this.emit({
                        type: "stage.completed",
                        timestamp: new Date().toISOString(),
                        ...stageScope,
                        result: blockedResult,
                        ...keepBatchFeedback(),
                    });
                    frameStatus = "blocked";
                    frameBlocker = blocker;
                    lastStageOutput = runtimeResponse.output;
                    lastStageError = blocker.reason;
                };
                // Propagate blocked state from child workflow / for_each / parallel / deferred user input without retrying or publishing.
                if (childBlocked) {
                    const lastDeferredInput = stageUserInputs.findLast((i) => i.action === "defer" || i.answer === DEFER_VALIDATION);
                    const fallbackReason = deferredUserInput?.question ??
                        lastDeferredInput?.question ??
                        runtimeResponse.error ??
                        `A etapa "${stage.id}" foi bloqueada aguardando resposta externa.`;
                    const blocker = childBlocker ?? {
                        stageId: stage.id,
                        callPath: stageScope.callPath ?? stage.id,
                        source: "user_input",
                        reason: redactSecrets(fallbackReason),
                        ...(deferredUserInput?.actionRequired
                            ? { actionRequired: redactSecrets(deferredUserInput.actionRequired) }
                            : {}),
                        createdAt: new Date().toISOString(),
                    };
                    await finishBlocked(blocker);
                    break;
                }
                // If a child sub-workflow was aborted by the developer, propagate abort immediately without retrying.
                if (childAborted) {
                    const durationMs = Date.now() - stageStartMs;
                    stageStatuses[stage.id] = "failed";
                    const abortedResult = {
                        stageId: stage.id,
                        stageKind: stage.kind,
                        agentId: stageAgentLabel,
                        ...(stage.kind === "workflow" ? { childWorkflowId: stage.workflow } : {}),
                        ...stageScope,
                        status: "aborted",
                        output: runtimeResponse.output,
                        attempt,
                        loadedAgents: stageLoadedAgents,
                        loadedSkills: stageLoadedSkills,
                        invokedSkills: [],
                        durationMs,
                        error: runtimeResponse.error,
                    };
                    stageResults.push(abortedResult);
                    this.emit({
                        type: "stage.completed",
                        timestamp: new Date().toISOString(),
                        ...stageScope,
                        result: abortedResult,
                        ...keepBatchFeedback(),
                    });
                    frameStatus = "aborted";
                    lastStageOutput = runtimeResponse.output;
                    lastStageError = runtimeResponse.error;
                    break;
                }
                if (runtimeResponse.status === "failed" && stage.agent === "tester" && !runtimeResponse.userInputFailure &&
                    extractLegacyStatus(runtimeResponse.output) === "FAIL") {
                    const lines = stripNonDirectiveLines(runtimeResponse.output);
                    const reason = lines.findLast(line => /^MOTIVO:\s*\S/i.test(line))?.replace(/^MOTIVO:\s*/i, "")
                        ?? lines.find(line => !/^(?:#|[*_]*STATUS\b)/i.test(line));
                    if (reason)
                        runtimeResponse.error = reason;
                }
                // Validate outputs (and write capture candidates to disk so HITL gate can inspect/edit them).
                // State publication + artifact.saved happens only after approval (or immediately when gate="none").
                let effectiveStatus = runtimeResponse.status;
                let effectiveError = runtimeResponse.error;
                // Identifique a captura pela origem, pois dois exports podem ter o mesmo texto.
                // O artefato de veredito e a resposta devolvida ao chamador podem ser distintos.
                const workflowOutputKey = childFrameResult?.outputKey === undefined ? undefined
                    : stage.outputs.find(out => (out.from ?? out.key) === childFrameResult.outputKey)?.key;
                const workflowVerdictKey = stage.verdict_from ?? workflowOutputKey;
                const outputTruncated = scriptTruncated || Boolean(childFrameResult?.outputTruncated);
                const verdictTruncated = verdictSource
                    ? childFrameResult?.truncatedKeys?.has(verdictSource)
                    : outputTruncated;
                let verdictText = !verdictSource ? runtimeResponse.output
                    : childFrameResult?.producedKeys.has(verdictSource) ? childFrameResult.artifacts[verdictSource] : "";
                // Veredito que aponta para "block" encerra ANTES de validar outputs obrigatórios, hooks `after`, gate e publicação.
                if (effectiveStatus === "passed" && stage.on && !verdictTruncated) {
                    const preVerdict = extractStageVerdict(verdictText, stageVerdictField, stageVerdictKeys);
                    if (preVerdict?.matched && stage.on[preVerdict.matched].trim() === "block") {
                        const defaultReason = `A etapa "${stage.id}" bloqueou com veredito "${preVerdict.matched}" (${stageVerdictField}: ${preVerdict.matched} -> block).`;
                        const details = extractBlockerDetails(verdictText, defaultReason, stageVerdictField, (text) => redactSecrets(shared.secrets.redact(text)));
                        await finishBlocked({
                            stageId: stage.id,
                            callPath: stageScope.callPath ?? stage.id,
                            ...(frame.itemId ? { itemId: frame.itemId } : {}),
                            source: "verdict",
                            verdict: preVerdict.matched,
                            reason: details.reason,
                            ...(details.actionRequired ? { actionRequired: details.actionRequired } : {}),
                        }, { verdict: preVerdict.matched, target: "block" });
                        break;
                    }
                }
                const producedArtifacts = [];
                const pendingPublish = [];
                const keysToClearOnPublish = [];
                if (effectiveStatus === "passed" && resolvedOutputs.length > 0) {
                    const contractErrors = [];
                    for (const { output: out, absolutePath, relativePath, draftAbsolutePath, draftRelativePath } of resolvedOutputs) {
                        if (stage.kind === "workflow") {
                            const sourceKey = stage.for_each ? out.key : (out.from ?? out.key);
                            const producedByChild = childFrameResult?.producedKeys.has(sourceKey) ?? false;
                            const content = producedByChild ? (childFrameResult?.artifacts[sourceKey] ?? "") : "";
                            if (!producedByChild || !content.trim()) {
                                if (out.required) {
                                    contractErrors.push(`Artefato obrigatório "${out.key}" (origem "${sourceKey}") não foi produzido pelo sub-workflow "${stage.workflow}".`);
                                }
                                continue;
                            }
                            const missingSections = findMissingRequiredSections(content, out.required_sections);
                            if (missingSections.length > 0) {
                                contractErrors.push(`Artefato "${out.key}" não contém as seções obrigatórias: ${missingSections.join(", ")}.`);
                                continue;
                            }
                            pendingPublish.push({
                                key: out.key,
                                content,
                                absolutePath,
                                relativePath,
                                draftAbsolutePath,
                                draftRelativePath,
                                source: "stage-capture",
                            });
                        }
                        else if (stage.kind === "parallel") {
                            const content = parallelOutputsByKey.get(out.key) ?? "";
                            if (!content.trim()) {
                                if (out.required) {
                                    contractErrors.push(`Artefato "${out.key}" da etapa paralela "${stage.id}" veio vazio.`);
                                }
                                continue;
                            }
                            const missingSections = findMissingRequiredSections(content, out.required_sections);
                            if (missingSections.length > 0) {
                                contractErrors.push(`Artefato "${out.key}" não contém as seções obrigatórias: ${missingSections.join(", ")}.`);
                                continue;
                            }
                            pendingPublish.push({
                                key: out.key,
                                content,
                                absolutePath,
                                relativePath,
                                draftAbsolutePath,
                                draftRelativePath,
                                source: "stage-capture",
                            });
                        }
                        else if (out.mode === "capture") {
                            const content = runtimeResponse.output;
                            if (!out.required && !content.trim())
                                continue;
                            if (out.required && !content.trim()) {
                                formatError = stage.kind === "agent";
                                contractErrors.push(`Artefato "${out.key}" veio vazio.`);
                                continue;
                            }
                            const missingSections = findMissingRequiredSections(content, out.required_sections);
                            if (missingSections.length > 0) {
                                formatError = stage.kind === "agent";
                                contractErrors.push(`Artefato "${out.key}" não contém as seções obrigatórias: ${missingSections.join(", ")}.`);
                                continue;
                            }
                            pendingPublish.push({
                                key: out.key,
                                content,
                                absolutePath,
                                relativePath,
                                source: "stage-capture",
                            });
                        }
                        else {
                            if (!absolutePath) {
                                contractErrors.push(`Artefato "${out.key}" (mode="file") não possui caminho configurado.`);
                                continue;
                            }
                            if (previousFiles.has(absolutePath) && previousFiles.get(absolutePath) === await fileVersion(absolutePath)) {
                                if (out.required)
                                    contractErrors.push(`Artefato "${out.key}" não foi atualizado nesta tentativa em "${relativePath}".`);
                                continue;
                            }
                            const fileContent = await readArtifactFileIfExists(absolutePath, sandboxCtx.workingDirectory);
                            if (fileContent === undefined || !fileContent.trim()) {
                                if (out.required) {
                                    contractErrors.push(`Artefato obrigatório "${out.key}" não foi encontrado ou está vazio em "${relativePath}".`);
                                }
                                continue;
                            }
                            const missingSections = findMissingRequiredSections(fileContent, out.required_sections);
                            if (missingSections.length > 0) {
                                contractErrors.push(`Artefato "${out.key}" (${relativePath}) não contém as seções obrigatórias: ${missingSections.join(", ")}.`);
                                continue;
                            }
                            pendingPublish.push({
                                key: out.key,
                                content: fileContent,
                                absolutePath,
                                relativePath,
                                source: "stage-file",
                            });
                        }
                    }
                    if (contractErrors.length > 0) {
                        effectiveStatus = "failed";
                        effectiveError = contractErrors.join(" ");
                    }
                    else {
                        for (const { output } of resolvedOutputs) {
                            if (!pendingPublish.some((item) => item.key === output.key)) {
                                keysToClearOnPublish.push(output.key);
                            }
                        }
                        for (const item of pendingPublish) {
                            const writePath = item.draftAbsolutePath ?? item.absolutePath;
                            const writeRel = item.draftRelativePath ?? item.relativePath;
                            if (item.source === "stage-capture" && writePath && (stage.kind !== "parallel" || item.draftAbsolutePath)) {
                                await writeWorkspaceArtifact(writePath, sandboxCtx.workingDirectory, item.content);
                            }
                            producedArtifacts.push({
                                key: item.key,
                                path: writePath,
                                relativePath: writeRel,
                            });
                        }
                    }
                }
                else if (!missingInputs.length && !resolvedOutputs.length && (stage.kind === "agent" || stage.artifact_key)) {
                    const artifactKey = stage.artifact_key ?? stage.id;
                    let absPath;
                    let relPath;
                    if (effectiveStatus === "passed" && frameArtifactsDir && runtimeResponse.output.trim()) {
                        const resolved = await resolveWorkspaceArtifactPath(`{{artifacts_dir}}/${artifactKey}.md`, artifactPathCtx, `${stage.id}.artifact`);
                        claimOutput(resolved.absolutePath, stage.id, artifactKey);
                        await writeWorkspaceArtifact(resolved.absolutePath, sandboxCtx.workingDirectory, runtimeResponse.output);
                        absPath = resolved.absolutePath;
                        relPath = resolved.relativePath;
                    }
                    if (effectiveStatus === "passed" || (stage.kind === "agent" && !stage.before.length && !stage.after.length)) {
                        pendingPublish.push({
                            key: artifactKey,
                            content: runtimeResponse.output,
                            absolutePath: absPath,
                            relativePath: relPath,
                            source: "stage-capture",
                        });
                    }
                    if (absPath) {
                        producedArtifacts.push({ key: artifactKey, path: absPath, relativePath: relPath });
                    }
                }
                // Track omitted optional files separately so unchanged drafts stay unpublished.
                const omittedFiles = new Map();
                if (effectiveStatus === "passed" && (stage.after.length || stage.gate === "approval" || stage.on)) {
                    for (const { output, absolutePath } of resolvedOutputs) {
                        if (stage.kind !== "workflow" && output.mode === "file" && absolutePath && keysToClearOnPublish.includes(output.key)) {
                            omittedFiles.set(output.key, await fileVersion(absolutePath));
                        }
                    }
                }
                const verdictMarker = (text) => extractStageVerdict(text, stageVerdictField, stageVerdictKeys)?.raw.toLowerCase();
                const refreshCandidates = async (origin) => {
                    const errors = [];
                    let changed = false;
                    let editedToBlock = false;
                    for (const { output, absolutePath, relativePath } of resolvedOutputs) {
                        if (!absolutePath || !omittedFiles.has(output.key))
                            continue;
                        if (await fileVersion(absolutePath) === omittedFiles.get(output.key))
                            continue;
                        omittedFiles.delete(output.key);
                        pendingPublish.push({ key: output.key, absolutePath, relativePath, content: "", source: "stage-file" });
                        producedArtifacts.push({ key: output.key, path: absolutePath, relativePath });
                    }
                    for (const item of [...pendingPublish]) {
                        const inspectPath = item.draftAbsolutePath ?? item.absolutePath;
                        const inspectRel = item.draftRelativePath ?? item.relativePath;
                        if (!inspectPath)
                            continue;
                        const updated = await readArtifactFileIfExists(inspectPath, sandboxCtx.workingDirectory);
                        const output = stageOutputsToResolve.find(out => out.key === item.key);
                        const missing = findMissingRequiredSections(updated ?? "", output?.required_sections ?? []);
                        const canCarryVerdict = stage.kind === "workflow"
                            ? item.key === workflowVerdictKey
                            : item.source === "stage-capture" || (stage.kind === "agent" && producedArtifacts.length === 1);
                        const blockVerdictInEdit = origin === "aprovação" &&
                            Boolean(stage.on) &&
                            canCarryVerdict &&
                            Boolean(updated?.trim()) &&
                            (() => {
                                const extracted = extractStageVerdict(updated, stageVerdictField, stageVerdictKeys);
                                return Boolean(extracted?.matched && stage.on[extracted.matched].trim() === "block");
                            })();
                        if (blockVerdictInEdit) {
                            editedToBlock = true;
                        }
                        if (!updated?.trim() || (missing.length && !blockVerdictInEdit)) {
                            if (updated?.trim() || output?.required !== false || (stage.kind === "workflow" && stage.on && canCarryVerdict)) {
                                const reason = updated?.trim() ? `faltam as seções ${missing.join(", ")}` : "arquivo ausente ou vazio";
                                errors.push(`Artefato "${item.key}" após ${origin}: ${reason} (${inspectRel}).`);
                            }
                            else {
                                changed ||= !!item.content;
                                pendingPublish.splice(pendingPublish.indexOf(item), 1);
                                producedArtifacts.splice(producedArtifacts.findIndex(ref => ref.key === item.key), 1);
                                keysToClearOnPublish.push(item.key);
                                if (stage.kind !== "workflow" && output.mode === "file")
                                    omittedFiles.set(item.key, await fileVersion(inspectPath));
                            }
                            continue;
                        }
                        changed ||= item.content !== updated;
                        const marker = verdictMarker(updated);
                        const known = possibleVerdicts(item.content, stageVerdictField).add(verdictMarker(verdictText) ?? "");
                        // Um marcador novo em trecho ambíguo não é aceito, mas também não pode ser ignorado.
                        const markerEdited = marker !== undefined ? marker !== verdictMarker(item.content)
                            : [...possibleVerdicts(updated, stageVerdictField)].some(value => !known.has(value));
                        item.content = updated;
                        if (stage.kind === "workflow" ? item.key === workflowOutputKey : canCarryVerdict) {
                            runtimeResponse.output = updated;
                        }
                        if (canCarryVerdict && (item.source === "stage-capture" || markerEdited))
                            verdictText = updated;
                    }
                    if (stage.kind === "parallel") {
                        runtimeResponse.output = stage.branches.map(branch => {
                            const key = branch.outputs[0].key;
                            const value = pendingPublish.find(item => item.key === key)?.content ?? "";
                            return `## Branch ${branch.id} (${key})\n\n${value.trim()}`;
                        }).join("\n\n");
                    }
                    return { changed, error: editedToBlock ? "" : errors.join(" ") };
                };
                let resolvedVerdict;
                let resolvedVerdictTarget;
                const evaluateVerdict = (text) => {
                    if (!stage.on) {
                        resolvedVerdict = undefined;
                        resolvedVerdictTarget = undefined;
                        return { ok: true };
                    }
                    if (verdictTruncated) {
                        return {
                            ok: false,
                            error: `Stdout truncado na etapa "${stage.id}"; não é possível validar o veredito "${stageVerdictField}" com segurança.`,
                        };
                    }
                    const source = verdictSource ? ` (artefato "${verdictSource}" do sub-workflow "${stage.workflow}")`
                        : stage.kind === "workflow" ? ` (saída final do sub-workflow "${stage.workflow}")` : "";
                    const extracted = extractStageVerdict(text, stageVerdictField, stageVerdictKeys);
                    if (!extracted) {
                        return {
                            ok: false,
                            error: `Veredito ausente na etapa "${stage.id}"${source}. Inclua uma linha isolada "${stageVerdictField}: <valor>", depois de uma linha em branco, usando: ${stageVerdictKeys.join(", ")}.`,
                        };
                    }
                    if (!extracted.matched) {
                        return {
                            ok: false,
                            error: `Veredito inválido "${extracted.raw}" na etapa "${stage.id}"${source}. Valores permitidos para "${stageVerdictField}": ${stageVerdictKeys.join(", ")}.`,
                        };
                    }
                    resolvedVerdict = extracted.matched;
                    resolvedVerdictTarget = stage.on[extracted.matched].trim();
                    return { ok: true };
                };
                // Extrai e valida o veredito de domínio ANTES dos hooks `after` e do gate HITL.
                if (effectiveStatus === "passed" && stage.on) {
                    const verdictRes = evaluateVerdict(verdictText);
                    if (!verdictRes.ok) {
                        effectiveStatus = "failed";
                        effectiveError = verdictRes.error;
                    }
                }
                const buildAfterHookContext = () => {
                    const candidateArtifacts = {};
                    const candidateArtifactPaths = {};
                    for (const item of pendingPublish) {
                        candidateArtifacts[item.key] = item.content;
                        const p = item.draftRelativePath ?? item.relativePath ?? item.draftAbsolutePath ?? item.absolutePath;
                        if (p)
                            candidateArtifactPaths[item.key] = p;
                    }
                    return {
                        output: runtimeResponse.output,
                        artifacts: candidateArtifacts,
                        artifactPaths: candidateArtifactPaths,
                        producedArtifacts,
                        ...(resolvedVerdict ? { verdict: resolvedVerdict, verdictTarget: resolvedVerdictTarget } : {}),
                    };
                };
                // Run deterministic `after` hooks BEFORE the HITL approval gate
                let hookDenied = false;
                if (effectiveStatus === "passed" && stage.after.length > 0) {
                    const afterRes = await runHooks("after", stage.after, buildAfterHookContext);
                    if (!afterRes.ok) {
                        effectiveStatus = "failed";
                        effectiveError = afterRes.error;
                        hookDenied = Boolean(afterRes.denied);
                    }
                }
                // Contrato ou hook reprovou o resultado completo: os itens precisam rodar de novo com o parecer.
                const batchRejected = effectiveStatus === "failed" && childFrameResult?.status === "completed" && !hookDenied;
                if (batchRejected)
                    clearStageCheckpoints(stage.id);
                const durationMs = Date.now() - stageStartMs;
                const stageResult = {
                    stageId: stage.id,
                    stageKind: stage.kind,
                    agentId: stageAgentLabel,
                    ...(stage.kind === "workflow" ? { childWorkflowId: stage.workflow } : {}),
                    ...stageScope,
                    status: effectiveStatus,
                    output: runtimeResponse.output,
                    attempt,
                    loadedAgents: stageLoadedAgents,
                    loadedSkills: stageLoadedSkills,
                    invokedSkills: runtimeResponse.invokedSkills,
                    durationMs,
                    ...(resolvedVerdict ? { verdict: resolvedVerdict, verdictTarget: resolvedVerdictTarget } : {}),
                    ...(stageUserInputs.length > 0 ? { userInputs: [...stageUserInputs] } : {}),
                    ...(stageDeliveredInputs ? { deliveredInputs: stageDeliveredInputs } : {}),
                    ...(runtimeResponse.sessionMode ? { sessionMode: runtimeResponse.sessionMode } : {}),
                    ...(runtimeResponse.sessionFallbackReason ? { sessionFallbackReason: runtimeResponse.sessionFallbackReason } : {}),
                    ...(runtimeResponse.sdkSessionId ? { sdkSessionId: runtimeResponse.sdkSessionId } : {}),
                    ...(stageForEachProgress ? { forEachProgress: stageForEachProgress } : {}),
                    ...(stageParallelBranches ? { parallelBranches: stageParallelBranches } : {}),
                    ...(runtimeResponse.changePreview ? { changePreview: runtimeResponse.changePreview } : {}),
                    error: effectiveError,
                };
                // Todo avanço para outra etapa passa por aqui: uma reversão posterior só pode descartar a etapa seguinte.
                const commitStageCheckpoint = async () => {
                    if (!checkpointSandbox || !stageBeforeCommit)
                        return;
                    const cp = await checkpointSandbox.createCheckpoint(sandboxCtx, {
                        stageId: stage.id,
                        stageName: displayTitle,
                        callPath: stageCallPath,
                        attempt,
                        beforeCommit: stageBeforeCommit,
                    });
                    if (cp) {
                        stageResult.worktreeCheckpoint = cp;
                        if (sandboxCtx.worktree) {
                            rootState.worktree = structuredClone(sandboxCtx.worktree);
                        }
                        this.emit({
                            type: "worktree.checkpoint",
                            timestamp: cp.createdAt,
                            ...stageScope,
                            checkpoint: cp,
                            headCommit: cp.afterCommit,
                        });
                    }
                };
                const saveCleanSession = () => {
                    // Salva handle de sessão reutilizável SOMENTE após êxito limpo e detach confirmado.
                    if ((stage.reuse_session || stage.session_group) &&
                        reusableSessionKey &&
                        reusableSessionFingerprint &&
                        isUsableSessionId(runtimeResponse.sdkSessionId) &&
                        runtimeResponse.status === "passed" &&
                        runtimeResponse.sessionDetached === true &&
                        effectiveStatus === "passed" &&
                        !effectiveError &&
                        resolvedVerdictTarget !== "fail" &&
                        !childAborted &&
                        !runtimeResponse.userInputFailure &&
                        !options.signal?.aborted) {
                        const entry = {
                            stageKey: reusableSessionKey,
                            sessionId: runtimeResponse.sdkSessionId,
                            fingerprint: reusableSessionFingerprint,
                            updatedAt: new Date().toISOString(),
                        };
                        shared.reusableSessions.set(reusableSessionKey, entry);
                        rootState.reusableSessions ??= {};
                        rootState.reusableSessions[reusableSessionKey] = structuredClone(entry);
                        this.emit({
                            type: "session.reusable_updated",
                            timestamp: entry.updatedAt,
                            ...stageScope,
                            stageKey: reusableSessionKey,
                            entry: structuredClone(entry),
                        });
                    }
                };
                if (!formatError)
                    correctingFormat.delete(stage.id);
                // Handle Human-in-the-loop (HITL) approval gate BEFORE publishing artifacts into shared state
                let blockedAfterGateEdit = false;
                let gateAutoApproved = false;
                const shouldOpenGate = effectiveStatus === "passed" && (stage.gate === "approval" || resolvedVerdictTarget === "gate");
                if (shouldOpenGate) {
                    if (!stage.gate_allow_skip && (options.autoApprove || !options.approvalHandler)) {
                        terminalFailure = true;
                        effectiveStatus = stageResult.status = "failed";
                        effectiveError = stageResult.error = 'Aprovação humana obrigatória (gate_allow_skip = false). Execute sem -y e com entrada interativa.';
                    }
                    else if (!isRoot && skipInternalGates && stage.gate_allow_skip) {
                        stageResult.gateAction = "approve";
                        gateAutoApproved = true;
                    }
                    else {
                        stageStatuses[stage.id] = "awaiting_approval";
                        rootState.status = "awaiting_approval";
                        let stageDiffSummary = undefined;
                        let cumulativeDiffSummary = undefined;
                        if (checkpointSandbox && stageBeforeCommit) {
                            try {
                                [stageDiffSummary, cumulativeDiffSummary] = await Promise.all([
                                    checkpointSandbox.getStageDiff(sandboxCtx, stageBeforeCommit),
                                    checkpointSandbox.getCumulativeDiff(sandboxCtx),
                                ]);
                            }
                            catch {
                                throw new Error("Não foi possível verificar o diff da etapa. A worktree foi preservada.");
                            }
                        }
                        const approvalRequest = {
                            workflowId: workflow.id,
                            stageId: stage.id,
                            stageTitle: displayTitle,
                            agentId: stageAgentLabel,
                            attempt,
                            allowSkip: stage.gate_allow_skip,
                            ...(resolvedVerdict && resolvedVerdictTarget
                                ? {
                                    verdict: {
                                        field: stageVerdictField,
                                        value: resolvedVerdict,
                                        target: resolvedVerdictTarget,
                                    },
                                }
                                : {}),
                            ...stageScope,
                            summary: stage.gate_message ??
                                `Revise a saída da etapa "${displayTitle}" antes de continuar.`,
                            output: stage.kind === "workflow" && stage.on
                                ? verdictText
                                : producedArtifacts.length === 1 && pendingPublish[0]
                                    ? pendingPublish[0].content
                                    : runtimeResponse.output,
                            loadedSkills: stageLoadedSkills,
                            ...(producedArtifacts.length > 0 ? { producedArtifacts: [...producedArtifacts] } : {}),
                            ...(stageDiffSummary ? { diffSummary: stageDiffSummary } : {}),
                            ...(cumulativeDiffSummary ? { cumulativeDiffSummary } : {}),
                            ...(runtimeResponse.changePreview ? { changePreview: runtimeResponse.changePreview } : {}),
                            ...(checkpointSandbox && sandboxCtx.worktree
                                ? { worktreeBranch: sandboxCtx.worktree.branch, canRevertStage: true }
                                : {}),
                        };
                        // O rascunho em .calls também altera a árvore Git. Registre o estado exato
                        // exibido no gate para que uma queda permita retomar sem aceitar mudanças externas.
                        const record = this.activeRecorder?.currentRecord;
                        if (stage.kind === "workflow" && record && sandboxCtx.worktree &&
                            isCheckpointableSandbox(sandbox) && sandbox.recordPendingChanges) {
                            const worktree = structuredClone(sandboxCtx.worktree);
                            await sandbox.recordPendingChanges({ ...sandboxCtx, worktree });
                            record.worktree = worktree;
                        }
                        this.emit({
                            type: "gate.requested",
                            timestamp: new Date().toISOString(),
                            ...stageScope,
                            request: approvalRequest,
                        });
                        if (stage.kind === "workflow")
                            await this.activeRecorder?.flush();
                        const decision = await waitForApproval(approvalHandler, approvalRequest, options.signal);
                        this.emit({
                            type: "gate.resolved",
                            timestamp: new Date().toISOString(),
                            ...stageScope,
                            stageId: stage.id,
                            decision,
                        });
                        rootState.status = "running";
                        stageResult.gateAction = decision.action;
                        gateAutoApproved = Boolean(options.autoApprove) || !options.approvalHandler;
                        if (decision.action === "approve" && (producedArtifacts.length || omittedFiles.size)) {
                            const refreshed = await refreshCandidates("aprovação");
                            if (refreshed.error) {
                                effectiveStatus = stageResult.status = "failed";
                                effectiveError = stageResult.error = refreshed.error;
                            }
                            else {
                                if (refreshed.changed && stage.on) {
                                    delete stageResult.verdict;
                                    delete stageResult.verdictTarget;
                                    const reVerdict = evaluateVerdict(verdictText);
                                    if (!reVerdict.ok) {
                                        effectiveStatus = stageResult.status = "failed";
                                        effectiveError = stageResult.error = reVerdict.error;
                                    }
                                    else {
                                        stageResult.verdict = resolvedVerdict;
                                        stageResult.verdictTarget = resolvedVerdictTarget;
                                        if (resolvedVerdictTarget === "block") {
                                            blockedAfterGateEdit = true;
                                        }
                                    }
                                }
                                if (!blockedAfterGateEdit && effectiveStatus === "passed" && refreshed.changed && stage.after.length > 0) {
                                    const recheck = await runHooks("after", stage.after, () => ({
                                        ...buildAfterHookContext(),
                                        suffix: "post-gate",
                                    }));
                                    if (!recheck.ok) {
                                        effectiveStatus = stageResult.status = "failed";
                                        effectiveError = stageResult.error = recheck.error;
                                    }
                                }
                            }
                            stageResult.output = runtimeResponse.output;
                        }
                        if (decision.action === "abort") {
                            stageStatuses[stage.id] = "failed";
                            const abortedResult = {
                                ...stageResult,
                                status: "aborted",
                                error: decision.feedback ?? "Execução abortada pelo desenvolvedor na aprovação",
                            };
                            stageResults.push(abortedResult);
                            this.emit({
                                type: "stage.completed",
                                timestamp: new Date().toISOString(),
                                ...stageScope,
                                result: abortedResult,
                            });
                            frameStatus = "aborted";
                            lastStageOutput = abortedResult.output;
                            lastStageError = abortedResult.error;
                            break;
                        }
                        if (decision.action === "skip") {
                            if (!stage.gate_allow_skip) {
                                terminalFailure = true;
                                effectiveStatus = stageResult.status = "failed";
                                effectiveError = stageResult.error =
                                    `A etapa "${stage.id}" possui aprovação obrigatória (gate_allow_skip = false) e não pode ser pulada.`;
                            }
                            else {
                                if (stage.kind === "workflow")
                                    clearStageCheckpoints(stage.id);
                                await discardDrafts();
                                await commitStageCheckpoint();
                                settleReview(stage.id);
                                stageStatuses[stage.id] = "skipped";
                                stageDecisions[stage.id] = {
                                    status: "skipped",
                                    attempt,
                                    gateAction: "skip",
                                    autoApproved: gateAutoApproved,
                                };
                                const skippedResult = {
                                    ...stageResult,
                                    status: "skipped",
                                };
                                stageResults.push(skippedResult);
                                this.emit({
                                    type: "stage.completed",
                                    timestamp: new Date().toISOString(),
                                    ...stageScope,
                                    result: skippedResult,
                                });
                                cursor += 1;
                                continue;
                            }
                        }
                        if (decision.action === "revise") {
                            if (decision.revertChanges && checkpointSandbox && stageBeforeCommit) {
                                await checkpointSandbox.restoreCheckpoint(sandboxCtx, stageBeforeCommit);
                                delete stageResult.producedArtifacts;
                                delete stageResult.artifactContents;
                                // O Git não restaura arquivos ignorados: o conteúdo aprovado deles volta aqui, sem guardar cópia do rejeitado.
                                await publishedFiles.discard(() => undefined);
                                // A versão rejeitada não chegou aos registros. Os que existem são de versões já aprovadas,
                                // exceto a resposta de uma tentativa que falhou.
                                for (const [key, record] of Object.entries(artifactRecords)) {
                                    if (record.stageId !== stage.id || !failureOutputs.has(record))
                                        continue;
                                    const approved = failureOutputs.get(record);
                                    if (approved) {
                                        artifacts[key] = approved.content;
                                        artifactRecords[key] = approved;
                                    }
                                    else {
                                        delete artifacts[key];
                                        delete artifactRecords[key];
                                        producedKeys.delete(key);
                                    }
                                }
                                if (sandboxCtx.worktree) {
                                    rootState.worktree = structuredClone(sandboxCtx.worktree);
                                }
                                this.emit({
                                    type: "worktree.reverted",
                                    timestamp: new Date().toISOString(),
                                    ...stageScope,
                                    stageId: stage.id,
                                    targetCommit: stageBeforeCommit,
                                    reason: decision.feedback?.trim() || "Rejeitado com reversão da etapa",
                                });
                            }
                            const targetId = stage.on_reject ?? stage.id;
                            const targetIdx = stageIndexById.get(targetId) ?? cursor;
                            const gateFeedback = decision.feedback?.trim() || "O desenvolvedor solicitou ajustes.";
                            if (targetIdx !== cursor) {
                                await discardDrafts();
                                if (!decision.revertChanges)
                                    await commitStageCheckpoint();
                            }
                            const budgetLimit = checkBudgetExceeded(shared);
                            const limit = budgetLimit ?? jumpLimit(targetIdx);
                            if (limit) {
                                terminalFailure ||= Boolean(budgetLimit);
                                frameStatus = "failed";
                                stageStatuses[stage.id] = "failed";
                                stageResult.status = "failed";
                                lastStageError = stageResult.error = limit;
                            }
                            stageResults.push(stageResult);
                            dropOwnReview(stage.id);
                            this.emit({
                                type: "stage.completed",
                                timestamp: new Date().toISOString(),
                                ...stageScope,
                                result: stageResult,
                                ...returnTo(targetIdx, gateFeedback, Boolean(limit)),
                            });
                            // Mesmo sem nova tentativa: a retomada refaz os itens de um lote rejeitado em vez de reaproveitá-los.
                            if (targetIdx <= cursor)
                                invalidateFrom(targetIdx);
                            if (budgetLimit)
                                break;
                            // A revisão humana mantém a conversa limpa para receber o feedback.
                            if (!decision.revertChanges)
                                saveCleanSession();
                            else {
                                for (const candidate of workflow.stages) {
                                    if (!candidate.session_group)
                                        continue;
                                    const key = groupSessionKey(candidate.session_group);
                                    shared.reusableSessions.delete(key);
                                    if (rootState.reusableSessions)
                                        delete rootState.reusableSessions[key];
                                    this.emit({ type: "session.reusable_updated", timestamp: new Date().toISOString(), ...stageScope, stageKey: key, entry: undefined });
                                }
                            }
                            if (limit)
                                break;
                            setReviewFeedback(targetId, gateFeedback);
                            cursor = targetIdx;
                            continue;
                        }
                    }
                }
                if (blockedAfterGateEdit && resolvedVerdict) {
                    const defaultReason = `A etapa "${stage.id}" bloqueou com veredito "${resolvedVerdict}" (${stageVerdictField}: ${resolvedVerdict} -> block).`;
                    const details = extractBlockerDetails(verdictText, defaultReason, stageVerdictField, (text) => redactSecrets(shared.secrets.redact(text)));
                    const gateDiagnostics = producedArtifacts
                        .filter((ref) => ref.path && !publishedFiles.isPublished(ref.path))
                        .map((ref) => ref.relativePath ?? formatRelativeArtifactPath(ref.path, sandboxCtx.workingDirectory));
                    await finishBlocked({
                        stageId: stage.id,
                        callPath: stageScope.callPath ?? stage.id,
                        ...(frame.itemId ? { itemId: frame.itemId } : {}),
                        source: "verdict",
                        verdict: resolvedVerdict,
                        reason: details.reason,
                        ...(details.actionRequired ? { actionRequired: details.actionRequired } : {}),
                        ...(gateDiagnostics.length > 0 ? { diagnosticPaths: gateDiagnostics } : {}),
                    }, { verdict: resolvedVerdict, target: "block" });
                    break;
                }
                if (stage.kind === "parallel" && effectiveStatus === "passed") {
                    try {
                        await publishParallelArtifacts(pendingPublish, sandboxCtx.workingDirectory, options.signal);
                    }
                    catch (error) {
                        options.signal?.throwIfAborted();
                        effectiveStatus = stageResult.status = "failed";
                        effectiveError = stageResult.error = error instanceof Error ? error.message : String(error);
                        delete stageResult.producedArtifacts;
                    }
                }
                if (permissionAborted) {
                    terminalFailure = true;
                    frameStatus = "aborted";
                    stageStatuses[stage.id] = "failed";
                    stageResult.status = "aborted";
                    stageResults.push(stageResult);
                    this.emit({ type: "stage.completed", timestamp: new Date().toISOString(), ...stageScope, result: stageResult });
                    break;
                }
                // Handle failure transitions (on_fail jump or retry)
                if (effectiveStatus === "failed") {
                    // Bloco parallel é unidade única de reversão: após Promise.allSettled encerrar todos os ramos, restaura o checkpoint anterior.
                    if (stage.kind === "parallel" && checkpointSandbox && stageBeforeCommit) {
                        await checkpointSandbox.restoreCheckpoint(sandboxCtx, stageBeforeCommit);
                        if (sandboxCtx.worktree) {
                            rootState.worktree = structuredClone(sandboxCtx.worktree);
                        }
                        this.emit({
                            type: "worktree.reverted",
                            timestamp: new Date().toISOString(),
                            ...stageScope,
                            stageId: stage.id,
                            targetCommit: stageBeforeCommit,
                            reason: "Falha no bloco paralelo — revertido ao checkpoint anterior",
                        });
                    }
                    const limit = checkBudgetExceeded(shared);
                    if (limit && !terminalFailure) {
                        terminalFailure = true;
                        effectiveError = stageResult.error = [effectiveError, limit].filter(Boolean).join(" · ");
                    }
                    // Legacy agent stages without declarative outputs still expose their output on failure
                    if (!terminalFailure && !stage.on && !resolvedOutputs.length && stage.kind === "agent" && runtimeResponse.status === "failed" && pendingPublish.length === 1) {
                        const legacy = pendingPublish[0];
                        const replaced = artifactRecords[legacy.key];
                        const record = {
                            key: legacy.key,
                            content: legacy.content,
                            stageId: stage.id,
                            source: "stage-capture",
                        };
                        artifacts[legacy.key] = legacy.content;
                        artifactRecords[legacy.key] = record;
                        failureOutputs.set(record, replaced && failureOutputs.has(replaced) ? failureOutputs.get(replaced) : replaced);
                        producedKeys.add(legacy.key);
                    }
                    const budgetExhausted = shared.totalStepsExecuted >= shared.maxTotalSteps;
                    const failTargetIdx = !terminalFailure && !formatError && !budgetExhausted && stage.on_fail && attempt < stage.max_attempts
                        ? stageIndexById.get(stage.on_fail) : undefined;
                    // O SDK pode resumir a falha em uma mensagem genérica. Preserve o diagnóstico do agente.
                    const diagnostico = runtimeResponse.output.trim();
                    const feedbackDeFalha = `A etapa "${stage.id}" falhou na tentativa ${attempt}:\n${effectiveError && extractLegacyStatus(diagnostico) === "FAIL" && !effectiveError.includes(diagnostico)
                        ? `${effectiveError}\n${diagnostico}`
                        : effectiveError ?? runtimeResponse.output}${childReview && failTargetIdx !== cursor ? `\n\n${childReview}` : ""}`;
                    const failJumpLimit = failTargetIdx === undefined ? undefined : jumpLimit(failTargetIdx, cursor);
                    if (failJumpLimit)
                        effectiveError = stageResult.error = [effectiveError, failJumpLimit].filter(Boolean).join(" · ");
                    // O bloco paralelo já foi restaurado acima.
                    if (failTargetIdx !== undefined && failTargetIdx !== cursor && stage.kind !== "parallel") {
                        await discardDrafts();
                        await commitStageCheckpoint();
                    }
                    const retryFeedback = [reviewFeedback.get(stage.id),
                        `A tentativa anterior (${attempt}) falhou:\n${effectiveError ?? runtimeResponse.output}`,
                    ].filter(Boolean).join("\n\n");
                    stageStatuses[stage.id] = "failed";
                    stageResults.push(stageResult);
                    this.emit({
                        type: "stage.completed",
                        timestamp: new Date().toISOString(),
                        ...stageScope,
                        result: stageResult,
                        // Repetir a própria etapa não substitui o parecer que ela já deve atender.
                        ...(failTargetIdx !== undefined && (failJumpLimit || failTargetIdx !== cursor)
                            ? returnTo(failTargetIdx, feedbackDeFalha, Boolean(failJumpLimit)) : keepBatchFeedback()),
                    });
                    lastStageOutput = runtimeResponse.output;
                    lastStageError = effectiveError ?? runtimeResponse.output;
                    if (terminalFailure || failJumpLimit) {
                        frameStatus = "failed";
                        break;
                    }
                    if (formatError) {
                        if (budgetExhausted || attempt >= stage.max_attempts || correctingFormat.has(stage.id)) {
                            terminalFailure = true;
                            frameStatus = "failed";
                            break;
                        }
                        correctingFormat.add(stage.id);
                        feedbackByStage.set(stage.id, [
                            `Corrija somente o formato da resposta anterior. ${effectiveError}`,
                            "Preserve resultados, evidências e confirmações já registradas. Não repita ações ou perguntas. Não presuma aprovação.",
                            stage.kind === "workflow" && !stage.on ? "Termine com STATUS: PASS ou STATUS: FAIL em linha isolada. Na dúvida, use STATUS: FAIL." : "",
                            "Resposta anterior:", runtimeResponse.output,
                        ].join("\n"));
                        continue;
                    }
                    if (failTargetIdx !== undefined) {
                        const pending = reviewFeedback.get(stage.id);
                        if (failTargetIdx <= cursor)
                            invalidateFrom(failTargetIdx);
                        setReviewFeedback(stage.on_fail, failTargetIdx === cursor && pending ? `${pending}\n\n${feedbackDeFalha}` : feedbackDeFalha);
                        // Uma falha não atende o parecer desta etapa: ela o recebe de novo ao voltar a rodar.
                        if (failTargetIdx < cursor && pending)
                            setReviewFeedback(stage.id, pending);
                        cursor = failTargetIdx;
                        continue;
                    }
                    else if (!budgetExhausted && !missingInputs.length && attempt < stage.max_attempts) {
                        if (batchRejected)
                            setReviewFeedback(stage.id, retryFeedback);
                        else
                            feedbackByStage.set(stage.id, retryFeedback);
                        continue;
                    }
                    if (budgetExhausted || attempt >= stage.max_attempts) {
                        const reason = budgetExhausted
                            ? `Limite global de etapas (${shared.totalStepsExecuted}/${shared.maxTotalSteps}).`
                            : `Limite de tentativas de "${stage.id}" (${attempt}/${stage.max_attempts}).`;
                        lastStageError = [lastStageError, reason].filter(Boolean).join(" · ");
                    }
                    frameStatus = "failed";
                    break;
                }
                // Publish approved/completed artifacts into frame state (promoting staged workflow exports on approval)
                await publishedFiles.approve();
                for (const key of keysToClearOnPublish) {
                    delete artifacts[key];
                    delete artifactRecords[key];
                    producedKeys.delete(key);
                }
                const finalProducedRefs = [];
                for (const item of pendingPublish) {
                    if (stage.kind !== "parallel" && item.draftAbsolutePath && item.absolutePath) {
                        await writeWorkspaceArtifact(item.absolutePath, sandboxCtx.workingDirectory, item.content);
                    }
                    artifacts[item.key] = item.content;
                    artifactRecords[item.key] = {
                        key: item.key,
                        content: item.content,
                        path: item.absolutePath,
                        relativePath: item.relativePath,
                        stageId: stage.id,
                        source: item.source,
                    };
                    producedKeys.add(item.key);
                    const truncated = stage.kind === "workflow"
                        ? childFrameResult?.truncatedKeys?.has(childKey(item.key))
                        : scriptTruncated && item.source === "stage-capture";
                    if (truncated)
                        truncatedKeys.add(item.key);
                    else
                        truncatedKeys.delete(item.key);
                    if (item.absolutePath)
                        publishedFiles.publish(item.absolutePath, item.content);
                    if (item.absolutePath || item.relativePath || resolvedOutputs.length > 0) {
                        finalProducedRefs.push({
                            key: item.key,
                            path: item.absolutePath,
                            relativePath: item.relativePath,
                        });
                    }
                    if (isRoot && (resolvedOutputs.length > 0 || item.absolutePath)) {
                        this.emit({
                            type: "artifact.saved",
                            timestamp: new Date().toISOString(),
                            stageId: stage.id,
                            key: item.key,
                            path: item.absolutePath,
                            relativePath: item.relativePath,
                            source: item.source,
                            content: item.content,
                        });
                    }
                }
                if (finalProducedRefs.length)
                    stageResult.producedArtifacts = finalProducedRefs;
                if (pendingPublish.length) {
                    stageResult.artifactContents = Object.fromEntries(pendingPublish.map(({ key, content }) => [key, content]));
                }
                if (stage.kind === "workflow")
                    clearStageCheckpoints(stage.id);
                lastStageOutput = runtimeResponse.output;
                lastOutputTruncated = outputTruncated;
                lastOutputKey = stage.kind === "workflow" ? workflowOutputKey
                    : pendingPublish.find(item => item.key === captureKey && item.source === "stage-capture")?.key;
                // Roteamento condicional por veredito ([stages.on]) — achados já foram publicados acima.
                if (resolvedVerdict && resolvedVerdictTarget) {
                    if (resolvedVerdictTarget === "fail") {
                        const failMsg = `A etapa "${stage.id}" encerrou com veredito "${resolvedVerdict}" (${stageVerdictField}: ${resolvedVerdict} -> fail).`;
                        settleReview(stage.id);
                        stageStatuses[stage.id] = "failed";
                        stageResult.status = "failed";
                        stageResult.error = failMsg;
                        stageResults.push(stageResult);
                        this.emit({
                            type: "stage.completed",
                            timestamp: new Date().toISOString(),
                            ...stageScope,
                            result: stageResult,
                        });
                        lastStageError = failMsg;
                        frameStatus = "failed";
                        break;
                    }
                    if (resolvedVerdictTarget === "complete") {
                        await commitStageCheckpoint();
                        saveCleanSession();
                        settleReview(stage.id);
                        stageStatuses[stage.id] = "completed";
                        stageDecisions[stage.id] = {
                            status: "passed",
                            attempt,
                            ...(stageResult.gateAction ? { gateAction: stageResult.gateAction } : {}),
                            autoApproved: gateAutoApproved,
                        };
                        stageResults.push(stageResult);
                        this.emit({
                            type: "stage.completed",
                            timestamp: new Date().toISOString(),
                            ...stageScope,
                            result: stageResult,
                        });
                        frameStatus = "completed";
                        break;
                    }
                    if (!RESERVED_TRANSITION_TARGETS.has(resolvedVerdictTarget)) {
                        const targetIdx = stageIndexById.get(resolvedVerdictTarget);
                        const budgetExhausted = shared.totalStepsExecuted >= shared.maxTotalSteps;
                        const target = targetIdx === undefined ? undefined : workflow.stages[targetIdx];
                        const feedback = `A etapa "${stage.id}" retornou o veredito "${resolvedVerdict}" (${stageVerdictField}: ${resolvedVerdict}) na tentativa ${attempt}:\n${verdictText || runtimeResponse.output}`;
                        const limit = checkBudgetExceeded(shared);
                        if (limit)
                            terminalFailure = true;
                        const attempts = stageAttempts.get(resolvedVerdictTarget) ?? 0;
                        let reason = limit ?? (targetIdx === undefined ? undefined : skippedApproval(cursor + 1, targetIdx));
                        if (!reason && budgetExhausted) {
                            reason = `Limite global de etapas (${shared.totalStepsExecuted}/${shared.maxTotalSteps}).`;
                        }
                        else if (!reason && target && attempts >= target.max_attempts) {
                            reason = `Limite de tentativas de "${target.id}" (${attempts}/${target.max_attempts}).`;
                        }
                        else if (!reason && targetIdx !== undefined && targetIdx <= cursor && attempt >= stage.max_attempts) {
                            reason = `Limite de tentativas de "${stage.id}" (${attempt}/${stage.max_attempts}).`;
                        }
                        if (reason || targetIdx === undefined) {
                            reason ??= `Destino de veredito desconhecido "${resolvedVerdictTarget}".`;
                            if (targetIdx !== undefined && targetIdx !== cursor)
                                await commitStageCheckpoint();
                            settleReview(stage.id);
                            if (targetIdx !== undefined && targetIdx <= cursor)
                                requireReview(resolvedVerdictTarget, feedback);
                            const limitMsg = `${reason} Veredito "${resolvedVerdict}" de "${stage.id}" para "${resolvedVerdictTarget}".`;
                            stageStatuses[stage.id] = "failed";
                            stageResult.status = "failed";
                            stageResult.error = limitMsg;
                            stageResults.push(stageResult);
                            this.emit({
                                type: "stage.completed",
                                timestamp: new Date().toISOString(),
                                ...stageScope,
                                result: stageResult,
                                ...(targetIdx !== undefined && targetIdx <= cursor ? {
                                    transition: { statuses: { ...stageStatuses }, invalidated: [], feedback, target: resolvedVerdictTarget },
                                } : {}),
                            });
                            lastStageError = limitMsg;
                            frameStatus = "failed";
                            break;
                        }
                        await commitStageCheckpoint();
                        saveCleanSession();
                        settleReview(stage.id);
                        stageStatuses[stage.id] = "completed";
                        stageDecisions[stage.id] = {
                            status: "passed",
                            attempt,
                            ...(stageResult.gateAction ? { gateAction: stageResult.gateAction } : {}),
                            autoApproved: gateAutoApproved,
                        };
                        const invalidated = [];
                        if (targetIdx <= cursor) {
                            requireReview(resolvedVerdictTarget, feedback);
                            invalidateFrom(targetIdx);
                            for (const candidate of workflow.stages.slice(targetIdx)) {
                                stageStatuses[candidate.id] = "pending";
                                if (candidate.id !== stage.id)
                                    delete stageDecisions[candidate.id];
                            }
                            // Keep the findings that triggered the jump, discard superseded products.
                            for (const [key, record] of Object.entries(artifactRecords)) {
                                if (!record.stageId || record.stageId === stage.id || record.source === "preloaded" ||
                                    (stageIndexById.get(record.stageId) ?? -1) < targetIdx)
                                    continue;
                                invalidated.push(key);
                                delete artifacts[key];
                                delete artifactRecords[key];
                                producedKeys.delete(key);
                            }
                        }
                        else {
                            for (const candidate of workflow.stages.slice(cursor + 1, targetIdx))
                                stageStatuses[candidate.id] = "skipped";
                        }
                        setReviewFeedback(resolvedVerdictTarget, feedback);
                        stageResults.push(stageResult);
                        this.emit({
                            type: "stage.completed",
                            timestamp: new Date().toISOString(),
                            ...stageScope,
                            result: stageResult,
                            transition: { statuses: { ...stageStatuses }, invalidated, feedback, target: resolvedVerdictTarget },
                        });
                        cursor = targetIdx;
                        continue;
                    }
                }
                // Stage passed & approved (or no gate / verdict "next" or "gate")
                await commitStageCheckpoint();
                saveCleanSession();
                settleReview(stage.id);
                stageStatuses[stage.id] = "completed";
                stageDecisions[stage.id] = {
                    status: "passed",
                    attempt,
                    ...(stageResult.gateAction ? { gateAction: stageResult.gateAction } : {}),
                    autoApproved: gateAutoApproved,
                };
                stageResults.push(stageResult);
                this.emit({
                    type: "stage.completed",
                    timestamp: new Date().toISOString(),
                    ...stageScope,
                    result: stageResult,
                });
                cursor += 1;
            }
            finally {
                if (isRoot) {
                    shared.rootState.stageDecisions = { ...stageDecisions };
                    this.activeRecorder?.setStageDecisions(stageDecisions);
                }
                this.activeStageId = previousActiveStageId;
            }
        }
        if (frameStatus === "running") {
            frameStatus = "completed";
        }
        if (frameStatus === "completed" && reviews.length)
            setReviews([]);
        return {
            status: frameStatus,
            terminalFailure,
            output: lastStageOutput,
            outputKey: lastOutputKey,
            outputTruncated: lastOutputTruncated,
            truncatedKeys,
            error: lastStageError,
            ...(frameBlocker ? { blocker: frameBlocker } : {}),
            producedKeys,
            artifacts,
            artifactRecords,
        };
    }
}
function checkBudgetExceeded(shared) {
    const budget = shared.budget;
    if (!budget || !shared.rootState.usage)
        return undefined;
    const usage = budgetUsage(shared.rootState.usage, budget);
    // Evita liberar outra chamada quando a soma decimal fica um ulp abaixo do teto.
    if (budget.maxAiCredits !== undefined &&
        budget.maxAiCredits - usage.aiCredits <= Number.EPSILON * budget.maxAiCredits) {
        return `Orçamento excedido: ${formatPtBrNumber(usage.aiCredits, 3)} AI credits gastos >= limite de ${formatPtBrNumber(budget.maxAiCredits, 3)} AI credits.`;
    }
    if (budget.maxCalls !== undefined && usage.calls >= budget.maxCalls) {
        return `Orçamento excedido: ${usage.calls} ${usage.calls === 1 ? "chamada realizada" : "chamadas realizadas"} >= limite de ${budget.maxCalls} ${budget.maxCalls === 1 ? "chamada" : "chamadas"}.`;
    }
    return undefined;
}
/**
 * Identifica o que é aprovado: o lugar na árvore e, em sub-workflows, o trabalho que a etapa define.
 * Títulos, modelos e limites ficam de fora, para que ajustá-los não peça a aprovação outra vez.
 */
function approvalIdentity({ callPath, workflowId, stage }) {
    const { kind, agent, workflow, for_each, prompt_template, inputs, outputs, artifact_key, gate, gate_message, on, verdict_field, verdict_from } = stage;
    const run = ({ command, script, args }) => ({ command, script, args });
    return sha256Hex(JSON.stringify([callPath, kind, workflowId || kind === "workflow" ? redactSecretsInPayload({
            ...run(stage), agent, workflow, for_each, prompt_template, inputs, outputs, artifact_key, gate, gate_message, on, verdict_field, verdict_from,
            before: stage.before.map(run), after: stage.after.map(run),
            branches: stage.branches.map(item => [item.id, item.agent, item.prompt_template, item.inputs, item.outputs]),
        }) : null]));
}
async function waitForApproval(handler, request, signal) {
    if (!signal)
        return handler(request);
    if (signal.aborted)
        return { action: "abort" };
    let abort;
    const cancelled = new Promise((resolve) => {
        abort = () => resolve({ action: "abort" });
    });
    signal.addEventListener("abort", abort, { once: true });
    try {
        return await Promise.race([cancelled, handler(request, signal)]);
    }
    finally {
        signal.removeEventListener("abort", abort);
    }
}
/** O aborto não espera o runtime iniciar; quem encerra a inicialização pendente é stop(). */
async function startRuntime(runtime, signal) {
    if (!runtime.start)
        return;
    signal?.throwIfAborted();
    let abort;
    const cancelled = new Promise((_, reject) => { abort = () => reject(signal.reason); });
    signal?.addEventListener("abort", abort, { once: true });
    try {
        await Promise.race([runtime.start(), cancelled]);
    }
    finally {
        signal?.removeEventListener("abort", abort);
    }
}
function describeError(error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!(error instanceof AggregateError))
        return message;
    const causes = [...new Set(error.errors.map(describeError))].join("; ");
    return causes ? `${message} ${causes}` : message;
}
function buildRunSummary(state) {
    const lines = [
        `Workflow: ${state.workflowName} (${state.workflowId})`,
        `Complexidade: ${complexityLabels[state.complexity]}`,
        `Situação: ${statusLabels[state.status]}`,
        `Etapas executadas: ${state.stageResults.length}`,
    ];
    if (state.blocker) {
        lines.push(`Bloqueio: ${state.blocker.reason}`);
    }
    return lines.join("\n");
}
//# sourceMappingURL=workflow-engine.js.map