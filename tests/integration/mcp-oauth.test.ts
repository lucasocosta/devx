import { createServer } from "node:http";
import { getEventListeners, once } from "node:events";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { CopilotClient } from "@microsoft/copilot-sdk";
import { expect, it, vi } from "vitest";
import { McpRegistry } from "../../src/core/mcp-registry.js";
import { CopilotSdkRuntime, createHarness, RecordReplayRuntime, SessionStore } from "../../src/index.js";
import * as oauth from "../../src/runtime/mcp-oauth.js";

const { authorize, mcpCommand } = oauth;

it("autentica MCP com PKCE, rejeita state errado, reutiliza e renova a credencial", async () => {
  let secret: string | null = null,
    redirect = "",
    challenge = "",
    active = "first",
    logins = 0,
    refreshes = 0;
  const store = {
    getPassword: async () => secret,
    setPassword: async (v: string) => {
      secret = v;
    },
    deleteCredential: async () => {
      secret = null;
      return true;
    },
  };
  const server = createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    const form = new URLSearchParams(data);
    const json = (body: unknown) => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(body));
    };
    if (req.url === "/mcp") {
      if (req.headers.authorization === "Bearer " + active) {
        if (req.method !== "POST") return res.writeHead(405).end();
        const rpc = JSON.parse(data);
        if (rpc.method === "notifications/initialized") return res.writeHead(202).end();
        return json({
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            protocolVersion: rpc.params.protocolVersion,
            capabilities: {},
            serverInfo: { name: "test", version: "1" },
          },
        });
      }
      res
        .writeHead(401, {
          "WWW-Authenticate": 'Bearer resource_metadata="' + base + '/.well-known/oauth-protected-resource"',
        })
        .end();
      return;
    }
    if (req.url?.startsWith("/.well-known/oauth-protected-resource"))
      return json({ resource: base + "/mcp", authorization_servers: [base] });
    if (req.url === "/.well-known/oauth-authorization-server")
      return json({
        issuer: base,
        authorization_endpoint: base + "/login",
        token_endpoint: base + "/token",
        registration_endpoint: base + "/register",
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
      });
    if (req.url === "/register") {
      redirect = JSON.parse(data).redirect_uris[0];
      return json({ ...JSON.parse(data), client_id: "devx-test" });
    }
    if (req.url === "/token") {
      if (form.get("grant_type") === "refresh_token") {
        if (form.get("refresh_token") !== "refresh") return res.writeHead(400).end();
        refreshes++;
      } else if (
        form.get("code") !== "test-code" ||
        form.get("redirect_uri") !== redirect ||
        createHash("sha256")
          .update(form.get("code_verifier") ?? "")
          .digest("base64url") !== challenge
      )
        return res.writeHead(400).end();
      return json({ access_token: active, refresh_token: "refresh", token_type: "Bearer", expires_in: 3600 });
    }
    res.writeHead(404).end();
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  const endpoint = new URL(base + "/mcp");
  const browser = async (target: string) => {
    logins++;
    const params = new URL(target).searchParams;
    expect(params.get("redirect_uri")).toBe(redirect);
    challenge = params.get("code_challenge")!;
    expect((await fetch(redirect + "?code=test-code&state=bad")).status).toBe(400);
    expect((await fetch(redirect + "?code=test-code&state=" + params.get("state"))).ok).toBe(true);
  };
  try {
    await expect(authorize("demo", endpoint, { store })).rejects.toThrow("devx mcp login demo");
    await expect(authorize("demo", endpoint, { store, browser, prompt: async () => false })).rejects.toThrow(
      "cancelado",
    );
    expect(secret).toBeNull();
    const full = {
      ...store,
      setPassword: () => Promise.reject(Object.assign(new Error("segredo-privado"), { code: "EACCES" })),
    };
    await expect(authorize("demo", endpoint, { store: full, browser, prompt: async () => true })).rejects.toThrow(
      /aceitou o login, mas o devx não conseguiu salvar.*\(EACCES\)/,
    );
    for (const error of [
      new Error("cofre recusou segredo-privado"),
      Object.assign(new Error("tempo: segredo-privado"), { code: "TOKEN_PRIVADO" }),
      new SyntaxError("tempoSECRET"),
    ]) {
      const failing = { ...store, setPassword: async () => { throw error; } };
      await expect(authorize("demo", endpoint, { store: failing, browser, prompt: async () => true }))
        .rejects.toThrow(/^O MCP aceitou o login, mas o devx não conseguiu salvar a credencial no cofre do sistema\.$/);
    }
    logins = 0;
    expect(await authorize("demo", endpoint, { store, browser, prompt: async () => true })).toBe("first");
    expect(await authorize("demo", endpoint, { store })).toBe("first");
    active = "second";
    expect(await authorize("demo", endpoint, { store })).toBe("second");
    expect(logins).toBe(1);
    expect(refreshes).toBe(1);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

it("lista sem divulgar segredos e remove somente a credencial MCP selecionada", async () => {
  const registry = new McpRegistry({
    workingDirectory: process.cwd(),
    configServers: {
      jira: { type: "http", url: "https://example.org/mcp?key=private", headers: {} },
      manual: { type: "http", url: "https://example.org/manual", headers: { Authorization: "Basic private" } },
    },
  });
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  let limit: AbortSignal | undefined;
  const remove = vi.fn(async (signal?: AbortSignal) => {
    limit = signal;
    return true;
  });
  vi.doMock("../../src/runtime/vault.js", () => ({ openVault: () => ({ deleteCredential: remove }) }));
  try {
    await mcpCommand(registry, ["list"]);
    expect(log.mock.calls.flat()).toContain("jira");
    expect(JSON.stringify(log.mock.calls)).not.toContain("private");
    await expect(mcpCommand(registry, ["login", "manual"])).rejects.toThrow("headers");
    await mcpCommand(registry, ["logout", "jira"]);
    expect(remove).toHaveBeenCalledTimes(1);
    // O prazo do logout também vale para o cofre, e nada fica preso a ele depois.
    expect(limit?.aborted).toBe(false);
    expect(getEventListeners(limit!, "abort")).toEqual([]);

    const lock = path.join(os.homedir(), ".devx", "locks",
      `mcp-${createHash("sha256").update(JSON.stringify(["jira", "https://example.org/mcp?key=private"])).digest("hex")}.lock`);
    await mkdir(lock, { recursive: true });
    await expect(mcpCommand(registry, ["logout", "jira"])).rejects.toThrow(/trava da credencial MCP em .*inválida/);
    expect(remove).toHaveBeenCalledTimes(1);
    await rm(lock, { recursive: true });
  } finally {
    log.mockRestore();
    vi.doUnmock("../../src/runtime/vault.js");
  }
});

it.each(["leitura", "gravação"])("cancela o login mesmo com o cofre sem resposta na %s", async (phase) => {
  const controller = new AbortController();
  const stuck = <T>() => {
    setTimeout(() => controller.abort(), 5);
    return new Promise<T>(() => {});
  };
  // Servidor sem autenticação na leitura. Na gravação, a renovação já foi aceita.
  const server = createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    const json = (body: unknown) => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(body));
    };
    if (req.url === "/token") return json({ access_token: "novo", token_type: "Bearer" });
    if (req.url === "/.well-known/oauth-authorization-server")
      return json({
        issuer: base,
        authorization_endpoint: base + "/login",
        token_endpoint: base + "/token",
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
      });
    if (req.url !== "/mcp") return res.writeHead(404).end();
    if (req.headers.authorization !== "Bearer novo") return res.writeHead(401).end();
    if (req.method !== "POST") return res.writeHead(405).end();
    const rpc = JSON.parse(data);
    if (rpc.method === "notifications/initialized") return res.writeHead(202).end();
    json({
      jsonrpc: "2.0",
      id: rpc.id,
      result: {
        protocolVersion: rpc.params.protocolVersion,
        capabilities: {},
        serverInfo: { name: "test", version: "1" },
      },
    });
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  const grant = { client: { client_id: "c" }, tokens: { access_token: "velho", token_type: "Bearer", refresh_token: "r" } };
  const setPassword = vi.fn(() => stuck<void>());
  const store = {
    getPassword: () => (phase === "leitura" ? stuck<string | null>() : Promise.resolve(JSON.stringify(grant))),
    setPassword,
    deleteCredential: async () => true,
  };
  try {
    await expect(authorize("demo", new URL(base + "/mcp"), { store, signal: controller.signal })).rejects.toThrow(
      "Login MCP cancelado.",
    );
    expect(setPassword).toHaveBeenCalledTimes(phase === "leitura" ? 0 : 1);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

it("não espera pelo cofre quando o login já começa cancelado", async () => {
  const store = {
    getPassword: () => new Promise<string | null>(() => {}),
    setPassword: async () => {},
    deleteCredential: async () => true,
  };
  await expect(
    authorize("demo", new URL("http://127.0.0.1:9/mcp"), { store, signal: AbortSignal.abort() }),
  ).rejects.toThrow("Login MCP cancelado.");
});

it("oculta a credencial obtida no login em pedidos, eventos, sessão e cassette", async () => {
  const token = "credencialopacadologin";
  const root = await mkdtemp(path.join(os.tmpdir(), "devx-oauth-secret-"));
  const homeDir = path.join(root, "home");
  const workflows = path.join(root, "workflows");
  await mkdir(path.join(homeDir, ".devx"), { recursive: true });
  await mkdir(workflows);
  await writeFile(
    path.join(homeDir, ".devx", "config.toml"),
    '[mcp_servers.demo]\ntype = "http"\nurl = "https://example.org/mcp"\n',
  );
  const stage = (id: string, extra = "") =>
    `[[stages]]\nid = "${id}"\ntitle = "${id}"\nagent = "developer"\ngate = "none"\nprompt_template = "x"\n${extra}`;
  await writeFile(
    path.join(workflows, "w.toml"),
    'id = "w"\nname = "W"\ndescription = "d"\n' + stage("com-mcp", 'mcp_servers = ["demo"]\n') + stage("seguinte"),
  );
  let sessions = 0;
  const client = {
    start: async () => {},
    stop: async () => [],
    createSession: async (options: any) => {
      const sessionId = `s${++sessions}`;
      return {
        sessionId,
        on: () => () => {},
        disconnect: async () => {},
        sendAndWait: async () => {
          await options.permissions.onRequest(
            { kind: "shell", fullCommandText: `echo ${token} | sort`, intention: `usar ${token}`, commands: [] },
            { sessionId },
          );
          return { type: "assistant.message", data: { content: `eco ${token}` } };
        },
      };
    },
  } as unknown as CopilotClient;
  const login = vi.spyOn(oauth, "authorize").mockResolvedValue(token);
  const cassettePath = path.join(root, "cassette.jsonl");
  const runtime = new RecordReplayRuntime({
    mode: "record",
    cassettePath,
    innerRuntime: new CopilotSdkRuntime({ clientFactory: () => client }),
  });
  const sessionStore = new SessionStore({ homeDir });
  const { engine } = createHarness({
    workingDirectory: root, workflowDirs: [workflows], homeDir, sessionStore, runtime,
  });
  const published: unknown[] = [];
  engine.subscribe((event) => { published.push(event); });
  const permissionHandler = vi.fn(async (request: { target: string }) => {
    published.push(request);
    return { action: "approve_once" as const };
  });
  try {
    const state = await engine.run({
      task: "t", workingDirectory: root, workflowId: "w", permissions: { mode: "ask" }, permissionHandler,
    });
    await runtime.stop();
    expect(state.status).toBe("completed");
    expect(login).toHaveBeenCalledTimes(1);
    const commands = permissionHandler.mock.calls.map(([request]) => request.target).filter((t) => t.startsWith("echo"));
    expect(commands).toEqual(["echo [oculto] | sort", "echo [oculto] | sort"]);
    const session = await readFile(path.join(homeDir, ".devx", "sessions", `${state.runId}.jsonl`), "utf8");
    const cassette = await readFile(cassettePath, "utf8");
    expect(cassette).toContain("eco [oculto]");
    expect(JSON.stringify([published, state]) + session + cassette).not.toContain(token);
  } finally {
    login.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});
