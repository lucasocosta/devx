import { redactSecrets } from "../core/redact.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { CopilotClient, RuntimeConnection, defineTool, } from "@microsoft/copilot-sdk";
import { buildSanitizedEnv } from "../core/script-executor.js";
import { toSdkAttachments } from "../core/attachments.js";
import { normalizeElicitationSchema, validateElicitationResponse } from "../core/elicitation.js";
import { READ_ONLY_BUILTIN_TOOLS, } from "../core/schemas.js";
import { createSdkPermissionHandler, PermissionSessionMemory, SecretFilter, describeSdkPermissionRequest, resolvePermissionPolicy, } from "../core/permissions.js";
import { extractLegacyStatus } from "../core/verdict.js";
import { resolveMcpServerForSdk } from "../core/mcp-registry.js";
import { LocalScriptExecutor } from "../core/script-executor.js";
import { buildToolJsonSchema, toolIdError, validateToolArguments } from "../core/tool-registry.js";
const execFileAsync = promisify(execFile);
function countUnifiedDiffLines(diffText) {
    let insertions = 0;
    let deletions = 0;
    for (const line of diffText.split(/\r?\n/)) {
        if (line.startsWith("+++") || line.startsWith("---"))
            continue;
        if (line.startsWith("+"))
            insertions += 1;
        else if (line.startsWith("-"))
            deletions += 1;
    }
    return { insertions, deletions };
}
async function collectGitUnstagedFallback(workingDirectory, unavailableReason) {
    try {
        const env = buildSanitizedEnv([], { GIT_TERMINAL_PROMPT: "0" });
        const [numstatRes, statRes] = await Promise.all([
            execFileAsync("git", ["-c", "core.fsmonitor=false", "diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--numstat", "-z"], { cwd: workingDirectory, env, timeout: 4_000, encoding: "utf8" }),
            execFileAsync("git", ["-c", "core.fsmonitor=false", "-c", "core.quotePath=false", "diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--stat"], { cwd: workingDirectory, env, timeout: 4_000, encoding: "utf8" }),
        ]);
        const files = [];
        let insertions = 0;
        let deletions = 0;
        for (const line of numstatRes.stdout.split("\0")) {
            const parts = line.split("\t");
            if (parts.length < 3)
                continue;
            const ins = parts[0] === "-" ? 0 : Number.parseInt(parts[0], 10) || 0;
            const del = parts[1] === "-" ? 0 : Number.parseInt(parts[1], 10) || 0;
            insertions += ins;
            deletions += del;
            files.push({ path: parts.slice(2).join("\t"), changeType: parts[0] === "-" ? "binary" : "modified" });
        }
        const statText = statRes.stdout.trim() ||
            (files.length === 0
                ? "Nenhuma alteração unstaged detectada."
                : `${files.length} arquivo(s), +${insertions} -${deletions}`);
        return {
            source: "git-unstaged-fallback",
            filesChanged: files.length,
            insertions,
            deletions,
            statText,
            files,
            ...(unavailableReason ? { unavailableReason } : {}),
        };
    }
    catch {
        return undefined;
    }
}
async function collectSessionChangePreview(session, workingDirectory) {
    let timer;
    try {
        const workspaces = session.rpc?.workspaces;
        if (typeof workspaces?.diff === "function") {
            const sdkResult = await Promise.race([
                workspaces.diff({ mode: "session" }),
                new Promise((_, reject) => {
                    timer = setTimeout(() => reject(new Error("Tempo esgotado ao consultar workspaces.diff")), 4_000);
                }),
            ]);
            if (sdkResult && !sdkResult.isFallback && sdkResult.mode === "session") {
                const changes = Array.isArray(sdkResult.changes) ? sdkResult.changes : [];
                let insertions = 0;
                let deletions = 0;
                const files = changes.map((c) => {
                    const counts = countUnifiedDiffLines(c.diff ?? "");
                    insertions += counts.insertions;
                    deletions += counts.deletions;
                    return { path: c.path, changeType: c.changeType ?? "modified" };
                });
                const statText = files.length === 0
                    ? "Nenhuma alteração rastreada pelo SDK nesta sessão."
                    : `${files.length} ${files.length === 1 ? "arquivo alterado" : "arquivos alterados"}, +${insertions} -${deletions} (SDK experimental)`;
                return {
                    source: "sdk-experimental",
                    filesChanged: files.length,
                    insertions,
                    deletions,
                    statText,
                    files,
                };
            }
            return await collectGitUnstagedFallback(workingDirectory, sdkResult?.unavailableReason ?? "sdk-diff-fallback");
        }
    }
    catch {
        return await collectGitUnstagedFallback(workingDirectory, "sdk-diff-indisponível");
    }
    finally {
        clearTimeout(timer);
    }
    return await collectGitUnstagedFallback(workingDirectory, "sdk-workspaces-diff-indisponivel");
}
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
const PROXY_ENV_KEYS = new Set([
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
]);
function hasUrlCredentials(raw) {
    const value = raw.trim();
    if (!value)
        return false;
    try {
        const parsed = new URL(value.includes("://") ? value : `http://${value}`);
        if (parsed.username || parsed.password)
            return true;
    }
    catch {
        // fallback conservador para URLs parcialmente malformadas com user:pass@host
        if (/^[^/\s]*:\/\/[^/\s@]*@/.test(value) || /^[^/\s@]+:[^/\s@]*@/.test(value)) {
            return true;
        }
    }
    return false;
}
/**
 * Variáveis de ambiente adicionais (não-secretas) necessárias para o runtime do Copilot SDK
 * operar com keyring do SO, proxy corporativo sem credenciais embutidas, certificados CA e terminal,
 * sem vazar segredos do processo pai (como JIRA_*, GH_TOKEN, GITHUB_TOKEN, AWS_*, DATABASE_URL, etc.).
 */
const COPILOT_SAFE_RUNTIME_ENV_KEYS = [
    "XDG_CONFIG_HOME",
    "XDG_CACHE_HOME",
    "XDG_DATA_HOME",
    "XDG_STATE_HOME",
    "XDG_RUNTIME_DIR",
    "DBUS_SESSION_BUS_ADDRESS",
    "GNOME_KEYRING_CONTROL",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "TERM",
    "COLORTERM",
    "NO_COLOR",
    "FORCE_COLOR",
    "CI",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "no_proxy",
    "all_proxy",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "NODE_EXTRA_CA_CERTS",
    "REQUESTS_CA_BUNDLE",
    "CURL_CA_BUNDLE",
    "GIT_SSL_CAINFO",
    "COPILOT_HOME",
    "COPILOT_CACHE_HOME",
    "COPILOT_API_URL",
    "COPILOT_CLI_PATH",
    "PROGRAMDATA",
    "PROGRAMFILES",
    "PROGRAMW6432",
    "SYSTEMDRIVE",
];
export function buildCopilotRuntimeEnv(allowEnv = [], sourceEnv = process.env) {
    const isWin = process.platform === "win32";
    const explicitAllow = new Set(allowEnv.map((k) => (isWin ? k.toUpperCase() : k)));
    const blockedProxyKeys = [];
    for (const [key, value] of Object.entries(sourceEnv)) {
        if (typeof value !== "string" || !value.trim())
            continue;
        const isProxy = PROXY_ENV_KEYS.has(key) || PROXY_ENV_KEYS.has(key.toUpperCase());
        if (!isProxy)
            continue;
        const normalizedKey = isWin ? key.toUpperCase() : key;
        if (hasUrlCredentials(value) && !explicitAllow.has(normalizedKey)) {
            blockedProxyKeys.push(key);
        }
    }
    if (blockedProxyKeys.length > 0) {
        throw new Error(`Variável(is) de proxy com credenciais embutidas detectada(s) (${blockedProxyKeys.join(", ")}). Para evitar exposição de senha às ferramentas shell do SDK, use um proxy local sem credenciais na URL ou autorize explicitamente em allowEnv.`);
    }
    return buildSanitizedEnv([...COPILOT_SAFE_RUNTIME_ENV_KEYS, ...allowEnv], { GIT_TERMINAL_PROMPT: "0" }, sourceEnv);
}
export function buildCopilotClientOptions(options = {}) {
    const sourceEnv = options.sourceEnv ?? process.env;
    const base = options.clientOptions
        ? { ...options.clientOptions }
        : { mode: "coding-agent" };
    if (!base.runtime) {
        const cliPath = sourceEnv.COPILOT_CLI_PATH?.trim() || undefined;
        base.runtime = RuntimeConnection.forSpawnedStdio({
            env: buildCopilotRuntimeEnv(options.allowEnv, sourceEnv),
            ...(cliPath ? { path: cliPath } : {}),
        });
    }
    else if ((base.runtime.kind === "spawned-stdio" || base.runtime.kind === "spawned-tcp") &&
        base.runtime.env === undefined) {
        // Processo próprio sem env explícito: aplica a mesma sanitização preservando path/args/port
        base.runtime = {
            ...base.runtime,
            env: buildCopilotRuntimeEnv(options.allowEnv, sourceEnv),
        };
    }
    const isAttachedTcp = base.runtime.kind === "tcp";
    const copilotToken = sourceEnv.COPILOT_GITHUB_TOKEN?.trim();
    const hasExplicitIdentity = Boolean(base.github && ("token" in base.github ? base.github.token : undefined));
    if (!isAttachedTcp && !hasExplicitIdentity && copilotToken) {
        base.github = { ...(base.github ?? {}), token: copilotToken };
    }
    return base;
}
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
            if (!signal?.aborted && ctx.authorize && !await ctx.authorize(invocation, validation.value)) {
                const message = `Permissão negada para a ferramenta "${tool.id}".`;
                return { resultType: "failure", textResultForLlm: message, error: message };
            }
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
            const secrets = new SecretFilter(ctx.secretEnv);
            secrets.collect({}, tool.env);
            try {
                const res = secrets.payload(await ctx.scriptExecutor.execute({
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
                }));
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
                const message = secrets.redact(err instanceof Error ? err.message : String(err));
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
            if (tool.id === "ask_user")
                throw new Error("O nome ask_user é reservado à ferramenta nativa.");
            if (seenToolIds.has(tool.id))
                continue;
            seenToolIds.add(tool.id);
            customTools.push(tool);
        }
    }
    // The SDK may invoke a tool without a prior permission callback. Consume
    // approvals only for the matching call, otherwise authorize at execution.
    const approvedToolCalls = new Map();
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
            secretEnv: request.permissionPolicy?.secret_env,
            authorize: async (invocation, args) => {
                const id = invocation?.toolCallId;
                if (id && approvedToolCalls.get(id) === tool.id) {
                    approvedToolCalls.delete(id);
                    return true;
                }
                const decision = await effectivePermissionHandler({
                    kind: "custom-tool", toolName: tool.id, toolDescription: tool.description, args: args,
                }, { sessionId: invocation?.sessionId ?? "" });
                return (decision.kind === "attributed" ? decision.result : decision).kind === "approved";
            },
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
            agent.tools = agent.tools.filter(name => name !== "ask_user" && name !== "builtin:ask_user");
    }
    const askUserMode = request.askUserMode ?? "legacy";
    const hasLegacyAskUser = (!readOnlyStrict || request.readOnlyAllowAskUser) && Boolean(request.askUser && askUserMode === "legacy" && request.onUserInputRequest);
    const hasElicitationAskUser = (!readOnlyStrict || request.readOnlyAllowAskUser) && Boolean(request.askUser && askUserMode === "elicitation" && request.onElicitationRequest);
    let readOnlyAllowedTools;
    if (readOnlyStrict) {
        const baseAllowed = (primaryAgentConfig.tools ?? []).filter((name) => READ_ONLY_BUILTIN_TOOLS.has(name));
        if (!baseAllowed.length)
            throw new Error("Branch somente leitura exige ferramentas de leitura explícitas.");
        readOnlyAllowedTools = Array.from(new Set([...baseAllowed, ...(hasLegacyAskUser || hasElicitationAskUser ? ["ask_user"] : [])]));
        primaryAgentConfig.tools = [...readOnlyAllowedTools];
    }
    else if ((hasLegacyAskUser || hasElicitationAskUser) && Array.isArray(primaryAgentConfig.tools)) {
        primaryAgentConfig.tools = Array.from(new Set([...primaryAgentConfig.tools, "ask_user"]));
    }
    let sdkUserInputHandler;
    if (hasLegacyAskUser && request.onUserInputRequest) {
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
    let sdkElicitationHandler;
    if (hasElicitationAskUser && request.onElicitationRequest) {
        const callback = request.onElicitationRequest;
        sdkElicitationHandler = async (context) => {
            if (context.url !== undefined || (context.mode && context.mode !== "form"))
                return { action: "decline" };
            const res = await callback({
                message: context.message,
                requestedSchema: context.requestedSchema,
                mode: context.mode,
                elicitationSource: context.elicitationSource,
                requestId: context.requestId,
            });
            const checked = validateElicitationResponse(normalizeElicitationSchema(context.requestedSchema), res);
            if (!checked.ok)
                throw new Error(checked.error);
            return checked.action === "accept"
                ? { action: checked.action, content: checked.content }
                : { action: checked.action === "defer" ? "cancel" : checked.action };
        };
    }
    let sdkShellAuthHandler;
    if (!readOnlyStrict && request.onShellAuthenticationRequest) {
        const callback = request.onShellAuthenticationRequest;
        sdkShellAuthHandler = async (sdkReq, invocation) => {
            if (invocation.signal.aborted || request.signal?.aborted)
                return { action: "cancel" };
            try {
                const answer = await callback({
                    requestId: sdkReq.requestId,
                    program: sdkReq.program,
                    prompt: sdkReq.prompt,
                    inputKind: sdkReq.inputKind,
                    command: sdkReq.command,
                    cwd: sdkReq.cwd,
                    signal: combineAbortSignals(invocation.signal, request.signal),
                });
                if (invocation.signal.aborted || request.signal?.aborted ||
                    (sdkReq.inputKind === "confirm" && answer.action === "accept" && answer.value !== "yes")) {
                    return { action: "cancel" };
                }
                return answer;
            }
            catch {
                return { action: "cancel" };
            }
        };
    }
    const fallbackPolicyHandler = createSdkPermissionHandler({
        isAutopilotEnabled: request.isAutopilotEnabled,
        policy: resolvePermissionPolicy(request.permissionPolicy, request.sandbox.workingDirectory, "ask"),
        memory: new PermissionSessionMemory(),
        context: {
            workflowId: request.workflowId,
            stageId: request.stageId,
            stageTitle: request.stageId,
            agentId: request.agent.id,
            attempt: request.attempt,
        },
        interactive: false,
    });
    const effectivePermissionHandler = readOnlyStrict
        ? (permReq, invocation) => {
            if (permReq.kind !== "read" || !permReq.path)
                return { kind: "denied-by-rules", rules: [] };
            const descriptor = describeSdkPermissionRequest(permReq, invocation, request.sandbox.workingDirectory);
            if (descriptor.withinWorkspaceRead && !descriptor.managedApprovalRequired) {
                return fallbackPolicyHandler(permReq, invocation);
            }
            return { kind: "denied-by-rules", rules: [] };
        }
        : (request.permissionHandler ?? options.permissionHandler ?? fallbackPolicyHandler);
    const sdkSandboxConfig = request.sandboxConfig && request.sandboxConfig.mode !== "off"
        ? {
            enabled: true,
            addCurrentWorkingDirectory: true,
            sandboxMcpServers: request.sandboxConfig.sandboxMcpServers,
        }
        : undefined;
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
        ...(request.trackFileChanges ? { filesystem: { trackFileChanges: true } } : {}),
        workingDirectory: request.sandbox.workingDirectory,
        enableConfigDiscovery: false,
        agents: {
            definitions: [primaryAgentConfig, ...effectiveSubagentConfigs],
            selected: request.agent.id,
            includedBuiltinAgents: [],
        },
        tools: {
            ...sessionTools,
            ...(!readOnlyStrict && !hasLegacyAskUser && !hasElicitationAskUser ? { excludedTools: ["builtin:ask_user"] } : {}),
        },
        skills: {
            enabled: true,
            includedBuiltinSkills: [],
            provider: request.skillProvider,
        },
        permissions: {
            mode: "manual",
            onRequest: async (permission, invocation) => {
                const decision = await effectivePermissionHandler(permission, invocation);
                if (permission.kind === "custom-tool" && permission.toolCallId) {
                    approvedToolCalls.delete(permission.toolCallId);
                    if ((decision.kind === "attributed" ? decision.result : decision).kind === "approved") {
                        approvedToolCalls.set(permission.toolCallId, permission.toolName);
                    }
                }
                // The native host expects decision kinds, not legacy denial event names.
                const result = decision.kind === "attributed" ? decision.result : decision;
                if (result.kind.startsWith("denied-")) {
                    const rejected = { kind: "reject" };
                    return decision.kind === "attributed" ? { ...decision, result: rejected } : rejected;
                }
                return decision;
            },
            ...(sdkSandboxConfig ? { sandbox: sdkSandboxConfig } : {}),
        },
        ...(readOnlyToolSet || sdkUserInputHandler || sdkElicitationHandler
            ? {
                hooks: {
                    handlers: {
                        onPreToolUse(input, invocation) {
                            const tool = input.toolName.replace(/^builtin:/, "");
                            // The SDK exposes grep as rg in pre-tool events.
                            if (readOnlyToolSet && !readOnlyToolSet.has(tool === "rg" ? "grep" : tool))
                                return { permissionDecision: "deny" };
                            if (tool === "ask_user" && (input.agentId || input.parentAgentId || input.sessionId !== invocation.sessionId)) {
                                return { permissionDecision: "deny" };
                            }
                        },
                    },
                },
            }
            : {}),
        ...(sdkUserInputHandler || sdkElicitationHandler || sdkShellAuthHandler
            ? {
                interaction: {
                    ...(sdkElicitationHandler
                        ? {
                            askUserVariant: "elicitation",
                            onElicitationRequest: sdkElicitationHandler,
                            ...(sdkUserInputHandler ? { onUserInputRequest: sdkUserInputHandler } : {}),
                        }
                        : sdkUserInputHandler
                            ? { askUserVariant: "legacy", onUserInputRequest: sdkUserInputHandler }
                            : {}),
                    ...(sdkShellAuthHandler ? { onShellAuthenticationRequest: sdkShellAuthHandler } : {}),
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
                sdkUserInputHandler || sdkElicitationHandler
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
/** Espera a sessão até a interrupção. Se o SDK ainda a entregar depois disso, desconecta. */
async function openSession(opening, interrupted) {
    try {
        return await Promise.race([opening, interrupted]);
    }
    catch (error) {
        void Promise.resolve(opening).then(session => session.disconnect()).catch(() => { });
        throw error;
    }
}
function stageTimeout() {
    const ms = Number(process.env.DEVX_STAGE_TIMEOUT_MS);
    return Number.isSafeInteger(ms) && ms > 0 && ms <= 2_147_483_647 ? ms : 600_000;
}
/** Iniciar o cliente ou listar modelos leva segundos; sem limite, uma falha do SDK prenderia a execução e stop(). */
const CONNECTION_TIMEOUT_MS = 60_000;
/** Depois de stop(), quanto ainda se espera por uma dessas chamadas. */
const CLOSING_GRACE_MS = 5_000;
async function limitConnection(call, action, closing) {
    let timer;
    let expire;
    const expired = new Promise((_, reject) => {
        expire = () => reject(new Error(`O Copilot não respondeu a tempo ao ${action}.`));
    });
    const arm = (ms) => {
        clearTimeout(timer);
        timer = setTimeout(expire, ms);
    };
    const close = () => arm(CLOSING_GRACE_MS);
    arm(closing.aborted ? CLOSING_GRACE_MS : CONNECTION_TIMEOUT_MS);
    closing.addEventListener("abort", close, { once: true });
    try {
        return await Promise.race([call, expired]);
    }
    finally {
        clearTimeout(timer);
        closing.removeEventListener("abort", close);
    }
}
export class CopilotSdkRuntime {
    name = "copilot-sdk-2.0";
    options;
    client;
    stopping;
    /** Abortado por stop() para liberar criações de sessão pendentes. */
    closing = new AbortController();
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
            : new CopilotClient(buildCopilotClientOptions(this.options));
        try {
            await limitConnection(client.start(), "iniciar", this.closing.signal);
            return client;
        }
        catch (error) {
            // stop() cancela a inicialização, mas também pode ficar à espera dela.
            await limitConnection(client.stop(), "encerrar", AbortSignal.abort()).catch(() => {
                void Promise.resolve(client.forceStop?.()).catch(() => { });
            });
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
        const models = await this.withClient((client) => limitConnection(client.listModels(), "listar modelos", this.closing.signal));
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
    async executeStage(request) {
        const tokens = new Map();
        for (const [id, def] of Object.entries(request.readOnlyStrict ? {} : request.mcpServers ?? {})) {
            if (def.type !== "http" || Object.keys(def.headers).length)
                continue;
            const resolved = resolveMcpServerForSdk(id, def, { workingDirectory: request.sandbox.workingDirectory });
            if (!("url" in resolved))
                continue;
            const url = new URL(resolved.url);
            if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
                continue;
            const { authorize } = await import("./mcp-oauth.js");
            try {
                const token = await authorize(id, url, { signal: request.signal, prompt: request.onMcpLogin });
                if (token) {
                    tokens.set(id, { endpoint: resolved.url, token });
                    request.onSecret?.(token);
                }
            }
            catch (error) {
                return {
                    status: "failed", output: "", invokedSkills: [],
                    userInputFailure: request.signal?.aborted ? "cancelled" : "failed",
                    error: error instanceof Error ? error.message : "Falha na autenticação MCP.",
                };
            }
        }
        return this.withClient((client) => this.runSession(client, request, tokens));
    }
    async runSession(client, request, tokens) {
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
        interrupted.catch(() => { });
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
        // O SDK pode repetir URLs, argumentos ou cabeçalhos em diagnósticos.
        const secrets = new SecretFilter(request.permissionPolicy?.secret_env);
        secrets.collect(request.mcpServers, request.customTools?.flatMap(tool => tool.env));
        for (const item of request.attachments ?? [])
            if (item.kind === "blob")
                secrets.add(item.data);
        const { redact } = secrets;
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
                    if (answer.deferred) {
                        inputFailure = "deferred";
                        throw new Error("Pergunta ao usuário adiada para resposta posterior.");
                    }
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
        const wrappedElicitation = (!request.readOnlyStrict || request.readOnlyAllowAskUser) &&
            request.askUser &&
            (request.askUserMode ?? "legacy") === "elicitation" &&
            request.onElicitationRequest
            ? async (elReq) => {
                const signal = toolsController.signal;
                signal.throwIfAborted();
                if (++waiting === 1)
                    pauseActiveForHuman();
                try {
                    const sanitizedSchema = elReq.requestedSchema
                        ? normalizeElicitationSchema(elReq.requestedSchema, redact)
                        : undefined;
                    const answer = await Promise.race([
                        request.onElicitationRequest({
                            ...elReq,
                            signal,
                            message: redact(elReq.message),
                            ...(elReq.elicitationSource ? { elicitationSource: redact(elReq.elicitationSource) } : {}),
                            ...(sanitizedSchema ? { requestedSchema: sanitizedSchema } : {}),
                        }),
                        interrupted,
                    ]);
                    signal.throwIfAborted();
                    if (answer.action === "defer") {
                        inputFailure = "deferred";
                        throw new Error("Formulário adiado para preenchimento posterior.");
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
            : undefined;
        const wrappedShellAuth = !request.readOnlyStrict && request.onShellAuthenticationRequest
            ? async (shellReq) => {
                const signal = combineAbortSignals(toolsController.signal, shellReq.signal);
                if (signal?.aborted) {
                    return { action: "cancel" };
                }
                if (++waiting === 1)
                    pauseActiveForHuman();
                let cancel;
                const cancelled = new Promise(resolve => {
                    cancel = () => resolve({ action: "cancel" });
                    signal.addEventListener("abort", cancel, { once: true });
                });
                try {
                    const response = await Promise.race([
                        cancelled,
                        request.onShellAuthenticationRequest({
                            ...shellReq,
                            program: redact(shellReq.program),
                            cwd: redact(shellReq.cwd),
                            prompt: redact(shellReq.prompt),
                            command: redact(shellReq.command),
                            signal,
                        }),
                        interrupted,
                    ]);
                    if (signal?.aborted) {
                        return { action: "cancel" };
                    }
                    if (response.action === "accept" && shellReq.inputKind !== "confirm")
                        secrets.add(response.value);
                    return response;
                }
                catch {
                    return { action: "cancel" };
                }
                finally {
                    signal.removeEventListener("abort", cancel);
                    if (--waiting === 0 && !toolsController.signal.aborted)
                        resumeActiveAfterHuman();
                }
            }
            : undefined;
        const wrappedPermissionHandler = !request.readOnlyStrict && request.permissionHandler
            ? async (permReq, invocation) => {
                const signal = toolsController.signal;
                if (signal.aborted) {
                    return { kind: "denied-no-approval-rule-and-could-not-request-from-user" };
                }
                if (++waiting === 1)
                    pauseActiveForHuman();
                try {
                    return await Promise.race([
                        Promise.resolve(request.permissionHandler(permReq, invocation)),
                        interrupted,
                    ]);
                }
                catch {
                    return { kind: "denied-interactively-by-user" };
                }
                finally {
                    if (--waiting === 0 && !signal.aborted)
                        resumeActiveAfterHuman();
                }
            }
            : undefined;
        const sessionOptions = buildCopilotSessionOptions({
            ...request,
            onUserInputRequest: wrappedUserInput,
            onElicitationRequest: wrappedElicitation,
            onShellAuthenticationRequest: wrappedShellAuth,
            permissionHandler: wrappedPermissionHandler ?? request.permissionHandler,
            signal: combineAbortSignals(request.signal, toolsController.signal),
        }, {
            defaultModel: this.options.defaultModel,
            permissionHandler: this.options.permissionHandler,
        });
        // Only the ephemeral SDK options receive credentials. Keep requests and cassettes clean.
        for (const [id, { endpoint, token }] of tokens) {
            const server = sessionOptions.agents?.definitions?.[0]?.mcpServers?.[id];
            if (!server || !("url" in server) || server.url !== endpoint)
                throw new Error("Endpoint MCP divergente na sessão.");
            secrets.add(token);
            server.headers = { ...server.headers, Authorization: "Bearer " + token };
        }
        const sandboxMode = request.sandboxConfig?.mode ?? "off";
        const isSandboxError = (err) => {
            const msg = err instanceof Error ? err.message : String(err);
            return /\b(sandbox(?:Config)?|seatbelt|bubblewrap|bwrap|appcontainer)\b/i.test(msg);
        };
        const isTransportOrAuthError = (msg) => /auth|credential|token|network|timeout|timed out|econn|enotfound|eai_again|proxy|tls|certificate|https?:|\b(?:401|403|5\d\d)\b/i.test(msg);
        const sandboxUnavailable = (msg) => {
            if (isTransportOrAuthError(msg))
                return false;
            return /\b(?:sandbox(?:Config)?|seatbelt|bubblewrap|bwrap|appcontainer)\b(?: (?:is|currently|native|bubblewrap|bwrap|seatbelt|appcontainer))* (?:unsupported|unavailable|not (?:supported|available|installed|found)|missing)\b/i.test(msg);
        };
        const stripSandbox = (opts) => {
            if (!opts.permissions?.sandbox)
                return opts;
            const { sandbox: _omitSandbox, ...restPermissions } = opts.permissions;
            return {
                ...opts,
                permissions: restPermissions,
            };
        };
        let sessionMode = "fresh";
        let sessionFallbackReason;
        const invokedSkills = new Set(request.requiredSkills.map((s) => s.metadata.name));
        let streamedOutput = "";
        const failure = (err) => {
            const message = err instanceof Error ? err.message : String(err);
            const timedOut = activeTimedOut || humanTimedOut || (!inputFailure && /timeout|timed out/i.test(message));
            if (timedOut || waiting)
                interrupt(err);
            return {
                status: "failed",
                output: redact(streamedOutput),
                invokedSkills: Array.from(invokedSkills),
                ...(inputFailure ? { userInputFailure: inputFailure } : {}),
                error: humanTimedOut
                    ? `Tempo limite de espera por resposta humana (${humanWaitBudgetMs} ms) excedido na etapa "${request.stageId}".`
                    : timedOut
                        ? `Tempo limite de ${activeTimeoutMs} ms excedido na etapa "${request.stageId}". Ajuste DEVX_STAGE_TIMEOUT_MS.`
                        : redact(message),
            };
        };
        const createWithSandboxHandling = async () => {
            try {
                return await openSession(client.createSession(sessionOptions), interrupted);
            }
            catch (error) {
                if (toolsController.signal.aborted)
                    throw error;
                const rawMsg = error instanceof Error ? error.message : String(error);
                const safeMsg = secrets.active ? redact(rawMsg) : rawMsg;
                if (sandboxMode === "required" && isSandboxError(error) && !isTransportOrAuthError(rawMsg)) {
                    throw new Error(`Sandbox obrigatório (--sandbox required) indisponível ou rejeitado pela política: ${safeMsg}`);
                }
                if (sandboxMode === "auto" && sessionOptions.permissions?.sandbox && sandboxUnavailable(rawMsg)) {
                    request.emit({
                        type: "runtime.warning",
                        timestamp: new Date().toISOString(),
                        stageId: request.stageId,
                        code: "sandbox_fallback",
                        message: `Sandbox nativo indisponível nesta plataforma/runtime (${safeMsg}); prosseguindo sem sandbox (--sandbox auto).`,
                    });
                    toolsController.signal.throwIfAborted();
                    return await openSession(client.createSession(stripSandbox(sessionOptions)), interrupted).catch((fallbackErr) => {
                        if (!secrets.active || toolsController.signal.aborted)
                            throw fallbackErr;
                        throw new Error(redact(fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr)));
                    });
                }
                if (!secrets.active)
                    throw error;
                throw new Error(safeMsg);
            }
        };
        // Abort, relógio da etapa e stop() já valem durante a criação ou a retomada da sessão.
        const abort = () => interrupt(request.signal?.reason);
        const closing = this.closing.signal;
        const close = () => interrupt(closing.reason);
        request.signal?.addEventListener("abort", abort, { once: true });
        closing.addEventListener("abort", close, { once: true });
        startActiveTimer();
        let session;
        if (closing.aborted)
            close();
        try {
            toolsController.signal.throwIfAborted();
            if (request.resumeSessionId && typeof client.resumeSession === "function") {
                try {
                    const { sessionId: _omitId, name: _omitName, cloud: _omitCloud, filesystem: rawFs, instructions: _omitInst, ...baseOptions } = sessionOptions;
                    const resumeFilesystem = rawFs
                        ? {
                            ...(rawFs.trackFileChanges !== undefined ? { trackFileChanges: rawFs.trackFileChanges } : {}),
                            ...(rawFs.additionalDirectories ? { additionalDirectories: rawFs.additionalDirectories } : {}),
                            ...(rawFs.trustWorkingDirectory === "session" ? { trustWorkingDirectory: "session" } : {}),
                        }
                        : undefined;
                    const resumeOptions = {
                        ...baseOptions,
                        ...(resumeFilesystem && Object.keys(resumeFilesystem).length > 0
                            ? { filesystem: resumeFilesystem }
                            : {}),
                        continuePendingWork: false,
                    };
                    activeSession = await openSession(client.resumeSession(request.resumeSessionId, resumeOptions), interrupted);
                    sessionMode = "resumed";
                }
                catch (resumeErr) {
                    if (toolsController.signal.aborted)
                        throw resumeErr;
                    const rawReason = resumeErr instanceof Error ? resumeErr.message : String(resumeErr);
                    const safeReason = redact(rawReason).replaceAll(request.resumeSessionId, "[sessão]");
                    if (isTransportOrAuthError(rawReason) ||
                        (sandboxMode === "auto" && isSandboxError(resumeErr) && !sandboxUnavailable(rawReason))) {
                        throw new Error(safeReason);
                    }
                    if (sandboxMode === "required" && isSandboxError(resumeErr)) {
                        throw new Error(`Sandbox obrigatório (--sandbox required) rejeitado ao retomar sessão: ${safeReason}`);
                    }
                    sessionMode = "resumed_fallback";
                    sessionFallbackReason = safeReason;
                }
            }
            session = activeSession ??= await createWithSandboxHandling();
        }
        catch (error) {
            const interruptedOpening = toolsController.signal.aborted;
            clearTimers();
            request.signal?.removeEventListener("abort", abort);
            toolsController.abort();
            if (!interruptedOpening)
                throw error;
            return failure(error);
        }
        finally {
            closing.removeEventListener("abort", close);
        }
        const toolStarts = new Map();
        const seenUsageIds = new Set();
        let sessionError;
        let toolRejected = false;
        const onEvent = (event) => {
            if (toolsController.signal.aborted)
                return;
            // Deltas may split a secret across chunks. Only publish complete messages in this case.
            if (secrets.active && event.type === "assistant.message_delta") {
                if (!event.agentId)
                    streamedOutput += event.data.deltaContent;
                return;
            }
            event = secrets.payload(event);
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
                    if (toolError?.includes("The user rejected this tool call"))
                        toolRejected = true;
                    const rawDetailed = started?.name === "ask_user" ? undefined :
                        event.data.result?.detailedContent ??
                            event.data.result?.content ??
                            toolError;
                    const detailedOutput = typeof rawDetailed === "string" && rawDetailed.trim()
                        ? truncateOutput(redactSecrets(redact(rawDetailed)), 8_000)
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
        const hasHumanWait = Boolean((request.askUser && request.onUserInputRequest) ||
            wrappedElicitation ||
            (request.interactiveHumanWait ?? Boolean(request.onShellAuthenticationRequest || request.permissionHandler)));
        const sdkTimeoutMs = hasHumanWait
            ? Math.min(2_147_483_647, activeTimeoutMs + humanWaitBudgetMs)
            : activeTimeoutMs;
        let unsubscribe;
        let result;
        let sessionDetached = false;
        let changePreview;
        try {
            if (session.permissionModeResult && session.permissionModeResult.mode !== "manual") {
                throw new Error("O SDK não aplicou o modo manual de permissões. Execução bloqueada.");
            }
            unsubscribe = session.on(onEvent);
            request.signal?.throwIfAborted();
            if (request.steeringKey) {
                activeSteeringEntry = { session, lifetime: new AbortController() };
                this.activeSessions.set(request.steeringKey, activeSteeringEntry);
            }
            const sdkAttachments = !request.readOnlyStrict && request.attachments?.length ? toSdkAttachments(request.attachments) : undefined;
            const response = await Promise.race([
                interrupted,
                session.sendAndWait({ prompt: request.prompt, ...(sdkAttachments ? { attachments: sdkAttachments } : {}) }, sdkTimeoutMs),
            ]);
            deactivateSteering();
            if (waiting) {
                inputFailure = "failed";
                throw new Error("Sessão encerrada durante ask_user.");
            }
            toolsController.signal.throwIfAborted();
            const finalContent = redact(response?.data.content ?? streamedOutput);
            if (sessionError || !finalContent.trim()) {
                result = {
                    status: "failed",
                    output: finalContent,
                    invokedSkills: Array.from(invokedSkills),
                    error: sessionError ?? (toolRejected
                        ? "O agente não retornou uma resposta após uma recusa de permissão."
                        : "O agente não retornou uma resposta."),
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
            result = failure(err);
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
                if (request.trackFileChanges && !request.signal?.aborted) {
                    try {
                        changePreview = await collectSessionChangePreview(session, request.sandbox.workingDirectory);
                    }
                    catch {
                        // Never fail a stage due to experimental SDK diff preview errors.
                    }
                }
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
            ...(changePreview ? { changePreview } : {}),
        };
    }
    /**
     * Suporte opcional e experimental ao rewind do Copilot SDK 2.0.14.
     * Exige confirmação explícita do usuário e é sempre bloqueado em modo -y/não-interativo.
     */
    async experimentalRewindSession(options) {
        if (options.nonInteractive || options.autoApprove || options.confirmed !== true || !options.confirmRewind) {
            return {
                rewound: false,
                reason: "Rewind experimental do SDK é desabilitado automaticamente em modo não-interativo (-y/--headless) e exige confirmação explícita do usuário.",
            };
        }
        return this.withClient(async (client) => {
            if (typeof client.resumeSession !== "function") {
                return {
                    rewound: false,
                    reason: "O cliente Copilot atual não suporta retomada de sessão para rewind experimental.",
                };
            }
            const closing = this.closing.signal;
            closing.throwIfAborted();
            let close;
            const closed = new Promise((_, reject) => { close = () => reject(closing.reason); });
            closing.addEventListener("abort", close, { once: true });
            const session = await openSession(client.resumeSession(options.sessionId, {
                workingDirectory: options.workingDirectory,
                continuePendingWork: false,
                filesystem: { trackFileChanges: true },
            }), closed).finally(() => closing.removeEventListener("abort", close));
            try {
                const historyRpc = session.rpc?.history;
                if (!historyRpc?.listRewindPoints ||
                    !historyRpc?.previewRewind ||
                    !historyRpc?.rewind) {
                    return {
                        rewound: false,
                        reason: "A API experimental session.rpc.history.rewind não está disponível nesta versão do runtime.",
                    };
                }
                const listed = await historyRpc.listRewindPoints();
                if (listed.unavailableReason || listed.points.length === 0) {
                    return {
                        rewound: false,
                        reason: listed.unavailableReason
                            ? `Pontos de rewind indisponíveis (${listed.unavailableReason}).`
                            : "Nenhum ponto de rewind disponível para esta sessão.",
                    };
                }
                const targetEventId = options.eventId ?? listed.points[listed.points.length - 1].eventId;
                const preview = await historyRpc.previewRewind({ eventId: targetEventId });
                if (!preview.available && options.mode !== "conversation-only") {
                    return {
                        rewound: false,
                        reason: `Restauração de arquivos indisponível para rewind (${preview.reason ?? "motivo desconhecido"}).`,
                    };
                }
                const warning = "AVISO: o rewind do Copilot SDK é EXPERIMENTAL e NÃO ATÔMICO (restauração de arquivos e truncamento de conversa ocorrem em etapas separadas). " +
                    "Para reversão determinística e isolada, prefira --worktree.";
                const confirmed = await options.confirmRewind({
                    warning,
                    eventId: targetEventId,
                    fileCount: preview.fileCount,
                    files: preview.files.map((f) => ({ path: f.path, action: f.changeType })),
                });
                if (confirmed !== true) {
                    return {
                        rewound: false,
                        reason: "Rewind experimental cancelado pelo usuário.",
                    };
                }
                const mode = options.mode === "conversation-only" ? "conversation" : "conversation-and-files";
                const res = await historyRpc.rewind({ eventId: targetEventId, mode });
                if (res.outcome !== "success") {
                    return {
                        rewound: false,
                        outcome: res.outcome,
                        reason: res.error ?? `Rewind experimental finalizado com status "${res.outcome}".`,
                    };
                }
                return {
                    rewound: true,
                    outcome: res.outcome,
                    eventsRemoved: res.eventsRemoved,
                    restoredFiles: res.restoredFiles ?? [],
                };
            }
            finally {
                await session.disconnect().catch(() => { });
            }
        });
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
        // Só client.stop() cancela a criação no SDK, e ele vem depois das operações ativas.
        this.closing.abort(new Error("Runtime encerrado antes de a sessão do Copilot ser criada."));
        await Promise.allSettled(this.active);
        this.closing = new AbortController();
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
        const safe = redactSecrets(value);
        return safe.length > 400 ? `${safe.slice(0, 397)}...` : safe;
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
        return error ? redactSecrets(error).replace(/\s+/g, " ").slice(0, 120) : "falhou";
    }
    if (fileEdits && fileEdits.length > 0) {
        return fileEdits.length === 1
            ? `${fileEdits[0].kind}: ${fileEdits[0].path}`
            : `${fileEdits.length} arquivos alterados`;
    }
    if (content) {
        const firstLine = redactSecrets(content)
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