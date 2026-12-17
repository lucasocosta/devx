import { mkdir } from "node:fs/promises";
import path from "node:path";
import { statusLabels, complexityLabels } from "./labels.js";
import { accumulateUsage, createEmptyUsageMetrics } from "./usage.js";
import { findMissingRequiredSections, formatRelativeArtifactPath, readArtifactFileIfExists, resolveWorkspaceArtifactPath, slugifyTask, writeWorkspaceArtifact, } from "./artifacts.js";
import { randomUUID } from "node:crypto";
import { ArtifactKeySchema } from "./schemas.js";
import { LocalSandbox } from "../sandbox/local-sandbox.js";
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
    workflowRegistry;
    agentRegistry;
    skillRegistry;
    runtime;
    sandbox;
    integrations;
    listeners = new Set();
    pendingInterventions = [];
    activeStageId;
    constructor(deps) {
        this.workflowRegistry = deps.workflowRegistry;
        this.agentRegistry = deps.agentRegistry;
        this.skillRegistry = deps.skillRegistry;
        this.runtime = deps.runtime;
        this.sandbox = deps.sandbox ?? new LocalSandbox();
        this.integrations = deps.integrations ?? [];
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
        for (const listener of this.listeners) {
            listener(event);
        }
    }
    running = false;
    async run(options) {
        if (this.running)
            throw new Error("Já existe uma execução em andamento.");
        this.running = true;
        try {
            return await this.runWorkflow(options);
        }
        finally {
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
        // Validate references lazily (uses discovered IDs only, without reading full files).
        const refCheck = await this.workflowRegistry.validateReferences(workflow, this.agentRegistry, this.skillRegistry);
        if (!refCheck.valid) {
            throw new Error(`Workflow "${workflow.id}" com referências inválidas:\n  - ${refCheck.errors.join("\n  - ")}`);
        }
        const stageStatuses = {};
        for (const stage of workflow.stages) {
            stageStatuses[stage.id] = "pending";
        }
        const state = {
            runId,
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
        const seenUsageIds = new Set();
        const stageIndexById = new Map();
        workflow.stages.forEach((s, idx) => stageIndexById.set(s.id, idx));
        let startCursor = 0;
        if (options.fromStage !== undefined) {
            const targetIdx = stageIndexById.get(options.fromStage);
            if (targetIdx === undefined) {
                const available = workflow.stages.map((s) => s.id).join(", ");
                throw new Error(`Etapa inicial desconhecida "${options.fromStage}" no workflow "${workflow.id}". Etapas disponíveis: ${available}`);
            }
            startCursor = targetIdx;
        }
        const sandboxCtx = await this.sandbox.prepare(options.workingDirectory);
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
            let runSlug = slugifyTask(options.task, runId);
            const usesArtifactsDir = Boolean(workflow.artifacts) || workflow.stages.some((s) => s.outputs.length > 0);
            let artifactsDir;
            let relativeArtifactsDir;
            if (usesArtifactsDir) {
                const dirTemplate = workflow.artifacts?.dir ?? ".devx/specs/{{run_slug}}";
                const resolveDir = () => resolveWorkspaceArtifactPath(dirTemplate, {
                    runId, runSlug, workflowId: workflow.id, workingDirectory: sandboxCtx.workingDirectory,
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
                        runSlug += `-${runId}`;
                        resolvedDir = await resolveDir();
                        await mkdir(resolvedDir.absolutePath, { recursive: true });
                    }
                }
                artifactsDir = resolvedDir.absolutePath;
                relativeArtifactsDir = resolvedDir.relativePath;
                state.artifactsDir = artifactsDir;
            }
            this.emit({
                type: "workflow.started",
                timestamp: startedAt,
                runId,
                workflowId: workflow.id,
                workflowName: workflow.name,
                complexity: selection.complexity,
                task: enrichedTask,
                stages: workflow.stages.map((s) => ({
                    id: s.id,
                    title: s.title,
                    agent: s.agent,
                    gate: s.gate,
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
            const approvalHandler = options.approvalHandler ??
                (options.autoApprove
                    ? () => ({ action: "approve" })
                    : () => {
                        throw new Error("A etapa exige aprovação humana. Informe approvalHandler ou autoApprove: true.");
                    });
            const agentModel = (id) => options.agentModelOverrides && Object.hasOwn(options.agentModelOverrides, id)
                ? options.agentModelOverrides[id] : undefined;
            let catalog;
            const stageAttempts = new Map();
            const feedbackByStage = new Map();
            const maxTotalSteps = options.maxTotalSteps ?? 20;
            const skipSatisfiedStages = options.skipSatisfiedStages ?? true;
            const autoSkippedStages = new Set();
            let totalStepsExecuted = 0;
            let cursor = 0;
            options.signal?.throwIfAborted();
            await this.runtime.start?.();
            while (cursor < workflow.stages.length) {
                options.signal?.throwIfAborted();
                if (totalStepsExecuted >= maxTotalSteps) {
                    state.status = "failed";
                    break;
                }
                const stage = workflow.stages[cursor];
                this.activeStageId = stage.id;
                state.currentStageId = stage.id;
                if (cursor < startCursor) {
                    autoSkippedStages.add(stage.id);
                    stageStatuses[stage.id] = "skipped";
                    const skippedResult = {
                        stageId: stage.id,
                        agentId: stage.agent,
                        status: "skipped",
                        output: `Etapa pulada porque a execução começou a partir de "${options.fromStage}"`,
                        attempt: 0,
                        loadedAgents: [],
                        loadedSkills: [],
                        invokedSkills: [],
                        durationMs: 0,
                    };
                    state.stageResults.push(skippedResult);
                    this.emit({
                        type: "stage.completed",
                        timestamp: new Date().toISOString(),
                        result: skippedResult,
                    });
                    cursor += 1;
                    continue;
                }
                startCursor = 0; // Backward transitions must execute previously skipped stages.
                if (skipSatisfiedStages &&
                    preloadedEvents.length > 0 &&
                    options.fromStage !== stage.id &&
                    !autoSkippedStages.has(stage.id) &&
                    !feedbackByStage.has(stage.id) &&
                    (stageAttempts.get(stage.id) ?? 0) === 0) {
                    const expectedKeys = stage.outputs.length > 0
                        ? stage.outputs.filter((o) => o.required).map((o) => o.key)
                        : stage.artifact_key
                            ? [stage.artifact_key]
                            : [];
                    if (expectedKeys.length > 0 && expectedKeys.every((k) => state.artifactRecords?.[k]?.source === "preloaded")) {
                        autoSkippedStages.add(stage.id);
                        stageStatuses[stage.id] = "skipped";
                        const producedArtifacts = expectedKeys.map((k) => ({
                            key: k,
                            path: state.artifactRecords?.[k]?.path,
                            relativePath: state.artifactRecords?.[k]?.relativePath,
                        }));
                        const skippedResult = {
                            stageId: stage.id,
                            agentId: stage.agent,
                            status: "skipped",
                            output: `Etapa pulada porque os artefatos já foram fornecidos: ${expectedKeys.join(", ")}`,
                            attempt: 0,
                            loadedAgents: [],
                            loadedSkills: [],
                            invokedSkills: [],
                            durationMs: 0,
                            producedArtifacts,
                        };
                        state.stageResults.push(skippedResult);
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
                    !stage.when_complexity.includes(selection.complexity)) {
                    stageStatuses[stage.id] = "skipped";
                    const skippedResult = {
                        stageId: stage.id,
                        agentId: stage.agent,
                        status: "skipped",
                        output: `Etapa pulada porque a complexidade "${selection.complexity}" não está em [${stage.when_complexity.join(", ")}]`,
                        attempt: 0,
                        loadedAgents: [],
                        loadedSkills: [],
                        invokedSkills: [],
                        durationMs: 0,
                    };
                    state.stageResults.push(skippedResult);
                    this.emit({
                        type: "stage.completed",
                        timestamp: new Date().toISOString(),
                        result: skippedResult,
                    });
                    cursor += 1;
                    continue;
                }
                totalStepsExecuted += 1;
                const attempt = (stageAttempts.get(stage.id) ?? 0) + 1;
                if (attempt > stage.max_attempts) {
                    state.status = "failed";
                    stageStatuses[stage.id] = "failed";
                    break;
                }
                stageAttempts.set(stage.id, attempt);
                stageStatuses[stage.id] = "running";
                const stageStartMs = Date.now();
                const stageLoadedAgents = [];
                const stageLoadedSkills = [];
                const recordLoaded = (event) => {
                    if (event.kind === "skill" && stageLoadedSkills.includes(event.id))
                        return;
                    state.loadHistory.push(event);
                    if (event.kind === "agent" && !stageLoadedAgents.includes(event.id)) {
                        stageLoadedAgents.push(event.id);
                    }
                    if (event.kind === "skill") {
                        stageLoadedSkills.push(event.id);
                    }
                    this.emit({
                        type: "resource.loaded",
                        timestamp: event.timestamp,
                        resource: event,
                    });
                };
                // 1. Load primary agent + stage subagents STRICTLY ON DEMAND.
                const primaryAgent = await this.agentRegistry.loadAgent(stage.agent, {
                    stageId: stage.id,
                    trigger: "stage-required",
                    onLoaded: recordLoaded,
                });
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
                    // A stage or agent can select a different model from the one in the picker.
                    if (model && this.runtime.listModels) {
                        catalog ??= await this.runtime.listModels().catch(() => []);
                        const info = catalog.find((item) => item.id === model);
                        if (info?.supportsReasoningEffort === false ||
                            (info?.supportedReasoningEfforts && !info.supportedReasoningEfforts.includes(effort))) {
                            return undefined;
                        }
                    }
                    return effort;
                };
                const reasoningEffort = await effortFor(primaryAgent, effectiveModel);
                const loadedSubagents = [];
                for (const subId of stage.subagents) {
                    const sub = await this.agentRegistry.loadAgent(subId, {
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
                    const loadedSkill = await this.skillRegistry.loadSkill(skillId, {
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
                const skillProvider = this.skillRegistry.createScopedCopilotSkillProvider({
                    stageId: stage.id,
                    allowedSkillIds,
                    requiredSkills,
                    onLoaded: recordLoaded,
                });
                this.emit({
                    type: "stage.started",
                    timestamp: new Date().toISOString(),
                    stageId: stage.id,
                    stageTitle: stage.title,
                    agentId: primaryAgent.id,
                    model: effectiveModel,
                    reasoningEffort,
                    attempt,
                    requiredSkills: requiredSkillIds,
                    optionalSkills: stage.optional_skills,
                    subagents: loadedSubagents.map((s) => s.id),
                });
                const interventionsSnapshot = this.pendingInterventions.splice(0);
                const feedback = feedbackByStage.get(stage.id);
                feedbackByStage.delete(stage.id);
                const artifactPathCtx = {
                    artifactsDir,
                    runId,
                    runSlug,
                    workflowId: workflow.id,
                    stageId: stage.id,
                    workingDirectory: sandboxCtx.workingDirectory,
                };
                // Recheck path handoffs after intervening stages may have changed the workspace.
                for (const input of stage.inputs) {
                    const record = state.artifactRecords?.[input.key];
                    if (record?.path && (input.inject === "path" || stage.prompt_template.includes(`{{artifact_paths.${input.key}}}`))) {
                        const content = await readArtifactFileIfExists(record.path, sandboxCtx.workingDirectory);
                        if (content !== record.content) {
                            throw new Error(`Artefato "${input.key}" alterado ou removido após validação: ${record.relativePath}.`);
                        }
                    }
                }
                // Validate required declared inputs before invoking the model
                const missingInputs = stage.inputs
                    .filter((inp) => inp.required && (!Object.hasOwn(state.artifacts, inp.key) || !state.artifacts[inp.key]?.trim()))
                    .map((inp) => inp.key);
                if (missingInputs.length > 0) {
                    const durationMs = Date.now() - stageStartMs;
                    const missingErr = `Artefato(s) de entrada obrigatório(s) ausente(s) na etapa "${stage.id}": ${missingInputs.join(", ")}.`;
                    stageStatuses[stage.id] = "failed";
                    const failedResult = {
                        stageId: stage.id,
                        agentId: primaryAgent.id,
                        status: "failed",
                        output: "",
                        attempt,
                        loadedAgents: stageLoadedAgents,
                        loadedSkills: stageLoadedSkills,
                        invokedSkills: [],
                        durationMs,
                        error: missingErr,
                    };
                    state.stageResults.push(failedResult);
                    this.emit({
                        type: "stage.completed",
                        timestamp: new Date().toISOString(),
                        result: failedResult,
                    });
                    state.status = "failed";
                    break;
                }
                const resolvedOutputs = [];
                for (const out of stage.outputs) {
                    const pathTemplate = out.path ?? (artifactsDir ? `{{artifacts_dir}}/${out.key}.md` : undefined);
                    if (pathTemplate) {
                        const resolved = await resolveWorkspaceArtifactPath(pathTemplate, artifactPathCtx, `${stage.id}.outputs.${out.key}`);
                        if (resolvedOutputs.some((entry) => entry.absolutePath === resolved.absolutePath)) {
                            throw new Error(`Caminho de saída duplicado na etapa "${stage.id}": ${resolved.relativePath}`);
                        }
                        resolvedOutputs.push({ output: out, ...resolved });
                    }
                    else {
                        resolvedOutputs.push({ output: out });
                    }
                }
                const prompt = renderPromptTemplate(stage.prompt_template, {
                    task: enrichedTask,
                    workflowName: workflow.name,
                    complexity: selection.complexity,
                    artifacts: state.artifacts,
                    artifactRecords: state.artifactRecords,
                    artifactsDir: relativeArtifactsDir,
                    stageInputs: stage.inputs,
                    stageOutputs: resolvedOutputs.map((entry) => ({
                        output: entry.output,
                        relativePath: entry.relativePath,
                    })),
                    feedback,
                    interventions: interventionsSnapshot,
                });
                options.signal?.throwIfAborted();
                const runtimeResponse = await this.runtime.executeStage({
                    signal: options.signal,
                    workflowId: workflow.id,
                    stageId: stage.id,
                    attempt,
                    prompt,
                    agent: { ...primaryAgent, reasoning_effort: reasoningEffort },
                    subagents: loadedSubagents,
                    requiredSkills,
                    optionalSkillIds: stage.optional_skills,
                    skillProvider,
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
                            state.usage = accumulateUsage(state.usage ?? createEmptyUsageMetrics(), event);
                        }
                        this.emit(event);
                    },
                });
                options.signal?.throwIfAborted();
                // Persist & validate declared outputs (or legacy artifact_key)
                let effectiveStatus = runtimeResponse.status;
                let effectiveError = runtimeResponse.error;
                const producedArtifacts = [];
                if (effectiveStatus === "passed" && resolvedOutputs.length > 0) {
                    const contractErrors = [];
                    const pendingWrites = [];
                    for (const { output: out, absolutePath, relativePath } of resolvedOutputs) {
                        if (out.mode === "capture") {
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
                            pendingWrites.push({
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
                            pendingWrites.push({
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
                            if (!pendingWrites.some((item) => item.key === output.key)) {
                                delete state.artifacts[output.key];
                                delete state.artifactRecords[output.key];
                            }
                        }
                        for (const item of pendingWrites) {
                            if (item.source === "stage-capture" && item.absolutePath) {
                                await writeWorkspaceArtifact(item.absolutePath, sandboxCtx.workingDirectory, item.content);
                            }
                            state.artifacts[item.key] = item.content;
                            state.artifactRecords[item.key] = {
                                key: item.key,
                                content: item.content,
                                path: item.absolutePath,
                                relativePath: item.relativePath,
                                stageId: stage.id,
                                source: item.source,
                            };
                            producedArtifacts.push({
                                key: item.key,
                                path: item.absolutePath,
                                relativePath: item.relativePath,
                            });
                            this.emit({
                                type: "artifact.saved",
                                timestamp: new Date().toISOString(),
                                stageId: stage.id,
                                key: item.key,
                                path: item.absolutePath,
                                relativePath: item.relativePath,
                                source: item.source,
                            });
                        }
                    }
                }
                else if (!resolvedOutputs.length) {
                    const artifactKey = stage.artifact_key ?? stage.id;
                    state.artifacts[artifactKey] = runtimeResponse.output;
                    let absPath;
                    let relPath;
                    if (effectiveStatus === "passed" && artifactsDir && runtimeResponse.output.trim()) {
                        const resolved = await resolveWorkspaceArtifactPath(`{{artifacts_dir}}/${artifactKey}.md`, artifactPathCtx, `${stage.id}.artifact`);
                        await writeWorkspaceArtifact(resolved.absolutePath, sandboxCtx.workingDirectory, runtimeResponse.output);
                        absPath = resolved.absolutePath;
                        relPath = resolved.relativePath;
                    }
                    state.artifactRecords[artifactKey] = {
                        key: artifactKey,
                        content: runtimeResponse.output,
                        path: absPath,
                        relativePath: relPath,
                        stageId: stage.id,
                        source: "stage-capture",
                    };
                    if (absPath) {
                        producedArtifacts.push({ key: artifactKey, path: absPath, relativePath: relPath });
                        this.emit({
                            type: "artifact.saved",
                            timestamp: new Date().toISOString(),
                            stageId: stage.id,
                            key: artifactKey,
                            path: absPath,
                            relativePath: relPath,
                            source: "stage-capture",
                        });
                    }
                }
                const durationMs = Date.now() - stageStartMs;
                const stageResult = {
                    stageId: stage.id,
                    agentId: primaryAgent.id,
                    status: effectiveStatus,
                    output: runtimeResponse.output,
                    attempt,
                    loadedAgents: stageLoadedAgents,
                    loadedSkills: stageLoadedSkills,
                    invokedSkills: runtimeResponse.invokedSkills,
                    durationMs,
                    ...(producedArtifacts.length > 0 ? { producedArtifacts } : {}),
                    error: effectiveError,
                };
                // Handle Human-in-the-loop (HITL) approval gate
                if (effectiveStatus === "passed" && stage.gate === "approval") {
                    stageStatuses[stage.id] = "awaiting_approval";
                    state.status = "awaiting_approval";
                    const approvalRequest = {
                        workflowId: workflow.id,
                        stageId: stage.id,
                        stageTitle: stage.title,
                        agentId: primaryAgent.id,
                        attempt,
                        summary: stage.gate_message ??
                            `Revise a saída da etapa "${stage.title}" antes de continuar.`,
                        output: producedArtifacts.length === 1
                            ? state.artifacts[producedArtifacts[0].key]
                            : runtimeResponse.output,
                        loadedSkills: stageLoadedSkills,
                        ...(producedArtifacts.length > 0 ? { producedArtifacts } : {}),
                    };
                    this.emit({
                        type: "gate.requested",
                        timestamp: new Date().toISOString(),
                        request: approvalRequest,
                    });
                    const decision = await waitForApproval(approvalHandler, approvalRequest, options.signal);
                    this.emit({
                        type: "gate.resolved",
                        timestamp: new Date().toISOString(),
                        stageId: stage.id,
                        decision,
                    });
                    state.status = "running";
                    if (decision.action === "approve" && producedArtifacts.length > 0) {
                        const errors = [];
                        for (const ref of [...producedArtifacts]) {
                            if (!ref.path)
                                continue;
                            const updated = await readArtifactFileIfExists(ref.path, sandboxCtx.workingDirectory);
                            const output = stage.outputs.find((out) => out.key === ref.key);
                            const missing = findMissingRequiredSections(updated ?? "", output?.required_sections ?? []);
                            if (!updated?.trim() || missing.length) {
                                delete state.artifacts[ref.key];
                                delete state.artifactRecords[ref.key];
                                producedArtifacts.splice(producedArtifacts.indexOf(ref), 1);
                                if (updated?.trim() || output?.required !== false) {
                                    const reason = updated?.trim() ? `faltam as seções ${missing.join(", ")}` : "arquivo ausente ou vazio";
                                    errors.push(`Artefato "${ref.key}" após aprovação: ${reason} (${ref.relativePath}).`);
                                }
                                continue;
                            }
                            state.artifacts[ref.key] = updated;
                            state.artifactRecords[ref.key].content = updated;
                            if (output?.mode !== "file" || producedArtifacts.length === 1)
                                stageResult.output = updated;
                        }
                        if (errors.length) {
                            effectiveStatus = stageResult.status = "failed";
                            effectiveError = stageResult.error = errors.join(" ");
                        }
                    }
                    if (decision.action === "abort") {
                        stageStatuses[stage.id] = "failed";
                        const abortedResult = {
                            ...stageResult,
                            status: "aborted",
                            error: decision.feedback ?? "Execução abortada pelo desenvolvedor na aprovação",
                        };
                        state.stageResults.push(abortedResult);
                        this.emit({
                            type: "stage.completed",
                            timestamp: new Date().toISOString(),
                            result: abortedResult,
                        });
                        state.status = "aborted";
                        break;
                    }
                    if (decision.action === "skip") {
                        stageStatuses[stage.id] = "skipped";
                        const skippedResult = {
                            ...stageResult,
                            status: "skipped",
                        };
                        state.stageResults.push(skippedResult);
                        this.emit({
                            type: "stage.completed",
                            timestamp: new Date().toISOString(),
                            result: skippedResult,
                        });
                        cursor += 1;
                        continue;
                    }
                    if (decision.action === "revise") {
                        state.stageResults.push(stageResult);
                        this.emit({
                            type: "stage.completed",
                            timestamp: new Date().toISOString(),
                            result: stageResult,
                        });
                        const targetId = stage.on_reject ?? stage.id;
                        const targetIdx = stageIndexById.get(targetId) ?? cursor;
                        feedbackByStage.set(targetId, decision.feedback?.trim() || "O desenvolvedor solicitou ajustes.");
                        cursor = targetIdx;
                        continue;
                    }
                }
                // Handle failure transitions (on_fail jump or retry)
                if (effectiveStatus === "failed") {
                    stageStatuses[stage.id] = "failed";
                    state.stageResults.push(stageResult);
                    this.emit({
                        type: "stage.completed",
                        timestamp: new Date().toISOString(),
                        result: stageResult,
                    });
                    if (stage.on_fail && attempt < stage.max_attempts) {
                        const targetIdx = stageIndexById.get(stage.on_fail);
                        if (targetIdx !== undefined) {
                            feedbackByStage.set(stage.on_fail, `A etapa "${stage.id}" falhou na tentativa ${attempt}:\n${effectiveError ?? runtimeResponse.output}`);
                            cursor = targetIdx;
                            continue;
                        }
                    }
                    else if (attempt < stage.max_attempts) {
                        feedbackByStage.set(stage.id, `A tentativa anterior (${attempt}) falhou:\n${effectiveError ?? runtimeResponse.output}`);
                        continue;
                    }
                    state.status = "failed";
                    break;
                }
                if (producedArtifacts.length) {
                    stageResult.artifactContents = Object.fromEntries(producedArtifacts.map(({ key }) => [key, state.artifacts[key]]));
                }
                // Stage passed & approved (or no gate)
                stageStatuses[stage.id] = "completed";
                state.stageResults.push(stageResult);
                this.emit({
                    type: "stage.completed",
                    timestamp: new Date().toISOString(),
                    result: stageResult,
                });
                cursor += 1;
            }
            if (state.status === "running") {
                state.status = "completed";
            }
        }
        finally {
            this.activeStageId = undefined;
            state.currentStageId = undefined;
            state.finishedAt = new Date().toISOString();
            try {
                await this.runtime.stop?.();
            }
            finally {
                await this.sandbox.dispose(sandboxCtx);
            }
        }
        this.emit({
            type: "workflow.completed",
            timestamp: state.finishedAt,
            state,
        });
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