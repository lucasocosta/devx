import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createExistingWorktreeContext, GitWorktreeSandbox, SessionStore } from "../../src/index.js";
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

it("não exclui a sessão se a pasta sumiu, mas as alterações continuam na branch da worktree", async () => {
  const repo = await repository("projeto");
  const { runId, worktreePath } = await runInWorktree(repo);
  await writeFile(path.join(worktreePath, "novo.txt"), "ok\n");
  // Um conflito faz o checkpoint das alterações e mantém a worktree.
  await writeFile(path.join(repo, "novo.txt"), "do usuário\n");
  await execFileAsync("git", ["add", "."], { cwd: repo });
  await execFileAsync("git", ["commit", "-m", "conflito"], { cwd: repo });
  expect(await cli("worktree", "apply", runId)).toMatchObject({ code: 1 });
  await rm(worktreePath, { recursive: true });

  await expect(cli("history", "delete", runId)).rejects.toThrow(/devx worktree apply .* ou `devx worktree discard/);
  expect(JSON.parse((await cli("history", "prune", "--cwd", repo, "--json")).text)).toMatchObject({ removed: [], keptWorktrees: [runId] });
  expect(await cli("worktree", "discard", runId, "--yes")).toMatchObject({ code: 0 });
  expect(await cli("history", "delete", runId)).toMatchObject({ code: 0 });
});

it("não exclui a sessão se uma queda impediu de registrar as alterações finais, já na branch", async () => {
  const repo = await repository("projeto");
  const { runId, worktreePath } = await runInWorktree(repo);
  await writeFile(path.join(worktreePath, "novo.txt"), "ok\n");
  // Manter só a branch, com a queda depois de remover a pasta e antes de gravar a sessão.
  const { worktree } = (await new SessionStore().get(runId))!;
  await new GitWorktreeSandbox({ existingWorktree: worktree })
    .keepBranch(createExistingWorktreeContext(worktree!), { removeWorktreeDir: true });
  await expect(access(worktreePath)).rejects.toThrow();

  await expect(cli("history", "delete", runId)).rejects.toThrow(/ainda tem alterações/);
  expect(JSON.parse((await cli("history", "prune", "--cwd", repo, "--json")).text)).toMatchObject({ removed: [], keptWorktrees: [runId] });
  expect(await cli("worktree", "apply", runId)).toMatchObject({ code: 0 });
  expect(await readFile(path.join(repo, "novo.txt"), "utf8")).toBe("ok\n");
  expect(await cli("history", "delete", runId)).toMatchObject({ code: 0 });
});

it("não descarta a worktree por uma sessão antiga depois que outra a retomou", async () => {
  const repo = await repository("projeto");
  const { runId, worktreePath } = await runInWorktree(repo);
  // A sessão antiga parou no meio, e a retomada concluiu na mesma worktree.
  const store = new SessionStore();
  const record = (await store.get(runId))!;
  const old = { ...record, runId: "run-antiga01", status: "aborted" as const,
    startedAt: new Date(Date.parse(record.startedAt) - 60_000).toISOString() };
  await store.save(old);
  await writeFile(path.join(worktreePath, "novo.txt"), "ok\n");

  for (const action of ["discard", "apply"]) {
    expect(await cli("worktree", action, old.runId, ...(action === "discard" ? ["--yes"] : []))).toMatchObject({ code: 1, text: expect.stringContaining(`devx worktree ${action} ${runId}`) });
  }
  expect(await readFile(path.join(worktreePath, "novo.txt"), "utf8")).toBe("ok\n");
  expect(await cli("worktree", "apply", runId)).toMatchObject({ code: 0 });
  expect(await cli("worktree", "discard", old.runId, "--yes")).toMatchObject({ code: 0 });
  expect(await cli("history", "delete", old.runId)).toMatchObject({ code: 0 });
});

it("não exclui sessões cuja worktree ainda existe e indica como resolvê-las", async () => {
  const repo = await repository("projeto");
  const pending = await runInWorktree(repo);
  const removed = await runInWorktree(repo);
  await rm(removed.worktreePath, { recursive: true });
  const discarded = await runInWorktree(repo, "--worktree-finalize", "discard");

  await expect(cli("history", "delete", pending.runId)).rejects.toThrow(
    new RegExp(`devx worktree apply ${pending.runId}.*devx worktree discard ${pending.runId}`));
  await access(pending.worktreePath);

  const json = JSON.parse((await cli("history", "prune", "--cwd", repo, "--json")).text);
  expect({ ...json, removed: json.removed.sort() }).toEqual({
    removed: [removed.runId, discarded.runId].sort(), keptWorktrees: [pending.runId],
    remaining: (await new SessionStore().list({ all: true })).length,
  });
  expect((await cli("history", "prune", "--cwd", repo)).text).toMatch(
    new RegExp(`0 sessões removidas[^]*1 sessão mantida[^]*${pending.runId}[^]*devx worktree discard`));

  expect(await cli("worktree", "discard", pending.runId, "--yes")).toMatchObject({ code: 0 });
  expect(await cli("history", "delete", pending.runId)).toMatchObject({ code: 0 });
  // Sem nada retido, a mensagem continua a mesma.
  expect((await cli("history", "prune", "--cwd", repo)).text).not.toContain("worktree");
});
