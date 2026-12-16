import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { CopilotClient } from "@microsoft/copilot-sdk";
import {
  CopilotSdkRuntime,
  MockAgentRuntime,
  buildCopilotSessionOptions,
  createHarness,
  loadDevxConfig,
  saveDevxConfig,
  type StageRunRequest,
} from "../../src/index.js";

describe("Model discovery, config persistence, and precedence", () => {
  it("merges global and project .devx/config.toml and supports saving/resetting default and per-agent models", async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "devx-cfg-"));
    const homeDir = path.join(tmpRoot, "home");
    const projectDir = path.join(tmpRoot, "project");

    try {
      // Save global user config
      await saveDevxConfig(
        homeDir,
        {
          default_model: "claude-sonnet-4.5",
          agent_models: { planner: "claude-opus-4.5", tester: "gpt-5-mini" },
        },
        path.join(homeDir, ".devx", "config.toml"),
      );

      // Save project override for developer only
      await saveDevxConfig(projectDir, {
        agent_models: { developer: "gpt-5.4" },
      });

      const merged = await loadDevxConfig(projectDir, homeDir);
      expect(merged.config.default_model).toBe("claude-sonnet-4.5");
      expect(merged.config.agent_models).toEqual({
        planner: "claude-opus-4.5",
        tester: "gpt-5-mini",
        developer: "gpt-5.4",
      });

      // Override default_model in project config, then reset it
      await saveDevxConfig(projectDir, { default_model: "gpt-5.4" });
      const overridden = await loadDevxConfig(projectDir, homeDir);
      expect(overridden.config.default_model).toBe("gpt-5.4");

      await saveDevxConfig(projectDir, { default_model: null, agent_models: { developer: null } });
      const afterReset = await loadDevxConfig(projectDir, homeDir);
      // Falls back to global default_model and removes project developer override
      expect(afterReset.config.default_model).toBe("claude-sonnet-4.5");
      expect(afterReset.config.agent_models.developer).toBeUndefined();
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
