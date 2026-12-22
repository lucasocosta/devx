import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { CopilotClient } from "@microsoft/copilot-sdk";
import {
  CopilotSdkRuntime,
  MockAgentRuntime,
  WorkflowStore,
  buildCopilotSessionOptions,
  createHarness,
  loadDevxConfig,
  saveDevxConfig,
  saveUserDevxConfig,
  type StageRunRequest,
} from "../../src/index.js";
import { runCli } from "../../src/cli.js";

describe("Model discovery, config persistence, and precedence", () => {
  it("carrega modelo e esforço exclusivamente de ~/.devx/config.toml, ignora chaves locais legadas sem erro e preserva [sandbox]/[permissions]/[budget]/[context]/[mcp_servers]", async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "devx-cfg-"));
    const homeDir = path.join(tmpRoot, "home");
    const projectDir = path.join(tmpRoot, "project");

    try {
      await mkdir(path.join(homeDir, ".devx"), { recursive: true });
      await writeFile(
        path.join(homeDir, ".devx", "config.toml"),
        `
[permissions]
mode = "rules"
allow_write = ["src/**"]

[sandbox]
worktree_finalize = "apply"
track_file_changes = true

[budget]
max_calls = 15

[context]
infinite_sessions = true

[mcp_servers.docs]
type = "http"
url = "https://mcp.example.test/docs"
`,
        "utf8",
      );

      // Salva modelo/esforço no config global via saveUserDevxConfig
      const saved = await saveUserDevxConfig(
        {
          default_model: "claude-sonnet-4.5",
          default_reasoning_effort: "high",
          agent_models: { planner: "claude-opus-4.5", tester: "gpt-5-mini" },
          agent_efforts: { planner: "xhigh" },
        },
        homeDir,
      );
      expect(saved.filePath).toBe(path.join(homeDir, ".devx", "config.toml"));

      // Confirma preservação integral de [sandbox], [permissions], [budget], [context] e [mcp_servers]
      const rawGlobal = await readFile(saved.filePath, "utf8");
      expect(rawGlobal).toContain("# Configuração do devx (gerada automaticamente)");
      expect(rawGlobal).toContain("[sandbox]");
      expect(rawGlobal).toContain('worktree_finalize = "apply"');
      expect(rawGlobal).toContain("track_file_changes = true");
      expect(rawGlobal).toContain("[permissions]");
      expect(rawGlobal).toContain("[budget]");
      expect(rawGlobal).toContain("[context]");
      expect(rawGlobal).toContain("[mcp_servers.docs]");

      // Projeto legado com chaves locais de modelo/esforço NÃO quebra parse, mas é ignorado em favor do global
      await saveDevxConfig(projectDir, {
        default_model: "gpt-5.4",
        default_reasoning_effort: "low",
        agent_models: { developer: "gpt-5.4", planner: "gpt-5-mini" },
        agent_efforts: { planner: "low" },
      });

      const merged = await loadDevxConfig(projectDir, homeDir);
      expect(merged.config.default_model).toBe("claude-sonnet-4.5");
      expect(merged.config.default_reasoning_effort).toBe("high");
      expect(merged.config.agent_models).toEqual({
        planner: "claude-opus-4.5",
        tester: "gpt-5-mini",
      });
      expect(merged.config.agent_efforts).toEqual({ planner: "xhigh" });
      expect(merged.config.sandbox).toEqual({
        worktree_finalize: "apply",
        track_file_changes: true,
      });
      expect(merged.config.permissions?.mode).toBe("rules");
      expect(merged.config.budget?.max_calls).toBe(15);
      expect(merged.config.context?.infinite_sessions).toBe(true);
      expect(merged.config.mcp_servers.docs).toBeDefined();
      expect(merged.ignoredLocalModelKeys).toEqual([
        "default_model",
        "default_reasoning_effort",
        "agent_models",
        "agent_efforts",
      ]);

      // Reset no global remove corretamente mantendo demais seções
      await saveUserDevxConfig(
        { default_model: null, agent_models: { tester: null }, default_reasoning_effort: null },
        homeDir,
      );
      const afterReset = await loadDevxConfig(projectDir, homeDir);
      expect(afterReset.config.default_model).toBeUndefined();
      expect(afterReset.config.default_reasoning_effort).toBeUndefined();
      expect(afterReset.config.agent_models).toEqual({ planner: "claude-opus-4.5" });
      expect(afterReset.config.sandbox).toEqual({
        worktree_finalize: "apply",
        track_file_changes: true,
      });
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it("applies model precedence: modelOverride > agentModelOverrides > defaultModel", async () => {
    const runtime = new MockAgentRuntime();
    const harness = createHarness({
      workingDirectory: process.cwd(),
      runtime,
    });

    // 1. Without modelOverride, each stage uses agentModelOverrides or falls back to defaultModel
    await harness.engine.run({
      task: "Fix typo in README",
      workingDirectory: process.cwd(),
      workflowId: "quick-fix",
      autoApprove: true,
      defaultModel: "claude-sonnet-4.5",
      agentModelOverrides: {
        developer: "gpt-5.4",
        tester: "gpt-5-mini",
      },
    });

    expect(runtime.calls.map((c) => [c.agent.id, c.model])).toEqual([
      ["developer", "gpt-5.4"],
      ["tester", "gpt-5-mini"],
      ["reviewer", "claude-sonnet-4.5"],
    ]);

    // 2. With explicit modelOverride, it takes precedence over per-agent and default models
    runtime.calls.length = 0;
    await harness.engine.run({
      task: "Fix typo in README",
      workingDirectory: process.cwd(),
      workflowId: "quick-fix",
      autoApprove: true,
      modelOverride: "claude-opus-4.5",
      defaultModel: "claude-sonnet-4.5",
      agentModelOverrides: {
        developer: "gpt-5.4",
      },
    });

    expect(runtime.calls.every((c) => c.model === "claude-opus-4.5")).toBe(true);
  });

  it("lists models via CopilotSdkRuntime.listModels() and propagates explicit request.model onto custom agent config", async () => {
    const fakeClient = {
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
      listModels: vi.fn(async () => [
        {
          id: "claude-sonnet-4.5",
          name: "Claude Sonnet 4.5",
          vendor: "Anthropic",
          capabilities: { supports: { reasoningEffort: true } },
          supportedReasoningEfforts: ["low", "high"], defaultReasoningEffort: "high",
        },
        {
          id: "gpt-5.4",
          name: "GPT-5.4",
          vendor: "OpenAI",
          capabilities: { supports: { reasoningEffort: false } },
        },
      ]),
    } as unknown as CopilotClient;

    const runtime = new CopilotSdkRuntime({ clientFactory: () => fakeClient });
    const models = await runtime.listModels();
    await runtime.stop();

    expect(models).toEqual([
      {
        id: "claude-sonnet-4.5",
        name: "Claude Sonnet 4.5",
        vendor: "Anthropic",
        supportsReasoningEffort: true,
        supportedReasoningEfforts: ["low", "high"], defaultReasoningEffort: "high",
      },
      {
        id: "gpt-5.4",
        name: "GPT-5.4",
        vendor: "OpenAI",
        supportsReasoningEffort: false,
      },
    ]);

    const options = buildCopilotSessionOptions({
      workflowId: "feature",
      stageId: "plan",
      attempt: 1,
      prompt: "Plan",
      agent: {
        id: "planner",
        name: "Planejador",
        role: "planner",
        description: "desc",
        model: "claude-opus-4.5",
        default_skills: [],
        prompt: "prompt",
      },
      subagents: [],
      requiredSkills: [],
      optionalSkillIds: [],
      skillProvider: {
        listSkills: async () => [],
        readSkill: async () => null,
      },
      sandbox: {
        kind: "local",
        sandboxId: "s1",
        workingDirectory: process.cwd(),
        readonly: false,
      },
      model: "gpt-5.4",
      emit: () => {},
    } as StageRunRequest);

    expect(options.model).toBe("gpt-5.4");
    expect(options.agents?.definitions?.[0]?.model).toBe("gpt-5.4");
  });
});

it("serializa alterações concorrentes e rejeita IDs inválidos sem corromper o TOML", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "devx-modelos-"));
  try {
    await Promise.all([
      saveDevxConfig(dir, { default_model: 'modelo-"a"\\b' }),
      saveDevxConfig(dir, { agent_models: { tester: "teste" } }),
      saveDevxConfig(dir, { agent_models: { developer: "desenvolvimento" } }),
    ]);
    await expect(saveDevxConfig(dir, { default_model: "a\nb" })).rejects.toThrow();
    await expect(saveDevxConfig(dir, { agent_models: { " ": "x" } })).rejects.toThrow();
    expect((await loadDevxConfig(dir, dir)).config).toEqual({
      default_model: 'modelo-"a"\\b',
      agent_models: { tester: "teste", developer: "desenvolvimento" },
      agent_efforts: {},
      mcp_servers: {},
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("compartilha a inicialização, aguarda a consulta antes de parar e permite reiniciar", async () => {
  const ready = Promise.withResolvers<void>();
  const models = Promise.withResolvers<[]>();
  const client = {
    start: vi.fn(() => ready.promise),
    listModels: vi.fn(() => models.promise),
    stop: vi.fn(async () => []),
  };
  const runtime = new CopilotSdkRuntime({ clientFactory: () => client as unknown as CopilotClient });
  const listing = runtime.listModels();
  const start = runtime.start();
  const stop = Promise.all([runtime.stop(), runtime.stop()]);
  expect(client.listModels).not.toHaveBeenCalled();
  ready.resolve();
  await start;
  expect(client.stop).not.toHaveBeenCalled();
  models.resolve([]);
  await Promise.all([listing, stop]);
  expect(client.start).toHaveBeenCalledTimes(1);
  expect(client.stop).toHaveBeenCalledTimes(1);
  await runtime.start();
  await runtime.stop();
  expect(client.start).toHaveBeenCalledTimes(2);
});

it("descarta clientes que falharam ao iniciar e respeita erros retornados por stop", async () => {
  const client = {
    start: vi.fn().mockRejectedValueOnce(new Error("indisponível")).mockResolvedValue(undefined),
    listModels: vi.fn(async () => []),
    stop: vi.fn().mockResolvedValueOnce([]).mockResolvedValue([new Error("erro")]),
  };
  const runtime = new CopilotSdkRuntime({ clientFactory: () => client as unknown as CopilotClient });
  await expect(runtime.listModels()).rejects.toThrow("indisponível");
  await expect(runtime.listModels()).resolves.toEqual([]);
  await expect(runtime.stop()).rejects.toThrow("encerrar");
  expect(client.start).toHaveBeenCalledTimes(2);
  expect(client.stop).toHaveBeenCalledTimes(2);
});

it("aplica o modelo ao subagente sem alterar o agente em cache", async () => {
  const runtime = new MockAgentRuntime();
  const { engine, agentRegistry } = createHarness({ workingDirectory: process.cwd(), runtime });
  await engine.run({
    task: "arquitetura", workflowId: "architecture", workingDirectory: process.cwd(),
    autoApprove: true, agentModelOverrides: { tester: "especifico" },
  });
  expect(runtime.calls.find((c) => c.stageId === "implement")?.subagents[0]?.model).toBe("especifico");
  expect((await agentRegistry.loadAgent("tester", { stageId: "verify" })).model).toBeUndefined();
});

it("resolve o esforço da execução, etapa, workflow, agente e configuração em ordem", async () => {
  const runtime = new MockAgentRuntime();
  const { engine, workflowRegistry, agentRegistry } = createHarness({ workingDirectory: process.cwd(), runtime });
  await workflowRegistry.discover();
  const workflow = workflowRegistry.get("quick-fix")!;
  const developer = await agentRegistry.loadAgent("developer", { stageId: "implement" });
  developer.reasoning_effort = "medium";
  const options = { task: "teste", workflowId: workflow.id, workingDirectory: process.cwd(),
    autoApprove: true, defaultReasoningEffort: "low" as const };
  const events: (string | undefined)[] = [];
  engine.subscribe((event) => {
    if (event.type === "stage.started") events.push(event.reasoningEffort);
  });
  await engine.run(options);
  expect(events.splice(0)).toEqual(["medium", "low", "low"]);
  const perAgent = { ...options, agentEffortOverrides: { developer: "high" as const } };
  await engine.run(perAgent);
  expect(events.splice(0)).toEqual(["high", "low", "low"]);
  workflow.default_reasoning_effort = "xhigh";
  workflow.stages[1]!.reasoning_effort = "medium";
  await engine.run(perAgent);
  expect(events.splice(0)).toEqual(["xhigh", "medium", "xhigh"]);
  await engine.run({ ...perAgent, reasoningEffortOverride: "high" });
  expect(events.splice(0)).toEqual(["high", "high", "high"]);
  await engine.run({ ...perAgent, reasoningEffortOverride: "auto" });
  expect(runtime.calls.slice(-3).every((call) => !call.reasoningEffort)).toBe(true);
  expect(developer.reasoning_effort).toBe("medium");
});

it("omite níveis incompatíveis com o modelo efetivo de cada agente", async () => {
  const runtime = new MockAgentRuntime();
  const list = vi.spyOn(runtime, "listModels");
  const { engine } = createHarness({ workingDirectory: process.cwd(), runtime });
  await engine.run({
    task: "teste", workingDirectory: process.cwd(), workflowId: "quick-fix", autoApprove: true,
    defaultModel: "gpt-5.4", defaultReasoningEffort: "xhigh",
    agentModelOverrides: { developer: "gpt-5-mini", reviewer: "claude-sonnet-4.5" },
  });
  expect(runtime.calls.map((c) => c.reasoningEffort)).toEqual([undefined, "xhigh", undefined]);
  expect(list).toHaveBeenCalledOnce();
});

it("ignora esforços locais e persiste/remove esforços exclusivamente no config global", async () => {
  const dir = await mkdtemp(path.join(process.cwd(), ".teste-config-"));
  const project = path.join(dir, "projeto");
  try {
    await saveUserDevxConfig({ default_reasoning_effort: "low", agent_efforts: { planner: "high", tester: "low" } }, dir);
    await saveDevxConfig(project, { default_reasoning_effort: "medium", agent_efforts: { planner: "xhigh" } });
    const loaded = await loadDevxConfig(project, dir);
    expect(loaded.config).toMatchObject({
      default_reasoning_effort: "low", agent_efforts: { planner: "high", tester: "low" },
    });
    expect(loaded.ignoredLocalModelKeys).toEqual(["default_reasoning_effort", "agent_efforts"]);
    await saveUserDevxConfig({ default_reasoning_effort: null, agent_efforts: { planner: null } }, dir);
    expect((await loadDevxConfig(project, dir)).config).toMatchObject({
      agent_efforts: { tester: "low" },
    });
    expect((await loadDevxConfig(project, dir)).config.default_reasoning_effort).toBeUndefined();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("lê a HOME uma única vez e ignora até preferências locais obsoletas sem perder o restante", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "devx-global-"));
  const project = path.join(home, "repo");
  try {
    await mkdir(path.join(home, ".devx"));
    await writeFile(path.join(home, ".devx/config.toml"), `
[sandbox]
worktree_finalize = "discard"
track_file_changes = false
[project_context]
enabled = false
files = ["notas.md"]
[permissions]
allow_read = []
sandbox_mcp_servers = false
[context]
infinite_sessions = false
[budget]
max_calls = 8
[mcp_servers.api]
type = "http"
url = "https://example.org/"
[mcp_servers.api.headers]
Authorization = "Bearer \${TOKEN}"
`);
    const saved = await saveUserDevxConfig({
      default_model: "modelo",
      agent_models: { planner: "outro" },
      default_reasoning_effort: "high",
      agent_efforts: { tester: "medium" },
    }, home);
    const global = await loadDevxConfig(home, home);
    expect(global.loadedFrom).toEqual([saved.filePath]);
    expect(global.ignoredLocalModelKeys).toBeUndefined();
    expect(global.config).toEqual(saved.config);
    expect(global.config.sandbox).toEqual({ worktree_finalize: "discard", track_file_changes: false });
    expect(global.config.mcp_servers.api).toMatchObject({ headers: { Authorization: "Bearer ${TOKEN}" } });
    await mkdir(path.join(project, ".devx"), { recursive: true });
    await writeFile(path.join(project, ".devx/config.toml"), `
default_model = ""
default_reasoning_effort = "antigo"
[agent_models]
[agent_efforts]
tester = "obsoleto"
[project_context]
enabled = true
[budget]
max_calls = 3
[context]
infinite_sessions = true
[sandbox]
worktree_finalize = "apply"
track_file_changes = true
[mcp_servers.local]
type = "stdio"
command = "node"
`);
    const local = await loadDevxConfig(project, home);
    expect(local.ignoredLocalModelKeys).toEqual(["default_model", "default_reasoning_effort", "agent_models", "agent_efforts"]);
    expect(local.config).toMatchObject({
      ...global.config,
      project_context: { enabled: true, files: ["notas.md"] },
      budget: { max_calls: 3 },
      context: { infinite_sessions: true },
      sandbox: { worktree_finalize: "discard", track_file_changes: true },
      mcp_servers: { ...global.config.mcp_servers, local: { command: "node" } },
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it("aplica aos ramos paralelos a mesma precedência de modelo da etapa agent", async () => {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), "devx-modelo-paralelo-"));
  try {
    const pkgDir = path.join(homeDir, "pkg-modelos");
    await mkdir(pkgDir);
    const ramo = (id: string, extra = "") => `[[stages.branches]]
id = "${id}"
title = "${id}"
agent = "reviewer"
prompt_template = "${id}"
${extra}
[[stages.branches.outputs]]
key = "${id}"
`;
    const toml = (padrao: string) => `id = "modelos"
name = "Modelos"
description = "Precedência"
${padrao}
[[stages]]
id = "unica"
title = "Única"
agent = "reviewer"
prompt_template = "Revise"
[[stages]]
id = "lentes"
title = "Lentes"
kind = "parallel"
${ramo("herda")}${ramo("proprio", 'model = "do-ramo"')}`;
    const modelos = async (padrao: string, options = {}) => {
      await writeFile(path.join(pkgDir, "workflow.toml"), toml(padrao));
      await new WorkflowStore({ homeDir }).add(pkgDir, { force: true });
      const runtime = new MockAgentRuntime();
      const { engine } = createHarness({ workingDirectory: homeDir, homeDir, runtime });
      expect((await engine.run({ task: "teste", workflowId: "modelos", workingDirectory: homeDir, autoApprove: true,
        defaultModel: "do-config", ...options })).status).toBe("completed");
      return Object.fromEntries(runtime.calls.map(call => [call.stageId, call.model]));
    };
    const agentModelOverrides = { reviewer: "do-agente" };
    expect(await modelos('default_model = "do-workflow"', { agentModelOverrides }))
      .toEqual({ unica: "do-workflow", herda: "do-workflow", proprio: "do-ramo" });
    expect(await modelos("", { agentModelOverrides })).toEqual({ unica: "do-agente", herda: "do-agente", proprio: "do-ramo" });
    expect(await modelos("")).toEqual({ unica: "do-config", herda: "do-config", proprio: "do-ramo" });
  } finally {
    await rm(homeDir, { recursive: true, force: true });
  }
});

it("devx models mostra a lista mesmo se o SDK falhar ao encerrar", async () => {
  const listar = vi.spyOn(CopilotSdkRuntime.prototype, "listModels").mockResolvedValue([{ id: "modelo-x", name: "Modelo X" }]);
  const parar = vi.spyOn(CopilotSdkRuntime.prototype, "stop").mockRejectedValue(new Error("shutdown timed out"));
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const erro = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(await runCli(["models"])).toBe(0);
    expect(parar).toHaveBeenCalled();
    expect(log.mock.calls.flat().join("\n")).toContain("modelo-x");
    expect(erro.mock.calls.flat().join("\n")).toContain("shutdown timed out");
  } finally {
    for (const spy of [listar, parar, log, erro]) spy.mockRestore();
  }
});
