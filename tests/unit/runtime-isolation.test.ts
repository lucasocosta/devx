import { mkdtemp, readdir, readFile, rm, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  createDefaultRuntimeRegistry,
  createHarness,
  DEFAULT_FALLBACK_MODELS,
  DEFAULT_RUNTIME_ID,
  loadDevxConfig,
  resolveFallbackModels,
  RuntimeIdSchema,
  RuntimeRegistry,
  saveUserDevxConfig,
  type AgentRuntime,
  type RuntimeModelInfo,
  type StageRunRequest,
  type StageRunResponse,
} from "../../src/index.js";
import { parseCliArgs } from "../../src/cli.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SRC_ROOT = path.join(REPO_ROOT, "src");

async function listSourceFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listSourceFiles(full)));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files.sort();
}

describe("Runtime isolation & RuntimeRegistry", () => {
  it("mantém @microsoft/copilot-sdk estritamente isolado em src/runtime/copilot-runtime.ts", async () => {
    const files = await listSourceFiles(SRC_ROOT);
    const sdkImporters: string[] = [];
    const copilotRuntimeImporters: string[] = [];

    for (const file of files) {
      const rel = path.relative(REPO_ROOT, file).split(path.sep).join("/");
      const content = await readFile(file, "utf8");
      if (/@microsoft\/copilot-sdk/.test(content)) {
        sdkImporters.push(rel);
      }
      if (/from\s+["'][^"']*copilot-runtime(?:\.js)?["']/.test(content)) {
        copilotRuntimeImporters.push(rel);
      }
    }

    expect(sdkImporters).toEqual(["src/runtime/copilot-runtime.ts"]);
    expect(copilotRuntimeImporters.sort()).toEqual([
      "src/index.ts",
      "src/runtime/runtime-registry.ts",
    ]);
  });

  it("fornece runtimes padrão (copilot e mock) e lista de modelos fallback neutra", () => {
    const registry = createDefaultRuntimeRegistry();
    expect(registry.listIds()).toEqual(["copilot", "mock"]);
    expect(registry.has(DEFAULT_RUNTIME_ID)).toBe(true);

    const mockRuntime = registry.create("mock");
    expect(mockRuntime.name).toBe("mock-deterministic");
    expect(resolveFallbackModels(mockRuntime)).toEqual(DEFAULT_FALLBACK_MODELS);

    const copilotRuntime = registry.create("copilot");
    expect(copilotRuntime.name).toBe("copilot-sdk-2.0");
    expect(resolveFallbackModels(copilotRuntime)).toEqual(DEFAULT_FALLBACK_MODELS);

    expect(() => registry.create("nao-existe")).toThrow(/Runtime desconhecido "nao-existe".*copilot, mock/);
  });

  it("permite registrar e executar um AgentRuntime customizado pelo RuntimeRegistry via createHarness", async () => {
    const customModels: RuntimeModelInfo[] = [
      { id: "custom-model-1", name: "Custom Model 1", vendor: "Custom" },
    ];
    const seenStages: string[] = [];

    class CustomTestRuntime implements AgentRuntime {
      readonly name = "custom-provider";
      readonly scriptMode = "mock" as const;

      fallbackModels(): RuntimeModelInfo[] {
        return customModels;
      }

      async listModels(): Promise<RuntimeModelInfo[]> {
        return customModels;
      }

      async executeStage(request: StageRunRequest): Promise<StageRunResponse> {
        seenStages.push(request.stageId);
        return {
          status: "passed",
          output: `Executado por custom-provider na etapa ${request.stageId}\n\nSTATUS: PASS`,
          invokedSkills: [],
        };
      }
    }

    const registry = createDefaultRuntimeRegistry().register({
      id: "custom-provider",
      description: "Runtime customizado de teste",
      create: () => new CustomTestRuntime(),
    });

    expect(() =>
      registry.register({
        id: "custom-provider",
        create: () => new CustomTestRuntime(),
      }),
    ).toThrow(/já está registrado/);

    registry.register(
      {
        id: "custom-provider",
        create: () => new CustomTestRuntime(),
      },
      { overwrite: true },
    );

    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "devx-custom-runtime-"));
    try {
      const harness = createHarness({
        workingDirectory: tmpDir,
        homeDir: tmpDir,
        sessionStore: null,
        runtimeId: "custom-provider",
        runtimeRegistry: registry,
      });

      expect(harness.runtime.name).toBe("custom-provider");
      expect(resolveFallbackModels(harness.runtime)).toEqual(customModels);

      const state = await harness.engine.run({
        workingDirectory: tmpDir,
        task: "Corrigir texto simples",
        workflowId: "quick-fix",
        autoApprove: true,
        disableProjectContext: true,
      });

      expect(state.status).toBe("completed");
      expect(seenStages.length).toBeGreaterThan(0);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("valida IDs de runtime e rejeita nomes reservados ou inválidos", () => {
    expect(RuntimeIdSchema.safeParse("copilot").success).toBe(true);
    expect(RuntimeIdSchema.safeParse("claude-agent-sdk").success).toBe(true);
    expect(RuntimeIdSchema.safeParse("__proto__").success).toBe(false);
    expect(RuntimeIdSchema.safeParse("constructor").success).toBe(false);
    expect(RuntimeIdSchema.safeParse("Invalid_Name").success).toBe(false);
    expect(() => new RuntimeRegistry().register({ id: "__proto__", create: () => { throw new Error("nope"); } })).toThrow();
  });

  it("aceita --runtime na CLI e rejeita conflitos com --mock ou --replay", () => {
    const runParsed = parseCliArgs(["run", "Minha tarefa", "--runtime", "mock", "--headless"]);
    expect(runParsed.runtimeId).toBe("mock");
    expect(runParsed.mock).toBe(false);

    const modelsParsed = parseCliArgs(["models", "--runtime", "mock"]);
    expect(modelsParsed.command).toBe("models");
    expect(modelsParsed.runtimeId).toBe("mock");

    const doctorParsed = parseCliArgs(["doctor", "--runtime", "mock", "--json"]);
    expect(doctorParsed.command).toBe("doctor");
    expect(doctorParsed.runtimeId).toBe("mock");

    expect(() => parseCliArgs(["run", "Tarefa", "--mock", "--runtime", "copilot"])).toThrow(/Conflito: --mock/);
    expect(() => parseCliArgs(["run", "Tarefa", "--runtime", "mock", "--replay", "c.jsonl"])).toThrow(/Use apenas --runtime ou --replay/);
  });

  it("respeita runtime apenas em ~/.devx/config.toml (ignora runtime em config local do projeto)", async () => {
    const tmpHome = await mkdtemp(path.join(os.tmpdir(), "devx-runtime-home-"));
    const tmpProject = await mkdtemp(path.join(os.tmpdir(), "devx-runtime-proj-"));
    try {
      await mkdir(path.join(tmpProject, ".devx"), { recursive: true });
      await writeFile(path.join(tmpProject, ".devx", "config.toml"), 'runtime = "mock"\n', "utf8");

      const onlyProject = await loadDevxConfig(tmpProject, tmpHome);
      expect(onlyProject.config.runtime).toBeUndefined();

      const saved = await saveUserDevxConfig({ runtime: "mock" }, tmpHome);
      expect(saved.config.runtime).toBe("mock");

      const withUser = await loadDevxConfig(tmpProject, tmpHome);
      expect(withUser.config.runtime).toBe("mock");

      const cleared = await saveUserDevxConfig({ runtime: null }, tmpHome);
      expect(cleared.config.runtime).toBeUndefined();
    } finally {
      await rm(tmpHome, { recursive: true, force: true });
      await rm(tmpProject, { recursive: true, force: true });
    }
  });
});
