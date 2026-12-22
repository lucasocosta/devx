import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { resolveMcpServerForSdk } from "../core/mcp-registry.js";
import { isLiveProcess, withFileLock } from "../core/file-lock.js";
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
    operation.then(resolve, reject);
    if (signal.aborted)
        reject(signal.reason);
    else
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
});
/** Prazo, depois do cancelamento, para concluir uma renovação já enviada ao servidor. */
const COMMIT_GRACE_MS = 2_000;
/**
 * Um processo por vez altera cada credencial. Nunca envolve a espera pelo navegador. O cancelamento
 * interrompe a espera pela trava; depois de obtida, é a operação que o trata.
 */
async function exclusive(key, signal, operation) {
    const lock = path.join(os.homedir(), ".devx", "locks", `mcp-${key}.lock`);
    while (true) {
        // withFileLock não é cancelável: a espera por um dono ativo fica aqui, e o abandono, com ela.
        for (const end = Date.now() + 30_000; Date.now() < end; await delay(50, undefined, { signal })) {
            const pid = await readFile(lock, "utf8").then((data) => JSON.parse(data).pid).catch(() => undefined);
            if (!isLiveProcess(pid))
                break;
        }
        signal.throwIfAborted();
        let acquired = false;
        try {
            return await new Promise((resolve, reject) => {
                withFileLock(lock, "credencial MCP", async () => {
                    signal.throwIfAborted();
                    acquired = true;
                    return operation();
                }).then(resolve, reject);
                signal.addEventListener("abort", () => { if (!acquired)
                    reject(signal.reason); }, { once: true });
            });
        }
        catch (error) {
            signal.throwIfAborted();
            if (acquired)
                throw error;
            // Sem onde criar a trava, como em uma pasta pessoal somente leitura, resta reler o cofre após a recusa.
            if (error.code)
                return operation();
        }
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
    const read = async () => {
        signal.throwIfAborted();
        return JSON.parse((await interruptible(signal, store.getPassword(signal))) ?? "{}");
    };
    const save = async (value) => {
        await interruptible(commit.signal, store.setPassword(JSON.stringify(value), commit.signal)).catch(() => {
            throw new LoginError("O MCP aceitou o login, mas o devx não conseguiu salvar a credencial no cofre do sistema.");
        });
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
        const client = new Client({ name: "devx", version: "1.2.1" });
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
    /**
     * Renova sem abrir o navegador nem registrar cliente. Um token de renovação rotativo vale uma única vez:
     * outro processo pode tê-lo usado antes da trava ou, sem trava, como até a v1.2.1, durante a renovação.
     * Retorna `undefined` se for preciso um novo login.
     */
    async function renew(params) {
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
        try {
            await auth(provider, {
                ...params,
                fetchFn: (input, init) => request(input, init, init?.method === "POST" ? commit.signal : signal),
            });
        }
        catch (error) {
            signal.throwIfAborted();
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
        await save(next);
        const token = next.tokens.access_token;
        return (await unauthorized(token)) ? undefined : token;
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
            const renewed = await exclusive(key, signal, () => renew(params));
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
    const def = await load(id);
    if (def.type !== "http" || (action === "login" && Object.keys(def.headers).length))
        throw new Error("OAuth requer MCP HTTP sem headers estáticos.");
    const resolved = resolveMcpServerForSdk(id, { ...def, headers: {} }, { workingDirectory: process.cwd() });
    if (!("url" in resolved))
        throw new Error("Endpoint HTTP obrigatório.");
    const url = new URL(resolved.url);
    if (action === "logout") {
        const key = credentialKey(id, url);
        const store = await vault(key);
        // Uma renovação em andamento gravaria a credencial de volta.
        const removed = await exclusive(key, AbortSignal.timeout(180_000), () => store.deleteCredential()).catch(() => {
            throw vaultError();
        });
        console.log(removed ? "Credencial local removida." : "Nenhuma credencial local.");
        return;
    }
    const controller = new AbortController();
    const cancel = () => controller.abort();
    process.once("SIGINT", cancel);
    try {
        console.log(`Verificando ${id} em ${url.origin}…`);
        const token = await authorize(id, url, {
            signal: controller.signal,
            prompt: async (_, origin) => {
                console.log(`Conclua o login em ${origin} no navegador. Ctrl+C cancela.`);
                return true;
            },
        });
        console.log(token ? "MCP autenticado." : "Servidor acessível sem login.");
    }
    finally {
        process.off("SIGINT", cancel);
    }
}
//# sourceMappingURL=mcp-oauth.js.map