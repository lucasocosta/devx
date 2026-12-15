import { describe, expect, it, vi } from "vitest";
import { parseCliArgs, runCli } from "../../src/cli.js";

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
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("workflow status=completed"));
    } finally {
      logSpy.mockRestore();
    }
  });
});
