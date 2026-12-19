import { lstat, mkdir } from "node:fs/promises";
import path from "node:path";
import { statusLabels, complexityLabels } from "./labels.js";
import { accumulateUsage, createEmptyUsageMetrics } from "./usage.js";
import { findMissingRequiredSections, formatRelativeArtifactPath, readArtifactFileIfExists, resolveWorkspaceArtifactPath, slugifyTask, writeWorkspaceArtifact, } from "./artifacts.js";
import { randomUUID } from "node:crypto";
import { ArtifactKeySchema } from "./schemas.js";
import { MAX_WORKFLOW_DEPTH } from "./workflow-registry.js";
import { BlockedScriptExecutor, LocalScriptExecutor, MockScriptExecutor } from "./script-executor.js";
import { LocalSandbox } from "../sandbox/local-sandbox.js";
import { loadDevxConfig } from "./config.js";
import { discoverProjectContext } from "./project-context.js";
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
export function renderPromptTemplate(template, context) {
    const fields = {
        task: context.task,
        workflow_name: context.workflowName,
        complexity: context.complexity,
        artifacts_dir: context.artifactsDir ?? "",
        feedback: context.feedback ?? "",
        interventions: context.interventions.join("\n- "),
    };
    let rendered = template.replace(/\{\{(task|workflow_name|complexity|artifacts_dir|feedback|interventions|artifacts\.([a-zA-Z0-9_-]+)|artifact_paths\.([a-zA-Z0-9_-]+))\}\}/g, (_, field, artifact, artifactPathKey) => {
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
                const missingFromPrompt = output.required_sections.filter((s) => !rendered.includes(s));
                if (missingFromPrompt.length > 0) {
                    outputHints.push(`- Inclua obrigatoriamente as seções na sua resposta (artefato \`${output.key}\`): ${missingFromPrompt.join(", ")}.`);
                }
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
    return rendered.trim();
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
    listeners = new Set();
    pendingInterventions = [];
    activeStageId;
    activeRecorder;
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
    }
    subscribe(listener) {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }
    /**
     * Allows a developer to inject mid-run guidance/feedback while a workflow executes.
     */
    intervene(message) {
        const trimmed = message.trim();
        if (!trimmed)
            return;
        this.pendingInterventions.push(trimmed);
        this.emit({
            type: "human.intervention",
            timestamp: new Date().toISOString(),
            stageId: this.activeStageId,
            message: trimmed,
        });
    }
    emit(event) {
        this.activeRecorder?.onEvent(event);
        for (const listener of this.listeners) {
            listener(event);
        }
    }
    running = false;
    async run(options) {
        if (this.running)
            throw new Error("Já existe uma execução em andamento.");
        this.running = true;
        const recorder = this.sessionStore && options.recordHistory !== false
            ? this.sessionStore.createRecorder({
                workingDirectory: options.workingDirectory,
                runtimeName: this.runtime.name,
                sandboxKind: this.sandbox.kind,
            })
            : undefined;
        this.activeRecorder = recorder;
        try {
            const state = await this.runWorkflow(options);
            return state;
        }
        catch (error) {
            await recorder?.finalizeOnError(error, options.signal?.aborted);
            throw error;
        }
        finally {
            this.activeRecorder = undefined;
            this.pendingInterventions.length = 0;
            this.running = false;
        }
    }
    async runWorkflow(options) {
        const runId = `run-${randomUUID().slice(0, 8)}`;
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
        const workflowEntry = selection.entry ?? this.workflowRegistry.getEntry(workflow.id);
        const release = await this.workflowRegistry.retainForRun(workflowEntry);
        try {
            return await this.executeSelection(options, selection, workflowEntry, enrichedTask, runId, startedAt);
        }
        finally {
            await release?.().catch(() => { }); // Cleanup must not mask execution errors.
        }
    }
    async executeSelection(options, selection, workflowEntry, enrichedTask, runId, startedAt) {
        const workflow = selection.workflow;
        // Validate references lazily (uses discovered IDs only, without reading full files).
        const refCheck = await this.workflowRegistry.validateReferences(workflow, this.agentRegistry, this.skillRegistry, this.toolRegistry, { mcpRegistry: this.mcpRegistry, entry: workflowEntry });
        if (!refCheck.valid) {
            throw new Error(`Workflow "${workflow.id}" com referências inválidas:\n  - ${refCheck.errors.join("\n  - ")}`);
        }
        const stageStatuses = {};
        for (const stage of workflow.stages) {
            stageStatuses[stage.id] = "pending";
        }
        const state = {
            runId,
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
        let startCursor = 0;
        if (options.fromStage !== undefined) {
            const targetIdx = stageIndexById.get(options.fromStage);
            if (targetIdx === undefined) {
                const available = workflow.stages.map((s) => s.id).join(", ");
                throw new Error(`Etapa inicial desconhecida "${options.fromStage}" no workflow "${workflow.id}". Etapas disponíveis: ${available}`);
            }
            startCursor = targetIdx;
        }
        const workflowTreeNeedsArtifactsDir = (entry, wf, visited = new Set()) => {
            const idKey = entry?.nodeKey ?? entry?.filePath ?? wf.id;
            if (visited.has(idKey))
                return false;
            visited.add(idKey);
            if (Boolean(wf.artifacts) ||
                wf.stages.some((s) => s.outputs.some((out) => Boolean(out.path) || out.mode === "file"))) {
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
                if (stage.kind === "agent")
                    return true;
                if (stage.kind === "workflow" && stage.workflow) {
                    const child = this.workflowRegistry.resolveChildWorkflowEntry(entry, stage.workflow);
                    if (child && workflowTreeHasAgents(child, child.workflow, visited))
                        return true;
                }
            }
            return false;
        };
        const sandboxCtx = await this.sandbox.prepare(options.workingDirectory);
        let preparing = true;
        const shared = {
            runId,
            runSlug: slugifyTask(options.task, runId),
            enrichedTask,
            complexity: selection.complexity,
            options,
            sandboxCtx,
            approvalHandler: options.approvalHandler ??
                (options.autoApprove
                    ? () => ({ action: "approve" })
                    : () => {
                        throw new Error("A etapa exige aprovação humana. Informe approvalHandler ou autoApprove: true.");
                    }),
            seenUsageIds: new Set(),
            rootState: state,
            runtimeStarted: false,
            maxTotalSteps: options.maxTotalSteps ?? 20,
            totalStepsExecuted: 0,
            activeStack: [workflowEntry?.nodeKey ?? workflowEntry?.filePath ?? workflow.id],
        };
        try {
            const preloadedEvents = [];
            if (options.initialArtifacts) {
                for (const [key, spec] of Object.entries(options.initialArtifacts)) {
                    ArtifactKeySchema.parse(key);
                    const normalized = typeof spec === "string" ? { path: spec } : spec;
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
                    state.artifacts[key] = content;
                    state.artifactRecords[key] = {
                        key,
                        content,
                        path: resolvedPath,
                        relativePath,
                        source: "preloaded",
                    };
                    preloadedEvents.push({ key, path: resolvedPath, relativePath });
                }
            }
            if (workflowTreeNeedsArtifactsDir(workflowEntry, workflow)) {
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
                state.artifactsDir = shared.artifactsDir;
            }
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
                ...(options.resumedFromRunId ? { resumedFromRunId: options.resumedFromRunId } : {}),
                workingDirectory: sandboxCtx.workingDirectory,
                runtimeName: this.runtime.name,
                sandboxKind: this.sandbox.kind,
                workflowId: workflow.id,
                workflowName: workflow.name,
                complexity: selection.complexity,
                task: enrichedTask,
                ...(state.projectContextSources ? { projectContextSources: state.projectContextSources } : {}),
                stages: workflow.stages.map((s) => ({
                    id: s.id,
                    title: s.title,
                    agent: s.kind === "script" ? "script" : s.kind === "workflow" ? (s.workflow ?? "workflow") : (s.agent ?? "agent"),
                    gate: s.gate,
                    kind: s.kind,
                    ...(s.optional ? { optional: true, optionalDefault: s.optional_default ?? "skip" } : {}),
                })),
            });
            for (const item of preloadedEvents) {
                this.emit({
                    type: "artifact.saved",
                    timestamp: new Date().toISOString(),
                    key: item.key,
                    path: item.path,
                    relativePath: item.relativePath,
                    source: "preloaded",
                    content: state.artifacts[item.key],
                });
            }
            preparing = false;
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
            });
            state.status = rootResult.status;
        }
        finally {
            this.activeStageId = undefined;
            state.currentStageId = undefined;
            state.finishedAt = new Date().toISOString();
            try {
                if (shared.runtimeStarted || (preparing && workflowTreeHasAgents(workflowEntry, workflow))) {
                    await this.runtime.stop?.();
                }
            }
            finally {
                await this.sandbox.dispose(sandboxCtx);
            }
        }
        const completedEvent = {
            type: "workflow.completed",
            timestamp: state.finishedAt,
            state,
        };
        this.activeRecorder?.onEvent(completedEvent);
        await this.activeRecorder?.flush();
        for (const listener of this.listeners) {
            listener(completedEvent);
        }
        for (const provider of this.integrations) {
            if (!provider.publishWorkflowSummary)
                continue;
            await provider.publishWorkflowSummary({
                issueId: options.issueId,
                workflowId: workflow.id,
                summary: buildRunSummary(state),
                status: state.status === "completed" || state.status === "failed" || state.status === "aborted"
                    ? state.status
                    : "failed",
                artifacts: state.artifacts,
            });
        }
        return state;
    }
    async executeWorkflowFrame(shared, frame) {
        const { workflow, workflowEntry, isRoot, depth, stageStatuses, stageResults, artifacts, artifactRecords, skipInternalGates, } = frame;
        const { options, sandboxCtx, approvalHandler, seenUsageIds, rootState } = shared;
        const workflowScriptRoot = workflowEntry?.scriptRoot;
        const { agentRegistry: scopedAgentRegistry, skillRegistry: scopedSkillRegistry, toolRegistry: scopedToolRegistry, } = this.workflowRegistry.resolveScopedRegistries(workflowEntry, {
            agentRegistry: this.agentRegistry,
            skillRegistry: this.skillRegistry,
            toolRegistry: this.toolRegistry,
        });
        const stageIndexById = new Map();
        workflow.stages.forEach((s, idx) => stageIndexById.set(s.id, idx));
        const agentModel = (id) => options.agentModelOverrides && Object.hasOwn(options.agentModelOverrides, id)
            ? options.agentModelOverrides[id]
            : undefined;
        const stageAttempts = new Map();
        const feedbackByStage = new Map();
        const skipSatisfiedStages = isRoot ? (options.skipSatisfiedStages ?? true) : false;
        const autoSkippedStages = new Set();
        const producedKeys = new Set();
        const outputOwners = new Map();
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
        let lastStageOutput = "";
        let lastStageError;
        const frameArtifactsDir = shared.artifactsDir && frame.frameArtifactsSubdir
            ? path.join(shared.artifactsDir, frame.frameArtifactsSubdir)
            : shared.artifactsDir;
        const frameRelativeArtifactsDir = frameArtifactsDir
            ? formatRelativeArtifactPath(frameArtifactsDir, sandboxCtx.workingDirectory)
            : undefined;
        options.signal?.throwIfAborted();
        while (cursor < workflow.stages.length) {
            options.signal?.throwIfAborted();
            const stage = workflow.stages[cursor];
            const stageAgentLabel = stage.kind === "script"
                ? "script"
                : stage.kind === "workflow"
                    ? (stage.workflow ?? "workflow")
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
                        !this.workflowRegistry.workflowTreeHasScriptsOrHooks(this.workflowRegistry.resolveChildWorkflowEntry(workflowEntry, stage.workflow)));
                if (isRoot &&
                    stageCanAutoSkip &&
                    stage.before.length === 0 &&
                    stage.after.length === 0 &&
                    skipSatisfiedStages &&
                    frame.preloadedCount > 0 &&
                    options.fromStage !== stage.id &&
                    !options.includeOptionalStages?.includes(stage.id) &&
                    !autoSkippedStages.has(stage.id) &&
                    !feedbackByStage.has(stage.id) &&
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
                    if (isRoot && options.fromStage === stage.id && !options.automaticResume) {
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
                                feedbackByStage.set(stage.id, [feedbackByStage.get(stage.id), decision.feedback.trim()].filter(Boolean).join("\n\n"));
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
                if (shared.totalStepsExecuted >= shared.maxTotalSteps) {
                    frameStatus = "failed";
                    lastStageError = `Limite global de etapas (${shared.maxTotalSteps}) excedido durante o workflow "${workflow.id}".`;
                    break;
                }
                shared.totalStepsExecuted += 1;
                const attempt = (stageAttempts.get(stage.id) ?? 0) + 1;
                if (attempt > stage.max_attempts) {
                    frameStatus = "failed";
                    stageStatuses[stage.id] = "failed";
                    lastStageError = `Etapa "${stage.id}" excedeu max_attempts (${stage.max_attempts}).`;
                    break;
                }
                stageAttempts.set(stage.id, attempt);
                stageStatuses[stage.id] = "running";
                const stageCallPath = isRoot ? undefined : `${frame.callPathPrefix}/${stage.id}#${attempt}`;
                const stageScope = isRoot
                    ? {}
                    : {
                        callPath: stageCallPath,
                        rootStageId: frame.rootStageId,
                        parentStageKey: frame.parentStageKey,
                    };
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
                const interventionsSnapshot = stage.kind === "workflow" ? [] : this.pendingInterventions.splice(0);
                const feedback = [frame.feedback, feedbackByStage.get(stage.id)].filter(Boolean).join("\n\n") || undefined;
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
                for (const input of stage.inputs) {
                    const record = artifactRecords[input.key];
                    if (record?.path &&
                        (input.inject === "path" ||
                            (stage.prompt_template?.includes(`{{artifact_paths.${input.key}}}`) ?? false))) {
                        const content = await readArtifactFileIfExists(record.path, sandboxCtx.workingDirectory);
                        if (content !== record.content) {
                            throw new Error(`Artefato "${input.key}" alterado ou removido após validação: ${record.relativePath}.`);
                        }
                    }
                }
                const resolvedOutputs = [];
                for (const out of stage.outputs) {
                    const pathTemplate = out.path ?? (frameArtifactsDir ? `{{artifacts_dir}}/${out.key}.md` : undefined);
                    if (pathTemplate) {
                        const resolved = await resolveWorkspaceArtifactPath(pathTemplate, artifactPathCtx, `${stage.id}.outputs.${out.key}`);
                        claimOutput(resolved.absolutePath, stage.id, out.key);
                        // For workflow exports with an approval gate, stage editable drafts separately so previously approved files are not overwritten prior to approval.
                        let draftAbsolutePath;
                        let draftRelativePath;
                        if (stage.kind === "workflow" && stage.gate === "approval" && shared.artifactsDir) {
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
                // Validate required declared inputs before invoking agent, script, or sub-workflow
                const missingInputs = stage.inputs
                    .filter((inp) => inp.required && (!Object.hasOwn(artifacts, inp.key) || !artifacts[inp.key]?.trim()))
                    .map((inp) => inp.key);
                const runHooks = async (phase, hooks, getContext) => {
                    for (let i = 0; i < hooks.length; i++) {
                        const hook = hooks[i];
                        const hookContext = getContext();
                        const displayCmd = hook.script
                            ? [hook.script, ...hook.args].join(" ")
                            : [...(hook.command ?? []), ...hook.args].join(" ");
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
                            displayCommand: displayCmd,
                        });
                        const stdinPayload = JSON.stringify({
                            kind: "hook",
                            phase,
                            hookName: hook.name,
                            workflowId: workflow.id,
                            stageId: stage.id,
                            attempt,
                            task: shared.enrichedTask,
                            workingDirectory: sandboxCtx.workingDirectory,
                            artifactsDir: frameRelativeArtifactsDir ?? null,
                            ...(hookContext.output !== undefined ? { output: hookContext.output } : {}),
                            artifacts: hookContext.artifacts,
                            artifactPaths: hookContext.artifactPaths,
                            ...(hookContext.outputTargets ? { outputTargets: hookContext.outputTargets } : {}),
                            ...(hookContext.producedArtifacts ? { producedArtifacts: hookContext.producedArtifacts } : {}),
                            feedback: feedback ?? null,
                            interventions: interventionsSnapshot,
                        });
                        options.signal?.throwIfAborted();
                        const execRes = await this.scriptExecutor.execute({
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
                                DEVX_WORKFLOW_ID: workflow.id,
                                DEVX_STAGE_ID: stage.id,
                                DEVX_ATTEMPT: String(attempt),
                                DEVX_HOOK_PHASE: phase,
                                DEVX_HOOK_NAME: hook.name,
                                ...(frameRelativeArtifactsDir ? { DEVX_ARTIFACTS_DIR: frameRelativeArtifactsDir } : {}),
                            },
                            signal: options.signal,
                        });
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
                                ? (execRes.stdout.split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, 120) ?? "ok")
                                : execRes.error,
                            detailedOutput: combinedDetail || undefined,
                            error: ok ? undefined : execRes.error,
                        });
                        if (ok && phase === "after") {
                            const refreshed = await refreshCandidates(`hook after "${hook.name}"`);
                            if (refreshed.error)
                                return { ok: false, error: refreshed.error };
                        }
                        if (!ok) {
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
                let childAborted = false;
                let runtimeResponse;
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
                        gate: skipInternalGates ? "none" : stage.gate,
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
                                feedback,
                                skipInternalGates: skipInternalGates || stage.gates === "skip",
                                callPathPrefix: `${parentKey}/${childEntry.workflow.id}`,
                                titlePrefix: displayTitle,
                                rootStageId: frame.rootStageId ?? stage.id,
                                parentStageKey: parentKey,
                                frameArtifactsSubdir: childSubdir,
                            });
                        }
                        finally {
                            shared.activeStack.pop();
                        }
                        if (childFrameResult.status === "aborted") {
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
                        gate: skipInternalGates ? "none" : stage.gate,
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
                        interventionsSnapshot.push(...this.pendingInterventions.splice(0));
                        const stdinPayload = JSON.stringify({
                            kind: "stage",
                            workflowId: workflow.id,
                            stageId: stage.id,
                            attempt,
                            task: shared.enrichedTask,
                            workingDirectory: sandboxCtx.workingDirectory,
                            artifactsDir: frameRelativeArtifactsDir ?? null,
                            artifacts: inputArtifacts,
                            artifactPaths: inputArtifactPaths,
                            outputTargets,
                            feedback: feedback ?? null,
                            interventions: interventionsSnapshot,
                        });
                        const displayCmd = stage.script
                            ? [stage.script, ...stage.args].join(" ")
                            : [...(stage.command ?? []), ...stage.args].join(" ");
                        const toolCallId = `script-${stageCallPath ?? `${stage.id}-${attempt}`}`;
                        this.emit({
                            type: "tool.started",
                            timestamp: new Date().toISOString(),
                            ...stageScope,
                            stageId: stage.id,
                            agentId: "script",
                            toolCallId,
                            toolName: "script",
                            displayCommand: displayCmd,
                        });
                        options.signal?.throwIfAborted();
                        const execRes = await this.scriptExecutor.execute({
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
                                DEVX_WORKFLOW_ID: workflow.id,
                                DEVX_STAGE_ID: stage.id,
                                DEVX_ATTEMPT: String(attempt),
                                ...(frameRelativeArtifactsDir ? { DEVX_ARTIFACTS_DIR: frameRelativeArtifactsDir } : {}),
                            },
                            captureSections: stage.outputs.find((out) => out.mode === "capture")?.required_sections,
                            signal: options.signal,
                        });
                        options.signal?.throwIfAborted();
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
                                ? (execRes.stdout.split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, 120) ?? "exit 0")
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
                            await this.runtime.start?.();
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
                        const model = options.modelOverride ?? agentModel(sub.id) ?? sub.model ?? options.defaultModel;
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
                    const skillProvider = scopedSkillRegistry.createScopedCopilotSkillProvider({
                        stageId: stage.id,
                        allowedSkillIds,
                        requiredSkills,
                        onLoaded: recordLoaded,
                    });
                    this.emit({
                        type: "stage.started",
                        timestamp: new Date().toISOString(),
                        ...stageScope,
                        stageId: stage.id,
                        stageTitle: displayTitle,
                        gate: skipInternalGates ? "none" : stage.gate,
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
                        });
                        options.signal?.throwIfAborted();
                        runtimeResponse = await this.runtime.executeStage({
                            signal: options.signal,
                            workflowId: workflow.id,
                            stageId: stage.id,
                            attempt,
                            callPath: stageCallPath,
                            rootWorkflowId: rootState.workflowId,
                            prompt,
                            captureSections: stage.outputs.find((out) => out.mode === "capture")?.required_sections,
                            agent: { ...primaryAgent, reasoning_effort: reasoningEffort },
                            subagents: loadedSubagents,
                            requiredSkills,
                            optionalSkillIds: stage.optional_skills,
                            skillProvider,
                            customTools: loadedCustomTools.length > 0 ? loadedCustomTools : undefined,
                            customToolScriptRoots: Object.keys(customToolScriptRoots).length > 0 ? customToolScriptRoots : undefined,
                            mcpServers: Object.keys(loadedMcpServers).length > 0 ? loadedMcpServers : undefined,
                            projectContext: shared.projectContext,
                            scriptExecutor: this.scriptExecutor,
                            sandbox: sandboxCtx,
                            model: effectiveModel,
                            reasoningEffort,
                            emit: (event) => {
                                if (event.type === "usage.recorded") {
                                    if (event.usageId) {
                                        const key = JSON.stringify([event.sourceSessionId, event.usageId]);
                                        if (seenUsageIds.has(key))
                                            return;
                                        seenUsageIds.add(key);
                                    }
                                    rootState.usage = accumulateUsage(rootState.usage ?? createEmptyUsageMetrics(), event);
                                }
                                const scoped = isRoot ? event : { ...event, ...stageScope };
                                this.emit(scoped);
                            },
                        });
                    }
                }
                if (!childAborted)
                    options.signal?.throwIfAborted();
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
                    });
                    frameStatus = "aborted";
                    lastStageOutput = runtimeResponse.output;
                    lastStageError = runtimeResponse.error;
                    break;
                }
                // Validate outputs (and write capture candidates to disk so HITL gate can inspect/edit them).
                // State publication + artifact.saved happens only after approval (or immediately when gate="none").
                let effectiveStatus = runtimeResponse.status;
                let effectiveError = runtimeResponse.error;
                const producedArtifacts = [];
                const pendingPublish = [];
                const keysToClearOnPublish = [];
                if (effectiveStatus === "passed" && resolvedOutputs.length > 0) {
                    const contractErrors = [];
                    for (const { output: out, absolutePath, relativePath, draftAbsolutePath, draftRelativePath } of resolvedOutputs) {
                        if (stage.kind === "workflow") {
                            const sourceKey = out.from ?? out.key;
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
                        else if (out.mode === "capture") {
                            const content = runtimeResponse.output;
                            if (!out.required && !content.trim())
                                continue;
                            if (out.required && !content.trim()) {
                                contractErrors.push(`Artefato "${out.key}" veio vazio.`);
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
                            if (item.source === "stage-capture" && writePath) {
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
                if (effectiveStatus === "passed" && (stage.after.length || stage.gate === "approval")) {
                    for (const { output, absolutePath } of resolvedOutputs) {
                        if (stage.kind !== "workflow" && output.mode === "file" && absolutePath && keysToClearOnPublish.includes(output.key)) {
                            omittedFiles.set(output.key, await fileVersion(absolutePath));
                        }
                    }
                }
                const refreshCandidates = async (origin) => {
                    const errors = [];
                    let changed = false;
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
                        const output = stage.outputs.find(out => out.key === item.key);
                        const missing = findMissingRequiredSections(updated ?? "", output?.required_sections ?? []);
                        if (!updated?.trim() || missing.length) {
                            if (updated?.trim() || output?.required !== false) {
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
                        item.content = updated;
                        if (item.source === "stage-capture" || (stage.kind === "agent" && producedArtifacts.length === 1)) {
                            runtimeResponse.output = updated;
                        }
                    }
                    return { changed, error: errors.join(" ") };
                };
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
                    };
                };
                // Run deterministic `after` hooks BEFORE the HITL approval gate
                if (effectiveStatus === "passed" && stage.after.length > 0) {
                    const afterRes = await runHooks("after", stage.after, buildAfterHookContext);
                    if (!afterRes.ok) {
                        effectiveStatus = "failed";
                        effectiveError = afterRes.error;
                    }
                }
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
                    error: effectiveError,
                };
                // Handle Human-in-the-loop (HITL) approval gate BEFORE publishing artifacts into shared state
                if (effectiveStatus === "passed" && stage.gate === "approval") {
                    if (!isRoot && skipInternalGates) {
                        stageResult.gateAction = "approve";
                    }
                    else {
                        stageStatuses[stage.id] = "awaiting_approval";
                        rootState.status = "awaiting_approval";
                        const approvalRequest = {
                            workflowId: workflow.id,
                            stageId: stage.id,
                            stageTitle: displayTitle,
                            agentId: stageAgentLabel,
                            attempt,
                            ...stageScope,
                            summary: stage.gate_message ??
                                `Revise a saída da etapa "${displayTitle}" antes de continuar.`,
                            output: producedArtifacts.length === 1 && pendingPublish[0]
                                ? pendingPublish[0].content
                                : runtimeResponse.output,
                            loadedSkills: stageLoadedSkills,
                            ...(producedArtifacts.length > 0 ? { producedArtifacts: [...producedArtifacts] } : {}),
                        };
                        this.emit({
                            type: "gate.requested",
                            timestamp: new Date().toISOString(),
                            ...stageScope,
                            request: approvalRequest,
                        });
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
                        if (decision.action === "approve" && (producedArtifacts.length || omittedFiles.size)) {
                            const refreshed = await refreshCandidates("aprovação");
                            if (refreshed.error) {
                                effectiveStatus = stageResult.status = "failed";
                                effectiveError = stageResult.error = refreshed.error;
                            }
                            else if (refreshed.changed && stage.after.length > 0) {
                                const recheck = await runHooks("after", stage.after, () => ({
                                    ...buildAfterHookContext(),
                                    suffix: "post-gate",
                                }));
                                if (!recheck.ok) {
                                    effectiveStatus = stageResult.status = "failed";
                                    effectiveError = stageResult.error = recheck.error;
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
                            stageStatuses[stage.id] = "skipped";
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
                        if (decision.action === "revise") {
                            stageResults.push(stageResult);
                            this.emit({
                                type: "stage.completed",
                                timestamp: new Date().toISOString(),
                                ...stageScope,
                                result: stageResult,
                            });
                            const targetId = stage.on_reject ?? stage.id;
                            const targetIdx = stageIndexById.get(targetId) ?? cursor;
                            feedbackByStage.set(targetId, decision.feedback?.trim() || "O desenvolvedor solicitou ajustes.");
                            cursor = targetIdx;
                            continue;
                        }
                    }
                }
                // Handle failure transitions (on_fail jump or retry)
                if (effectiveStatus === "failed") {
                    // Legacy agent stages without declarative outputs still expose their output on failure
                    if (!resolvedOutputs.length && stage.kind === "agent" && runtimeResponse.status === "failed" && pendingPublish.length === 1) {
                        const legacy = pendingPublish[0];
                        artifacts[legacy.key] = legacy.content;
                        artifactRecords[legacy.key] = {
                            key: legacy.key,
                            content: legacy.content,
                            stageId: stage.id,
                            source: "stage-capture",
                        };
                        producedKeys.add(legacy.key);
                    }
                    stageStatuses[stage.id] = "failed";
                    stageResults.push(stageResult);
                    this.emit({
                        type: "stage.completed",
                        timestamp: new Date().toISOString(),
                        ...stageScope,
                        result: stageResult,
                    });
                    lastStageOutput = runtimeResponse.output;
                    lastStageError = effectiveError ?? runtimeResponse.output;
                    const budgetExhausted = shared.totalStepsExecuted >= shared.maxTotalSteps;
                    if (!budgetExhausted && stage.on_fail && attempt < stage.max_attempts) {
                        const targetIdx = stageIndexById.get(stage.on_fail);
                        if (targetIdx !== undefined) {
                            // O SDK pode resumir a falha em uma mensagem genérica. Preserve o diagnóstico do agente.
                            const diagnostico = runtimeResponse.output.trim();
                            const feedbackDeFalha = effectiveError && /\bSTATUS:\s*FAIL\b/i.test(diagnostico) && !effectiveError.includes(diagnostico)
                                ? `${effectiveError}\n${diagnostico}`
                                : effectiveError ?? runtimeResponse.output;
                            feedbackByStage.set(stage.on_fail, `A etapa "${stage.id}" falhou na tentativa ${attempt}:\n${feedbackDeFalha}`);
                            cursor = targetIdx;
                            continue;
                        }
                    }
                    else if (!budgetExhausted && !missingInputs.length && attempt < stage.max_attempts) {
                        feedbackByStage.set(stage.id, `A tentativa anterior (${attempt}) falhou:\n${effectiveError ?? runtimeResponse.output}`);
                        continue;
                    }
                    frameStatus = "failed";
                    break;
                }
                // Publish approved/completed artifacts into frame state (promoting staged workflow exports on approval)
                for (const key of keysToClearOnPublish) {
                    delete artifacts[key];
                    delete artifactRecords[key];
                    producedKeys.delete(key);
                }
                const finalProducedRefs = [];
                for (const item of pendingPublish) {
                    if (item.draftAbsolutePath && item.absolutePath) {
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
                lastStageOutput = runtimeResponse.output;
                // Stage passed & approved (or no gate)
                stageStatuses[stage.id] = "completed";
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
                this.activeStageId = previousActiveStageId;
            }
        }
        if (frameStatus === "running") {
            frameStatus = "completed";
        }
        return {
            status: frameStatus,
            output: lastStageOutput,
            error: lastStageError,
            producedKeys,
            artifacts,
            artifactRecords,
        };
    }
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
        return await Promise.race([cancelled, handler(request)]);
    }
    finally {
        signal.removeEventListener("abort", abort);
    }
}
function buildRunSummary(state) {
    const lines = [
        `Workflow: ${state.workflowName} (${state.workflowId})`,
        `Complexidade: ${complexityLabels[state.complexity]}`,
        `Situação: ${statusLabels[state.status]}`,
        `Etapas executadas: ${state.stageResults.length}`,
    ];
    return lines.join("\n");
}
//# sourceMappingURL=workflow-engine.js.map