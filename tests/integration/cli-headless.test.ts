import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseCliArgs, runCli } from "../../src/cli.js";
import { loadDevxConfig } from "../../src/index.js";

describe("CLI argument parsing and headless execution", () => {
  it("defaults to interactive TUI mode when invoked with no arguments", () => {
    expect(parseCliArgs([]).command).toBe("tui");
    expect(parseCliArgs(["--mock"]).command).toBe("tui");
    expect(parseCliArgs(["--mock"]).mock).toBe(true);
  });

  it("parses run, list, validate, and flags cleanly", () => {
    const parsed = parseCliArgs([
      "run",
      "Add",
      "search",
      "bar",
      "--workflow",
      "feature",
      "--complexity",
      "standard",
      "--mock",
      "--headless",
      "-y",
    ]);

    expect(parsed.command).toBe("run");
    expect(parsed.task).toBe("Add search bar");
    expect(parsed.workflowId).toBe("feature");
    expect(parsed.complexity).toBe("standard");
    expect(parsed.mock).toBe(true);
    expect(parsed.headless).toBe(true);
    expect(parsed.autoApprove).toBe(true);
  });

  it("validates all TOML workflows via `devx validate`", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const code = await runCli(["validate", "--cwd", process.cwd()]);
      expect(code).toBe(0);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("feature"));
    } finally {
      logSpy.mockRestore();
    }
  });

  it("lists workflows, agents, and skills lazily via `devx list`", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const code = await runCli(["list", "--cwd", process.cwd()]);
      expect(code).toBe(0);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("Workflows (TOML):"));
    } finally {
      logSpy.mockRestore();
    }
  });

  it("executes a full headless mock workflow via `devx run ... --mock --headless -y`", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const code = await runCli([
        "run",
        "Fix typo in README",
        "--mock",
        "--headless",
        "--auto-approve",
        "--cwd",
        process.cwd(),
      ]);
      expect(code).toBe(0);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("workflow concluído"));
    } finally {
      logSpy.mockRestore();
    }
  });

  it("lists and configures models via `devx models` subcommands", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "devx-cli-models-"));
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(await runCli(["models", "set", "claude-sonnet-4.5", "--cwd", tmpDir])).toBe(0);
      expect(await runCli(["models", "set", "planner=claude-opus-4.5", "--cwd", tmpDir])).toBe(0);

      const loaded = await loadDevxConfig(tmpDir, tmpDir);
      expect(loaded.config.default_model).toBe("claude-sonnet-4.5");
      expect(loaded.config.agent_models).toEqual({ planner: "claude-opus-4.5" });

      expect(await runCli(["models", "--mock", "--cwd", tmpDir])).toBe(0);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("claude-sonnet-4.5"));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("planner: claude-opus-4.5"));

      expect(await runCli(["models", "reset", "--cwd", tmpDir])).toBe(0);
      const afterReset = await loadDevxConfig(tmpDir, tmpDir);
      expect(afterReset.config.default_model).toBeUndefined();
      expect(afterReset.config.agent_models).toEqual({ planner: "claude-opus-4.5" });
    } finally {
      logSpy.mockRestore();
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});

it("rejeita opções incompletas ou incompatíveis e aceita tarefas depois de --", () => {
  for (const flag of ["--model", "--cwd", "--workflow", "--complexity", "--record", "--replay"]) {
    expect(() => parseCliArgs([flag, "--mock"])).toThrow("Falta o valor");
  }
  expect(() => parseCliArgs(["--moc"])).toThrow("desconhecida");
  expect(() => parseCliArgs(["--record", "a", "--replay", "b"])).toThrow("--replay");
  expect(parseCliArgs(["run", "--", "--mock"]).task).toBe("--mock");
});

it("não altera a configuração com subcomandos inválidos", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "devx-args-"));
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    for (const args of [["set", "  "], ["set", "a=b=c"], ["set", "a", "b"], ["reset", " "], ["outro"]]) {
      expect(await runCli(["models", ...args, "--mock", "--cwd", dir])).toBe(1);
    }
    expect((await loadDevxConfig(dir, dir)).loadedFrom).toEqual([]);
  } finally {
    spy.mockRestore();
    await rm(dir, { recursive: true, force: true });
  }
});

it.each([["", 1], ["talvez\n", 1], ["a\na\n", 0]] as const)(
  "processa aprovação por pipe sem aprovar resposta ausente ou inválida (%j)",
  (input, status) => {
    const child = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "run", "teste", "-w", "feature", "--mock", "--headless"], {
      encoding: "utf8", input, timeout: 8000,
    });
    expect(child.status, child.stderr).toBe(status);
    expect(child.stdout).toContain(status ? "workflow abortado" : "workflow concluído");
  },
);
