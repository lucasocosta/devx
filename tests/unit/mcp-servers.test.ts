import type { CopilotClient } from "@microsoft/copilot-sdk";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AgentRegistry,
  CopilotSdkRuntime,
  McpRegistry,
  McpHttpServerSchema,
  MockScriptExecutor,
  SkillRegistry,
  WorkflowDefinitionSchema,
  WorkflowEngine,
  WorkflowRegistry,
  buildCopilotSessionOptions,
  loadDevxConfig,
  resolveMcpServerForSdk,
  saveDevxConfig,
  saveUserDevxConfig,
  type AgentDefinition,
  type AgentRuntime,
  type HarnessEvent,
  type McpServerDefinition,
  type StageRunRequest,
  type StageRunResponse,
} from "../../src/index.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("MCP Servers (Fase 4)", () => {
  it("preserva controles, chaves citadas e a distinção entre tools ausente e vazia", async () => {
    const cwd = await makeTempDir("devx-mcp-toml-");
    const value = '\x00\b\f\n\r\t\x1f\x7f"\\${TOKEN}';
    const servers: Record<string, McpServerDefinition> = {
      "api-v1": { type: "http", url: "https://${HOST}:${PORT}/${TENANT}/mcp",
        tools: [], headers: { "X-Header": value, "X.Com Ponto": value } },
      local: { type: "local", command: "node", args: ["", value], env: { TOKEN: value } },
    };
    await saveDevxConfig(cwd, { mcp_servers: servers });
    await saveDevxConfig(cwd, { agent_efforts: { planner: "high" } });
    const { config } = await loadDevxConfig(cwd, cwd);
    expect(config.mcp_servers).toEqual(servers);
    expect(config.mcp_servers.local).not.toHaveProperty("tools");
  });

  it("valida a URL resolvida sem exibir valores nem alterar a definição", () => {
    const server = McpHttpServerSchema.parse({
      type: "http", url: "https://${HOST}:${PORT}/${TENANT}/mcp", tools: [],
    });
    const resolve = (HOST: string) => resolveMcpServerForSdk("api", server, {
      workingDirectory: ".", sourceEnv: { HOST, PORT: "8080", TENANT: "abc" },
    });
    expect(resolve("example.org")).toMatchObject({ url: "https://example.org:8080/abc/mcp", tools: [] });
    expect(server.url).toContain("${HOST}");
    expect(() => resolve("segredo inválido")).toThrow(/URL inválida/);
    expect(() => resolve("segredo inválido")).not.toThrow(/segredo/);
    expect(() => resolve("")).toThrow(/URL inválida/);
    for (const url of ["https://api.${DOMAIN}/${TENANT}", "${MCP_URL}", "https://${MCP_HOST}/mcp"]) {
      expect(McpHttpServerSchema.safeParse({ type: "http", url }).success).toBe(true);
    }
    for (const url of ["ftp://example.org", "https://", "https://x:xyz", "https://x/${BAD-NAME}"]) {
      expect(McpHttpServerSchema.safeParse({ type: "http", url }).success).toBe(false);
    }
  });

  it("rastreia a origem por ID, respeita precedência e compartilha a descoberta inicial", async () => {
    const homeDir = await makeTempDir("devx-home-");
    const cwd = await makeTempDir("devx-proj-");
    const registry = new McpRegistry({
      workingDirectory: cwd,
      homeDir,
      directories: [path.join(cwd, ".devx", "mcp")],
    });
    await registry.discover();
    expect(registry.listAvailableIds()).toEqual([]);
    await saveDevxConfig(homeDir, { mcp_servers: {
      global: { type: "stdio", command: "global", args: [], env: {} },
      api: { type: "stdio", command: "global", args: [], env: { TOKEN: "${SECRET}" } },
    } });
    await saveDevxConfig(cwd, { mcp_servers: { api: { type: "stdio", command: "local", args: [], env: {} } } });
    await registry.discover();
    await registry.loadServer("global", { stageId: "a" });
    expect(await registry.loadServer("api", { stageId: "a" })).toMatchObject({ command: "local", env: {} });
    expect(registry.getLoadEvents().map(e => e.sourcePath)).toEqual(
      [homeDir, cwd].map(dir => path.join(dir, ".devx", "config.toml")),
    );
    for (const dir of ["mcp", ".devx/mcp"]) {
      await mkdir(path.join(cwd, dir), { recursive: true });
      await writeFile(path.join(cwd, dir, "api.toml"), `command = "${dir}"`);
      // Default McpRegistry ignores standalone local mcp/ directories unless explicitly passed.
      const defaultRegistry = new McpRegistry({ workingDirectory: cwd, homeDir });
      expect(await defaultRegistry.loadServer("api", { stageId: "a" })).toMatchObject({ command: "local" });
      const fresh = new McpRegistry({
        workingDirectory: cwd,
        homeDir,
        directories: [path.join(cwd, "mcp"), path.join(cwd, ".devx", "mcp")],
      });
      const results = await Promise.all(["a", "b"].map(stageId => fresh.loadServer("api", { stageId })));
      expect(results[0]).toMatchObject({ command: dir });
      expect(results[0]).toBe(results[1]);
      expect(fresh.getFileDiskReadCount()).toBe(1);
    }
    const file = path.join(cwd, ".devx", "config.toml");
    await writeFile(file, "token = segredo_invalido");
    await expect(registry.discover()).rejects.toThrow(/config.toml.*linha 1/);
    await expect(registry.ensureDiscovered()).rejects.not.toThrow(/segredo_invalido/);
    await writeFile(file, "");
    await registry.ensureDiscovered();
    expect(registry.has("global")).toBe(true);
  });

  it("carrega, mescla sem vazar headers/env globais em override local e preserva [mcp_servers] + ${VAR} ao salvar modelo/effort", async () => {
    const homeDir = await makeTempDir("devx-mcp-home-");
    const projectDir = await makeTempDir("devx-mcp-proj-");

    await mkdir(path.join(homeDir, ".devx"), { recursive: true });
    await mkdir(path.join(projectDir, ".devx"), { recursive: true });

    await writeFile(
      path.join(homeDir, ".devx", "config.toml"),
      `default_model = "claude-sonnet-4.5"

[mcp_servers.github]
type = "http"
url = "https://global.example.com/mcp"
tools = ["get_issue"]

[mcp_servers.github.headers]
Authorization = "Bearer \${GLOBAL_SECRET}"

[mcp_servers.postgres]
type = "stdio"
command = "npx"
args = ["-y", "@modelcontextprotocol/server-postgres"]
timeout = 15000
defer_tools = "never"

[mcp_servers.postgres.env]
DATABASE_URL = "\${PG_URL}"
`,
      "utf8",
    );

    await writeFile(
      path.join(projectDir, ".devx", "config.toml"),
      `[mcp_servers.github]
type = "http"
url = "https://local.example.com/mcp"
tools = ["search_code", "list_prs"]

[mcp_servers.github.headers]
X-Tenant = "acme"
`,
      "utf8",
    );

    const loaded = await loadDevxConfig(projectDir, homeDir);
    expect(loaded.config.mcp_servers.postgres).toMatchObject({
      type: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-postgres"],
      timeout: 15000,
      defer_tools: "never",
      env: { DATABASE_URL: "${PG_URL}" },
    });
    // Override local de `github` substitui integralmente o servidor global (sem vazar Authorization global).
    expect(loaded.config.mcp_servers.github).toEqual({
      type: "http",
      url: "https://local.example.com/mcp",
      tools: ["search_code", "list_prs"],
      headers: { "X-Tenant": "acme" },
    });

    // Salvar MCP no projeto e modelo/effort no config global NÃO pode apagar [mcp_servers] nem expandir ${VAR}.
    await saveDevxConfig(projectDir, {
      mcp_servers: {
        crm: {
          type: "sse",
          url: "https://crm.example.com/sse",
          headers: { Authorization: "Bearer ${CRM_TOKEN}" },
          tools: ["buscar_clientes"],
        },
      },
    });
    await saveUserDevxConfig(
      {
        default_model: "gpt-5.4",
        default_reasoning_effort: "high",
      },
      homeDir,
    );

    const rawSaved = await readFile(path.join(projectDir, ".devx", "config.toml"), "utf8");
    expect(rawSaved).toContain('Authorization = "Bearer ${CRM_TOKEN}"');

    const reloaded = await loadDevxConfig(projectDir, homeDir);
    expect(reloaded.config.default_model).toBe("gpt-5.4");
    expect(reloaded.config.default_reasoning_effort).toBe("high");
    expect(reloaded.config.mcp_servers.github).toEqual({
      type: "http",
      url: "https://local.example.com/mcp",
      tools: ["search_code", "list_prs"],
      headers: { "X-Tenant": "acme" },
    });
    expect(reloaded.config.mcp_servers.crm).toEqual({
      type: "sse",
      url: "https://crm.example.com/sse",
      headers: { Authorization: "Bearer ${CRM_TOKEN}" },
      tools: ["buscar_clientes"],
    });
  });

  it("descobre servidores MCP do config.toml e de .devx/mcp/*.toml de forma preguiçosa com cache", async () => {
    const homeDir = await makeTempDir("devx-mcp-reg-home-");
    const cwd = await makeTempDir("devx-mcp-reg-cwd-");
    await mkdir(path.join(cwd, ".devx", "mcp"), { recursive: true });

    await writeFile(
      path.join(cwd, ".devx", "config.toml"),
      `[mcp_servers.docs]
type = "http"
url = "https://docs.example.com/mcp"
`,
      "utf8",
    );

    await writeFile(
      path.join(cwd, ".devx", "mcp", "crm.toml"),
      `type = "stdio"
command = "node"
args = ["scripts/crm-mcp.mjs"]
working_directory = "services/crm"
tools = ["buscar_clientes"]

[env]
CRM_API_KEY = "\${CRM_API_KEY}"
`,
      "utf8",
    );

    await writeFile(
      path.join(cwd, ".devx", "mcp", "unused.toml"),
      `type = "http"
url = "https://unused.example.com/mcp"
`,
      "utf8",
    );

    await writeFile(
      path.join(cwd, ".devx", "mcp", "Invalid Name.toml"),
      `type = "http"
url = "https://bad.example.com/mcp"
`,
      "utf8",
    );

    await writeFile(
      path.join(cwd, ".devx", "mcp", "mismatch.toml"),
      `id = "outro"
type = "http"
url = "https://mismatch.example.com/mcp"
`,
      "utf8",
    );

    const registry = new McpRegistry({
      workingDirectory: cwd,
      homeDir,
      directories: [path.join(cwd, ".devx", "mcp")],
    });
    await registry.discover();

    expect(registry.getFileDiskReadCount()).toBe(0);
    expect(registry.listAvailableIds()).toEqual(["crm", "docs", "mismatch", "unused"]);
    expect(registry.getDiscoveryErrors()).toHaveLength(1);
    expect(registry.getDiscoveryErrors()[0]).toMatch(/Invalid Name/);

    const [first, concurrent] = await Promise.all([
      registry.loadServer("crm", { stageId: "plan" }),
      registry.loadServer("crm", { stageId: "plan" }),
    ]);
    expect(first).toBe(concurrent);
    expect(registry.getFileDiskReadCount()).toBe(1);
    expect(registry.getLoadedIds()).toEqual(["crm"]);

    await expect(registry.loadServer("mismatch", { stageId: "plan" })).rejects.toThrow(/Incompatibilidade de ID/);
    await expect(registry.loadServer("nao-existe", { stageId: "plan" })).rejects.toThrow(/Servidor MCP desconhecido/);
  });

  it("expande ${VAR} apenas na criação da sessão, mapeia para CustomAgentConfig.mcpServers e falha sem vazar segredos", async () => {
    const cwd = "/tmp/devx-workspace";

    const stdioResolved = resolveMcpServerForSdk(
      "crm",
      {
        type: "stdio",
        command: "node",
        args: ["server.mjs", "--env=${APP_ENV}"],
        env: { API_TOKEN: "${CRM_TOKEN}" },
        working_directory: "services/crm",
        tools: ["buscar_clientes"],
        timeout: 10_000,
        defer_tools: "never",
      },
      {
        workingDirectory: cwd,
        sourceEnv: { APP_ENV: "staging", CRM_TOKEN: "sec-123" },
      },
    );

    expect(stdioResolved).toEqual({
      type: "stdio",
      command: "node",
      args: ["server.mjs", "--env=staging"],
      env: { API_TOKEN: "sec-123" },
      workingDirectory: path.resolve(cwd, "services/crm"),
      tools: ["buscar_clientes"],
      timeout: 10_000,
      deferTools: "never",
    });

    expect(() =>
      resolveMcpServerForSdk(
        "crm",
        {
          type: "http",
          url: "https://api.example.com/mcp",
          headers: { Authorization: "Bearer ${MISSING_SECRET}" },
        },
        { workingDirectory: cwd, sourceEnv: {} },
      ),
    ).toThrow(/MISSING_SECRET/);

    const agent: AgentDefinition = {
      id: "planner",
      name: "Planner",
      role: "planner",
      description: "Planner",
      tools: ["view", "grep"],
      custom_tools: [],
      mcp_servers: [],
      default_skills: [],
      prompt: "Plan.",
    };

    const request: StageRunRequest = {
      workflowId: "wf",
      stageId: "spec",
      attempt: 1,
      prompt: "Create spec",
      agent,
      subagents: [],
      requiredSkills: [],
      optionalSkillIds: [],
      mcpServers: {
        github: {
          type: "http",
          url: "https://api.githubcopilot.com/mcp",
          headers: { Authorization: "Bearer ${GH_TOKEN}" },
          tools: ["get_issue"],
        },
      },
      sandbox: { id: "sb", kind: "local", workingDirectory: cwd },
      emit: () => {},
    };

    const sessionOpts = buildCopilotSessionOptions(request, {
      sourceEnv: { GH_TOKEN: "ghp_super_secret" },
    });

    vi.stubEnv("GH_TOKEN", "token-privado");
    const client = {
      start: async () => {}, stop: async () => [],
      createSession: async () => { throw new Error("Bearer token-privado"); },
    };
    const runtime = new CopilotSdkRuntime({ clientFactory: () => client as unknown as CopilotClient });
    try {
      await expect(runtime.executeStage(request)).rejects.toThrow("Bearer [oculto]");
    } finally {
      vi.unstubAllEnvs();
      await runtime.stop();
    }
    expect(sessionOpts.mcp).toBeUndefined();
    expect(sessionOpts.agents?.definitions?.[0]?.tools).toEqual(["view", "grep", "github/get_issue"]);
    expect(agent.tools).toEqual(["view", "grep"]);
    expect(request.mcpServers?.github).toMatchObject({ headers: { Authorization: "Bearer ${GH_TOKEN}" } });
    const scoped = buildCopilotSessionOptions({ ...request, mcpServers: {
      all: { type: "stdio", command: "node", args: [], env: {} },
      none: { type: "http", url: "https://example.com", tools: [], headers: {} },
    } });
    expect(scoped.agents?.definitions?.[0]?.tools).toEqual(["view", "grep", "all/*"]);
    expect(sessionOpts.agents?.definitions?.[0]?.mcpServers).toEqual({
      github: {
        type: "http",
        url: "https://api.githubcopilot.com/mcp",
        headers: { Authorization: "Bearer ghp_super_secret" },
        tools: ["get_issue"],
      },
    });
  });

  it("rejeita mcp_servers em etapas kind='script' e carrega servidores MCP sob demanda apenas após before no WorkflowEngine", async () => {
    const parsedBad = WorkflowDefinitionSchema.safeParse({
      id: "bad-script",
      name: "Bad Script",
      description: "Script não usa MCP",
      routing: { complexities: ["simple"] },
      stages: [
        {
          id: "run-script",
          kind: "script",
          title: "Run",
          command: ["node", "-e", "console.log('ok')"],
          mcp_servers: ["crm"],
        },
      ],
    });
    expect(parsedBad.success).toBe(false);

    const root = await makeTempDir("devx-engine-mcp-");
    const wfDir = path.join(root, "workflows");
    const agentsDir = path.join(root, "agents");
    const skillsDir = path.join(root, "skills");
    const mcpDir = path.join(root, ".devx", "mcp");
    await Promise.all([
      mkdir(wfDir, { recursive: true }),
      mkdir(agentsDir, { recursive: true }),
      mkdir(skillsDir, { recursive: true }),
      mkdir(mcpDir, { recursive: true }),
    ]);

    await writeFile(
      path.join(agentsDir, "worker.toml"),
      `id = "worker"
name = "Worker"
role = "developer"
description = "Agente com MCP padrão"
mcp_servers = ["agent_mcp"]
prompt = "Execute."
`,
      "utf8",
    );

    await writeFile(
      path.join(mcpDir, "stage_mcp.toml"),
      `type = "http"
url = "https://stage.example.com/mcp"
[headers]
Authorization = "Bearer \${NO_NEED_IN_MOCK}"
`,
      "utf8",
    );
    await writeFile(
      path.join(mcpDir, "agent_mcp.toml"),
      `type = "stdio"
command = "node"
args = ["mcp.mjs"]
`,
      "utf8",
    );
    await writeFile(
      path.join(mcpDir, "unused_mcp.toml"),
      `type = "http"
url = "https://unused.example.com/mcp"
`,
      "utf8",
    );

    await writeFile(
      path.join(wfDir, "mcp-wf.toml"),
      `id = "mcp-wf"
name = "Workflow com MCP"
description = "Testa mcp_servers"

[routing]
complexities = ["standard"]

[[stages]]
id = "work"
title = "Executar"
agent = "worker"
mcp_servers = ["stage_mcp"]
prompt_template = "Tarefa: {{task}}"
`,
      "utf8",
    );

    const workflowRegistry = new WorkflowRegistry([wfDir]);
    const agentRegistry = new AgentRegistry([agentsDir]);
    const skillRegistry = new SkillRegistry([skillsDir]);
    const mcpRegistry = new McpRegistry({ workingDirectory: root, directories: [mcpDir], homeDir: root });

    await Promise.all([
      workflowRegistry.discover(),
      agentRegistry.discover(),
      skillRegistry.discover(),
      mcpRegistry.discover(),
    ]);

    expect(mcpRegistry.getFileDiskReadCount()).toBe(0);

    const captured: StageRunRequest[] = [];
    const runtime: AgentRuntime = {
      name: "spy",
      scriptMode: "mock",
      async executeStage(request): Promise<StageRunResponse> {
        captured.push(request);
        return { status: "passed", output: "ok", invokedSkills: [] };
      },
    };

    const workflow = workflowRegistry.get("mcp-wf")!;
    const stage = workflow.stages[0]!;
    stage.before.push({ name: "verificar", command: ["check"], args: [], env: [] });
    const blocked = new WorkflowEngine({
      workflowRegistry, agentRegistry, skillRegistry, mcpRegistry, runtime,
      scriptExecutor: new MockScriptExecutor({ check: { exitCode: 1, stderr: "falha" } }),
    });
    const failure = await blocked.run({
      task: "teste", workingDirectory: root, workflowId: workflow.id, autoApprove: true,
    });
    expect(failure.status).toBe("failed");
    expect(mcpRegistry.getFileDiskReadCount()).toBe(0);
    expect(mcpRegistry.getLoadedIds()).toEqual([]);
    expect(captured).toHaveLength(0);

    const engine = new WorkflowEngine({
      scriptExecutor: new MockScriptExecutor(),
      workflowRegistry,
      agentRegistry,
      skillRegistry,
      mcpRegistry,
      runtime,
    });

    const events: HarnessEvent[] = [];
    engine.subscribe((e) => events.push(e));

    const state = await engine.run({
      task: "usar mcp",
      workingDirectory: root,
      workflowId: "mcp-wf",
      autoApprove: true,
    });

    expect(state.status).toBe("completed");
    expect(mcpRegistry.getFileDiskReadCount()).toBe(2);
    expect(mcpRegistry.getLoadedIds()).toEqual(["agent_mcp", "stage_mcp"]);
    expect(Object.keys(captured[0]?.mcpServers ?? {})).toEqual(["stage_mcp", "agent_mcp"]);
    // Placeholders permanecem intocados fora do CopilotSdkRuntime (sem exigir segredos em mock!).
    expect(captured[0]?.mcpServers?.stage_mcp).toMatchObject({
      headers: { Authorization: "Bearer ${NO_NEED_IN_MOCK}" },
    });

    const started = events.find((e) => e.type === "stage.started");
    expect(started && started.type === "stage.started" ? started.mcpServers : undefined).toEqual([
      "stage_mcp",
      "agent_mcp",
    ]);

    const loadedMcps = events
      .filter((e): e is Extract<HarnessEvent, { type: "resource.loaded" }> => e.type === "resource.loaded" && e.resource.kind === "mcp")
      .map((e) => `${e.resource.id}:${e.resource.trigger}`);
    expect(loadedMcps).toEqual(["stage_mcp:stage-required", "agent_mcp:agent-default"]);
  });
});
