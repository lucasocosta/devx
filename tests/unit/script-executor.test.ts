import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";
import { buildSanitizedEnv, LocalScriptExecutor } from "../../src/core/script-executor.js";
import { assertWorkspaceRegularFile } from "../../src/core/artifacts.js";

const local = new LocalScriptExecutor();
const workingDirectory = process.cwd();

it("reports both synchronous and asynchronous spawn failures as results", async () => {
  for (const command of [["devx-nonexistent-executable"], [process.execPath, "a\0b"]]) {
    const result = await local.execute({ command, workingDirectory });
    expect(result.exitCode).toBeNull();
    expect(result.error).toContain("Falha ao iniciar");
  }
});

it("handles closed stdin and caps each stream at complete UTF-8 code points", async () => {
  const result = await local.execute({
    workingDirectory, stdin: "a".repeat(2_000_000), maxOutputBytes: 5,
    command: [process.execPath, "-e", "process.stdout.write('á🧡');process.stderr.write('a🧡b')"],
  });
  expect(result).toMatchObject({ exitCode: 0, stdout: "á", stderr: "a🧡", truncated: true });
});

it("observes cancellation before, during resolution and during execution", async () => {
  for (const when of ["before", "resolution", "running"]) {
    const controller = new AbortController();
    if (when === "before") controller.abort();
    const pending = local.execute({
      workingDirectory, signal: controller.signal, timeoutMs: 2000,
      command: [process.execPath, "-e", "setInterval(()=>{},1000)"],
    });
    if (when === "resolution") controller.abort();
    if (when === "running") setTimeout(() => controller.abort(), 100);
    expect(await pending).toMatchObject({ aborted: true, timedOut: false, exitCode: null });
  }
});

it.skipIf(process.platform === "win32")("times out a descendant holding pipes after its leader exited", async () => {
  const result = await local.execute({
    workingDirectory, timeoutMs: 500,
    command: [process.execPath, "-e", `
      require("node:child_process").spawn(process.execPath, ["-e",
        "process.on('SIGTERM',()=>{});console.log('ready');setTimeout(()=>{},4000)"
      ], {stdio:"inherit"}).unref();
    `],
  });
  expect(result.stdout).toContain("ready");
  expect(result.timedOut).toBe(true);
  expect(result.durationMs).toBeLessThan(3000);
});

it.skipIf(process.platform === "win32")("encerra na saída forçada o script que ignora SIGTERM", async () => {
  const parent = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
import { spawnSync } from "node:child_process";
import { readFileSync, existsSync, mkdtempSync } from "node:fs";
import path from "node:path";
const { LocalScriptExecutor } = await import(${JSON.stringify(pathToFileURL(path.resolve("src/core/script-executor.ts")).href)});
const file = path.join(mkdtempSync(path.join(${JSON.stringify(os.tmpdir())}, "devx-saida-")), "pid");
const local = new LocalScriptExecutor();
await local.execute({ workingDirectory: process.cwd(), command: [process.execPath, "-e", "1"] });
const controller = new AbortController();
void local.execute({ workingDirectory: process.cwd(), signal: controller.signal, command: [process.execPath, "-e",
  "process.on('SIGTERM',()=>{});require('fs').writeFileSync(process.argv[1],String(process.pid));setTimeout(()=>{},20000)", file] });
while (!existsSync(file) || !readFileSync(file, "utf8")) await new Promise((r) => setTimeout(r, 20));
console.log(readFileSync(file, "utf8"));
controller.abort();
process.exit(0);
`], { encoding: "utf8", timeout: 9000 });
  expect(parent.status, parent.stderr).toBe(0);
  const pid = parent.stdout.trim();
  expect(pid).toMatch(/^\d+$/);
  try {
    // Sem processo ou zumbi: em contêineres, o PID 1 pode não recolhê-lo.
    await vi.waitFor(() => expect(spawnSync("ps", ["-o", "stat=", "-p", pid], { encoding: "utf8" }).stdout.trim()).toMatch(/^(?:Z.*)?$/));
  } finally {
    try { process.kill(-Number(pid), "SIGKILL"); } catch { /* já encerrado */ }
  }
});

it.skipIf(process.platform === "win32")("não sinaliza o grupo se o PID do líder encerrado já é de outro processo", async () => {
  const kill = process.kill.bind(process);
  const pidFile = path.join(await mkdtemp(path.join(os.tmpdir(), "devx-grupo-")), "pid");
  const controller = new AbortController();
  // O descendente sai do grupo, mas segura a saída: o script continua ativo sem ninguém no grupo original.
  const pending = local.execute({
    workingDirectory, signal: controller.signal, timeoutMs: 20_000,
    command: [process.execPath, "-e", `
      const { spawn } = require("node:child_process");
      spawn(process.execPath, ["-e", "setTimeout(()=>{},1500)"], {stdio:"inherit",detached:true}).unref();
      require("node:fs").writeFileSync(process.argv[1], String(process.pid));
    `, pidFile],
  });
  const leader = await vi.waitFor(async () => {
    const pid = Number(await readFile(pidFile, "utf8"));
    expect(() => kill(pid, 0)).toThrow(/ESRCH/);
    return pid;
  }, { timeout: 5_000 });
  const signalled: number[] = [];
  const spy = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
    if (pid === leader && signal === 0) return true; // PID reutilizado
    signalled.push(pid);
    return true;
  });
  try {
    controller.abort();
    await pending;
    expect(signalled).not.toContain(-leader);
  } finally {
    spy.mockRestore();
    await rm(path.dirname(pidFile), { recursive: true, force: true });
  }
});

it("respects case on Linux, merges Windows aliases and excludes injection variables", () => {
  const platform = vi.spyOn(process, "platform", "get");
  try {
    const source = { Path: "base", home: "secret", Token: "value", NODE_OPTIONS: "blocked" };
    platform.mockReturnValue("linux");
    expect(buildSanitizedEnv(["TOKEN", "NODE_OPTIONS"], { LD_PRELOAD: "blocked" }, source)).toEqual({});
    platform.mockReturnValue("win32");
    expect(buildSanitizedEnv(["TOKEN"], { PATH: "override", Node_Options: "blocked" }, source))
      .toEqual({ PATH: "override", HOME: "secret", TOKEN: "value" });
  } finally { platform.mockRestore(); }
});

it("rejects reserved names, traversal and linked script paths", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "devx-scripts-"));
  try {
    await writeFile(path.join(dir, "ok.js"), "");
    for (const name of ["NUL.js", "folder/../ok.js", "COM1.js", "x. /ok.js"]) {
      await expect(assertWorkspaceRegularFile(dir, name)).rejects.toThrow(/inválido/);
    }
    await symlink(dir, path.join(dir, "link"), "junction");
    await expect(assertWorkspaceRegularFile(dir, "link/ok.js")).rejects.toThrow(/symlink/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
