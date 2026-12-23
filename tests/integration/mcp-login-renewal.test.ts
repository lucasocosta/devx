import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { getEventListeners, once } from "node:events";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { withFileLock } from "../../src/core/file-lock.js";
import { authorize } from "../../src/runtime/mcp-oauth.js";

// O sistema recusa criar os próximos `times` arquivos de trava ou, com `readOnly`, qualquer um.
const failure = vi.hoisted(() => ({ code: "", times: 0, readOnly: false }));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  const failing = <A extends unknown[], R>(real: (...args: A) => Promise<R>, target: number) => async (...args: A) => {
    // Em um disco somente leitura, o Node informa ENOENT na criação recursiva de pastas.
    if (failure.readOnly) {
      const code = (real as unknown) === fs.mkdir ? "ENOENT" : "EROFS";
      throw Object.assign(new Error(`${code}: simulado`), { code });
    }
    if (failure.times > 0 && /mcp-\w+\.lock/.test(String(args[target]))) {
      failure.times--;
      throw Object.assign(new Error(`${failure.code}: simulado`), { code: failure.code });
    }
    return real(...args);
  };
  const mocked = {
    ...fs, link: failing(fs.link, 1), open: failing(fs.open, 0), writeFile: failing(fs.writeFile, 0),
    mkdir: failing(fs.mkdir as (...args: unknown[]) => Promise<unknown>, 0),
  };
  return { ...mocked, default: mocked };
});

const locks = path.join(os.homedir(), ".devx", "locks");
const lockOf = (endpoint: URL) =>
  path.join(locks, `mcp-${createHash("sha256").update(JSON.stringify(["demo", endpoint.href])).digest("hex")}.lock`);
afterEach(async () => {
  Object.assign(failure, { times: 0, readOnly: false });
  await rm(path.join(os.homedir(), ".devx"), { recursive: true, force: true });
});

/** Servidor que exige o endereço de retorno exato, o cliente certo e usa cada token de renovação uma vez. */
async function strictServer(hooks: Partial<Record<"unauthorized" | "refresh" | "discovery", () => Promise<void>>> = {}) {
  const clients = new Map<string, string[]>();
  const codes = new Map<string, { client: string; redirect: string; challenge: string }>();
  const refreshTokens = new Map<string, string>();
  const refreshedBy: string[] = [];
  const state = { access: "", reused: 0, refreshedBy, clients, refreshTokens, issue: (client: string) => issue(client) };
  const issue = (client: string) => {
    const refresh = randomUUID();
    refreshTokens.clear();
    refreshTokens.set(refresh, client);
    state.access = randomUUID();
    return { access_token: state.access, refresh_token: refresh, token_type: "Bearer" };
  };
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    const json = (body: unknown, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const url = new URL(req.url!, base);
    if (url.pathname === "/mcp") {
      if (req.headers.authorization !== `Bearer ${state.access}`) {
        await hooks.unauthorized?.();
        return res.writeHead(401).end();
      }
      if (req.method !== "POST") return res.writeHead(405).end();
      const rpc = JSON.parse(data);
      if (rpc.method === "notifications/initialized") return res.writeHead(202).end();
      return json({ jsonrpc: "2.0", id: rpc.id, result: {
        protocolVersion: rpc.params.protocolVersion, capabilities: {}, serverInfo: { name: "test", version: "1" },
      } });
    }
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      await hooks.discovery?.();
      return json({
        issuer: base, authorization_endpoint: `${base}/login`, token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`, response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
      });
    }
    if (url.pathname === "/register") {
      const id = `cliente-${clients.size + 1}`;
      clients.set(id, JSON.parse(data).redirect_uris);
      return json({ ...JSON.parse(data), client_id: id });
    }
    if (url.pathname === "/login") {
      const query = url.searchParams;
      const redirect = query.get("redirect_uri")!;
      if (!clients.get(query.get("client_id")!)?.includes(redirect)) return json({ error: "invalid_redirect_uri" }, 400);
      const code = randomUUID();
      codes.set(code, { client: query.get("client_id")!, redirect, challenge: query.get("code_challenge")! });
      return res.writeHead(302, { Location: `${redirect}?code=${code}&state=${query.get("state")}` }).end();
    }
    if (url.pathname === "/token") {
      const form = new URLSearchParams(data);
      const client = form.get("client_id")!;
      if (form.get("grant_type") === "refresh_token") {
        await hooks.refresh?.();
        if (refreshTokens.get(form.get("refresh_token")!) !== client) {
          // Reutilizar um token de renovação revoga a credencial inteira, como manda a RFC 9700.
          state.reused++;
          refreshTokens.clear();
          state.access = randomUUID();
          return json({ error: "invalid_grant" }, 400);
        }
        refreshedBy.push(client);
        return json(issue(client));
      }
      const code = codes.get(form.get("code")!);
      const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
      if (!code || code.client !== client || code.redirect !== form.get("redirect_uri") || code.challenge !== challenge)
        return json({ error: "invalid_grant" }, 400);
      return json(issue(client));
    }
    res.writeHead(404).end();
  };
  const server = createServer((req, res) => void handle(req, res)).listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => {
    server.close();
    server.closeAllConnections();
  });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { endpoint: new URL(`${base}/mcp`), state };
}

function memoryStore() {
  const store = {
    secret: null as string | null,
    getPassword: async () => store.secret,
    setPassword: async (value: string) => {
      store.secret = value;
    },
    deleteCredential: async () => true,
  };
  return store;
}

const browser = async (target: string) => {
  const response = await fetch(target);
  if (!response.ok) throw new Error(`navegador: HTTP ${response.status}`);
};
const expire = (server: Awaited<ReturnType<typeof strictServer>>) => {
  server.state.access = randomUUID();
};

it("registra o novo endereço de retorno ao perder a renovação e renova com o cliente guardado", async () => {
  const server = await strictServer();
  const store = memoryStore();
  const prompt = vi.fn(async () => true);
  const login = () => authorize("demo", server.endpoint, { store, browser, prompt });

  await login();
  expire(server);
  await login();
  expect(prompt).toHaveBeenCalledTimes(1);
  expect(server.state.refreshedBy).toEqual(["cliente-1"]);

  server.state.refreshTokens.clear();
  expire(server);
  const before = store.secret;
  await expect(authorize("demo", server.endpoint, { store })).rejects.toThrow("devx mcp login demo");
  expect(server.state.clients.size).toBe(1);
  expect(store.secret).toBe(before);

  expect(await login()).toBe(server.state.access);
  expect(prompt).toHaveBeenCalledTimes(2);
  expect([...server.state.clients.keys()]).toEqual(["cliente-1", "cliente-2"]);

  expire(server);
  expect(await authorize("demo", server.endpoint, { store })).toBe(server.state.access);
  expect(server.state.refreshedBy).toEqual(["cliente-1", "cliente-2"]);
});

it("renovações simultâneas usam o token de renovação uma única vez", async () => {
  let refused = 0;
  let release!: () => void;
  const everyone = new Promise<void>((resolve) => { release = resolve; });
  let hold = false;
  const server = await strictServer({
    // Todos leem a credencial antiga antes de alguém renovar.
    unauthorized: async () => {
      if (!hold) return;
      if (++refused === 3) release();
      await everyone;
    },
  });
  const store = memoryStore();
  await authorize("demo", server.endpoint, { store, browser, prompt: async () => true });
  expire(server);
  hold = true;
  const tokens = await Promise.all([1, 2, 3].map(() => authorize("demo", server.endpoint, { store })));
  expect(tokens).toEqual(Array(3).fill(server.state.access));
  expect(server.state.refreshedBy).toHaveLength(1);
  expect(server.state.reused).toBe(0);
  expect(await readdir(locks)).toEqual([]);
});

it("sem trava, usa a credencial que outro processo gravou durante a renovação recusada", async () => {
  await mkdir(path.dirname(locks), { recursive: true });
  await writeFile(locks, "não é uma pasta");
  let other: (() => Promise<void>) | undefined;
  const server = await strictServer({ refresh: async () => { await other?.(); } });
  const store = memoryStore();
  await authorize("demo", server.endpoint, { store, browser, prompt: async () => true });
  expire(server);
  other = async () => {
    other = undefined;
    const grant = JSON.parse(store.secret!);
    server.state.refreshTokens.clear();
    grant.tokens = { ...grant.tokens, access_token: server.state.access, refresh_token: "outro" };
    // O outro processo só grava depois da recusa.
    setTimeout(() => { store.secret = JSON.stringify(grant); server.state.access = grant.tokens.access_token; }, 200);
  };
  expect(await authorize("demo", server.endpoint, { store })).toBe(server.state.access);
});

it("a trava pode ser cancelada e não é mantida enquanto a pessoa está no navegador", async () => {
  const server = await strictServer();
  const store = memoryStore();
  await authorize("demo", server.endpoint, {
    store, browser,
    prompt: async () => {
      expect(await readdir(locks).catch(() => [])).toEqual([]);
      return true;
    },
  });
  expire(server);
  await withFileLock(lockOf(server.endpoint), "teste", async () => {
    const controller = new AbortController();
    const pending = authorize("demo", server.endpoint, { store, signal: controller.signal });
    setTimeout(() => controller.abort(), 200);
    await expect(pending).rejects.toThrow("Login MCP cancelado.");
    // Quem desistiu não fica na fila.
    expect(await readdir(locks)).toHaveLength(1);
  });
  expect(server.state.refreshedBy).toEqual([]);
  expect(await authorize("demo", server.endpoint, { store })).toBe(server.state.access);
});

it("cancelar durante a troca do token de renovação não perde a credencial nem espera um cofre mudo", async () => {
  let controller = new AbortController();
  let sent = 0;
  const server = await strictServer({
    refresh: async () => {
      sent++;
      controller.abort();
    },
  });
  const store = memoryStore();
  // Como o cofre real, uma gravação interrompida não acontece.
  const slow = {
    ...store,
    getPassword: async () => store.secret,
    setPassword: (value: string, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        store.secret = value;
        resolve();
      }, 100);
      signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(signal.reason);
      });
    }),
  };
  await authorize("demo", server.endpoint, { store, browser, prompt: async () => true });
  expire(server);
  await expect(authorize("demo", server.endpoint, { store: slow, signal: controller.signal }))
    .rejects.toThrow("Login MCP cancelado.");
  expect(sent).toBe(1);
  expect(await authorize("demo", server.endpoint, { store })).toBe(server.state.access);
  expect(sent).toBe(1);

  expire(server);
  controller = new AbortController();
  const mute = { ...slow, setPassword: () => new Promise<void>(() => {}) };
  const started = Date.now();
  await expect(authorize("demo", server.endpoint, { store: mute, signal: controller.signal }))
    .rejects.toThrow("Login MCP cancelado.");
  expect(Date.now() - started).toBeLessThan(4_000);
  expect(await readdir(locks)).toEqual([]);
});

/** Servidor com uma credencial vencida no cofre. */
async function expired(hooks: Parameters<typeof strictServer>[0] = {}) {
  const active: typeof hooks = {};
  const server = await strictServer({
    refresh: async () => active.refresh?.(),
    discovery: async () => active.discovery?.(),
  });
  const store = memoryStore();
  await authorize("demo", server.endpoint, { store, browser, prompt: async () => true });
  expire(server);
  Object.assign(active, hooks);
  return { server, store, lock: lockOf(server.endpoint), renew: () => authorize("demo", server.endpoint, { store }) };
}

it("não renova sem trava quando o sistema falha ao criá-la, e insiste se a falha for passageira", async () => {
  const locked = vi.fn();
  const { server, store, lock, renew } = await expired({
    refresh: async () => { locked((await readdir(locks)).includes(path.basename(lock))); },
  });
  const before = store.secret;
  Object.assign(failure, { code: "ENOSPC", times: Infinity });
  await expect(renew()).rejects.toThrow("(ENOSPC)");
  expect(locked).not.toHaveBeenCalled();
  expect(store.secret).toBe(before);

  // No Windows, EPERM também é uma trava em exclusão: só vale se nenhum arquivo puder ser criado ali.
  for (const code of ["EMFILE", "EIO", "EPERM"]) {
    // A senha da fila e a trava.
    Object.assign(failure, { code, times: 2 });
    expect(await renew()).toBe(server.state.access);
    expect(failure.times).toBe(0);
    expect(locked).toHaveBeenLastCalledWith(true);
    expire(server);
  }
  expect(server.state.refreshedBy).toHaveLength(3);
});

it("uma falha passageira depois de esperar outro dono tem o próprio prazo", async () => {
  const { server, lock, renew } = await expired();
  let renewal: Promise<unknown> | undefined;
  await withFileLock(lock, "teste", async () => {
    Object.assign(failure, { code: "EMFILE", times: 2 });
    renewal = renew();
    await vi.waitFor(async () => expect(await readdir(`${lock}.queue`)).toHaveLength(1), 5_000);
    await new Promise((resolve) => setTimeout(resolve, 2_200));
    // A ligação da senha e a criação direta da trava.
    failure.times = 2;
    await vi.waitFor(() => expect(failure.times).toBe(0), 5_000);
  });
  expect(await renewal).toBe(server.state.access);
  expect(server.state.refreshedBy).toHaveLength(1);
});

it("uma trava inválida falha na hora, sem renovar", async () => {
  const { server, lock, renew } = await expired();
  await mkdir(lock);
  await expect(renew()).rejects.toThrow(/trava da credencial MCP em .*inválida/);
  expect(server.state.refreshedBy).toEqual([]);
});

it("espera na fila da trava e não se detém por um PID de outro contêiner", async () => {
  const order: string[] = [];
  const { lock, renew } = await expired({ refresh: async () => { order.push("renovação"); } });
  let later: Promise<unknown> | undefined;
  let renewal: Promise<unknown> | undefined;
  await withFileLock(lock, "teste", async () => {
    renewal = renew();
    await vi.waitFor(async () => expect(await readdir(`${lock}.queue`)).toHaveLength(1), 5_000);
    later = withFileLock(lock, "teste", async () => { order.push("quem chegou depois"); });
    await vi.waitFor(async () => expect(await readdir(`${lock}.queue`)).toHaveLength(2), 5_000);
  });
  await Promise.all([renewal, later]);
  expect(order).toEqual(["renovação", "quem chegou depois"]);

  const foreign = await expired();
  await writeFile(foreign.lock, JSON.stringify({ pid: process.pid, host: os.hostname(), ns: "outro contêiner" }));
  await utimes(foreign.lock, 1, 1);
  const started = Date.now();
  expect(await foreign.renew()).toBe(foreign.server.state.access);
  expect(Date.now() - started).toBeLessThan(5_000);
});

const deadPid = spawnSync(process.execPath, ["-e", ""]).pid;
/** Outro processo assumiu a trava enquanto este estava suspenso, e foi encerrado depois de `action`. */
const takeover = async (lock: string, action: () => void) => {
  await writeFile(lock, JSON.stringify({ pid: deadPid }));
  action();
};

it.each([
  ["salva a credencial renovada se o cofre não mudou", "igual"],
  ["não refaz a credencial apagada por um logout", "logout"],
  ["não substitui uma credencial mais nova", "login"],
])("ao perder a trava durante a renovação, %s", async (_title, change) => {
  let action = () => {};
  const { server, store, lock, renew } = await expired({ refresh: () => takeover(lock, action) });
  if (change === "logout") action = () => { store.secret = null; };
  const newer = "credencial de outro login";
  if (change === "login") action = () => { store.secret = JSON.stringify({ tokens: { access_token: newer, token_type: "Bearer" } }); };
  const saved = vi.spyOn(store, "setPassword");
  if (change === "igual") {
    expect(await renew()).toBe(server.state.access);
    expect(JSON.parse(store.secret!).tokens.access_token).toBe(server.state.access);
    expect(saved).toHaveBeenCalledTimes(1);
  } else {
    await expect(renew()).rejects.toThrow("devx mcp login demo");
    expect(saved).not.toHaveBeenCalled();
    if (change === "logout") expect(store.secret).toBeNull();
    else expect(store.secret).toContain(newer);
  }
  expect(await readdir(locks)).toEqual([]);
});

it("ao perder a trava antes do pedido, não usa o token de renovação que outro processo já trocou", async () => {
  const { server, store, renew, lock } = await expired({
    discovery: async () => {
      if (JSON.parse(store.secret!).outro) return;
      await takeover(lock, () => {
        const grant = JSON.parse(store.secret!);
        store.secret = JSON.stringify({ ...grant, outro: true, tokens: server.state.issue(grant.client.client_id) });
      });
    },
  });
  expect(await renew()).toBe(server.state.access);
  expect(server.state.reused).toBe(0);
  expect(server.state.refreshedBy).toEqual([]);
});

it.each(["um arquivo no lugar da pasta", "um disco somente leitura"])("com %s, renova sem trava, mas não refaz a credencial apagada", async (kind) => {
  let logout = false;
  const { server, store, renew } = await expired({ refresh: async () => { if (logout) store.secret = null; } });
  await rm(kind.includes("arquivo") ? locks : path.dirname(locks), { recursive: true });
  if (kind.includes("arquivo")) await writeFile(locks, "não é uma pasta");
  else failure.readOnly = true;
  expect(await renew()).toBe(server.state.access);
  expect(JSON.parse(store.secret!).tokens.access_token).toBe(server.state.access);
  expire(server);
  logout = true;
  await expect(renew()).rejects.toThrow("devx mcp login demo");
  expect(store.secret).toBeNull();
});

it("nada fica preso ao cancelamento depois que o cofre responde", async () => {
  const { server, store } = await expired();
  let limit: AbortSignal | undefined;
  const setPassword = (value: string, signal?: AbortSignal) => {
    limit = signal;
    return store.setPassword(value);
  };
  await authorize("demo", server.endpoint, { store: { ...store, getPassword: store.getPassword, setPassword } });
  expect(limit?.aborted).toBe(false);
  expect(getEventListeners(limit!, "abort")).toEqual([]);
});

it("distingue falha de releitura sem divulgar o trecho inválido do JSON do cofre", async () => {
  const store = memoryStore();
  const server = await strictServer({ refresh: async () => { store.secret = "tempoSECRET"; } });
  await authorize("demo", server.endpoint, { store, browser, prompt: async () => true });
  expire(server);
  failure.readOnly = true;
  await expect(authorize("demo", server.endpoint, { store }))
    .rejects.toThrow(/^Falha ao reler a credencial MCP do cofre do sistema\.$/);
  expect(store.secret).toBe("tempoSECRET");
});
