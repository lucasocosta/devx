import { execFile } from "node:child_process";
import { access, constants, stat } from "node:fs/promises";
import path from "node:path";
import { loadDevxConfig } from "./config.js";
import { expandMcpEnvPlaceholders } from "./mcp-registry.js";
import { discoverProjectContext } from "./project-context.js";
import { isValidMcpUrl, MCP_ENV_PLACEHOLDER, } from "./schemas.js";
import { resolveScriptInvocation } from "./script-executor.js";
import { checkGitWorktreeReadiness } from "../sandbox/git-worktree-sandbox.js";
// Never copy raw diagnostics, commands, URLs or headers into a report.
function safeModelLabel(value) {
    return /^[a-zA-Z0-9_.-]+$/.test(value) ? value : "(personalizado)";
}
const RUNTIME_CHECK_TIMEOUT_MS = 10_000;
const NETWORK_CHECK_TIMEOUT_MS = 5_000;
export function extractReferencedEnvVars(definition) {
    const refs = [];
    const scan = (raw, field) => {
        if (!raw)
            return;
        const regex = new RegExp(MCP_ENV_PLACEHOLDER.source, "g");
        for (const match of raw.matchAll(regex)) {
            const varName = match[1];
            if (varName)
                refs.push({ varName, field });
        }
    };
    if ("url" in definition) {
        scan(definition.url, "url");
        for (const [k, v] of Object.entries(definition.headers)) {
            scan(v, `headers.${k}`);
        }
    }
    else {
        scan(definition.command, "command");
        definition.args.forEach((arg, idx) => scan(arg, `args[${idx}]`));
        for (const [k, v] of Object.entries(definition.env)) {
            scan(v, `env.${k}`);
        }
        scan(definition.working_directory, "working_directory");
    }
    return refs;
}
async function isExecutableFile(candidate) {
    try {
        const st = await stat(candidate);
        if (!st.isFile())
            return false;
        await access(candidate, process.platform === "win32" ? constants.F_OK : constants.X_OK);
        return true;
    }
    catch {
        return false;
    }
}
export async function findExecutableInPath(executable, workingDirectory, env = process.env) {
    const trimmed = executable.trim();
    if (!trimmed)
        return undefined;
    const isWin = process.platform === "win32";
    const envValue = (key) => isWin && env[key] === undefined
        ? env[Object.keys(env).find(name => name.toUpperCase() === key) ?? key]
        : env[key];
    const pathExts = isWin
        ? (envValue("PATHEXT") || ".EXE;.CMD;.BAT;.COM")
            .split(";")
            .map((e) => e.trim().toLowerCase())
            .filter(Boolean)
        : [""];
    const withExts = (base) => {
        if (!isWin)
            return [base];
        if (pathExts.includes(path.extname(base).toLowerCase()))
            return [base];
        return pathExts.map(ext => base + ext);
    };
    if (trimmed.includes("/") || trimmed.includes("\\")) {
        const resolved = path.resolve(workingDirectory, trimmed);
        for (const candidate of withExts(resolved)) {
            if (await isExecutableFile(candidate))
                return candidate;
        }
        return undefined;
    }
    const rawPath = envValue("PATH") ?? "";
    const dirs = rawPath ? rawPath.split(path.delimiter) : [];
    for (const dir of dirs) {
        for (const candidate of withExts(path.resolve(workingDirectory, isWin ? dir.replace(/^"|"$/g, "") : dir, trimmed))) {
            if (await isExecutableFile(candidate))
                return candidate;
        }
    }
    return undefined;
}
async function getGitVersion(env) {
    return new Promise((resolve) => {
        execFile("git", ["--version"], { env, timeout: 3000, maxBuffer: 4096, windowsHide: true }, (error, stdout) => resolve(error ? undefined : stdout.match(/^git version [0-9]+(?:\.[0-9]+)+/)?.[0]));
    });
}
async function collectWorkflowScope(deps, workflow, entry, acc, visited = new Set(), prefix = "") {
    const key = entry?.nodeKey ?? entry?.filePath ?? workflow.id;
    if (visited.has(key))
        return;
    visited.add(key);
    const scoped = deps.workflowRegistry.resolveScopedRegistries(entry, {
        agentRegistry: deps.agentRegistry,
        skillRegistry: deps.skillRegistry,
        toolRegistry: deps.toolRegistry,
    });
    await Promise.all([
        scoped.agentRegistry.ensureDiscovered(),
        scoped.toolRegistry?.ensureDiscovered(),
    ]);
    const scopePrefix = prefix ? `${prefix} › ` : `${workflow.id}:`;
    for (const stage of workflow.stages) {
        for (const [index, hook] of stage.before.entries()) {
            acc.scripts.push({
                label: `${scopePrefix}${stage.id} (hook before:${index + 1})`,
                script: hook.script,
                command: hook.command,
                scriptRoot: entry?.scriptRoot,
            });
        }
        for (const [index, hook] of stage.after.entries()) {
            acc.scripts.push({
                label: `${scopePrefix}${stage.id} (hook after:${index + 1})`,
                script: hook.script,
                command: hook.command,
                scriptRoot: entry?.scriptRoot,
            });
        }
        if (stage.kind === "script") {
            acc.scripts.push({
                label: `${scopePrefix}${stage.id} (script)`,
                script: stage.script,
                command: stage.command,
                scriptRoot: entry?.scriptRoot,
            });
            continue;
        }
        if (stage.kind === "parallel") {
            acc.usesAgents = true;
            continue;
        }
        if (stage.kind === "workflow" && stage.workflow) {
            const child = deps.workflowRegistry.resolveChildWorkflowEntry(entry, stage.workflow);
            if (child) {
                await collectWorkflowScope(deps, child.workflow, child, acc, visited, `${scopePrefix}${stage.id}/${child.workflow.id}`);
            }
            continue;
        }
        // kind === "agent"
        acc.usesAgents = true;
        for (const serverId of stage.mcp_servers)
            acc.mcpServerIds.add(serverId);
        // Mirror execution: subagents contribute skills, only the primary
        // agent and the stage contribute custom tools and MCP servers.
        const toolIds = new Set(stage.custom_tools);
        if (stage.agent && scoped.agentRegistry.has(stage.agent)) {
            try {
                const agent = await scoped.agentRegistry.loadAgent(stage.agent, {
                    stageId: stage.id, trigger: "stage-required",
                });
                for (const id of agent.mcp_servers)
                    acc.mcpServerIds.add(id);
                for (const id of agent.custom_tools)
                    toolIds.add(id);
            }
            catch {
                // validateReferences reports invalid agents and subagents.
            }
        }
        for (const toolId of toolIds) {
            if (scoped.toolRegistry?.has(toolId)) {
                try {
                    const toolDef = await scoped.toolRegistry.loadTool(toolId, {
                        stageId: stage.id,
                        trigger: "stage-required",
                    });
                    acc.scripts.push({
                        label: `${scopePrefix}${stage.id} (tool:${toolDef.id})`,
                        script: toolDef.script,
                        command: toolDef.command,
                        scriptRoot: scoped.toolRegistry.getScriptRoot(toolId),
                    });
                }
                catch {
                    // Reference validation handles broken tool files separately.
                }
            }
        }
    }
}
/** Raízes a atualizar por pasta ausente e a reinstalar por conteúdo alterado. */
function groupBrokenWorkflows(installed) {
    const nodes = new Map(installed.map((item) => [item.nodeKey, item]));
    const graph = (root) => {
        const found = new Set([root]);
        for (const item of found) {
            for (const target of Object.values(item.deps)) {
                const dep = nodes.get(target);
                if (dep)
                    found.add(dep);
            }
        }
        return [...found];
    };
    const absent = [];
    const altered = [];
    for (const root of installed.filter((item) => item.isRoot)) {
        if (root.builtinConflict)
            continue;
        if (graph(root).some((item) => item.altered))
            altered.push(root);
        else if (graph(root).some((item) => item.missing))
            absent.push(root);
    }
    return { absent, altered };
}
export async function runDoctor(deps) {
    const cwd = path.resolve(deps.workingDirectory);
    const homeDir = deps.homeDir ?? path.dirname(deps.workflowStore.devxHomeDir);
    const sourceEnv = deps.sourceEnv ?? process.env;
    const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
    const checks = [];
    // 1. Node.js & Git environment
    const nodeMajor = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);
    checks.push({
        category: "environment",
        id: "env.node",
        label: "Node.js",
        status: nodeMajor >= 22 ? "ok" : "error",
        message: nodeMajor >= 22
            ? `Node.js v${process.versions.node} (>= 22)`
            : `Node.js v${process.versions.node} abaixo do mínimo suportado (>= 22.0.0)`,
        ...(nodeMajor < 22 ? { hint: "Atualize para Node.js 22 ou superior." } : {}),
    });
    const gitVer = await getGitVersion(sourceEnv).catch(() => undefined);
    checks.push({
        category: "environment",
        id: "env.git",
        label: "Git",
        status: gitVer ? "ok" : deps.worktree ? "error" : "warn",
        message: gitVer ?? "Executável `git` não encontrado no PATH",
        ...(!gitVer
            ? {
                hint: deps.worktree
                    ? "Instale o Git para executar workflows com --worktree."
                    : "Instale o Git caso utilize `devx workflow add` ou `--worktree`.",
            }
            : {}),
    });
    if (gitVer || deps.worktree) {
        const wtReadiness = await checkGitWorktreeReadiness(cwd).catch(() => undefined);
        if (!wtReadiness && deps.worktree) {
            checks.push({ category: "environment", id: "env.worktree", label: "Worktree Git (--worktree)",
                status: "error", message: "Não foi possível verificar o estado da árvore Git." });
        }
        if (wtReadiness) {
            if (wtReadiness.isGitRepo && wtReadiness.hasHeadCommit && wtReadiness.isClean) {
                checks.push({
                    category: "environment",
                    id: "env.worktree",
                    label: "Worktree Git (--worktree)",
                    status: "ok",
                    message: `Repositório Git limpo (HEAD ${wtReadiness.headCommit?.slice(0, 8)}) — pronto para --worktree`,
                });
            }
            else if (deps.worktree) {
                checks.push({
                    category: "environment",
                    id: "env.worktree",
                    label: "Worktree Git (--worktree)",
                    status: "error",
                    message: wtReadiness.error ?? "Ambiente Git não está pronto para --worktree.",
                    hint: !wtReadiness.isGitRepo
                        ? "Inicialize um repositório Git (`git init`) ou execute sem `--worktree`."
                        : !wtReadiness.hasHeadCommit
                            ? "Crie um commit inicial (`git commit`) antes de usar `--worktree`."
                            : wtReadiness.dirtyCount === 0 ? "Execute o comando na raiz do repositório."
                                : "Faça `git commit` ou `git stash -u` para limpar a árvore antes de usar `--worktree`.",
                });
            }
            else if (wtReadiness.isGitRepo) {
                checks.push({
                    category: "environment",
                    id: "env.worktree",
                    label: "Worktree Git (--worktree)",
                    status: "warn",
                    message: !wtReadiness.hasHeadCommit
                        ? "Repositório Git sem commit inicial (necessário para --worktree)"
                        : !wtReadiness.dirtyCount ? wtReadiness.error ?? "Execute na raiz do repositório."
                            : `Árvore Git com ${wtReadiness.dirtyCount} alteração(ões) pendente(s) (necessita árvore limpa para --worktree)`,
                    hint: "Para usar `--worktree`, limpe a árvore com `git commit` ou `git stash -u`.",
                });
            }
        }
    }
    // 2. Config files (~/.devx/config.toml & <cwd>/.devx/config.toml)
    let loadedConfig;
    try {
        const cfg = await loadDevxConfig(cwd, homeDir);
        loadedConfig = cfg.config;
        const sourcesText = cfg.loadedFrom.length > 0 ? cfg.loadedFrom.join(", ") : "nenhum config.toml encontrado (usando padrões)";
        const ignoredLocal = cfg.ignoredLocalModelKeys ?? [];
        checks.push({
            category: "config",
            id: "config.toml",
            label: "Configuração (config.toml)",
            status: ignoredLocal.length > 0 ? "warn" : "ok",
            message: ignoredLocal.length > 0
                ? `Válida, mas chaves locais de modelo/esforço foram ignoradas (${ignoredLocal.join(", ")}) · modelo padrão global: ${safeModelLabel(cfg.config.default_model ?? "auto")} · esforço: ${cfg.config.default_reasoning_effort ?? "auto"}`
                : `Válida · modelo padrão: ${safeModelLabel(cfg.config.default_model ?? "auto")} · esforço: ${cfg.config.default_reasoning_effort ?? "auto"}`,
            details: [
                `Origens: ${sourcesText}`,
                ...(ignoredLocal.length > 0
                    ? [`Ignoradas em .devx/config.toml: ${ignoredLocal.join(", ")} (preferências de modelo e esforço são exclusivas de ~/.devx/config.toml)`]
                    : []),
            ],
            ...(ignoredLocal.length > 0
                ? {
                    hint: "Configure modelo e esforço globalmente em ~/.devx/config.toml (use `devx models set`, `devx models effort` ou `[Ctrl+P]` na TUI) e remova essas chaves de .devx/config.toml.",
                }
                : {}),
        });
    }
    catch {
        checks.push({
            category: "config",
            id: "config.toml",
            label: "Configuração (config.toml)",
            status: "error",
            message: "Configuração inválida ou ilegível.",
            hint: "Corrija a sintaxe ou chaves inválidas em ~/.devx/config.toml ou .devx/config.toml.",
        });
    }
    // 3. Global Workflow Store integrity
    try {
        const installed = await deps.workflowStore.list();
        const broken = installed.filter((item) => item.missing);
        const conflicts = installed.filter((item) => item.isRoot && item.builtinConflict);
        if (broken.length + conflicts.length > 0) {
            const { absent, altered } = groupBrokenWorkflows(installed);
            const command = (text) => `\`devx workflow ${text}\``;
            const hints = [
                ...(conflicts.length ? [`O workflow embutido prevalece. Remova o instalado: ${conflicts.map((r) => command(`remove ${r.id}`)).join(", ")}.`] : []),
                ...(absent.length ? [`Restaure as pastas ausentes: ${absent.map((r) => command(`update ${r.id}`)).join(", ")}.`] : []),
                ...(altered.length ? [`Para substituir o conteúdo alterado, remova e depois reinstale de uma origem confiável: ${[
                        ...altered.map((r) => command(`remove ${r.id}`)),
                        ...altered.map((r) => command(`add "${r.source}${r.ref ? `#${r.ref}` : ""}"`)),
                    ].join(", ")}.`] : []),
            ];
            checks.push({
                category: "workflows",
                id: "workflows.store",
                label: "Store global de workflows",
                status: broken.length ? "error" : "warn",
                message: [
                    ...(broken.length ? [`${broken.length} workflow(s) instalado(s) ausente(s) ou com integridade inválida`] : []),
                    ...(conflicts.length ? [`${conflicts.length} workflow(s) instalado(s) fora do catálogo por usar o ID de um embutido`] : []),
                ].join("; "),
                details: [...new Set([...broken, ...conflicts].map((b) => b.id))],
                hint: hints.join(" "),
            });
        }
        else {
            const roots = installed.filter((item) => item.isRoot).length;
            checks.push({
                category: "workflows",
                id: "workflows.store",
                label: "Store global de workflows",
                status: "ok",
                message: roots > 0
                    ? `${roots} workflow(s) instalado(s) íntegros em ${deps.workflowStore.devxHomeDir}`
                    : "Store íntegro (nenhum workflow externo instalado)",
            });
        }
    }
    catch {
        checks.push({
            category: "workflows",
            id: "workflows.store",
            label: "Store global de workflows",
            status: "error",
            message: "Não foi possível validar o store e o arquivo workflows.lock.toml.",
        });
    }
    // 4. Discover & validate workflows (target workflow or all)
    const configValid = loadedConfig !== undefined;
    const scopeInfo = { usesAgents: false, mcpServerIds: new Set(), scripts: [] };
    let scopeCollected = false;
    let discovered = false;
    try {
        await Promise.all([
            deps.workflowRegistry.discover(), deps.agentRegistry.discover(),
            deps.skillRegistry.discover(), deps.toolRegistry.discover(),
            configValid && deps.mcpRegistry.discover(),
        ]);
        discovered = true;
        const errors = deps.toolRegistry.getDiscoveryErrors().length +
            (configValid ? deps.mcpRegistry.getDiscoveryErrors().length : 0);
        if (errors) {
            checks.push({
                category: "workflows", id: "workflows.discovery", label: "Descoberta de tools e MCP",
                status: "error", message: `${errors} erro(s) ao descobrir definições locais/globais`,
            });
        }
        const target = deps.workflowId ? deps.workflowRegistry.getEntry(deps.workflowId) : undefined;
        const entries = deps.workflowId ? (target ? [target] : []) : deps.workflowRegistry.listEntries();
        const invalid = [];
        const visited = new Set();
        for (const entry of entries) {
            const result = await deps.workflowRegistry.validateReferences(entry.workflow, deps.agentRegistry, deps.skillRegistry, deps.toolRegistry, { validateToolDefinitions: true, mcpRegistry: configValid ? deps.mcpRegistry : undefined,
                validateMcpDefinitions: configValid, entry });
            if (!result.valid)
                invalid.push(`${entry.workflow.id}: ${result.errors.length} erro(s) de referência/definição`);
            await collectWorkflowScope(deps, entry.workflow, entry, scopeInfo, visited);
        }
        scopeCollected = entries.length > 0;
        const scopeValid = scopeCollected && !invalid.length;
        checks.push({
            category: "workflows",
            id: deps.workflowId ? `workflow.${deps.workflowId}` : "workflows.all",
            label: deps.workflowId ? `Workflow "${deps.workflowId}"` : "Workflows TOML",
            status: scopeValid ? "ok" : "error",
            message: !entries.length ? "Workflow não encontrado." : invalid.length
                ? "Referências inválidas. Revise os agentes, subagentes, skills, scripts, tools e MCP."
                : `${entries.length} workflow(s) validados sem erros`,
            ...(invalid.length ? { details: invalid } : {}),
        });
    }
    catch {
        checks.push({
            category: "workflows", id: "workflows.discovery", label: "Descoberta de workflows",
            status: "error", message: "Falha ao carregar workflows ou dependências. Verifique os manifestos e o store.",
        });
    }
    if (!deps.workflowId && configValid && discovered) {
        for (const id of deps.mcpRegistry.listAvailableIds())
            scopeInfo.mcpServerIds.add(id);
    }
    // 5. Automatic Project Context
    const noAgents = deps.workflowId && scopeCollected && !scopeInfo.usesAgents;
    const projectCtx = await discoverProjectContext(cwd, !configValid || noAgents ? { enabled: false } : loadedConfig?.project_context);
    if (!projectCtx.enabled) {
        checks.push({
            category: "context",
            id: "context.project",
            label: "Contexto do projeto",
            status: "ok",
            message: !configValid ? "Verificação ignorada por configuração inválida."
                : noAgents ? "Workflow sem agentes. Contexto não carregado."
                    : "Desativado via [project_context].enabled = false",
        });
    }
    else if (projectCtx.sources.length === 0 && projectCtx.skipped.length === 0) {
        checks.push({
            category: "context",
            id: "context.project",
            label: "Contexto do projeto",
            status: "ok",
            message: "Nenhum arquivo de instruções encontrado (opcional)",
            hint: "Crie AGENTS.md, .github/copilot-instructions.md ou .devx/instructions.md para injeção automática.",
        });
    }
    else {
        const anyTruncated = projectCtx.sources.some((s) => s.truncated);
        const hasSkipped = projectCtx.skipped.length > 0;
        const details = projectCtx.sources.map((s) => `${s.relativePath} (${s.chars} chars${s.truncated ? `, truncado de ${s.originalChars}` : ""})`);
        for (const sk of projectCtx.skipped) {
            details.push(`ignorado: ${sk.relativePath} — ${sk.reason}`);
        }
        checks.push({
            category: "context",
            id: "context.project",
            label: "Contexto do projeto",
            status: anyTruncated || hasSkipped ? "warn" : "ok",
            message: `${projectCtx.sources.length} ${projectCtx.sources.length === 1 ? "arquivo carregado" : "arquivos carregados"} (${projectCtx.totalChars}/${projectCtx.maxChars} chars)${hasSkipped ? ` · ${projectCtx.skipped.length} ignorado(s)` : ""}`,
            details,
            ...(anyTruncated
                ? { hint: "Ajuste [project_context].max_chars em .devx/config.toml se precisar de mais espaço." }
                : {}),
        });
    }
    // 6. MCP Servers (env vars without leaking values + executables + optional network probe)
    const mcpIds = Array.from(scopeInfo.mcpServerIds).sort();
    if (!configValid || !discovered || (deps.workflowId && !scopeCollected)) {
        checks.push({ category: "mcp", id: "mcp.skipped", label: "Servidores MCP", status: "warn",
            message: "Verificação ignorada por falha na configuração ou descoberta." });
    }
    else if (mcpIds.length === 0) {
        checks.push({
            category: "mcp",
            id: "mcp.none",
            label: "Servidores MCP",
            status: "ok",
            message: deps.workflowId
                ? `Workflow "${deps.workflowId}" não utiliza servidores MCP`
                : "Nenhum servidor MCP configurado",
        });
    }
    else {
        for (const serverId of mcpIds) {
            if (!deps.mcpRegistry.has(serverId)) {
                checks.push({
                    category: "mcp",
                    id: `mcp.${serverId}`,
                    label: `MCP "${serverId}"`,
                    status: "error",
                    message: `Servidor MCP "${serverId}" referenciado mas não configurado.`,
                    hint: "Declare [mcp_servers." + serverId + "] em ~/.devx/config.toml ou .devx/config.toml.",
                });
                continue;
            }
            let serverDef;
            try {
                serverDef = await deps.mcpRegistry.loadServer(serverId, {
                    stageId: "doctor",
                    trigger: "stage-required",
                });
            }
            catch {
                checks.push({
                    category: "mcp",
                    id: `mcp.${serverId}`,
                    label: `MCP "${serverId}"`,
                    status: "error",
                    message: "Definição MCP inválida ou ilegível.",
                });
                continue;
            }
            const envRefs = extractReferencedEnvVars(serverDef);
            const missingVars = Array.from(new Set(envRefs
                .filter((r) => !Object.hasOwn(sourceEnv, r.varName) || sourceEnv[r.varName] === undefined)
                .map((r) => r.varName)));
            if (missingVars.length > 0) {
                checks.push({
                    category: "mcp",
                    id: `mcp.${serverId}`,
                    label: `MCP "${serverId}" (${serverDef.type})`,
                    status: "error",
                    message: `Variáveis de ambiente ausentes: ${missingVars.join(", ")}`,
                    hint: `Exporte ${missingVars.join(", ")} no ambiente antes de executar (os valores nunca são exibidos pelo doctor).`,
                });
                continue;
            }
            if ("url" in serverDef) {
                let resolvedUrl;
                try {
                    resolvedUrl = expandMcpEnvPlaceholders(serverDef.url, serverId, "url", sourceEnv);
                }
                catch {
                    checks.push({
                        category: "mcp",
                        id: `mcp.${serverId}`,
                        label: `MCP "${serverId}" (${serverDef.type})`,
                        status: "error",
                        message: "Definição MCP inválida ou ilegível.",
                    });
                    continue;
                }
                if (!isValidMcpUrl(resolvedUrl)) {
                    checks.push({
                        category: "mcp",
                        id: `mcp.${serverId}`,
                        label: `MCP "${serverId}" (${serverDef.type})`,
                        status: "error",
                        message: "URL resolvida inválida (esperado http:// ou https://).",
                    });
                    continue;
                }
                if (deps.checkNetwork) {
                    const controller = new AbortController();
                    const timer = setTimeout(() => controller.abort(), NETWORK_CHECK_TIMEOUT_MS);
                    try {
                        const resp = await fetchImpl(resolvedUrl, {
                            method: "HEAD",
                            redirect: "manual",
                            signal: controller.signal,
                        });
                        checks.push({
                            category: "mcp",
                            id: `mcp.${serverId}`,
                            label: `MCP "${serverId}" (${serverDef.type})`,
                            status: resp.ok ? "ok" : "warn",
                            message: `Endpoint alcançável por HEAD (HTTP ${resp.status})`,
                            ...(!resp.ok ? { hint: resp.status >= 300 && resp.status < 400
                                    ? "Redirecionamento não seguido. Verifique a URL configurada."
                                    : "Houve resposta HTTP. O teste não envia cabeçalhos de autenticação nem valida o protocolo MCP." } : {}),
                        });
                    }
                    catch (err) {
                        const reason = err instanceof Error && err.name === "AbortError"
                            ? `tempo esgotado (${NETWORK_CHECK_TIMEOUT_MS}ms)`
                            : "falha de rede ou TLS";
                        checks.push({
                            category: "mcp",
                            id: `mcp.${serverId}`,
                            label: `MCP "${serverId}" (${serverDef.type})`,
                            status: "error",
                            message: `Falha ao conectar ao endpoint HTTP/SSE: ${reason}`,
                            hint: "Verifique se o servidor MCP está online, VPN/proxy e firewall.",
                        });
                    }
                    finally {
                        clearTimeout(timer);
                    }
                }
                else {
                    checks.push({
                        category: "mcp",
                        id: `mcp.${serverId}`,
                        label: `MCP "${serverId}" (${serverDef.type})`,
                        status: "ok",
                        message: `Configuração válida${envRefs.length > 0 ? ` · ${envRefs.length} variável(is) definida(s)` : ""} (use --check-network para testar conexão)`,
                    });
                }
            }
            else {
                const resolvedCmd = expandMcpEnvPlaceholders(serverDef.command, serverId, "command", sourceEnv).trim();
                const resolvedCwd = serverDef.working_directory
                    ? path.resolve(cwd, expandMcpEnvPlaceholders(serverDef.working_directory, serverId, "working_directory", sourceEnv))
                    : cwd;
                const validDir = await stat(resolvedCwd).then(st => st.isDirectory(), () => false);
                const pathEntry = Object.entries(serverDef.env).find(([key]) => process.platform === "win32" ? key.toUpperCase() === "PATH" : key === "PATH");
                const commandEnv = pathEntry
                    ? { ...sourceEnv, PATH: expandMcpEnvPlaceholders(pathEntry[1], serverId, "env.PATH", sourceEnv) }
                    : sourceEnv;
                const foundBin = validDir && await findExecutableInPath(resolvedCmd, resolvedCwd, commandEnv);
                if (!foundBin) {
                    checks.push({
                        category: "mcp",
                        id: `mcp.${serverId}`,
                        label: `MCP "${serverId}" (${serverDef.type})`,
                        status: "error",
                        message: validDir ? "Executável não encontrado no PATH ou diretório alvo." : "Diretório de trabalho inválido.",
                        hint: `Instale o executável ou informe o caminho completo em [mcp_servers.${serverId}].command.`,
                    });
                }
                else {
                    checks.push({
                        category: "mcp",
                        id: `mcp.${serverId}`,
                        label: `MCP "${serverId}" (${serverDef.type})`,
                        status: "ok",
                        message: `Executável encontrado${envRefs.length > 0 ? ` · ${envRefs.length} variável(is) definida(s)` : ""}`,
                    });
                }
            }
        }
    }
    // 7. Scripts, hooks, and custom tools executables
    if (scopeInfo.scripts.length > 0) {
        const scriptErrors = [];
        for (const item of scopeInfo.scripts) {
            try {
                const invocation = await resolveScriptInvocation({
                    script: item.script,
                    command: item.command,
                    workingDirectory: cwd,
                    scriptRoot: item.scriptRoot,
                });
                const binFound = await findExecutableInPath(invocation.bin, cwd, sourceEnv);
                if (!binFound) {
                    scriptErrors.push(`${item.label}: executável ou interpretador ausente ou sem permissão`);
                }
            }
            catch {
                scriptErrors.push(`${item.label}: script ausente, inseguro ou incompatível`);
            }
        }
        checks.push({
            category: "scripts",
            id: "scripts.executables",
            label: "Scripts, hooks e tools",
            status: scriptErrors.length === 0 ? "ok" : "error",
            message: scriptErrors.length === 0
                ? `${scopeInfo.scripts.length} script(s)/comando(s) prontos para execução`
                : `${scriptErrors.length} problema(s) em scripts/executáveis`,
            ...(scriptErrors.length > 0 ? { details: scriptErrors } : {}),
        });
    }
    // 8. Runtime / Copilot SDK auth & configured model check
    if (deps.mock) {
        checks.push({
            category: "runtime",
            id: "runtime.auth",
            label: "Runtime / Autenticação",
            status: "ok",
            message: `Modo simulado ativo (${deps.runtime.name}) — verificação remota ignorada`,
        });
    }
    else if (noAgents) {
        checks.push({
            category: "runtime",
            id: "runtime.auth",
            label: "Runtime / Autenticação",
            status: "ok",
            message: `Workflow "${deps.workflowId}" não utiliza agentes LLM — Copilot SDK não necessário`,
        });
    }
    else {
        let timer;
        try {
            const models = await Promise.race([
                Promise.resolve(deps.runtime.listModels?.() ?? []),
                new Promise((_resolve, reject) => {
                    timer = setTimeout(() => reject(new Error(`tempo esgotado (${RUNTIME_CHECK_TIMEOUT_MS}ms) ao consultar modelos`)), RUNTIME_CHECK_TIMEOUT_MS);
                }),
            ]);
            const configuredModels = [
                ...(loadedConfig?.default_model ? [loadedConfig.default_model] : []),
                ...Object.values(loadedConfig?.agent_models ?? {}),
            ];
            const availableIds = new Set(models.map((m) => m.id));
            const missingConfigured = models.length > 0
                ? Array.from(new Set(configuredModels.filter((m) => m !== "auto" && !availableIds.has(m))))
                : [];
            if (models.length === 0) {
                checks.push({ category: "runtime", id: "runtime.auth", label: "Runtime / Autenticação",
                    status: "warn", message: "Nenhum modelo disponível. Não foi possível confirmar a autenticação." });
            }
            else if (missingConfigured.length > 0) {
                checks.push({
                    category: "runtime",
                    id: "runtime.auth",
                    label: `Runtime (${deps.runtime.name})`,
                    status: "warn",
                    message: `Autenticado (${models.length} modelos), mas modelo(s) configurado(s) não aparecem no catálogo: ${missingConfigured.map(safeModelLabel).join(", ")}`,
                    hint: "Execute `devx models` para listar os IDs disponíveis na sua conta.",
                });
            }
            else {
                checks.push({
                    category: "runtime",
                    id: "runtime.auth",
                    label: `Runtime (${deps.runtime.name})`,
                    status: "ok",
                    message: `Conectado e autenticado (${models.length} ${models.length === 1 ? "modelo disponível" : "modelos disponíveis"})`,
                });
            }
        }
        catch {
            checks.push({
                category: "runtime",
                id: "runtime.auth",
                label: `Runtime (${deps.runtime.name})`,
                status: "error",
                message: "Falha ao validar runtime/autenticação.",
                hint: "Verifique a autenticação do GitHub Copilot CLI ou rode com --mock para testes offline.",
            });
        }
        finally {
            if (timer)
                clearTimeout(timer);
            await deps.runtime.stop?.().catch(() => { });
        }
    }
    // 9. Session History store
    if (deps.sessionStore) {
        try {
            const legacy = await deps.sessionStore.migrateLegacy({ dryRun: true });
            const unreadable = await deps.sessionStore.listUnreadable();
            if (legacy.failed.length && !unreadable.length)
                throw new Error("Registros legados inválidos.");
            const conflicts = (await deps.sessionStore.listConflicts()).map((name) => `Cópia divergente preservada: ${name}`);
            const sessions = legacy.migrated.length || unreadable.length ? 0 : await deps.sessionStore.inspectIndex(cwd);
            checks.push(unreadable.length ? {
                category: "sessions",
                id: "sessions.store",
                label: "Histórico de sessões",
                status: "warn",
                message: `${unreadable.length} registro(s) de sessão não podem ser lidos e ficam fora do histórico. Nenhum foi excluído.`,
                details: [...unreadable, ...conflicts],
                hint: `Verifique os arquivos em ${deps.sessionStore.sessionsDir} ou exclua com \`devx history delete <id>\`.`,
            } : {
                category: "sessions",
                id: "sessions.store",
                label: "Histórico de sessões",
                // A conversão é automática e as sessões continuam legíveis: não há problema a resolver.
                status: "ok",
                message: legacy.migrated.length
                    ? `${legacy.migrated.length} sessão(ões) em JSON serão convertidas para JSON Lines no próximo uso do histórico ou com \`devx history migrate\` em ${deps.sessionStore.sessionsDir}`
                    : `${sessions} sessão(ões) registrada(s) para este projeto em ${deps.sessionStore.sessionsDir}`,
                ...(conflicts.length ? { details: conflicts } : {}),
                ...(legacy.migrated.length ? {
                    hint: "Versões até a 1.2.1 não leem sessões convertidas. Copie a pasta antes se precisar voltar de versão.",
                } : {}),
            });
        }
        catch {
            checks.push({
                category: "sessions",
                id: "sessions.store",
                label: "Histórico de sessões",
                status: "warn",
                message: "Histórico ou índice de sessões inválido ou ilegível.",
            });
        }
    }
    const summary = { ok: 0, warn: 0, error: 0 };
    for (const item of checks) {
        summary[item.status] += 1;
    }
    return {
        ...(deps.cliName ? { cliName: deps.cliName } : {}),
        ...(deps.version ? { version: deps.version } : {}),
        ok: summary.error === 0,
        workingDirectory: cwd,
        ...(deps.workflowId ? { workflowId: deps.workflowId } : {}),
        checkedAt: new Date().toISOString(),
        summary,
        checks: deps.cliName ? checks.map(item => item.hint
            ? { ...item, hint: item.hint.replaceAll("`devx ", () => "`" + deps.cliName + " ") }
            : item) : checks,
    };
}
export function formatDoctorReportCli(report) {
    const scope = report.workflowId
        ? `${report.workingDirectory} (workflow: ${report.workflowId})`
        : report.workingDirectory;
    const app = (report.cliName ?? "devx") + (report.version ? ` v${report.version}` : "");
    const lines = [`Diagnóstico ${app} (${scope}):`];
    for (const check of report.checks) {
        const icon = check.status === "ok" ? "✓" : check.status === "warn" ? "!" : "✗";
        lines.push(`  ${icon} ${check.label}: ${check.message}`);
        if (check.details && check.details.length > 0) {
            for (const detail of check.details) {
                lines.push(`      - ${detail}`);
            }
        }
        if (check.hint) {
            lines.push(`      Dica: ${check.hint}`);
        }
    }
    const statusText = report.ok ? "Pronto para executar" : "Problemas encontrados antes da execução";
    lines.push("", `Resumo: ${statusText} (${report.summary.ok} ok · ${report.summary.warn} avisos · ${report.summary.error} erros)`);
    return lines.map(line => line.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")).join("\n");
}
//# sourceMappingURL=doctor.js.map