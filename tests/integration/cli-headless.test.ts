import { spawnSync } from "node:child_process";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseCliArgs, runCli } from "../../src/cli.js";
import { loadDevxConfig } from "../../src/index.js";

let project: string;
let isolatedHome: string;
let origHome: string | undefined;
let origUserProfile: string | undefined;
beforeEach(async () => {
  project = await mkdtemp(path.join(os.tmpdir(), "devx-cli-project-"));
  isolatedHome = await mkdtemp(path.join(os.tmpdir(), "devx-cli-home-"));
  origHome = process.env.HOME;
  origUserProfile = process.env.USERPROFILE;
  process.env.HOME = isolatedHome;
  process.env.USERPROFILE = isolatedHome;
});
afterEach(async () => {
  if (origHome === undefined) delete process.env.HOME;
  else process.env.HOME = origHome;
  if (origUserProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = origUserProfile;
  await rm(project, { recursive: true, force: true });
  await rm(isolatedHome, { recursive: true, force: true });
});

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
      const code = await runCli(["validate", "--cwd", project]);
      expect(code).toBe(0);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("feature"));
    } finally {
      logSpy.mockRestore();
    }
  });

  it("lists workflows, agents, and skills lazily via `devx list`", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const code = await runCli(["list", "--cwd", project]);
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
        project,
      ]);
      expect(code).toBe(0);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("workflow concluído"));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("[uso] 0,045 AI credits · 3 chamadas"));
    } finally {
      logSpy.mockRestore();
    }
  });

  it("lists and configures models globally via `devx models` subcommands without creating project .devx/config.toml", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "devx-cli-models-"));
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(await runCli(["models", "set", "claude-sonnet-4.5", "--cwd", tmpDir])).toBe(0);
      expect(await runCli(["models", "set", "planner=claude-opus-4.5", "--cwd", tmpDir])).toBe(0);

      // Nunca deve criar .devx/config.toml no projeto
      await expect(access(path.join(tmpDir, ".devx", "config.toml"))).rejects.toThrow();

      const loaded = await loadDevxConfig(tmpDir, isolatedHome);
      expect(loaded.config.default_model).toBe("claude-sonnet-4.5");
      expect(loaded.config.agent_models).toEqual({ planner: "claude-opus-4.5" });

      expect(await runCli(["models", "--mock", "--cwd", tmpDir])).toBe(0);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("claude-sonnet-4.5"));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("planner: claude-opus-4.5"));

      expect(await runCli(["models", "reset", "--cwd", tmpDir])).toBe(0);
      const afterReset = await loadDevxConfig(tmpDir, isolatedHome);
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
    const child = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "run", "teste", "-w", "feature", "--mock", "--headless", "--cwd", project], {
      encoding: "utf8", input, timeout: 8000,
    });
    expect(child.status, child.stderr).toBe(status);
    expect(child.stdout).toContain(status ? "workflow abortado" : "workflow concluído");
  },
);

it("salva, lista, sobrescreve e remove o nível de raciocínio sem alterar o modelo", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), ".teste-effort-"));
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const run = (...args: string[]) => runCli([...args, "--mock", "--cwd", dir]);
  try {
    expect(() => parseCliArgs(["--effort", "alto"])).toThrow("--effort");
    expect(parseCliArgs(["--effort", "auto"]).effort).toBe("auto");
    expect(await run("models", "set", "gpt-5.4")).toBe(0);
    expect(await run("models", "effort", "medium")).toBe(0);
    expect(await run("models", "effort", "developer=high")).toBe(0);
    expect(await run("models", "effort", "developer=invalido")).toBe(1);
    expect(await run("models")).toBe(0);
    for (const msg of ["raciocínio: low, medium, high, xhigh", "Esforço padrão atual: medium", "Esforço de developer: high"]) {
      expect(log).toHaveBeenCalledWith(expect.stringContaining(msg));
    }
    expect(await run("run", "teste", "-w", "quick-fix", "--headless", "-y", "-e", "xhigh")).toBe(0);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("modelo=gpt-5.4, effort=xhigh"));
    expect(await run("models", "effort", "reset", "developer")).toBe(0);
    expect(await run("models", "effort", "auto")).toBe(0);
    const { config } = await loadDevxConfig(dir, isolatedHome);
    expect(config.default_model).toBe("gpt-5.4");
    expect(config.agent_efforts).toEqual({});
    expect(config.default_reasoning_effort).toBeUndefined();
    await expect(access(path.join(dir, ".devx", "config.toml"))).rejects.toThrow();
  } finally {
    log.mockRestore();
    error.mockRestore();
    await rm(dir, { recursive: true, force: true });
  }
});

it("ignora arquivos locais em <cwd>/workflows|agents|tools|mcp no catálogo padrão da CLI", async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "devx-cli-isolated-"));
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    for (const dir of ["workflows", "agents", "tools", "mcp", ".devx/workflows", ".devx/mcp"]) {
      await mkdir(path.join(cwd, dir), { recursive: true });
    }
    await writeFile(path.join(cwd, "tools", "lookup.toml"), "TOML inválido");
    await writeFile(path.join(cwd, "tools", "view.toml"), "TOML inválido");
    await writeFile(path.join(cwd, "mcp", "ID inválido.toml"), "");
    await writeFile(path.join(cwd, ".devx", "mcp", "quebrado.toml"), 'type = "http"\nurl = "ftp://example.org"');
    await writeFile(path.join(cwd, "agents", "developer.toml"), "TOML inválido");
    await writeFile(path.join(cwd, "workflows", "teste.toml"), "TOML inválido");
    await writeFile(path.join(cwd, ".devx", "workflows", "quick-fix.toml"), "TOML inválido");

    expect(await runCli(["list", "--cwd", cwd])).toBe(0);
    expect(warn).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalledWith("  lookup");
    expect(await runCli(["validate", "--cwd", cwd])).toBe(0);
    expect(error).not.toHaveBeenCalled();
  } finally {
    log.mockRestore();
    warn.mockRestore();
    error.mockRestore();
    await rm(cwd, { recursive: true, force: true });
  }
});
