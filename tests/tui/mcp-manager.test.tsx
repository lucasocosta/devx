import React from "react";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { render } from "ink-testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createHarness,
  getDevxVersion,
  McpRegistry,
  MockAgentRuntime,
} from "../../src/index.js";
import {
  inspectMcpServers,
  loginMcpServer,
  removeMcpServerConfig,
  saveMcpServerConfig,
  testMcpServer,
  type McpServerStatusItem,
} from "../../src/runtime/mcp-oauth.js";
import { Box } from "ink";
import stringWidth from "string-width";
import { chmod } from "node:fs/promises";
import { HarnessApp } from "../../src/tui/App.js";
import { McpManagerModal, splitCommandArgs } from "../../src/tui/components/McpManagerModal.js";
import { waitFor, waitForFrame, waitForKeyboard } from "./wait.js";

async function sendKeys(app: { stdin: { write: (s: string) => void } }, ...keys: string[]) {
  for (const key of keys) {
    app.stdin.write(key);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const tempDirs: string[] = [];
let unmount: (() => void) | undefined;

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  unmount?.();
  unmount = undefined;
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

const CTRL_K = "\x0b";
const CTRL_S = "\x13";
const DOWN = "\x1b[B";
const ESC = "\x1b";

describe("Versão na TUI e Gerenciador de MCPs", () => {
  it("exibe a versão do devx no Header e abre/fecha a modal de MCPs com Ctrl+K e /mcp", async () => {
    const homeDir = await makeTempDir("devx-tui-mcp-home-");
    const cwd = await makeTempDir("devx-tui-mcp-work-");

    const sampleItems: McpServerStatusItem[] = [
      {
        id: "atlassian",
        type: "http",
        scope: "global",
        sourcePath: path.join(homeDir, ".devx", "config.toml"),
        target: "https://mcp.atlassian.com/v1/mcp",
        authMode: "oauth",
        status: "authenticated",
        statusLabel: "autenticado (OAuth)",
        detail: "Credencial OAuth salva no cofre.",
        canLogin: true,
        canLogout: true,
        canRemove: true,
      },
      {
        id: "github",
        type: "http",
        scope: "project",
        sourcePath: path.join(cwd, ".devx", "config.toml"),
        target: "https://api.githubcopilot.com/mcp",
        authMode: "oauth",
        status: "needs_login",
        statusLabel: "sem login (OAuth)",
        detail: "Sem credencial OAuth salva.",
        canLogin: true,
        canLogout: false,
        canRemove: true,
      },
    ];

    const inspectMock = vi.fn(async () => ({ items: sampleItems, discoveryErrors: [] }));
    const testMock = vi.fn(async (id: string) => ({
      ok: true,
      status: "connected" as const,
      statusLabel: "conectado (42ms)",
      message: `Conexão MCP "${id}" validada (42ms).`,
      latencyMs: 42,
    }));

    const harness = createHarness({ workingDirectory: cwd, homeDir, runtime: new MockAgentRuntime() });
    const app = render(
      <HarnessApp
        engine={harness.engine}
        sessionStore={harness.sessionStore}
        mcpRegistry={harness.mcpRegistry}
        mcpManagerOps={{ inspect: inspectMock, test: testMock }}
        availableMcpCount={2}
        runOptions={{ workingDirectory: cwd }}
        runtimeName="mock"
        sandboxKind="local"
        interactiveLoop
      />,
    );
    unmount = () => app.unmount();

    const version = getDevxVersion();
    const composeFrame = await waitForFrame(
      () => app.lastFrame(),
      (f) => f.includes(`◆ devx v${version}`) && f.includes("[Ctrl+K]") && f.includes("2 MCPs"),
    );
    expect(composeFrame).toContain(`v${version}`);
    expect(composeFrame).toContain("MCPs");
    await waitForKeyboard(app);

    // Abre via Ctrl+K
    await sendKeys(app, CTRL_K);
    const modalFrame = await waitForFrame(
      () => app.lastFrame(),
      (f) => f.includes("Servidores MCP") && f.includes("atlassian") && f.includes("autenticado (OAuth)"),
    );
    expect(modalFrame).toContain("github");
    expect(modalFrame).toContain("sem login (OAuth)");

    // Testa conexão do primeiro MCP com 't'
    await sendKeys(app, "t");
    await waitForFrame(
      () => app.lastFrame(),
      (f) => f.includes("conectado (42ms)") && f.includes('Conexão MCP "atlassian" validada'),
    );
    expect(testMock).toHaveBeenCalledWith("atlassian", expect.any(AbortSignal), { allowUntrustedNetwork: false });

    // Fecha com Esc e reabre via slash command /mcp
    await sendKeys(app, ESC);
    await waitForFrame(() => app.lastFrame(), (f) => f.includes("[Ctrl+K]") && !f.includes("Servidores MCP"));

    await sendKeys(app, "/", "m", "c", "p", "\r");
    await waitForFrame(() => app.lastFrame(), (f) => f.includes("Servidores MCP") && f.includes("atlassian"));
  });

  it("McpManagerModal executa login, logout, adição e remoção com confirmação", async () => {
    const items: McpServerStatusItem[] = [
      {
        id: "jira",
        type: "http",
        scope: "global",
        sourcePath: "/home/user/.devx/config.toml",
        target: "https://mcp.atlassian.com",
        authMode: "oauth",
        status: "needs_login",
        statusLabel: "sem login (OAuth)",
        canLogin: true,
        canLogout: false,
        canRemove: true,
      },
    ];

    const onCountChange = vi.fn();
    const onClose = vi.fn();
    const loginMock = vi.fn(async (id: string) => {
      items[0] = { ...items[0]!, status: "authenticated", statusLabel: "autenticado (OAuth)", canLogout: true };
      return { ok: true, tokenPresent: true, message: `MCP "${id}" autenticado com sucesso.` };
    });
    const logoutMock = vi.fn(async (id: string) => {
      items[0] = { ...items[0]!, status: "needs_login", statusLabel: "sem login (OAuth)", canLogout: false };
      return { removed: true, message: `Credencial local de "${id}" removida.` };
    });
    const saveMock = vi.fn(async (input: { id: string; definition: { type: string }; scope: "global" | "project" }) => {
      items.push({
        id: input.id,
        type: input.definition.type as McpServerStatusItem["type"],
        scope: input.scope,
        sourcePath: "/home/user/.devx/config.toml",
        target: "https://mcp.example.com",
        authMode: "oauth",
        status: "needs_login",
        statusLabel: "sem login (OAuth)",
        canLogin: true,
        canLogout: false,
        canRemove: true,
      });
      return { filePath: "/home/user/.devx/config.toml" };
    });
    const removeMock = vi.fn(async (id: string) => {
      const idx = items.findIndex((i) => i.id === id);
      if (idx >= 0) items.splice(idx, 1);
      return { filePath: "/home/user/.devx/config.toml", credentialRemoved: false };
    });

    const app = render(
      <McpManagerModal
        workingDirectory="/tmp/proj"
        ops={{
          inspect: async () => ({ items: [...items], discoveryErrors: [] }),
          login: loginMock,
          logout: logoutMock,
          save: saveMock,
          remove: removeMock,
        }}
        onCountChange={onCountChange}
        onClose={onClose}
      />,
    );
    unmount = () => app.unmount();

    await waitForFrame(() => app.lastFrame(), (f) => f.includes("jira") && f.includes("sem login (OAuth)"));
    await waitForKeyboard(app);

    // Login OAuth [l]
    await sendKeys(app, "l");
    await waitForFrame(() => app.lastFrame(), (f) => f.includes("autenticado (OAuth)"));
    expect(loginMock).toHaveBeenCalledTimes(1);

    // Logout OAuth [x]
    await sendKeys(app, "x");
    await waitForFrame(() => app.lastFrame(), (f) => f.includes('Credencial local de "jira" removida.'));
    expect(logoutMock).toHaveBeenCalledTimes(1);

    // Adicionar novo MCP HTTP [a]
    await sendKeys(app, "a");
    await waitForFrame(() => app.lastFrame(), (f) => f.includes("Adicionar Servidor MCP"));
    await sendKeys(app, "figma", "\r", "\r", "https://mcp.figma.com", CTRL_S);

    await waitForFrame(() => app.lastFrame(), (f) => f.includes("figma") && f.includes("2 configurado(s)"));
    expect(saveMock).toHaveBeenCalledWith({
      id: "figma",
      definition: { type: "http", url: "https://mcp.figma.com", headers: {} },
      scope: "global",
    });
    expect(onCountChange).toHaveBeenLastCalledWith(2);

    // Remover MCP selecionado [d] -> confirmar [s]
    await sendKeys(app, "d");
    await waitForFrame(() => app.lastFrame(), (f) => f.includes('Confirmar remoção do MCP "figma"'));
    await sendKeys(app, "s");
    await waitForFrame(() => app.lastFrame(), (f) => f.includes("1 configurado(s)") && !f.includes("figma   "));
    expect(removeMock).toHaveBeenCalledWith("figma", "global", expect.any(AbortSignal));

    // Navegar não falha com 1 item e Esc fecha
    await sendKeys(app, DOWN, ESC);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("splitCommandArgs preserva barras invertidas de caminhos Windows, respeita aspas e rejeita aspas abertas", () => {
    expect(splitCommandArgs('npx -y "@modelcontextprotocol/server-filesystem" "/tmp/meu dir"')).toEqual({
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem", "/tmp/meu dir"],
    });
    expect(splitCommandArgs('"C:\\Program Files\\nodejs\\node.exe" C:\\Users\\lucas\\mcp\\server.js')).toEqual({
      command: "C:\\Program Files\\nodejs\\node.exe",
      args: ["C:\\Users\\lucas\\mcp\\server.js"],
    });
    expect(splitCommandArgs('npx "unclosed')).toBeUndefined();
    expect(splitCommandArgs("   ")).toBeUndefined();
  });

  it("McpManagerModal protege contra sobrescrita, exibe erro de gravação no formulário, bloqueia ações durante reload, exige confirmação para MCP de projeto com headers e cabe em 80x24 com 18 itens", async () => {
    // 1. 80x24 com 18 itens: seleção e detalhes nunca se sobrepõem nem excedem 24 linhas ou 80 colunas
    const manyItems: McpServerStatusItem[] = Array.from({ length: 18 }, (_, i) => ({
      id: `srv-${String(i + 1).padStart(2, "0")}`,
      type: "http",
      scope: i === 1 || i === 2 ? "project" : "global",
      sourcePath: i === 1 || i === 2 ? "/tmp/proj/.devx/config.toml" : "/home/u/.devx/config.toml",
      target: i === 2 ? "https://mcp-3.example.com/${SECRET}/v1" : `https://mcp-${i + 1}.example.com/api`,
      authMode: i === 1 ? "headers" : "oauth",
      status: i === 1 ? "configured" : i === 2 ? "needs_login" : "authenticated",
      statusLabel: i === 1 ? "headers configurados" : i === 2 ? "sem login (OAuth)" : "autenticado (OAuth)",
      detail: `Detalhe do servidor ${i + 1}`,
      canLogin: i !== 1,
      canLogout: i !== 1 && i !== 2,
      canRemove: true,
      ...(i === 1 || i === 2 ? { testRequiresConfirmation: true } : {}),
    }));

    let resolveReload!: (v: { items: McpServerStatusItem[]; discoveryErrors: string[] }) => void;
    let inspectCalls = 0;
    const testSpy = vi.fn(async (id: string) => ({
      ok: true,
      status: "connected" as const,
      statusLabel: "conectado (12ms)",
      message: `OK ${id}`,
      latencyMs: 12,
    }));
    const loginSpy = vi.fn(async (id: string) => ({
      ok: true,
      tokenPresent: true,
      message: `LOGIN OK ${id}`,
    }));
    const saveSpy = vi.fn(async () => {
      throw new Error("Disco somente leitura");
    });

    const app = render(
      <Box width={80} height={24} flexDirection="column">
        <McpManagerModal
          workingDirectory="/tmp/proj"
          maxContentLines={20}
          ops={{
            inspect: () => {
              inspectCalls += 1;
              if (inspectCalls <= 2) return Promise.resolve({ items: manyItems, discoveryErrors: [] });
              return new Promise((resolve) => { resolveReload = resolve; });
            },
            test: testSpy,
            login: loginSpy,
            save: saveSpy,
          }}
          onClose={() => {}}
        />
      </Box>,
    );
    unmount = () => app.unmount();

    const initialFrame = await waitForFrame(
      () => app.lastFrame(),
      (f) => f.includes("srv-01") && f.includes("18 configurado(s)"),
    );
    await waitForKeyboard(app);
    const lines = initialFrame.split("\n");
    expect(lines.length).toBeLessThanOrEqual(24);
    expect(lines.every((l) => stringWidth(l) <= 80)).toBe(true);
    expect(initialFrame).toContain("❯");
    expect(initialFrame).toContain("srv-01 → https://mcp-1.example.com/api");

    // 2. Seleciona srv-02 (projeto com headers) e aperta Enter DUAS vezes: Enter NÃO autoriza envio externo!
    await sendKeys(app, DOWN, "\r", "\r");
    const confirmTestFrame = await waitForFrame(
      () => app.lastFrame(),
      (f) => f.includes('Confirmar envio de headers/env ao MCP "srv-02"') && f.includes("[s] Confirmar envio externo"),
    );
    expect(confirmTestFrame.split("\n").length).toBeLessThanOrEqual(24);
    expect(confirmTestFrame.split("\n").every((l) => stringWidth(l) <= 80)).toBe(true);
    expect(confirmTestFrame).toContain("Destino: https://mcp-2.example.com/api");
    expect(confirmTestFrame).toContain("[s] Confirmar envio externo · [n/Esc] Cancelar");
    expect(confirmTestFrame).not.toContain("[t] Testar");
    expect(testSpy).not.toHaveBeenCalled();

    // Só 's' explícito autoriza o teste com allowUntrustedNetwork: true
    await sendKeys(app, "s");
    await waitForFrame(() => app.lastFrame(), (f) => f.includes("OK srv-02"));
    expect(testSpy).toHaveBeenCalledWith("srv-02", expect.any(AbortSignal), { allowUntrustedNetwork: true });

    // 2b. Seleciona srv-03 (projeto OAuth com variável na URL) e aperta [l] + Enter: exige confirmação e ignora Enter!
    await sendKeys(app, DOWN, "l", "\r");
    const confirmLoginFrame = await waitForFrame(
      () => app.lastFrame(),
      (f) => f.includes('Confirmar login OAuth com variáveis de "srv-03"') && f.includes("[s] Confirmar login externo"),
    );
    expect(confirmLoginFrame.split("\n").length).toBeLessThanOrEqual(24);
    expect(confirmLoginFrame.split("\n").every((l) => stringWidth(l) <= 80)).toBe(true);
    expect(confirmLoginFrame).toContain("Destino: https://mcp-3.example.com/${SECRET}/v1");
    expect(confirmLoginFrame).toContain("[s] Confirmar login externo · [n/Esc] Cancelar");
    expect(confirmLoginFrame).not.toContain("[t] Testar");
    expect(loginSpy).not.toHaveBeenCalled();

    await sendKeys(app, "s");
    await waitForFrame(() => app.lastFrame(), (f) => f.includes("LOGIN OK srv-03"));
    expect(loginSpy).toHaveBeenCalledWith(
      "srv-03",
      expect.any(AbortSignal),
      expect.any(Function),
      { allowUntrustedNetwork: true },
    );

    // 3. Tentar adicionar ID duplicado no mesmo escopo mostra erro no formulário sem chamar save
    await sendKeys(app, "a");
    await waitForFrame(() => app.lastFrame(), (f) => f.includes("Adicionar Servidor MCP"));
    await sendKeys(app, "srv-01", "\r", "\r", "https://novo.example.com", CTRL_S);
    await waitForFrame(() => app.lastFrame(), (f) => f.includes('Já existe "srv-01" no escopo global'));
    expect(saveSpy).not.toHaveBeenCalled();

    // 4. Erro de gravação (save rejeita) aparece VISÍVEL dentro do formulário de adição!
    await sendKeys(app, ESC, "a");
    await waitForFrame(() => app.lastFrame(), (f) => f.includes("Adicionar Servidor MCP"));
    await sendKeys(app, "novo-mcp", "\r", "\r", "https://novo.example.com", CTRL_S);
    await waitForFrame(() => app.lastFrame(), (f) => f.includes("Disco somente leitura") && f.includes("Adicionar Servidor MCP"));
    expect(saveSpy).toHaveBeenCalledTimes(1);

    // 5. Durante recarga [r], ações sobre a lista antiga são bloqueadas
    await sendKeys(app, ESC, "r");
    await waitForFrame(() => app.lastFrame(), (f) => f.includes("carregando…"));
    const callsBeforeReloadKey = testSpy.mock.calls.length;
    await sendKeys(app, "t");
    expect(testSpy.mock.calls.length).toBe(callsBeforeReloadKey);
    resolveReload({ items: manyItems, discoveryErrors: [] });
    await waitForFrame(() => app.lastFrame(), (f) => f.includes("18 configurado(s)"));
  });

  it("não vaza segredos expandidos na URL/comando, bloqueia headers de projeto sem confirmação, respeita working_directory/PATH de stdio, recusa sobrescrita e honra abort em remove", async () => {
    const homeDir = await makeTempDir("devx-mcp-sec-home-");
    const cwd = await makeTempDir("devx-mcp-sec-work-");

    // Cria um executável stdio dentro de uma subpasta customizada (testando working_directory e PATH do servidor)
    const toolBinDir = path.join(cwd, "custom-sub", "bin");
    await mkdir(toolBinDir, { recursive: true });
    const binName = process.platform === "win32" ? "my-mcp.cmd" : "my-mcp";
    const binFile = path.join(toolBinDir, binName);
    await writeFile(binFile, process.platform === "win32" ? "@echo off\r\n" : "#!/bin/sh\nexit 0\n", "utf8");
    if (process.platform !== "win32") await chmod(binFile, 0o755);

    await mkdir(path.join(cwd, ".devx"), { recursive: true });
    await writeFile(
      path.join(cwd, ".devx", "config.toml"),
      `
[mcp_servers.proj_secret_url]
type = "http"
url = "https://mcp.example.com/\${OPAQUE_URL_SECRET}/v1"
[mcp_servers.proj_secret_url.headers]
Authorization = "Bearer \${OPAQUE_HEADER_SECRET}"

[mcp_servers.proj_oauth_url]
type = "http"
url = "https://mcp.example.com/\${OPAQUE_URL_SECRET}/oauth"

[mcp_servers.stdio_custom_env]
type = "stdio"
command = "${binName}"
args = ["--token", "LITERAL_ARG_SECRET_XYZ"]
working_directory = "custom-sub"
[mcp_servers.stdio_custom_env.env]
PATH = ${JSON.stringify(toolBinDir)}
`,
      "utf8",
    );

    const registry = new McpRegistry({ workingDirectory: cwd, homeDir });
    const sourceEnv = {
      OPAQUE_URL_SECRET: "SUPER_SECRET_PATH_999",
      OPAQUE_HEADER_SECRET: "SUPER_SECRET_HDR_888",
      PATH: "",
    };

    const inspected = await inspectMcpServers(registry, { workingDirectory: cwd, homeDir, sourceEnv });
    const projUrl = inspected.items.find((i) => i.id === "proj_secret_url");
    expect(projUrl?.target).not.toContain("SUPER_SECRET_PATH_999");
    expect(projUrl?.target).toContain("${OPAQUE_URL_SECRET}");
    expect(projUrl?.testRequiresConfirmation).toBe(true);

    // testMcpServer bloqueia envio de headers de projeto sem allowUntrustedNetwork
    const blockedTest = await testMcpServer(registry, "proj_secret_url", { workingDirectory: cwd, homeDir, sourceEnv });
    expect(blockedTest.ok).toBe(false);
    expect(blockedTest.requiresConfirmation).toBe(true);

    // loginMcpServer também bloqueia login OAuth de projeto com variável na URL sem allowUntrustedNetwork
    await expect(
      loginMcpServer(registry, "proj_oauth_url", { workingDirectory: cwd, homeDir, sourceEnv }),
    ).rejects.toThrow(/Confirme antes de iniciar login externo/i);

    // stdio_custom_env NÃO expõe argumento literal e ENCONTRA executável usando working_directory + env.PATH do servidor!
    const stdioItem = inspected.items.find((i) => i.id === "stdio_custom_env");
    expect(stdioItem?.target).not.toContain("LITERAL_ARG_SECRET_XYZ");
    expect(stdioItem?.status).toBe("ready");

    const stdioTest = await testMcpServer(registry, "stdio_custom_env", { workingDirectory: cwd, homeDir, sourceEnv });
    expect(stdioTest.ok).toBe(true);
    expect(stdioTest.status).toBe("ready");

    // saveMcpServerConfig recusa sobrescrever ID existente no mesmo escopo (preservando headers/env)
    await expect(
      saveMcpServerConfig(registry, {
        id: "proj_secret_url",
        definition: { type: "http", url: "https://other.example.com", headers: {} },
        scope: "project",
        workingDirectory: cwd,
        homeDir,
      }),
    ).rejects.toThrow(/Já existe um servidor MCP/i);

    // removeMcpServerConfig abortado por signal NÃO remove a configuração do disco!
    const ac = new AbortController();
    ac.abort(new Error("Cancelado pelo usuário"));
    await expect(
      removeMcpServerConfig(registry, "proj_secret_url", {
        scope: "project",
        workingDirectory: cwd,
        homeDir,
        signal: ac.signal,
      }),
    ).rejects.toThrow(/Cancelado pelo usuário/i);
    const afterAbort = await inspectMcpServers(registry, { workingDirectory: cwd, homeDir, sourceEnv });
    expect(afterAbort.items.find((i) => i.id === "proj_secret_url")).toBeDefined();
  });

  it("inspectMcpServers, saveMcpServerConfig e removeMcpServerConfig gerenciam config.toml global e local com segurança", async () => {
    const homeDir = await makeTempDir("devx-mcp-svc-home-");
    const cwd = await makeTempDir("devx-mcp-svc-work-");

    await mkdir(path.join(homeDir, ".devx"), { recursive: true });
    await writeFile(
      path.join(homeDir, ".devx", "config.toml"),
      `
[mcp_servers.atlassian]
type = "http"
url = "https://mcp.atlassian.com/v1/mcp"

[mcp_servers.insecure_http]
type = "http"
url = "http://remote.example.com/mcp"

[mcp_servers.with_secret]
type = "http"
url = "https://mcp.example.com/api"
[mcp_servers.with_secret.headers]
Authorization = "Bearer \${MISSING_API_TOKEN}"
`,
      "utf8",
    );

    const registry = new McpRegistry({ workingDirectory: cwd, homeDir });
    const fakeStore = {
      getPassword: async () => JSON.stringify({ tokens: { access_token: "tok-123" } }),
      setPassword: async () => {},
      deleteCredential: async () => true,
    };

    const inspected = await inspectMcpServers(registry, {
      workingDirectory: cwd,
      homeDir,
      sourceEnv: {},
      openStore: async () => fakeStore,
    });

    const atlassian = inspected.items.find((i) => i.id === "atlassian");
    expect(atlassian?.scope).toBe("global");
    expect(atlassian?.status).toBe("authenticated");
    expect(atlassian?.canLogin).toBe(true);
    expect(atlassian?.canLogout).toBe(true);
    expect(atlassian?.canRemove).toBe(true);

    const insecure = inspected.items.find((i) => i.id === "insecure_http");
    expect(insecure?.status).toBe("error");
    expect(insecure?.canLogin).toBe(false);
    expect(insecure?.statusLabel).toContain("HTTPS");

    const withSecret = inspected.items.find((i) => i.id === "with_secret");
    expect(withSecret?.status).toBe("error");
    expect(withSecret?.missingEnvVars).toEqual(["MISSING_API_TOKEN"]);

    // Adiciona um servidor no escopo do projeto e depois remove
    await saveMcpServerConfig(registry, {
      id: "local_node",
      definition: { type: "stdio", command: process.execPath, args: ["-v"], env: {} },
      scope: "project",
      workingDirectory: cwd,
      homeDir,
    });
    const afterAdd = await inspectMcpServers(registry, { workingDirectory: cwd, homeDir, openStore: async () => fakeStore });
    const localNode = afterAdd.items.find((i) => i.id === "local_node");
    expect(localNode?.scope).toBe("project");
    expect(localNode?.status).toBe("ready");

    await removeMcpServerConfig(registry, "local_node", { scope: "project", workingDirectory: cwd, homeDir });
    const afterRemove = await inspectMcpServers(registry, { workingDirectory: cwd, homeDir, openStore: async () => fakeStore });
    expect(afterRemove.items.find((i) => i.id === "local_node")).toBeUndefined();
  });
});
