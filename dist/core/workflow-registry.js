import { createHash } from "node:crypto";
import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { ComplexitySchema, artifactProducers, missingProducerComplexity, READ_ONLY_BUILTIN_TOOLS, WorkflowDefinitionSchema, } from "./schemas.js";
import { resolveScriptInvocation } from "./script-executor.js";
import { parseTomlFileWithBytes } from "./toml.js";
import { AgentRegistry } from "./agent-registry.js";
import { SkillRegistry } from "./skill-registry.js";
import { ToolRegistry, toolIdError } from "./tool-registry.js";
export const MAX_WORKFLOW_DEPTH = 5;
function hashParsedWorkflowBytes(realFile, bytes) {
    return createHash("sha256")
        .update("workflow-rev:v1\0")
        .update(realFile)
        .update("\0")
        .update(bytes)
        .digest("hex");
}
// Palavras e frases inteiras, no singular ou plural. O "*" final marca um radical: "refator*" vale para
// refatorar e refatoração. Já "auth*" casaria com "author", e "format*" com "formato".
const COMPLEX_KEYWORDS = [
    "architecture",
    "arquitetura*",
    "migrate*",
    "migrar*",
    "migration",
    "migração",
    "refactor*",
    "refator*",
    "distributed",
    "kubernetes",
    "security",
    "segurança",
    "auth",
    "auth0",
    "authn",
    "authz",
    "oauth*",
    "authenticat*",
    "authoriz*",
    "authoris*",
    "unauth*",
    "autenticação",
    "multi-tenant*",
    "microservices",
    "sandbox*",
    "database schema*",
    "redesign*",
];
const SIMPLE_KEYWORDS = [
    "typo",
    "fix typo",
    "rename*",
    "renomear*",
    "hotfix*",
    "quick fix",
    "small fix",
    "corrigir texto",
    "bump version",
    "update readme",
    "log message",
    "lint*",
    "eslint",
    "format",
    "formatt*",
    "formata*",
    "reformat*",
];
// A partir deste tamanho, a palavra-chave de um workflow também vale como radical ("implement" em "implementing").
const STEM_MIN_LENGTH = 5;
/** Compara sem diferenciar maiúsculas nem a forma de composição dos acentos. */
function containsKeyword(text, keyword, stem) {
    const words = keyword.normalize("NFC").trim().split(/\s+/);
    const phrase = words.map((word) => word.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")).join("\\s+");
    const start = /^[\p{L}\p{N}]/u.test(words[0]) ? "(?<![\\p{L}\\p{M}\\p{N}])" : "";
    const end = /[\p{L}\p{M}\p{N}]$/u.test(words.at(-1)) && !stem ? "(?:e?s)?(?![\\p{L}\\p{M}\\p{N}])" : "";
    return Boolean(phrase) && new RegExp(start + phrase + end, "iu").test(text.normalize("NFC"));
}
function findKeyword(text, keywords) {
    return keywords.map((item) => item.replace(/\*$/, ""))
        .find((item, index) => containsKeyword(text, item, keywords[index].endsWith("*")));
}
export function classifyTaskComplexity(task) {
    const normalized = task.toLowerCase();
    const complexKeyword = findKeyword(task, COMPLEX_KEYWORDS);
    if (complexKeyword) {
        return {
            complexity: "complex",
            reason: `Palavra-chave de alta complexidade "${complexKeyword}"`,
        };
    }
    const wordCount = normalized.split(/\s+/).filter(Boolean).length;
    if (wordCount >= 35) {
        return {
            complexity: "complex",
            reason: `Especificação extensa (${wordCount} palavras)`,
        };
    }
    const simpleKeyword = findKeyword(task, SIMPLE_KEYWORDS);
    if (simpleKeyword) {
        return {
            complexity: "simple",
            reason: `Palavra-chave de baixa complexidade "${simpleKeyword}"`,
        };
    }
    if (wordCount <= 8 && /\b(fix|corrigir|ajustar|trocar)\b/.test(normalized)) {
        return {
            complexity: "simple",
            reason: "Pedido curto de correção pontual",
        };
    }
    return {
        complexity: "standard",
        reason: "Complexidade padrão",
    };
}
export function scoreRoute(task, complexity, routing) {
    const matchedKeywords = routing.keywords?.filter((keyword) => containsKeyword(task, keyword, keyword.trim().split(/\s+/).at(-1).length >= STEM_MIN_LENGTH)) ?? [];
    const score = (routing.priority ?? 0) + (routing.complexities.includes(complexity) ? 100 : 0)
        + matchedKeywords.length * 25;
    return { score, matchedKeywords };
}
/**
 * Shared automatic workflow selector used by both WorkflowRegistry and ComposeView.
 * Workflows without `routing` (or with empty complexities) are manual-only and excluded.
 */
export function selectAutomaticWorkflow(candidates, task, complexity) {
    const eligible = candidates.filter((wf) => wf.routing && wf.routing.complexities.length > 0);
    if (eligible.length === 0) {
        return { selected: undefined, matchedKeywords: [], score: -Infinity };
    }
    complexity ??= classifyTaskComplexity(task).complexity;
    let best;
    let bestScore = -Infinity;
    let bestKeywords = [];
    for (const wf of eligible) {
        const { score, matchedKeywords } = scoreRoute(task, complexity, wf.routing);
        if (score > bestScore || (score === bestScore && best && wf.id.localeCompare(best.id) < 0)) {
            bestScore = score;
            best = wf;
            bestKeywords = matchedKeywords;
        }
    }
    return { selected: best, matchedKeywords: bestKeywords, score: bestScore };
}
async function probeSafeSubdir(rootDir, subdirName) {
    const candidate = path.join(rootDir, subdirName);
    try {
        const stat = await lstat(candidate);
        if (stat.isSymbolicLink()) {
            throw new Error(`Diretório inseguro (symlink) encontrado no workflow: "${candidate}".`);
        }
        if (!stat.isDirectory())
            throw new Error(`Diretório de recursos inválido: "${candidate}".`);
        return candidate;
    }
    catch (err) {
        if (err.code === "ENOENT")
            return undefined;
        throw err;
    }
}
export class WorkflowRegistry {
    directories;
    builtinDirs;
    workflowStore;
    discovery;
    builtins = new Map();
    workflows = new Map();
    /** Raízes instaladas ignoradas e o ID embutido com que conflitam. */
    conflicts = new Map();
    scopedAgents = new Map();
    scopedSkills = new Map();
    scopedTools = new Map();
    discovered = false;
    constructor(directories, options = {}) {
        this.directories = directories.map((dir) => path.resolve(dir));
        this.builtinDirs = new Set((options.builtinDirs ?? []).map((dir) => path.resolve(dir)));
        this.workflowStore = options.workflowStore;
    }
    getDirectories() {
        return [...this.directories];
    }
    discover() {
        this.discovery ??= this.scan().finally(() => { this.discovery = undefined; });
        return this.discovery;
    }
    async scan() {
        this.discovered = false;
        const builtins = new Map();
        const workflows = new Map();
        for (const rootDir of this.directories) {
            let entries;
            try {
                entries = await readdir(rootDir, { withFileTypes: true });
            }
            catch (err) {
                if (err.code === "ENOENT")
                    continue;
                throw err;
            }
            // Separate search roots retain override precedence. Within one root IDs must be unique.
            const files = new Map();
            const register = (entry) => {
                const id = entry.workflow.id;
                const previous = files.get(id);
                if (previous)
                    throw new Error(`Workflow duplicado "${id}": ${previous} e ${entry.filePath}.`);
                files.set(id, entry.filePath);
                if (entry.sourceKind === "builtin")
                    builtins.set(id, entry);
                workflows.set(id, entry);
            };
            const sourceKind = this.builtinDirs.has(rootDir) ? "builtin" : "custom-dir";
            entries.sort((a, b) => a.name.localeCompare(b.name));
            for (const entry of entries) {
                if (entry.isSymbolicLink()) {
                    throw new Error(`Symlink de workflow inseguro: "${path.join(rootDir, entry.name)}".`);
                }
                if (entry.isDirectory()) {
                    const workflowDir = path.join(rootDir, entry.name);
                    const manifestPath = path.join(workflowDir, "workflow.toml");
                    let manifestStat;
                    try {
                        manifestStat = await lstat(manifestPath);
                    }
                    catch (err) {
                        if (err.code === "ENOENT")
                            continue;
                        throw err;
                    }
                    if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
                        throw new Error(`Manifesto de workflow inválido ou inseguro: "${manifestPath}".`);
                    }
                    const { data: workflow, bytes, realPath } = await parseTomlFileWithBytes(manifestPath, WorkflowDefinitionSchema);
                    if (workflow.id !== entry.name) {
                        throw new Error(`Incompatibilidade de ID de workflow em ${manifestPath}: pasta "${entry.name}" != id "${workflow.id}".`);
                    }
                    const [privateAgentDir, privateSkillDir, privateToolDir] = await Promise.all([
                        probeSafeSubdir(workflowDir, "agents"),
                        probeSafeSubdir(workflowDir, "skills"),
                        probeSafeSubdir(workflowDir, "tools"),
                    ]);
                    register({
                        workflow,
                        filePath: manifestPath,
                        rootDir: workflowDir,
                        isFolderBundle: true,
                        scriptRoot: workflowDir,
                        privateAgentDir,
                        privateSkillDir,
                        privateToolDir,
                        sourceKind,
                        contentRevision: hashParsedWorkflowBytes(realPath, bytes),
                    });
                    continue;
                }
                if (sourceKind === "custom-dir" && entry.isFile() && entry.name.endsWith(".toml")) {
                    const filePath = path.join(rootDir, entry.name);
                    const { data: workflow, bytes, realPath } = await parseTomlFileWithBytes(filePath, WorkflowDefinitionSchema);
                    register({
                        workflow,
                        filePath,
                        rootDir,
                        isFolderBundle: false,
                        sourceKind,
                        contentRevision: hashParsedWorkflowBytes(realPath, bytes),
                    });
                }
            }
        }
        const conflicts = new Map();
        if (this.workflowStore) {
            const lock = await this.workflowStore.readLock();
            const loadedNodeEntries = new Map();
            const loadLockNode = async (nodeKey, expectedId, activeStack = []) => {
                if (activeStack.includes(nodeKey)) {
                    throw new Error(`Ciclo detectado no lockfile de workflows (${[...activeStack, nodeKey].join(" -> ")}).`);
                }
                const existing = loadedNodeEntries.get(nodeKey);
                if (existing) {
                    if (expectedId && existing.workflow.id !== expectedId) {
                        throw new Error(`Lockfile inconsistente: esperado id "${expectedId}" no nó "${nodeKey}", encontrado "${existing.workflow.id}".`);
                    }
                    return existing;
                }
                const lockNode = lock.nodes[nodeKey];
                if (!lockNode) {
                    throw new Error(`Instalação corrompida no lockfile (${this.workflowStore.lockFilePath}): nó "${nodeKey}" ausente.`);
                }
                if (expectedId && lockNode.id !== expectedId) {
                    throw new Error(`Instalação corrompida no lockfile: aresta esperava "${expectedId}", mas nó "${nodeKey}" declara "${lockNode.id}".`);
                }
                const workflowDir = this.workflowStore.resolveNodeStorePath(lockNode);
                const dirStat = await lstat(workflowDir).catch(() => undefined);
                if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
                    throw new Error(`Workflow instalado "${lockNode.id}" (${nodeKey}) ausente ou corrompido em "${workflowDir}". Execute \`devx workflow update\` ou reinstale a raiz afetada.`);
                }
                await this.workflowStore.verifyNode(lockNode);
                const manifestPath = path.join(workflowDir, "workflow.toml");
                const manifestStat = await lstat(manifestPath).catch(() => undefined);
                if (!manifestStat || manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
                    throw new Error(`Manifesto ausente ou inseguro para workflow instalado "${lockNode.id}": "${manifestPath}".`);
                }
                const { data: workflow, bytes, realPath } = await parseTomlFileWithBytes(manifestPath, WorkflowDefinitionSchema);
                if (workflow.version !== lockNode.version ||
                    Object.keys(workflow.dependencies).length !== Object.keys(lockNode.deps).length ||
                    Object.entries(workflow.dependencies).some(([id, source]) => {
                        const edge = lockNode.deps[id];
                        return !edge || (edge.startsWith("builtin:") || source.trim().startsWith("builtin:")) && edge !== source.trim();
                    })) {
                    throw new Error(`Lockfile incompatível com o manifesto "${manifestPath}".`);
                }
                if (workflow.id !== lockNode.id) {
                    throw new Error(`Manifesto adulterado em "${manifestPath}": lock esperava "${lockNode.id}", encontrado "${workflow.id}".`);
                }
                const [privateAgentDir, privateSkillDir, privateToolDir] = await Promise.all([
                    probeSafeSubdir(workflowDir, "agents"),
                    probeSafeSubdir(workflowDir, "skills"),
                    probeSafeSubdir(workflowDir, "tools"),
                ]);
                const dependencyEntries = {};
                const nextStack = [...activeStack, nodeKey];
                for (const [depId, depTarget] of Object.entries(lockNode.deps).sort(([a], [b]) => a.localeCompare(b))) {
                    if (depTarget.startsWith("builtin:")) {
                        const builtinId = depTarget.slice("builtin:".length);
                        const builtinEntry = builtins.get(builtinId);
                        if (!builtinEntry) {
                            throw new Error(`Workflow instalado "${lockNode.id}" depende do built-in inexistente "${builtinId}".`);
                        }
                        dependencyEntries[depId] = builtinEntry;
                    }
                    else {
                        dependencyEntries[depId] = await loadLockNode(depTarget, depId, nextStack);
                    }
                }
                const resolved = {
                    workflow,
                    filePath: manifestPath,
                    rootDir: workflowDir,
                    isFolderBundle: true,
                    scriptRoot: workflowDir,
                    privateAgentDir,
                    privateSkillDir,
                    privateToolDir,
                    sourceKind: "installed",
                    nodeKey,
                    contentRevision: hashParsedWorkflowBytes(realPath, bytes),
                    dependencyEntries,
                };
                loadedNodeEntries.set(nodeKey, resolved);
                return resolved;
            };
            for (const [rootId, rootNodeKey] of Object.entries(lock.roots).sort(([a], [b]) => a.localeCompare(b))) {
                // O embutido prevalece. A raiz instalada fica fora do catálogo até ser removida.
                const conflict = builtins.has(rootId) ? rootId : this.workflowStore.findBuiltinConflict(lock, rootNodeKey);
                if (conflict) {
                    conflicts.set(rootId, conflict);
                    continue;
                }
                const entry = await loadLockNode(rootNodeKey, rootId);
                workflows.set(rootId, entry);
            }
        }
        this.builtins = builtins;
        this.workflows = workflows;
        this.conflicts = conflicts;
        this.scopedAgents.clear();
        this.scopedSkills.clear();
        this.scopedTools.clear();
        this.discovered = true;
    }
    async retainForRun(entry) {
        if (entry?.nodeKey)
            return this.workflowStore?.retainGraph(entry.nodeKey);
    }
    async ensureDiscovered() {
        if (!this.discovered) {
            await this.discover();
        }
    }
    list() {
        return Array.from(this.workflows.values())
            .map((entry) => entry.workflow)
            .sort((a, b) => a.id.localeCompare(b.id));
    }
    listEntries() {
        return Array.from(this.workflows.values()).sort((a, b) => a.workflow.id.localeCompare(b.workflow.id));
    }
    get(id) {
        return this.workflows.get(id)?.workflow;
    }
    getEntry(id) {
        return this.workflows.get(id);
    }
    getFilePath(id) {
        return this.workflows.get(id)?.filePath;
    }
    /**
     * Resolves a child workflow referenced by a `kind = "workflow"` stage.
     * Prefers exact edge resolution (`parentEntry.dependencyEntries`) when installed via lockfile,
     * supports `builtin:<id>` declarations, and falls back to active workflows by ID.
     */
    resolveChildWorkflowEntry(parentEntry, childWorkflowId) {
        const pinned = parentEntry?.dependencyEntries?.[childWorkflowId];
        if (pinned)
            return pinned;
        const depSpec = parentEntry?.workflow.dependencies?.[childWorkflowId];
        if (depSpec && depSpec.startsWith("builtin:")) {
            const targetId = depSpec.slice("builtin:".length);
            return (this.builtinDirs.size ? this.builtins : this.workflows).get(targetId);
        }
        if (parentEntry?.sourceKind === "installed")
            return this.builtins.get(childWorkflowId);
        return this.workflows.get(childWorkflowId);
    }
    /**
     * Checks recursively whether a workflow (or any composed descendant) contains
     * scripts or hooks. Auto-skip also checks interactive and routing stages.
     */
    workflowTreeHasScriptsOrHooks(entry, visited = new Set(), includeDecisions = false) {
        if (!entry)
            return false;
        const key = entry.nodeKey ?? entry.filePath ?? entry.workflow.id;
        if (visited.has(key))
            return false;
        visited.add(key);
        for (const stage of entry.workflow.stages) {
            // A preloaded report can satisfy the built-in verifier without starting its optional interview.
            const verifier = entry.sourceKind === "builtin" && entry.workflow.id === "verify-and-test" && stage.id === "test";
            if (stage.kind === "script" || stage.before.length > 0 || stage.after.length > 0 ||
                (includeDecisions && (!stage.gate_allow_skip || stage.on || (stage.ask_user && !verifier)))) {
                return true;
            }
            if (stage.kind === "workflow" && stage.workflow) {
                const child = this.resolveChildWorkflowEntry(entry, stage.workflow);
                if (this.workflowTreeHasScriptsOrHooks(child, visited, includeDecisions))
                    return true;
            }
        }
        return false;
    }
    /**
     * Lista as aprovações obrigatórias (gate_allow_skip = false) das etapas informadas e dos
     * sub-workflows delas, em qualquer profundidade, que podem abrir em alguma das complexidades.
     */
    findMandatoryApprovals(entry, stages, complexities, ancestors = []) {
        const found = [];
        const endings = [];
        for (const stage of stages) {
            const active = complexities.filter(level => !stage.when_complexity?.length || stage.when_complexity.includes(level));
            if (!active.length)
                continue;
            // Na raiz, "complete" encerra a execução e deixa pendentes as etapas seguintes.
            const bypasses = [...(ancestors.length ? endings : []), ...(stage.optional ? [stage.id] : [])];
            endings.push(...Object.entries(stage.on ?? {})
                .filter(([, target]) => target.trim() === "complete").map(([verdict]) => `${stage.id}=${verdict}`));
            if (!stage.gate_allow_skip)
                found.push({ path: stage.id, callPath: stage.id, stage, bypasses });
            const child = stage.kind === "workflow" ? this.resolveChildWorkflowEntry(entry, stage.workflow) : undefined;
            const key = child && (child.nodeKey ?? child.filePath ?? child.workflow.id);
            if (!child || !key || ancestors.includes(key) || ancestors.length >= MAX_WORKFLOW_DEPTH)
                continue;
            for (const nested of this.findMandatoryApprovals(child, child.workflow.stages, active, [...ancestors, key])) {
                found.push({ workflowId: child.workflow.id, ...nested, path: `${stage.id} › ${nested.path}`,
                    callPath: `${stage.id}/${child.workflow.id}/${nested.callPath}`,
                    bypasses: [...bypasses, ...nested.bypasses.map(place => `${stage.id}/${child.workflow.id}/${place}`)] });
            }
        }
        return found;
    }
    /**
     * Returns resource registries scoped to a workflow bundle.
     * When the workflow has no private resource directories, returns the shared base registries
     * directly so lazy caches and telemetry remain intact.
     */
    resolveScopedRegistries(entry, base) {
        if (!entry || !entry.isFolderBundle) {
            return base;
        }
        let agentRegistry = base.agentRegistry;
        if (entry.privateAgentDir) {
            const cacheKey = JSON.stringify([entry.privateAgentDir, base.agentRegistry.getDirectories()]);
            let scoped = this.scopedAgents.get(cacheKey);
            if (!scoped) {
                scoped = new AgentRegistry([...base.agentRegistry.getDirectories(), entry.privateAgentDir], entry.privateAgentDir);
                this.scopedAgents.set(cacheKey, scoped);
            }
            agentRegistry = scoped;
        }
        let skillRegistry = base.skillRegistry;
        if (entry.privateSkillDir) {
            const cacheKey = JSON.stringify([entry.privateSkillDir, base.skillRegistry.getDirectories()]);
            let scoped = this.scopedSkills.get(cacheKey);
            if (!scoped) {
                scoped = new SkillRegistry([...base.skillRegistry.getDirectories(), entry.privateSkillDir], entry.privateSkillDir);
                this.scopedSkills.set(cacheKey, scoped);
            }
            skillRegistry = scoped;
        }
        let toolRegistry = base.toolRegistry;
        if (entry.privateToolDir) {
            const baseDirs = base.toolRegistry?.getDirectories() ?? [];
            const baseScriptRoots = base.toolRegistry?.getScriptRootsByDir() ?? {};
            const cacheKey = JSON.stringify([entry.privateToolDir, entry.rootDir, baseDirs, baseScriptRoots]);
            let scoped = this.scopedTools.get(cacheKey);
            if (!scoped) {
                scoped = new ToolRegistry([...baseDirs, entry.privateToolDir], {
                    ...baseScriptRoots,
                    [entry.privateToolDir]: entry.rootDir,
                }, entry.privateToolDir);
                this.scopedTools.set(cacheKey, scoped);
            }
            toolRegistry = scoped;
        }
        return { agentRegistry, skillRegistry, toolRegistry };
    }
    /**
     * Validates that every agent, subagent, skill, custom tool, MCP server, and composed sub-workflow
     * referenced in a TOML workflow exists in the discovered registries — without eagerly loading full bodies!
     */
    async validateReferences(workflow, agentRegistry, skillRegistry, toolRegistry, options = {}) {
        await this.ensureDiscovered();
        const entry = options.entry ?? this.workflows.get(workflow.id);
        const nodeIdentity = entry?.nodeKey ?? entry?.filePath ?? workflow.id;
        const activeStack = options._activeStack ?? [nodeIdentity];
        const activeLabels = options._activeLabels ?? [workflow.id];
        const validatedNodes = options._validatedNodes ?? new Set();
        const depth = options._depth ?? 0;
        const prefix = options._pathPrefix ? `${options._pathPrefix} › ` : "";
        const scoped = this.resolveScopedRegistries(entry, {
            agentRegistry,
            skillRegistry,
            toolRegistry,
        });
        const scopedAgents = scoped.agentRegistry;
        const scopedSkills = scoped.skillRegistry;
        const scopedTools = scoped.toolRegistry;
        const mcpRegistry = options.mcpRegistry;
        await Promise.all([
            scopedAgents.ensureDiscovered(),
            scopedSkills.ensureDiscovered(),
            scopedTools?.ensureDiscovered(),
            mcpRegistry?.ensureDiscovered(),
        ]);
        const errors = [];
        if (entry?.privateToolDir && scopedTools) {
            for (const err of scopedTools.getDiscoveryErrors(entry.privateToolDir)) {
                errors.push(`${prefix}${err}`);
            }
        }
        for (const [index, stage] of workflow.stages.entries()) {
            // O schema só enxerga as etapas deste nível. Aqui os sub-workflows já podem ser resolvidos.
            const levels = ComplexitySchema.options.filter(level => !stage.when_complexity?.length || stage.when_complexity.includes(level));
            for (const [origin, target, first] of [
                ["por on_fail", stage.on_fail, index],
                ["por on_reject", stage.on_reject, index + 1],
                ...Object.entries(stage.on ?? {}).map(([verdict, to]) => [`do veredito "${verdict}"`, to.trim(), index + 1]),
            ]) {
                const targetIdx = workflow.stages.findIndex(item => item.id === target);
                const [blocked] = this.findMandatoryApprovals(entry, workflow.stages.slice(first, Math.max(first, targetIdx)), levels);
                if (blocked) {
                    errors.push(`${prefix}O salto ${origin} da etapa "${stage.id}" para "${target}" não pode ignorar a aprovação obrigatória "${blocked.path}".`);
                }
            }
            const scriptRoot = options.validateToolDefinitions || options.scriptsFrom ? entry?.scriptRoot ?? options.scriptsFrom : undefined;
            // No projeto, o script pode ser a saída declarada de uma etapa anterior, inclusive das que chamam este workflow.
            const priorOutputs = [...options._projectOutputs ?? [], ...workflow.stages.slice(0, index).flatMap(prior => prior.outputs.flatMap(output => output.path ? [path.normalize(output.path)] : []))];
            if (scriptRoot) {
                for (const item of [stage, ...stage.before, ...stage.after]) {
                    if (!item.script)
                        continue;
                    try {
                        await resolveScriptInvocation({ script: item.script, workingDirectory: scriptRoot });
                    }
                    catch (err) {
                        const missing = err?.code === "ENOENT";
                        // Um hook after também pode conferir a saída da própria etapa.
                        const ownOutput = stage.after.some(hook => hook === item) &&
                            stage.outputs.some(output => output.path && path.normalize(output.path) === path.normalize(item.script));
                        if (missing && !entry?.scriptRoot && (ownOutput || priorOutputs.includes(path.normalize(item.script))))
                            continue;
                        errors.push(`${prefix}Etapa "${stage.id}", script "${item.script}": ${missing ? `arquivo não encontrado em "${path.resolve(scriptRoot, item.script)}".` : err instanceof Error ? err.message : err}`);
                    }
                }
            }
            if (stage.kind === "script") {
                continue;
            }
            if (stage.kind === "parallel") {
                if (stage.before.length || stage.after.length || stage.command || stage.script ||
                    stage.ask_user || stage.subagents.length || stage.custom_tools.length || stage.mcp_servers.length) {
                    errors.push(`${prefix}Etapa paralela "${stage.id}" permite apenas branches de leitura.`);
                }
                const shouldValidateDefinitions = Boolean(options.validateToolDefinitions || options.validateMcpDefinitions);
                for (const branch of stage.branches) {
                    const bCtx = `${prefix}Etapa paralela "${stage.id}", branch "${branch.id}"`;
                    if (!scopedAgents.has(branch.agent)) {
                        errors.push(`${bCtx}: referencia um agente inexistente "${branch.agent}".`);
                    }
                    else {
                        try {
                            const agent = await scopedAgents.loadAgent(branch.agent, { stageId: stage.id });
                            if (!agent.tools || agent.tools.length === 0) {
                                errors.push(`${bCtx}, agente "${branch.agent}": branches paralelos exigem lista explícita "tools" apenas de leitura (${[...READ_ONLY_BUILTIN_TOOLS].join(", ")}).`);
                            }
                            else {
                                const disallowed = agent.tools.filter((t) => !READ_ONLY_BUILTIN_TOOLS.has(t));
                                if (disallowed.length > 0) {
                                    errors.push(`${bCtx}, agente "${branch.agent}": ferramentas não permitidas em branch paralelo somente leitura: ${disallowed.join(", ")}.`);
                                }
                            }
                            if (agent.custom_tools.length > 0) {
                                errors.push(`${bCtx}, agente "${branch.agent}": branches paralelos não permitem custom_tools herdados do agente (${agent.custom_tools.join(", ")}).`);
                            }
                            if (agent.mcp_servers.length > 0) {
                                errors.push(`${bCtx}, agente "${branch.agent}": branches paralelos não permitem mcp_servers herdados do agente (${agent.mcp_servers.join(", ")}).`);
                            }
                            for (const skill of agent.default_skills) {
                                if (!scopedSkills.has(skill))
                                    errors.push(`${bCtx}, agente "${branch.agent}": skill inexistente "${skill}".`);
                                else if (shouldValidateDefinitions)
                                    await scopedSkills.loadSkill(skill, { stageId: stage.id, trigger: "agent-default" });
                            }
                        }
                        catch (err) {
                            errors.push(`${bCtx}, agente "${branch.agent}": ${err instanceof Error ? err.message : err}`);
                        }
                    }
                    for (const skill of branch.skills) {
                        if (!scopedSkills.has(skill)) {
                            errors.push(`${bCtx}: referencia uma skill obrigatória inexistente "${skill}".`);
                        }
                    }
                    for (const optSkill of branch.optional_skills) {
                        if (!scopedSkills.has(optSkill)) {
                            errors.push(`${bCtx}: referencia uma skill opcional inexistente "${optSkill}".`);
                        }
                    }
                    if (shouldValidateDefinitions) {
                        for (const id of new Set([...branch.skills, ...branch.optional_skills])) {
                            if (!scopedSkills.has(id))
                                continue;
                            try {
                                await scopedSkills.loadSkill(id, { stageId: stage.id, trigger: "stage-required" });
                            }
                            catch (err) {
                                errors.push(`${bCtx}, skill "${id}": ${err instanceof Error ? err.message : err}`);
                            }
                        }
                    }
                }
                continue;
            }
            if (stage.kind === "workflow") {
                if (stage.for_each && options._inForEach) {
                    errors.push(`${prefix}A etapa "${stage.id}" declara for_each aninhado dentro de outro for_each, o que não é suportado.`);
                    continue;
                }
                const childId = stage.workflow;
                const childEntry = this.resolveChildWorkflowEntry(entry, childId);
                if (!childEntry) {
                    errors.push(`${prefix}A etapa "${stage.id}" referencia um sub-workflow inexistente "${childId}".`);
                    continue;
                }
                const childIdentity = childEntry.nodeKey ?? childEntry.filePath ?? childEntry.workflow.id;
                if (activeStack.includes(childIdentity)) {
                    const chain = [...activeLabels, childEntry.workflow.id].join(" -> ");
                    errors.push(`${prefix}Ciclo de workflows detectado na etapa "${stage.id}": ${chain}.`);
                    continue;
                }
                if (depth + 1 > MAX_WORKFLOW_DEPTH) {
                    errors.push(`${prefix}Profundidade máxima de sub-workflows (${MAX_WORKFLOW_DEPTH}) excedida na etapa "${stage.id}" ("${childId}").`);
                    continue;
                }
                // Validate that every exported output maps from an artifact produced by the child workflow.
                for (const out of stage.outputs) {
                    const sourceKey = out.from ?? out.key;
                    const producers = artifactProducers(childEntry.workflow.stages, sourceKey);
                    const missing = missingProducerComplexity(producers, sourceKey, stage);
                    if (!producers.length) {
                        errors.push(`${prefix}A etapa "${stage.id}" exporta "${out.key}" a partir de "${sourceKey}", mas o sub-workflow "${childId}" não produz esse artefato.`);
                    }
                    else if (out.required && missing) {
                        errors.push(`${prefix}A etapa "${stage.id}" exige a saída "${out.key}", mas o sub-workflow "${childId}" não garante "${sourceKey}" na complexidade "${missing}" (etapa opcional, condicional ou saída opcional). Defina required = false ou garanta a produção do artefato.`);
                    }
                }
                // The same node can be valid on a short branch and exceed the depth limit on another.
                const nextInForEach = Boolean(options._inForEach || stage.for_each);
                const validationKey = JSON.stringify([...activeStack, childIdentity, nextInForEach]);
                if (!validatedNodes.has(validationKey)) {
                    validatedNodes.add(validationKey);
                    const childCheck = await this.validateReferences(childEntry.workflow, agentRegistry, skillRegistry, toolRegistry, {
                        ...options,
                        entry: childEntry,
                        _activeStack: [...activeStack, childIdentity],
                        _activeLabels: [...activeLabels, childEntry.workflow.id],
                        _validatedNodes: validatedNodes,
                        _depth: depth + 1,
                        _pathPrefix: `${prefix}${stage.id} › ${childEntry.workflow.id}`,
                        _inForEach: nextInForEach,
                        _projectOutputs: priorOutputs,
                    });
                    errors.push(...childCheck.errors);
                }
                continue;
            }
            if (!stage.agent || !scopedAgents.has(stage.agent)) {
                errors.push(`${prefix}A etapa "${stage.id}" referencia um agente inexistente "${stage.agent ?? "(ausente)"}"`);
            }
            for (const sub of stage.subagents) {
                if (!scopedAgents.has(sub)) {
                    errors.push(`${prefix}A etapa "${stage.id}" referencia um subagente inexistente "${sub}"`);
                }
            }
            for (const skill of stage.skills) {
                if (!scopedSkills.has(skill)) {
                    errors.push(`${prefix}A etapa "${stage.id}" referencia uma skill obrigatória inexistente "${skill}"`);
                }
            }
            for (const optSkill of stage.optional_skills) {
                if (!scopedSkills.has(optSkill)) {
                    errors.push(`${prefix}A etapa "${stage.id}" referencia uma skill opcional inexistente "${optSkill}"`);
                }
            }
            const skillIds = new Set([...stage.skills, ...stage.optional_skills]);
            const toolIds = new Set(stage.custom_tools);
            const mcpIds = new Set(stage.mcp_servers);
            const shouldValidateDefinitions = Boolean(options.validateToolDefinitions || options.validateMcpDefinitions);
            // Only explicit CLI validation reads definitions. Running a workflow stays lazy.
            if (shouldValidateDefinitions) {
                for (const id of new Set([stage.agent, ...stage.subagents])) {
                    if (!id || !scopedAgents.has(id))
                        continue;
                    const context = `${prefix}Etapa "${stage.id}", agente "${id}"`;
                    try {
                        const agent = await scopedAgents.loadAgent(id, { stageId: stage.id });
                        for (const skill of agent.default_skills) {
                            skillIds.add(skill);
                            if (!scopedSkills.has(skill))
                                errors.push(`${context}: skill inexistente "${skill}".`);
                        }
                        if (id === stage.agent) {
                            for (const tool of agent.custom_tools)
                                toolIds.add(tool);
                            for (const server of agent.mcp_servers)
                                mcpIds.add(server);
                        }
                    }
                    catch (err) {
                        errors.push(`${context}: ${err instanceof Error ? err.message : err}`);
                    }
                }
            }
            if (shouldValidateDefinitions) {
                for (const id of skillIds) {
                    if (!scopedSkills.has(id))
                        continue;
                    try {
                        await scopedSkills.loadSkill(id, { stageId: stage.id, trigger: "stage-required" });
                    }
                    catch (err) {
                        errors.push(`${prefix}Etapa "${stage.id}", skill "${id}": ${err instanceof Error ? err.message : err}`);
                    }
                }
            }
            for (const toolId of toolIds) {
                const context = `${prefix}Etapa "${stage.id}", agente "${stage.agent}"`;
                const error = toolIdError(toolId);
                if (error) {
                    errors.push(`${context}: ${error}`);
                }
                else if (!scopedTools?.has(toolId)) {
                    errors.push(`${context}: tool customizada inexistente "${toolId}".`);
                }
                else if (options.validateToolDefinitions) {
                    try {
                        const tool = await scopedTools.loadTool(toolId, { stageId: stage.id });
                        const root = scopedTools.getScriptRoot(toolId);
                        if (root && tool.script)
                            await resolveScriptInvocation({ script: tool.script, workingDirectory: root });
                    }
                    catch (err) {
                        errors.push(`${context}, tool "${toolId}": ${err instanceof Error ? err.message : err}`);
                    }
                }
            }
            for (const mcpId of mcpIds) {
                const context = `${prefix}Etapa "${stage.id}", agente "${stage.agent}"`;
                if (!mcpRegistry?.has(mcpId)) {
                    errors.push(`${context}: servidor MCP inexistente "${mcpId}". Configure [mcp_servers.${mcpId}] em ~/.devx/config.toml ou .devx/config.toml e rode devx validate.`);
                }
                else if (options.validateMcpDefinitions) {
                    try {
                        await mcpRegistry.loadServer(mcpId, { stageId: stage.id });
                    }
                    catch (err) {
                        errors.push(`${context}: ${err instanceof Error ? err.message : err}`);
                    }
                }
            }
        }
        // Explicit validation also covers pinned dependencies not called by a stage.
        if (options.validateToolDefinitions && entry?.dependencyEntries) {
            for (const [id, child] of Object.entries(entry.dependencyEntries)) {
                if (workflow.stages.some((stage) => stage.workflow === id) || !child.nodeKey)
                    continue;
                const check = await this.validateReferences(child.workflow, agentRegistry, skillRegistry, toolRegistry, {
                    ...options,
                    entry: child,
                    _activeStack: [...activeStack, child.nodeKey],
                    _activeLabels: [...activeLabels, child.workflow.id],
                    _validatedNodes: validatedNodes,
                    _depth: depth + 1,
                    _pathPrefix: `${prefix}dependencies › ${id}`,
                });
                errors.push(...check.errors);
            }
        }
        return {
            valid: errors.length === 0,
            errors,
        };
    }
    /**
     * Adaptively picks the best TOML workflow for a task, or resolves an explicit workflow ID.
     */
    async selectWorkflow(task, options = {}) {
        await this.ensureDiscovered();
        const classified = options.complexityOverride
            ? { complexity: options.complexityOverride, reason: "Complexidade definida explicitamente" }
            : classifyTaskComplexity(task);
        if (options.workflowId) {
            const explicitEntry = this.getEntry(options.workflowId);
            if (!explicitEntry) {
                const conflict = this.conflicts.get(options.workflowId);
                if (conflict) {
                    throw new Error(`O workflow instalado "${options.workflowId}" depende de "${conflict}", ID que agora pertence a um workflow embutido do devx. Atualize-o com \`devx workflow update ${options.workflowId}\`, se a origem já tiver mudado, ou remova-o com \`devx workflow remove ${options.workflowId}\`.`);
                }
                const available = this.list()
                    .map((w) => w.id)
                    .join(", ");
                throw new Error(`Workflow desconhecido "${options.workflowId}". Disponíveis: ${available || "(nenhum)"}`);
            }
            return {
                workflow: explicitEntry.workflow,
                entry: explicitEntry,
                complexity: classified.complexity,
                reason: `Workflow selecionado explicitamente "${explicitEntry.workflow.id}"`,
            };
        }
        const candidates = this.list();
        if (candidates.length === 0) {
            throw new Error("Nenhum workflow TOML encontrado");
        }
        const auto = selectAutomaticWorkflow(candidates, task, classified.complexity);
        if (!auto.selected) {
            throw new Error("Nenhum workflow elegível para roteamento automático. Informe um workflow com --workflow <id>.");
        }
        const bestReason = auto.matchedKeywords.length > 0
            ? `${classified.reason}. Palavras-chave encontradas: ${auto.matchedKeywords.join(", ")}`
            : `${classified.reason}. Rota por complexidade "${classified.complexity}"`;
        return {
            workflow: auto.selected,
            entry: this.getEntry(auto.selected.id),
            complexity: classified.complexity,
            reason: bestReason,
        };
    }
}
//# sourceMappingURL=workflow-registry.js.map