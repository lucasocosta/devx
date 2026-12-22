import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { resolveMcpServerForSdk } from "../core/mcp-registry.js";
class LoginError extends Error {
}
const vaultError = () => new LoginError("Cofre de credenciais do sistema indisponível. Verifique o acesso ao cofre.");
async function vault(id, url) {
    const { AsyncEntry } = await import("@napi-rs/keyring");
    const key = createHash("sha256")
        .update(JSON.stringify([id, url.href]))
        .digest("hex");
    return new AsyncEntry("devx-mcp", key);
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
    // Um cofre à espera de desbloqueio pode nunca responder.
    const interruptible = (operation) => new Promise((resolve, reject) => {
        signal.throwIfAborted();
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        operation.then(resolve, reject);
    });
    const local = url.protocol === "http:";
    safeUrl(url, local);
    const store = options.store ?? (await vault(id, url).catch(() => undefined));
    let grant = {};
    let readable = false;
    try {
        if (store) {
            grant = JSON.parse((await interruptible(store.getPassword())) ?? "{}");
            readable = true;
        }
    }
    catch {
        /* Public servers can still work without an OS vault. */
    }
    const request = async (input, init) => {
        safeUrl(new URL(input instanceof Request ? input.url : input), local);
        return fetch(input, {
            ...init,
            redirect: "error",
            signal: AbortSignal.any([signal, ...(init?.signal ? [init.signal] : []), AbortSignal.timeout(15000)]),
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
        const client = new Client({ name: "devx", version: "1.2.0" });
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
    let listener;
    try {
        signal.throwIfAborted();
        const response = await probe(grant.tokens?.access_token);
        if (!response)
            return grant.tokens?.access_token;
        if (response.status !== 401)
            throw new LoginError(`MCP "${id}" respondeu HTTP ${response.status}. Verifique URL e permissões.`);
        if (!readable || !store)
            throw vaultError();
        if (!options.prompt && !grant.tokens?.refresh_token)
            throw new LoginError(`Autenticação necessária. Execute devx mcp login ${id}.`);
        const { auth, extractWWWAuthenticateParams } = await import("@modelcontextprotocol/sdk/client/auth.js");
        const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(response);
        if (!grant.tokens?.refresh_token)
            grant = {};
        listener = await callback(signal);
        const { state, redirectUrl, result } = listener;
        let verifier = "";
        const provider = {
            redirectUrl,
            clientMetadata: {
                client_name: "devx",
                redirect_uris: [redirectUrl],
                grant_types: ["authorization_code", "refresh_token"],
                response_types: ["code"],
                token_endpoint_auth_method: "none",
            },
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
                if (!options.prompt)
                    throw new LoginError(`Autenticação necessária. Execute devx mcp login ${id}.`);
                if (!(await options.prompt(id, target.origin, signal)))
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
        const params = { serverUrl: url, scope, resourceMetadataUrl, fetchFn: request };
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
        signal.throwIfAborted();
        await interruptible(store.setPassword(JSON.stringify(grant))).catch(() => {
            throw vaultError();
        });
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
        const removed = await vault(id, url)
            .then((s) => s.deleteCredential())
            .catch(() => {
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