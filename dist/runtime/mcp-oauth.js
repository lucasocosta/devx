import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expandMcpEnvPlaceholders, resolveMcpServerForSdk } from "../core/mcp-registry.js";
import { loadDevxConfig, resolveProjectConfigPath, resolveUserConfigPath, saveDevxConfig, saveUserDevxConfig } from "../core/config.js";
import { extractReferencedEnvVars, findExecutableInPath } from "../core/doctor.js";
import { sanitizePermissionText } from "../core/permissions.js";
import { redactSecrets } from "../core/redact.js";
import { isValidMcpUrl, McpServerDefinitionSchema, McpServerIdSchema } from "../core/schemas.js";
import { getDevxVersion } from "../core/version.js";
import { vaultFailureDetail } from "./vault.js";
import { assertLockHeld, LockLostError, withFileLock } from "../core/file-lock.js";
class LoginError extends Error {
}
const vaultError = () => new LoginError("Cofre de credenciais do sistema indisponível. Verifique o acesso ao cofre.");
const credentialKey = (id, url) => createHash("sha256")
    .update(JSON.stringify([id, url.href]))
    .digest("hex");
async function vault(key) {
    const { openVault } = await import("./vault.js");
    return openVault("devx-mcp", key);
}
// Um cofre à espera de desbloqueio pode nunca responder.
const interruptible = (signal, operation) => new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted)
        abort();
    else
        signal.addEventListener("abort", abort, { once: true });
    operation.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
});
/** Prazo, depois do cancelamento, para concluir uma renovação já enviada ao servidor. */
const COMMIT_GRACE_MS = 2_000;
/** Prazo para uma falha passageira da trava, como a falta de descritores de arquivo. */
const LOCK_RETRY_MS = 2_000;
const lockFile = (key) => path.join(os.homedir(), ".devx", "locks", `mcp-${key}.lock`);
/**
 * Verdadeiro se o sistema não deixa criar arquivos onde fica a trava. O erro dela não basta para saber: no
 * Windows, EPERM também é uma trava em exclusão. Disco cheio ou falha de leitura não contam, pois outro
 * processo pode ter criado a trava antes.
 */
async function cannotLock(lock) {
    try {
        // A pasta existente mais próxima: a criação recursiva informa ENOENT em um disco somente leitura.
        let dir = path.dirname(lock);
        let found;
        while (!(found = await stat(dir).catch((error) => { if (error.code !== "ENOENT")
            throw error; }))) {
            if (dir === path.dirname(dir))
                return true;
            dir = path.dirname(dir);
        }
        if (!found.isDirectory())
            return true;
        const probe = path.join(dir, `.devx-${randomUUID()}`);
        await writeFile(probe, "", { flag: "wx", mode: 0o600 });
        await rm(probe, { force: true }).catch(() => { });
        return false;
    }
    catch (error) {
        return ["EROFS", "EACCES", "EPERM", "ENOTDIR"].includes(error.code ?? "");
    }
}
/**
 * Um processo por vez altera cada credencial. Nunca envolve a espera pelo navegador. O cancelamento
 * interrompe a espera pela trava; depois de obtida, é a operação que o trata. `locked` só é falso se não há
 * onde criar a trava, como em uma pasta pessoal somente leitura: resta à operação reler o cofre.
 */
async function exclusive(key, signal, operation) {
    const lock = lockFile(key);
    let retryUntil;
    while (true) {
        let acquired = false;
        const started = Date.now();
        try {
            return await withFileLock(lock, "credencial MCP", async () => {
                signal.throwIfAborted();
                acquired = true;
                return operation(true);
            }, { signal, waitMs: Infinity });
        }
        catch (error) {
            if (acquired)
                throw error;
            signal.throwIfAborted();
            const { code, message } = error;
            if (code && (await cannotLock(lock)))
                return operation(false);
            // Uma tentativa longa esperou o dono da trava, e a falha é outra. No Windows, uma trava ocupada também
            // demora a falhar, mas já teve ali o próprio prazo.
            const waited = Date.now() - started > LOCK_RETRY_MS && !["EPERM", "EACCES", "EBUSY"].includes(code ?? "");
            if (waited || !retryUntil)
                retryUntil = Date.now() + LOCK_RETRY_MS;
            if (!code || Date.now() >= retryUntil)
                throw new LoginError(`Não foi possível usar a trava da credencial MCP em ${lock} (${code ?? message}). Corrija o problema e tente novamente.`);
        }
        await delay(100, undefined, { signal });
    }
}
function safeUrl(url, loopback) {
    if (url.username ||
        url.password ||
        (url.protocol !== "https:" &&
            !(loopback && url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))) {
        throw new LoginError("OAuth MCP exige HTTPS ou um servidor de teste local.");
    }
}
async function callback(signal) {
    const state = randomUUID();
    const server = createServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening", { signal }).catch((e) => {
        server.close();
        throw e;
    });
    const addr = server.address();
    if (!addr || typeof addr === "string")
        throw new LoginError("Falha ao iniciar retorno local do OAuth.");
    const redirectUrl = `http://127.0.0.1:${addr.port}/callback`;
    const result = new Promise((resolve) => {
        server.on("request", (req, res) => {
            const uri = new URL(redirectUrl);
            const query = new URLSearchParams(req.url?.split("?")[1]);
            res.setHeader("Cache-Control", "no-store");
            res.setHeader("Content-Type", "text/plain; charset=utf-8");
            if (req.method !== "GET" ||
                req.headers.host !== uri.host ||
                req.url?.split("?")[0] !== uri.pathname ||
                query.get("state") !== state) {
                res.writeHead(400).end("Retorno inválido.");
                return;
            }
            res.end("Retorno recebido. Volte ao devx para conferir a conexão.");
            resolve(query.has("error") ? "" : (query.get("code") ?? ""));
        });
        signal.addEventListener("abort", () => resolve(""), { once: true });
    });
    return {
        state,
        redirectUrl,
        result,
        close: () => {
            server.close();
            server.closeAllConnections();
        },
    };
}
export async function authorize(id, url, options = {}) {
    const done = new AbortController();
    const signal = AbortSignal.any([
        done.signal,
        AbortSignal.timeout(180_000),
        ...(options.signal ? [options.signal] : []),
    ]);
    // O servidor pode já ter trocado o token de renovação: interromper a troca ou a gravação perderia a credencial.
    const commit = new AbortController();
    signal.addEventListener("abort", () => {
        setTimeout(() => commit.abort(signal.reason), COMMIT_GRACE_MS).unref();
    }, { once: true });
    const local = url.protocol === "http:";
    safeUrl(url, local);
    const key = credentialKey(id, url);
    const store = options.store ?? (await vault(key));
    const read = async (limit = signal) => {
        limit.throwIfAborted();
        return JSON.parse((await interruptible(limit, store.getPassword(limit))) ?? "{}");
    };
    const unsaved = (error) => {
        const detail = vaultFailureDetail(error);
        throw new LoginError(`O MCP aceitou o login, mas o devx não conseguiu salvar a credencial no cofre do sistema${detail ? ` (${detail})` : ""}.`);
    };
    const save = async (value) => {
        await interruptible(commit.signal, store.setPassword(JSON.stringify(value), commit.signal)).catch(unsaved);
    };
    let grant = {};
    let readable = false;
    try {
        grant = await read();
        readable = true;
    }
    catch {
        /* Public servers can still work without an OS vault. */
    }
    const request = async (input, init, limit = signal) => {
        safeUrl(new URL(input instanceof Request ? input.url : input), local);
        return fetch(input, {
            ...init,
            redirect: "error",
            signal: AbortSignal.any([limit, ...(init?.signal ? [init.signal] : []), AbortSignal.timeout(15000)]),
        });
    };
    async function probe(token) {
        const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
        const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
        let failure;
        const transport = new StreamableHTTPClientTransport(url, {
            requestInit: token ? { headers: { Authorization: "Bearer " + token } } : {},
            fetch: async (input, init) => {
                const response = await request(input, init);
                if (!response.ok && init?.method === "POST")
                    failure = response;
                return response;
            },
        });
        const client = new Client({ name: "devx", version: getDevxVersion() });
        try {
            await client.connect(transport, { signal, timeout: 15000 });
            return undefined;
        }
        catch (error) {
            if (failure)
                return failure;
            throw error;
        }
        finally {
            if (transport.sessionId && !signal.aborted)
                await transport.terminateSession().catch(() => { });
            await client.close().catch(() => { });
        }
    }
    /** Resposta 401 do servidor, ou nada se ele aceitou o token. */
    async function unauthorized(token) {
        const response = await probe(token);
        if (response && response.status !== 401)
            throw new LoginError(`MCP "${id}" respondeu HTTP ${response.status}. Verifique URL e permissões.`);
        return response;
    }
    const clientMetadata = (redirectUrl) => ({
        client_name: "devx",
        redirect_uris: [redirectUrl],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
    });
    /** Credencial que o servidor já trocou pela de `grant`. */
    let rotated;
    /**
     * Grava a credencial trocada. Sem trava, ou depois de perdê-la, só o faz se o cofre ainda tiver a que foi
     * renovada: outro processo pode tê-la apagado ou gravado uma mais nova, que então prevalece.
     */
    async function settle(locked, reclaimed) {
        const held = () => assertLockHeld(lockFile(key)).then(() => locked, (error) => {
            if (error instanceof LockLostError)
                throw error;
            return false;
        });
        if (reclaimed || !(await held())) {
            const stored = await read(commit.signal).catch((error) => {
                const detail = vaultFailureDetail(error);
                throw new LoginError(`Falha ao reler a credencial MCP do cofre do sistema${detail ? ` (${detail})` : ""}.`);
            });
            if (JSON.stringify(stored) !== JSON.stringify(grant)) {
                const token = stored.tokens?.access_token;
                return token && !(await unauthorized(token)) ? token : undefined;
            }
            await held();
        }
        await save(rotated);
        const token = rotated.tokens.access_token;
        return (await unauthorized(token)) ? undefined : token;
    }
    /**
     * Renova sem abrir o navegador nem registrar cliente. Um token de renovação rotativo vale uma única vez:
     * outro processo pode tê-lo usado antes da trava ou, sem trava, como até a v1.2.1, durante a renovação.
     * Retorna `undefined` se for preciso um novo login.
     */
    async function renew(params, locked) {
        const { auth } = await import("@modelcontextprotocol/sdk/client/auth.js");
        const { OAuthError } = await import("@modelcontextprotocol/sdk/server/auth/errors.js");
        const renewedElsewhere = async () => {
            const stored = await read().catch(() => {
                throw vaultError();
            });
            const token = stored.tokens?.access_token;
            const changed = token !== grant.tokens?.access_token;
            grant = stored;
            return changed && token && !(await unauthorized(token)) ? token : undefined;
        };
        const current = await renewedElsewhere();
        if (current || !grant.tokens?.refresh_token)
            return current;
        const next = { ...grant };
        const refused = new LoginError("Renovação recusada.");
        const refuse = () => {
            throw refused;
        };
        const redirectUrl = "http://127.0.0.1/callback";
        const provider = {
            redirectUrl,
            clientMetadata: clientMetadata(redirectUrl),
            // Só é lido para registrar outro cliente.
            get clientMetadataUrl() {
                return refuse();
            },
            clientInformation: () => next.client,
            saveClientInformation: (client) => {
                next.client = client;
            },
            tokens: () => next.tokens,
            saveTokens: (tokens) => {
                next.tokens = tokens;
            },
            saveCodeVerifier: () => { },
            codeVerifier: () => "",
            invalidateCredentials: refuse,
            redirectToAuthorization: refuse,
        };
        let lost;
        try {
            await auth(provider, {
                ...params,
                fetchFn: async (input, init) => {
                    if (init?.method !== "POST")
                        return request(input, init);
                    // Quem assumiu a trava pode já ter usado o token de renovação.
                    await assertLockHeld(lockFile(key)).catch((reason) => {
                        lost = { reason };
                        throw reason;
                    });
                    return request(input, init, commit.signal);
                },
            });
        }
        catch (error) {
            signal.throwIfAborted();
            if (lost)
                throw lost.reason;
            for (const wait of [0, 1000]) {
                await delay(wait, undefined, { signal });
                const token = await renewedElsewhere();
                if (token)
                    return token;
            }
            if (error === refused || error instanceof OAuthError)
                return undefined;
            throw error;
        }
        // Antes de qualquer outra chamada: o token anterior pode já não valer.
        rotated = next;
        return settle(locked, false);
    }
    /** Se este processo perder a trava por ficar suspenso, retoma do ponto em que parou, com a trava de novo. */
    async function renewExclusively(params) {
        while (true) {
            try {
                return await exclusive(key, rotated ? commit.signal : signal, (locked) => rotated ? settle(locked, true) : renew(params, locked));
            }
            catch (error) {
                if (!(error instanceof LockLostError))
                    throw error;
            }
        }
    }
    let listener;
    try {
        signal.throwIfAborted();
        const response = await unauthorized(grant.tokens?.access_token);
        if (!response)
            return grant.tokens?.access_token;
        if (!readable)
            throw vaultError();
        const { auth, extractWWWAuthenticateParams } = await import("@modelcontextprotocol/sdk/client/auth.js");
        const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(response);
        const params = { serverUrl: url, scope, resourceMetadataUrl, fetchFn: (input, init) => request(input, init) };
        if (grant.tokens?.refresh_token) {
            const renewed = await renewExclusively(params);
            if (renewed)
                return renewed;
        }
        const { prompt } = options;
        if (!prompt)
            throw new LoginError(`Autenticação necessária. Execute devx mcp login ${id}.`);
        // O registro guardado só cobre a porta do login anterior.
        grant = {};
        listener = await callback(signal);
        const { state, redirectUrl, result } = listener;
        let verifier = "";
        const provider = {
            redirectUrl,
            clientMetadata: clientMetadata(redirectUrl),
            state: () => state,
            clientInformation: () => grant.client,
            saveClientInformation: (client) => {
                grant.client = client;
            },
            tokens: () => grant.tokens,
            saveTokens: (tokens) => {
                grant.tokens = tokens;
            },
            saveCodeVerifier: (value) => {
                verifier = value;
            },
            codeVerifier: () => verifier,
            invalidateCredentials: (part) => {
                if (part === "client" || part === "all")
                    delete grant.client;
                if (part === "tokens" || part === "all")
                    delete grant.tokens;
            },
            redirectToAuthorization: async (target) => {
                safeUrl(target, local);
                if (!(await prompt(id, target.origin, signal)))
                    throw new LoginError("Login MCP cancelado.");
                signal.throwIfAborted();
                if (options.browser)
                    await options.browser(target.href);
                else {
                    // open uses PowerShell on Windows and WSL. Avoid interpolation in its quoted argument.
                    const href = target.href.replaceAll("$", "%24").replaceAll(String.fromCharCode(96), "%60");
                    await (await import("open")).default(href);
                }
            },
        };
        if ((await auth(provider, params)) === "REDIRECT") {
            const code = await result;
            signal.throwIfAborted();
            if (!code)
                throw new LoginError("Login MCP cancelado ou recusado.");
            await auth(provider, { ...params, authorizationCode: code });
        }
        const token = grant.tokens?.access_token;
        if (!token || (await probe(token)))
            throw new LoginError(`O MCP "${id}" não aceitou a autorização.`);
        await exclusive(key, signal, () => save(grant));
        return token;
    }
    catch (e) {
        if (signal.aborted)
            throw new LoginError(options.signal?.aborted ? "Login MCP cancelado." : "Tempo de login MCP esgotado.");
        if (e instanceof LoginError)
            throw e;
        throw new LoginError(`Falha ao conectar ao MCP "${id}". Verifique a rede, o suporte a OAuth e o registro dinâmico de clientes.`);
    }
    finally {
        done.abort();
        listener?.close();
    }
}
/**
 * Formata um alvo seguro para exibição usando SOMENTE o valor declarado (nunca expandido),
 * sem credenciais, sem query string e sem argumentos literais de comando stdio.
 */
function safeTargetLabel(definition) {
    if ("url" in definition) {
        const raw = definition.url.trim();
        const withoutQueryOrFragment = raw.split(/[?#]/)[0] ?? raw;
        const strippedAuth = withoutQueryOrFragment.replace(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/]+@/, "$1");
        return sanitizePermissionText(strippedAuth.replace(/([^:/])\/+$/, "$1"));
    }
    const safeCmd = sanitizePermissionText(definition.command.trim());
    return definition.args.length > 0
        ? `${safeCmd} (${definition.args.length} ${definition.args.length === 1 ? "arg" : "args"})`
        : safeCmd;
}
function buildStdioLookupEnv(serverId, def, workingDirectory, sourceEnv) {
    const serverCwd = def.working_directory
        ? path.resolve(workingDirectory, expandMcpEnvPlaceholders(def.working_directory, serverId, "working_directory", sourceEnv))
        : workingDirectory;
    const serverEnv = { ...sourceEnv };
    for (const [k, v] of Object.entries(def.env)) {
        serverEnv[k] = expandMcpEnvPlaceholders(v, serverId, `env.${k}`, sourceEnv);
    }
    return { serverCwd, serverEnv };
}
function classifyScope(sourceInfo, workingDirectory, homeDir) {
    if (!sourceInfo || sourceInfo.kind === "file")
        return "file";
    const resolved = path.resolve(sourceInfo.path);
    if (resolved === path.resolve(resolveProjectConfigPath(workingDirectory)))
        return "project";
    if (resolved === path.resolve(resolveUserConfigPath(homeDir)))
        return "global";
    return "file";
}
async function hasStoredOAuthGrant(id, url, signal, storeOverride) {
    const key = credentialKey(id, url);
    const limit = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
    try {
        const store = storeOverride ?? (await vault(key));
        const raw = await interruptible(limit, store.getPassword(limit));
        if (!raw)
            return { hasToken: false };
        const parsed = JSON.parse(raw);
        return { hasToken: Boolean(parsed.tokens?.access_token || parsed.tokens?.refresh_token) };
    }
    catch (error) {
        if (signal.aborted)
            throw signal.reason;
        const detail = vaultFailureDetail(error);
        return { hasToken: false, vaultError: detail ? `cofre indisponível (${detail})` : "cofre indisponível" };
    }
}
/**
 * Inspeciona todos os servidores MCP configurados sem abrir navegador nem fazer chamadas de rede.
 * Para MCPs HTTP OAuth, consulta o cofre local (com timeout curto) para saber se há login salvo.
 */
export async function inspectMcpServers(registry, options = {}) {
    const signal = options.signal ?? new AbortController().signal;
    const workingDirectory = path.resolve(options.workingDirectory ?? registry.getWorkingDirectory());
    const homeDir = path.resolve(options.homeDir ?? registry.getHomeDir());
    const sourceEnv = options.sourceEnv ?? process.env;
    await registry.discover();
    signal.throwIfAborted();
    const discoveryErrors = registry.getDiscoveryErrors();
    const ids = registry.listAvailableIds();
    const items = [];
    for (const id of ids) {
        signal.throwIfAborted();
        const sourceInfo = registry.getSourceInfo(id);
        const scope = classifyScope(sourceInfo, workingDirectory, homeDir);
        const sourcePath = sourceInfo?.path ?? "";
        const canRemove = scope === "global" || scope === "project";
        let def;
        try {
            def = await registry.loadServer(id, { stageId: "mcp-inspect" });
        }
        catch {
            items.push({
                id,
                type: "http",
                scope,
                sourcePath,
                target: "(definição inválida)",
                authMode: "headers",
                status: "error",
                statusLabel: "configuração inválida",
                detail: "Definição MCP inválida ou ilegível. Revise o arquivo de configuração.",
                canLogin: false,
                canLogout: false,
                canRemove,
            });
            continue;
        }
        const envRefs = extractReferencedEnvVars(def);
        const missingEnvVars = Array.from(new Set(envRefs
            .filter((r) => !Object.hasOwn(sourceEnv, r.varName) || sourceEnv[r.varName] === undefined)
            .map((r) => r.varName)));
        if ("url" in def) {
            const hasStaticHeaders = "headers" in def && Object.keys(def.headers).length > 0;
            const authMode = def.type === "http" && !hasStaticHeaders ? "oauth" : "headers";
            if (missingEnvVars.length > 0) {
                items.push({
                    id,
                    type: def.type,
                    scope,
                    sourcePath,
                    target: safeTargetLabel(def),
                    authMode,
                    status: "error",
                    statusLabel: `faltando ${missingEnvVars.join(", ")}`,
                    detail: `Variáveis de ambiente ausentes: ${missingEnvVars.join(", ")}`,
                    missingEnvVars,
                    ...(def.tools ? { toolsFilter: [...def.tools] } : {}),
                    canLogin: false,
                    canLogout: false,
                    canRemove,
                });
                continue;
            }
            let resolvedUrl;
            try {
                resolvedUrl = expandMcpEnvPlaceholders(def.url, id, "url", sourceEnv);
            }
            catch {
                items.push({
                    id,
                    type: def.type,
                    scope,
                    sourcePath,
                    target: safeTargetLabel(def),
                    authMode,
                    status: "error",
                    statusLabel: "URL inválida",
                    detail: "Não foi possível resolver a URL do servidor MCP.",
                    ...(def.tools ? { toolsFilter: [...def.tools] } : {}),
                    canLogin: false,
                    canLogout: false,
                    canRemove,
                });
                continue;
            }
            if (!isValidMcpUrl(resolvedUrl)) {
                items.push({
                    id,
                    type: def.type,
                    scope,
                    sourcePath,
                    target: safeTargetLabel(def),
                    authMode,
                    status: "error",
                    statusLabel: "URL inválida",
                    detail: "URL resolvida inválida (esperado http:// ou https://).",
                    ...(def.tools ? { toolsFilter: [...def.tools] } : {}),
                    canLogin: false,
                    canLogout: false,
                    canRemove,
                });
                continue;
            }
            const url = new URL(resolvedUrl);
            const target = safeTargetLabel(def);
            const testRequiresConfirmation = scope !== "global" && (hasStaticHeaders || envRefs.length > 0);
            if (authMode === "oauth") {
                const oauthAllowed = !url.username &&
                    !url.password &&
                    (url.protocol === "https:" ||
                        (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)));
                if (!oauthAllowed) {
                    items.push({
                        id,
                        type: def.type,
                        scope,
                        sourcePath,
                        target,
                        authMode,
                        status: "error",
                        statusLabel: "OAuth exige HTTPS",
                        detail: "OAuth MCP exige HTTPS ou servidor local (localhost/127.0.0.1) sem credenciais na URL.",
                        ...(def.tools ? { toolsFilter: [...def.tools] } : {}),
                        canLogin: false,
                        canLogout: false,
                        canRemove,
                    });
                    continue;
                }
                const storeOverride = options.openStore ? await options.openStore(id, url) : undefined;
                const stored = await hasStoredOAuthGrant(id, url, signal, storeOverride);
                const status = stored.hasToken ? "authenticated" : "needs_login";
                const statusLabel = stored.hasToken
                    ? "autenticado (OAuth)"
                    : stored.vaultError
                        ? stored.vaultError
                        : "sem login (OAuth)";
                items.push({
                    id,
                    type: def.type,
                    scope,
                    sourcePath,
                    target,
                    authMode,
                    status,
                    statusLabel,
                    detail: stored.hasToken
                        ? "Credencial OAuth salva no cofre. Pressione [t] para testar conexão ou [x] para sair."
                        : stored.vaultError
                            ? `Não foi possível ler o cofre (${stored.vaultError}). Pressione [l] para autenticar ou [t] para testar.`
                            : "Sem credencial OAuth salva. Pressione [l] para autenticar pelo navegador ou [t] para testar acesso público.",
                    ...(def.tools ? { toolsFilter: [...def.tools] } : {}),
                    canLogin: true,
                    canLogout: stored.hasToken,
                    canRemove,
                    ...(testRequiresConfirmation ? { testRequiresConfirmation: true } : {}),
                });
            }
            else {
                items.push({
                    id,
                    type: def.type,
                    scope,
                    sourcePath,
                    target,
                    authMode,
                    status: "configured",
                    statusLabel: hasStaticHeaders ? "headers configurados" : "configurado (SSE)",
                    detail: hasStaticHeaders
                        ? "Autenticação por headers estáticos configurada. Pressione [t] para testar conectividade."
                        : "Endpoint SSE configurado. Pressione [t] para testar conectividade.",
                    ...(def.tools ? { toolsFilter: [...def.tools] } : {}),
                    canLogin: false,
                    canLogout: false,
                    canRemove,
                    ...(testRequiresConfirmation ? { testRequiresConfirmation: true } : {}),
                });
            }
        }
        else {
            const target = safeTargetLabel(def);
            if (missingEnvVars.length > 0) {
                items.push({
                    id,
                    type: def.type,
                    scope,
                    sourcePath,
                    target,
                    authMode: "stdio",
                    status: "error",
                    statusLabel: `faltando ${missingEnvVars.join(", ")}`,
                    detail: `Variáveis de ambiente ausentes: ${missingEnvVars.join(", ")}`,
                    missingEnvVars,
                    ...(def.tools ? { toolsFilter: [...def.tools] } : {}),
                    canLogin: false,
                    canLogout: false,
                    canRemove,
                });
                continue;
            }
            const resolvedCmd = expandMcpEnvPlaceholders(def.command, id, "command", sourceEnv).trim();
            const { serverCwd, serverEnv } = buildStdioLookupEnv(id, def, workingDirectory, sourceEnv);
            const found = resolvedCmd ? await findExecutableInPath(resolvedCmd, serverCwd, serverEnv) : undefined;
            items.push({
                id,
                type: def.type,
                scope,
                sourcePath,
                target,
                authMode: "stdio",
                status: found ? "ready" : "error",
                statusLabel: found ? "pronto (stdio)" : "executável não encontrado",
                detail: found
                    ? `Executável localizado no ambiente. Pressione [t] para revalidar.`
                    : `Executável "${sanitizePermissionText(def.command)}" não encontrado no PATH.`,
                ...(def.tools ? { toolsFilter: [...def.tools] } : {}),
                canLogin: false,
                canLogout: false,
                canRemove,
            });
        }
    }
    return { items, discoveryErrors };
}
/** Testa a conectividade/prontidão real de um servidor MCP configurado. */
export async function testMcpServer(registry, id, options = {}) {
    const started = Date.now();
    const workingDirectory = path.resolve(options.workingDirectory ?? registry.getWorkingDirectory());
    const homeDir = path.resolve(options.homeDir ?? registry.getHomeDir());
    const sourceEnv = options.sourceEnv ?? process.env;
    const signal = AbortSignal.any([
        AbortSignal.timeout(15_000),
        ...(options.signal ? [options.signal] : []),
    ]);
    await registry.ensureDiscovered();
    const def = await registry.loadServer(id, { stageId: "mcp-test" });
    if (!("url" in def)) {
        const resolved = resolveMcpServerForSdk(id, def, { workingDirectory, sourceEnv });
        if ("command" in resolved) {
            const { serverCwd, serverEnv } = buildStdioLookupEnv(id, def, workingDirectory, sourceEnv);
            const found = await findExecutableInPath(resolved.command, serverCwd, serverEnv);
            const latencyMs = Date.now() - started;
            if (!found) {
                return {
                    ok: false,
                    status: "error",
                    statusLabel: "executável não encontrado",
                    message: `Executável "${sanitizePermissionText(def.command)}" não encontrado no PATH.`,
                    latencyMs,
                };
            }
            return {
                ok: true,
                status: "ready",
                statusLabel: "pronto (stdio)",
                message: `Comando stdio válido e executável disponível (${latencyMs}ms).`,
                latencyMs,
            };
        }
    }
    const scope = classifyScope(registry.getSourceInfo(id), workingDirectory, homeDir);
    const hasStaticHeaders = "headers" in def && Object.keys(def.headers).length > 0;
    const hasEnvRefs = extractReferencedEnvVars(def).length > 0;
    if (scope !== "global" && (hasStaticHeaders || hasEnvRefs) && !options.allowUntrustedNetwork) {
        return {
            ok: false,
            status: "configured",
            statusLabel: "requer confirmação",
            message: `MCP "${id}" vem do projeto/arquivo com headers ou variáveis. Confirme antes de enviar requisição externa.`,
            requiresConfirmation: true,
        };
    }
    const resolved = resolveMcpServerForSdk(id, def, { workingDirectory, sourceEnv });
    if (!("url" in resolved)) {
        return { ok: false, status: "error", statusLabel: "erro", message: "Endpoint HTTP obrigatório." };
    }
    const url = new URL(resolved.url);
    const local = url.protocol === "http:";
    safeUrl(url, local);
    if (def.type === "http" && !hasStaticHeaders) {
        try {
            const token = await authorize(id, url, {
                signal,
                ...(options.store ? { store: options.store } : {}),
            });
            const latencyMs = Date.now() - started;
            return {
                ok: true,
                status: "connected",
                statusLabel: token ? `conectado (${latencyMs}ms)` : `conectado sem login (${latencyMs}ms)`,
                message: token
                    ? `Conexão MCP autenticada com sucesso (${latencyMs}ms).`
                    : `Servidor MCP acessível sem autenticação (${latencyMs}ms).`,
                latencyMs,
            };
        }
        catch (error) {
            const latencyMs = Date.now() - started;
            const safeTarget = safeTargetLabel(def);
            const rawMsg = error instanceof Error ? error.message : String(error);
            const msg = rawMsg.split(resolved.url).join(safeTarget).split(url.href).join(safeTarget);
            const needsLogin = /Autenticação necessária|401/i.test(msg);
            return {
                ok: false,
                status: needsLogin ? "needs_login" : "error",
                statusLabel: needsLogin ? "requer login (OAuth)" : "falha na conexão",
                message: redactSecrets(msg),
                latencyMs,
            };
        }
    }
    // HTTP com headers estáticos ou SSE: testa handshake MCP (HTTP) ou HEAD (SSE) com os headers configurados.
    try {
        if (def.type === "http") {
            const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
            const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
            let failureStatus;
            const transport = new StreamableHTTPClientTransport(url, {
                requestInit: resolved.headers ? { headers: resolved.headers } : {},
                fetch: async (input, init) => {
                    safeUrl(new URL(input instanceof Request ? input.url : input), local);
                    const response = await fetch(input, { ...init, redirect: "error", signal });
                    if (!response.ok && init?.method === "POST")
                        failureStatus = response.status;
                    return response;
                },
            });
            const client = new Client({ name: "devx", version: getDevxVersion() });
            try {
                await client.connect(transport, { signal, timeout: 15_000 });
                const latencyMs = Date.now() - started;
                return {
                    ok: true,
                    status: "connected",
                    statusLabel: `conectado (${latencyMs}ms)`,
                    message: `Handshake MCP HTTP concluído com sucesso (${latencyMs}ms).`,
                    latencyMs,
                };
            }
            catch {
                const latencyMs = Date.now() - started;
                return {
                    ok: false,
                    status: "error",
                    statusLabel: failureStatus ? `HTTP ${failureStatus}` : "falha na conexão",
                    message: failureStatus
                        ? `MCP "${id}" respondeu HTTP ${failureStatus}. Verifique URL e headers.`
                        : `Não foi possível conectar ao MCP "${id}". Verifique rede, URL e headers.`,
                    latencyMs,
                };
            }
            finally {
                if (transport.sessionId && !signal.aborted)
                    await transport.terminateSession().catch(() => { });
                await client.close().catch(() => { });
            }
        }
        const resp = await fetch(url, {
            method: "HEAD",
            headers: resolved.headers,
            redirect: "manual",
            signal,
        });
        const latencyMs = Date.now() - started;
        if (resp.ok) {
            return {
                ok: true,
                status: "connected",
                statusLabel: `alcançável (${latencyMs}ms)`,
                message: `Endpoint SSE respondeu HTTP ${resp.status} (${latencyMs}ms).`,
                latencyMs,
            };
        }
        return {
            ok: false,
            status: "error",
            statusLabel: `HTTP ${resp.status}`,
            message: `Endpoint SSE respondeu HTTP ${resp.status}. Verifique URL e headers.`,
            latencyMs,
        };
    }
    catch (error) {
        const latencyMs = Date.now() - started;
        return {
            ok: false,
            status: "error",
            statusLabel: "falha na conexão",
            message: error instanceof Error && error.name === "AbortError"
                ? "Tempo esgotado ao testar o servidor MCP."
                : `Falha de rede ou TLS ao testar "${id}".`,
            latencyMs,
        };
    }
}
/** Executa o login OAuth interativo pelo navegador para um MCP HTTP sem headers estáticos. */
export async function loginMcpServer(registry, id, options = {}) {
    const workingDirectory = path.resolve(options.workingDirectory ?? registry.getWorkingDirectory());
    const homeDir = path.resolve(options.homeDir ?? registry.getHomeDir());
    const sourceEnv = options.sourceEnv ?? process.env;
    await registry.ensureDiscovered();
    const def = await registry.loadServer(id, { stageId: "mcp-login" });
    if (def.type !== "http" || Object.keys(def.headers).length) {
        throw new Error("OAuth requer MCP HTTP sem headers estáticos.");
    }
    const scope = classifyScope(registry.getSourceInfo(id), workingDirectory, homeDir);
    if (scope !== "global" && extractReferencedEnvVars(def).length > 0 && !options.allowUntrustedNetwork) {
        throw new Error(`MCP "${id}" vem do projeto/arquivo com variáveis na URL. Confirme antes de iniciar login externo.`);
    }
    const resolved = resolveMcpServerForSdk(id, { ...def, headers: {} }, { workingDirectory, sourceEnv });
    if (!("url" in resolved))
        throw new Error("Endpoint HTTP obrigatório.");
    const url = new URL(resolved.url);
    const safeTarget = safeTargetLabel(def);
    options.onStatus?.(`Verificando ${id} em ${safeTarget}…`);
    const token = await authorize(id, url, {
        signal: options.signal,
        ...(options.store ? { store: options.store } : {}),
        ...(options.browser ? { browser: options.browser } : {}),
        prompt: async (_, origin) => {
            options.onStatus?.(`Conclua o login em ${origin} no navegador. Esc cancela.`);
            return true;
        },
    });
    return {
        ok: true,
        tokenPresent: Boolean(token),
        message: token ? `MCP "${id}" autenticado com sucesso.` : `MCP "${id}" acessível sem login.`,
    };
}
/** Remove a credencial OAuth local de um MCP HTTP sob trava exclusiva. */
export async function logoutMcpServer(registry, id, options = {}) {
    const workingDirectory = path.resolve(options.workingDirectory ?? registry.getWorkingDirectory());
    await registry.ensureDiscovered();
    const def = await registry.loadServer(id, { stageId: "mcp-logout" });
    if (def.type !== "http") {
        throw new Error("OAuth requer MCP HTTP.");
    }
    const resolved = resolveMcpServerForSdk(id, { ...def, headers: {} }, { workingDirectory });
    if (!("url" in resolved))
        throw new Error("Endpoint HTTP obrigatório.");
    const url = new URL(resolved.url);
    const key = credentialKey(id, url);
    const store = options.store ?? (await vault(key));
    const signal = AbortSignal.any([
        AbortSignal.timeout(180_000),
        ...(options.signal ? [options.signal] : []),
    ]);
    // Uma renovação em andamento gravaria a credencial de volta.
    const removed = await exclusive(key, signal, () => interruptible(signal, store.deleteCredential(signal))).catch((error) => {
        throw error instanceof LoginError ? error : vaultError();
    });
    return {
        removed,
        message: removed ? `Credencial local de "${id}" removida.` : `Nenhuma credencial local salva para "${id}".`,
    };
}
/** Adiciona um servidor MCP em `~/.devx/config.toml` (global) ou `<cwd>/.devx/config.toml` (projeto). */
export async function saveMcpServerConfig(registry, input) {
    const id = McpServerIdSchema.parse(input.id.trim());
    const definition = McpServerDefinitionSchema.parse(input.definition);
    const workingDirectory = path.resolve(input.workingDirectory ?? registry.getWorkingDirectory());
    const homeDir = path.resolve(input.homeDir ?? registry.getHomeDir());
    if (!input.overwrite) {
        const existsInTarget = input.scope === "global"
            ? Object.hasOwn((await loadDevxConfig(path.join(homeDir, ".devx", "__global_only__"), homeDir)).config.mcp_servers, id)
            : (() => {
                const targetPath = path.resolve(resolveProjectConfigPath(workingDirectory));
                return loadDevxConfig(workingDirectory, homeDir).then((loaded) => {
                    const existingSource = loaded.mcpServerSources[id];
                    return Boolean(existingSource && path.resolve(existingSource) === targetPath);
                });
            })();
        if (await existsInTarget) {
            throw new Error(`Já existe um servidor MCP "${id}" no escopo ${input.scope === "global" ? "global" : "do projeto"}. Remova-o antes ou edite o config.toml para preservar headers/env/filtros.`);
        }
    }
    const saved = input.scope === "global"
        ? await saveUserDevxConfig({ mcp_servers: { [id]: definition } }, homeDir)
        : await saveDevxConfig(workingDirectory, { mcp_servers: { [id]: definition } });
    await registry.discover();
    return { filePath: saved.filePath };
}
/** Remove um servidor MCP de `~/.devx/config.toml` ou `<cwd>/.devx/config.toml` e limpa eventual credencial OAuth local. */
export async function removeMcpServerConfig(registry, id, options) {
    options.signal?.throwIfAborted();
    const workingDirectory = path.resolve(options.workingDirectory ?? registry.getWorkingDirectory());
    const homeDir = path.resolve(options.homeDir ?? registry.getHomeDir());
    let credentialRemoved = false;
    try {
        await registry.ensureDiscovered();
        options.signal?.throwIfAborted();
        if (registry.has(id)) {
            const def = await registry.loadServer(id, { stageId: "mcp-remove" });
            if (def.type === "http" && Object.keys(def.headers).length === 0) {
                const res = await logoutMcpServer(registry, id, {
                    workingDirectory,
                    signal: options.signal,
                    store: options.store,
                }).catch((error) => {
                    if (options.signal?.aborted)
                        throw error;
                    return { removed: false };
                });
                credentialRemoved = res.removed;
            }
        }
    }
    catch (error) {
        if (options.signal?.aborted)
            throw error;
        // Não impede a remoção da configuração se o cofre estiver indisponível.
    }
    options.signal?.throwIfAborted();
    const saved = options.scope === "global"
        ? await saveUserDevxConfig({ mcp_servers: { [id]: null } }, homeDir)
        : await saveDevxConfig(workingDirectory, { mcp_servers: { [id]: null } });
    await registry.discover();
    return { filePath: saved.filePath, credentialRemoved };
}
export async function mcpCommand(registry, args) {
    const [action = "list", id] = args;
    await registry.ensureDiscovered();
    if (registry.getDiscoveryErrors().length)
        throw new Error("Falha ao carregar a configuração MCP. Execute devx doctor.");
    const load = (name) => registry.loadServer(name, { stageId: "mcp" });
    if (action === "list" && args.length <= 1) {
        const names = registry.listAvailableIds();
        if (!names.length)
            console.log("Nenhum servidor MCP configurado.");
        for (const name of names) {
            const def = await load(name);
            console.log(name, def.type, "url" in def && Object.keys(def.headers).length ? "headers configurados" : "");
        }
        return;
    }
    if (!id || args.length !== 2 || !["login", "logout"].includes(action))
        throw new Error("Uso: devx mcp list | login <id> | logout <id>");
    if (action === "logout") {
        const res = await logoutMcpServer(registry, id, { workingDirectory: process.cwd() });
        console.log(res.removed ? "Credencial local removida." : "Nenhuma credencial local.");
        return;
    }
    const controller = new AbortController();
    const cancel = () => controller.abort();
    process.once("SIGINT", cancel);
    try {
        const res = await loginMcpServer(registry, id, {
            workingDirectory: process.cwd(),
            signal: controller.signal,
            onStatus: (msg) => console.log(msg),
            allowUntrustedNetwork: true,
        });
        console.log(res.tokenPresent ? "MCP autenticado." : "Servidor acessível sem login.");
    }
    finally {
        process.off("SIGINT", cancel);
    }
}
//# sourceMappingURL=mcp-oauth.js.map