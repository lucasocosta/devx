import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionStore } from "../../src/index.js";
import { runCli } from "../../src/cli.js";

const execFileAsync = promisify(execFile);
let root: string;
let out: string[];

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "devx-wt-hist-"));
  out = [];
  for (const name of ["log", "error"] as const) {
    vi.spyOn(console, name).mockImplementation((...args) => { out.push(args.map(String).join(" ")); });
  }
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

async function repository(name: string): Promise<string> {
  const dir = path.join(root, name);
  await mkdir(dir);
  const git = (...args: string[]) => execFileAsync("git", args, { cwd: dir });
  await git("init");
  for (const [key, value] of [["core.autocrlf", "false"], ["user.name", "Tester"], ["user.email", "t@local"], ["commit.gpgsign", "false"]]) {
    await git("config", key!, value!);
  }
  await writeFile(path.join(dir, "README.md"), "# Projeto\n");
  await git("add", ".");
  await git("commit", "-m", "inicial");
  return dir;
}

const cli = async (...args: string[]) => {
  out.length = 0;
  const code = await runCli(args);
  return { code, text: out.join("\n") };
};

async function runInWorktree(repo: string, ...extra: string[]) {
  const run = await cli("run", "Corrigir", "--cwd", repo, "-w", "quick-fix", "--mock", "--headless", "-y", "--worktree", ...extra);
  expect(run.code, run.text).toBe(0);
  const [session] = await new SessionStore().list({ workingDirectory: repo, limit: 1 });
  return { runId: session!.runId, worktreePath: session!.worktree!.worktreePath };
}

it("mantém utilizável a sessão de um projeto cuja pasta parece uma chave de API", async () => {
  const repo = await repository("sk-learn-classification-demo");
  const { runId, worktreePath } = await runInWorktree(repo);
  await writeFile(path.join(worktreePath, "novo.txt"), "ok\n");
  expect((await cli("history", "--cwd", repo)).text).toContain(runId);
  expect((await cli("worktree", "list", "--cwd", repo)).text).toContain(worktreePath);
  expect(await cli("worktree", "apply", runId)).toMatchObject({ code: 0 });
  expect(await readFile(path.join(repo, "novo.txt"), "utf8")).toBe("ok\n");
  await expect(access(worktreePath)).rejects.toThrow();
});
