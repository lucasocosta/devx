import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MockAgentRuntime,
  SessionStore,
  buildCopilotSessionOptions,
  createHarness,
  discoverProjectContext,
  loadDevxConfig,
  saveDevxConfig,
} from "../../src/index.js";

let projectDir: string;
let tmpHome: string;

beforeEach(async () => {
  projectDir = await mkdtemp(path.join(os.tmpdir(), "devx-ctx-proj-"));
  tmpHome = await mkdtemp(path.join(os.tmpdir(), "devx-ctx-home-"));
});

afterEach(async () => {
  await rm(projectDir, { recursive: true, force: true });
  await rm(tmpHome, { recursive: true, force: true });
});

describe("Automatic project context discovery and engine integration", () => {
  it("discovers standard instruction files in precedence order and prioritizes higher-precedence files under budget", async () => {
    await mkdir(path.join(projectDir, ".github"), { recursive: true });
    await mkdir(path.join(projectDir, ".devx"), { recursive: true });
    await writeFile(path.join(projectDir, "AGENTS.md"), "A".repeat(800), "utf8");
    await writeFile(path.join(projectDir, ".github", "copilot-instructions.md"), "Regras Copilot", "utf8");
    await writeFile(path.join(projectDir, ".devx", "instructions.md"), "Regras prioritárias devx", "utf8");

    const ctx = await discoverProjectContext(projectDir, { max_chars: 500 });
    expect(ctx.enabled).toBe(true);
    expect(ctx.sources.map((s) => s.relativePath)).toEqual([
      "AGENTS.md",
      ".github/copilot-instructions.md",
      ".devx/instructions.md",
    ]);
    // Higher-precedence files are completely preserved; lowest-precedence file is truncated to fit budget
    const devxSrc = ctx.sources.find((s) => s.relativePath === ".devx/instructions.md")!;
    const copilotSrc = ctx.sources.find((s) => s.relativePath === ".github/copilot-instructions.md")!;
    const agentsSrc = ctx.sources.find((s) => s.relativePath === "AGENTS.md")!;
    expect(devxSrc.truncated).toBe(false);
    expect(copilotSrc.truncated).toBe(false);
    expect(agentsSrc.truncated).toBe(true);
    expect(ctx.totalChars).toBe(ctx.promptBlock.length);
    expect(ctx.promptBlock.length).toBeLessThanOrEqual(500);
    expect(ctx.promptBlock).toContain("## Contexto e Instruções do Projeto");
    expect(ctx.promptBlock).toContain("### .devx/instructions.md");
    expect(ctx.promptBlock).toContain("leia `AGENTS.md` com `view`");
  });

  it("blocks symlinks, path traversal, absolute paths, empty and binary files safely", async () => {
    const outsideDir = await mkdtemp(path.join(os.tmpdir(), "devx-ctx-outside-"));
    try {
      const outsideFile = path.join(outsideDir, "secret.md");
      await writeFile(outsideFile, "SEGREDO EXTERNO", "utf8");
      if (process.platform !== "win32") await symlink(outsideFile, path.join(projectDir, "AGENTS.md"));
      await writeFile(path.join(projectDir, "CLAUDE.md"), "   \n  ", "utf8");
      await writeFile(path.join(projectDir, "binary.md"), Buffer.from([0x61, 0x00, 0x62]));
      await writeFile(path.join(projectDir, "good.md"), "Convenção válida", "utf8");

      const ctx = await discoverProjectContext(projectDir, {
        files: ["../secret.md", outsideFile, "binary.md", "missing.md", "good.md"],
      });
      expect(ctx.sources.map((s) => s.relativePath)).toEqual(["good.md"]);
      expect(ctx.promptBlock).not.toContain("SEGREDO EXTERNO");
      if (process.platform !== "win32") {
        expect(ctx.skipped.some((s) => s.relativePath === "AGENTS.md" && s.reason.includes("symlink"))).toBe(true);
      }
      expect(ctx.skipped.some((s) => s.relativePath === "../secret.md")).toBe(true);
      expect(ctx.skipped.some((s) => s.relativePath === "binary.md" && s.reason.includes("binário"))).toBe(true);
      expect(ctx.skipped.some((s) => s.relativePath === "missing.md")).toBe(true);
    } finally {
      await rm(outsideDir, { recursive: true, force: true });
    }
  });

  it("persists [project_context] in config.toml across model saves and injects once per run into runtime and session history", async () => {
    await mkdir(path.join(projectDir, ".devx"), { recursive: true });
    await writeFile(
      path.join(projectDir, ".devx", "config.toml"),
      `
[project_context]
enabled = true
max_chars = 8000
files = ["docs/conventions.md"]
`,
      "utf8",
    );
    await mkdir(path.join(projectDir, "docs"), { recursive: true });
    await writeFile(path.join(projectDir, "docs", "conventions.md"), "Sempre usar strict TypeScript.", "utf8");
    await writeFile(path.join(projectDir, ".devx", "instructions.md"), "Usar Vitest nos testes.", "utf8");

    // Saving default_model preserves [project_context]
    await saveDevxConfig(projectDir, { default_model: "claude-sonnet-4.5" });
    const loadedCfg = await loadDevxConfig(projectDir, tmpHome);
    expect(loadedCfg.config.project_context).toEqual({
      enabled: true,
      max_chars: 8000,
      files: ["docs/conventions.md"],
    });

    const store = new SessionStore({ homeDir: tmpHome });
    const runtime = new MockAgentRuntime({ defaultDelayMs: 0 });
    const harness = createHarness({
      workingDirectory: projectDir,
      homeDir: tmpHome,
      sessionStore: store,
      runtime,
    });

    const state = await harness.engine.run({
      task: "Corrigir bug simples",
      workingDirectory: projectDir,
      workflowId: "quick-fix",
      autoApprove: true,
    });

    expect(state.status).toBe("completed");
    expect(state.projectContextSources?.map((s) => s.relativePath)).toEqual([
      ".devx/instructions.md",
      "docs/conventions.md",
    ]);

    // Every agent stage receives the same resolved projectContext
    expect(runtime.calls.length).toBeGreaterThan(0);
    for (const call of runtime.calls) {
      expect(call.projectContext?.promptBlock).toContain("Sempre usar strict TypeScript.");
      expect(call.projectContext?.promptBlock).toContain("Usar Vitest nos testes.");
    }

    // CopilotSdkRuntime injects projectContext into systemMessage.content
    const sdkConfig = buildCopilotSessionOptions(runtime.calls[0]!);
    expect(sdkConfig.systemMessage?.content).toContain("## Contexto e Instruções do Projeto");
    expect(sdkConfig.systemMessage?.content).toContain("Usar Vitest nos testes.");

    // Session history persists loaded project context sources
    const saved = await store.get(state.runId);
    expect(saved?.projectContextSources?.map((s) => s.relativePath)).toEqual([
      ".devx/instructions.md",
      "docs/conventions.md",
    ]);

    // disableProjectContext skips injection completely
    const runtimeDisabled = new MockAgentRuntime({ defaultDelayMs: 0 });
    const harness2 = createHarness({
      workingDirectory: projectDir,
      homeDir: tmpHome,
      sessionStore: store,
      runtime: runtimeDisabled,
    });
    const stateDisabled = await harness2.engine.run({
      task: "Sem contexto",
      workingDirectory: projectDir,
      workflowId: "quick-fix",
      projectContext: loadedCfg.config.project_context,
      disableProjectContext: true,
      autoApprove: true,
    });
    expect(stateDisabled.projectContextSources).toBeUndefined();
    expect(runtimeDisabled.calls[0]!.projectContext).toBeUndefined();
  });
});

it("rejeita links intermediários, hardlinks, nomes reservados, controles e dados inválidos", async () => {
  await writeFile(path.join(tmpHome, "secret.md"), "externo");
  await symlink(tmpHome, path.join(projectDir, "docs"), "junction");
  await link(path.join(tmpHome, "secret.md"), path.join(projectDir, "AGENTS.md"));
  await writeFile(path.join(projectDir, "large"), "x".repeat(512 * 1024 + 1));
  await writeFile(path.join(projectDir, "invalid"), Buffer.from([255, 254]));
  const files = ["docs/secret.md", "NUL.md", "file:stream", "bad\x1b[31m", "large", "invalid"];
  const ctx = await discoverProjectContext(projectDir, { files });
  expect(ctx.promptBlock).toBe("");
  expect(ctx.skipped).toHaveLength(files.length + 1);
  expect(ctx.skipped.map(s => s.relativePath).join("")).not.toContain("\x1b");
  await symlink(tmpHome, path.join(projectDir, ".devx"), "junction");
  await expect(loadDevxConfig(projectDir, tmpHome)).rejects.toThrow(/symlink/);
  await expect(saveDevxConfig(projectDir, { default_model: "test" })).rejects.toThrow(/symlink/);
});

it("preserva files vazio e mescla os demais campos globais ao trocar de modelo", async () => {
  for (const dir of [tmpHome, projectDir]) await mkdir(path.join(dir, ".devx"));
  await writeFile(path.join(tmpHome, ".devx/config.toml"), '[project_context]\nenabled=false\nmax_chars=700\nfiles=["extra.md"]');
  const file = path.join(projectDir, ".devx/config.toml");
  await writeFile(file, "[project_context]\nfiles=[]");
  await saveDevxConfig(projectDir, { default_model: "test" });
  expect((await loadDevxConfig(projectDir, tmpHome)).config.project_context)
    .toEqual({ enabled: false, max_chars: 700, files: [] });
  for (const invalid of ['files=["../secret"]', 'files=["aux.txt"]', "max_chars=499", "unknown=true"]) {
    await writeFile(file, "[project_context]\n" + invalid);
    await expect(loadDevxConfig(projectDir, tmpHome)).rejects.toThrow();
  }
});

it("deduplica caminhos promovidos e não corta pares UTF-16", async () => {
  await writeFile(path.join(projectDir, "AGENTS.md"), "📖".repeat(600));
  await writeFile(path.join(projectDir, "CLAUDE.md"), "x".repeat(500));
  const ctx = await discoverProjectContext(projectDir, { files: ["AGENTS.md", "AGENTS.md"], max_chars: 501 });
  expect(ctx.sources.map(s => s.origin)).toEqual(["configured"]);
  expect(ctx.promptBlock.length).toBeLessThanOrEqual(501);
  expect(ctx.promptBlock.isWellFormed()).toBe(true);
});
