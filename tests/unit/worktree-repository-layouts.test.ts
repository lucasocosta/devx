import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { CopilotClient } from "@microsoft/copilot-sdk";
import { afterEach, describe, expect, it } from "vitest";
import { CopilotSdkRuntime, GitWorktreeSandbox, type SandboxContext } from "../../src/index.js";

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];
const posix = process.platform !== "win32";

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function git(args: string[], cwd: string): Promise<string> {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  return (await execFileAsync("git", args, { cwd, env, encoding: "utf8" })).stdout.trim();
}

async function initRepository(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await git(["init"], dir);
  await git(["config", "core.autocrlf", "false"], dir);
  await git(["config", "user.name", "Tester"], dir);
  await git(["config", "user.email", "tester@local"], dir);
  await git(["config", "commit.gpgsign", "false"], dir);
}

async function commitAll(dir: string): Promise<void> {
  await git(["add", "-A"], dir);
  await git(["commit", "-m", "base"], dir);
}

async function write(root: string, files: Record<string, string>): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), content);
  }
}

async function read(root: string, name: string): Promise<string | undefined> {
  return readFile(path.join(root, name), "utf8").catch(() => undefined);
}

async function exists(file: string): Promise<boolean> {
  return access(file).then(() => true, () => false);
}

async function setup(files: Record<string, string> = {}, configure?: (repo: string) => Promise<unknown>) {
  const repo = await makeTempDir("devx-layout-repo-");
  await initRepository(repo);
  await write(repo, { "app.txt": "base\n", ...files });
  await commitAll(repo);
  await configure?.(repo);
  const homeDir = await makeTempDir("devx-layout-home-");
  const sandbox = new GitWorktreeSandbox({ homeDir });
  const ctx = await sandbox.prepare(repo);
  return { repo, homeDir, sandbox, ctx, dir: ctx.workingDirectory, wt: ctx.worktree! };
}

async function checkpoint(sandbox: GitWorktreeSandbox, ctx: SandboxContext, stageId = "s1") {
  return (await sandbox.createCheckpoint(ctx, { stageId, stageName: stageId, attempt: 1 }))!;
}

afterEach(async () => {
  while (tempDirs.length > 0) await rm(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 5 });
});

describe("limpeza interrompida da worktree", () => {
  it("detecta a trava de packed-refs antes de remover a pasta e permite repetir", async () => {
    const { repo, sandbox, ctx, dir, wt } = await setup();
    await write(dir, { "app.txt": "alterado\n" });
    const lock = path.join(repo, ".git", "packed-refs.lock");
    await writeFile(lock, "");
    const result = await sandbox.applyToOriginal(ctx);
    expect(result).toMatchObject({ applied: false });
    expect(result.reason).toMatch(/bloqueada.*packed-refs\.lock/);
    await expect(sandbox.discard(ctx)).rejects.toThrow(/packed-refs\.lock/);
    expect(await read(dir, "app.txt")).toBe("alterado\n");
    expect(await read(repo, "app.txt")).toBe("base\n");
    expect(await sandbox.validateExisting(ctx)).toMatchObject({ ok: true });
    await rm(lock);
    expect(await sandbox.applyToOriginal(ctx)).toEqual({ applied: true });
    expect(await read(repo, "app.txt")).toBe("alterado\n");
    expect(await git(["branch", "--list", wt.branch], repo)).toBe("");
    expect(await readdir(path.dirname(dir))).toEqual([]);

    // Sem alterações a aplicar, a trava também não pode derrubar a execução.
    const empty = await setup();
    await writeFile(path.join(empty.repo, ".git", "packed-refs.lock"), "");
    expect(await empty.sandbox.applyToOriginal(empty.ctx)).toMatchObject({ applied: false });
    expect(await empty.sandbox.validateExisting(empty.ctx)).toMatchObject({ ok: true });
  });

  it("devolve a pasta quando a branch não pode ser apagada", async () => {
    const { repo, sandbox, ctx, dir, wt } = await setup();
    await write(dir, { "app.txt": "alterado\n", "node.log": "log" });
    await git(["pack-refs", "--all"], repo);
    // O Git não consegue regravar packed-refs, embora nenhuma trava exista.
    const obstacle = path.join(repo, ".git", "packed-refs.new");
    await write(obstacle, { arquivo: "x" });
    expect(await sandbox.applyToOriginal(ctx)).toMatchObject({ applied: false });
    expect(await git(["status", "--porcelain"], repo)).toBe("");
    expect(await sandbox.validateExisting(ctx)).toMatchObject({ ok: true });
    await rm(obstacle, { recursive: true });
    expect(await sandbox.applyToOriginal(ctx)).toEqual({ applied: true });
    expect(await git(["branch", "--list", wt.branch], repo)).toBe("");
  });

  it("aplica, mantém ou descarta a partir da branch quando a pasta já não existe", async () => {
    const { repo, sandbox, ctx, dir, wt } = await setup();
    await write(dir, { "app.txt": "alterado\n" });
    await sandbox.keepBranch(ctx, { removeWorktreeDir: true });
    expect(await exists(dir)).toBe(false);
    expect(wt.status).toBe("kept");
    const stale = structuredClone(ctx);
    stale.worktree!.headCommit = wt.baseCommit;
    await expect(sandbox.applyToOriginal(stale)).rejects.toThrow(/diverge/);
    await sandbox.keepBranch(ctx);
    expect(await read(dir, "app.txt")).toBe("alterado\n");
    // Pasta apagada com o vínculo ainda registrado no Git.
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    expect(await sandbox.applyToOriginal(ctx)).toEqual({ applied: true });
    expect(await read(repo, "app.txt")).toBe("alterado\n");

    const other = await setup();
    await write(other.dir, { "app.txt": "alterado\n" });
    await other.sandbox.keepBranch(other.ctx, { removeWorktreeDir: true });
    await other.sandbox.discard(other.ctx);
    expect(await git(["branch", "--list", other.wt.branch], other.repo)).toBe("");
    other.wt.status = "kept";
    await expect(other.sandbox.discard(other.ctx)).rejects.toThrow(/não existem mais/);
  });
});

describe("nomes de arquivo no diff da worktree", () => {
  it("preserva acentos, renomeações e binários em caminhos, estatísticas e conflitos", async () => {
    const { repo, sandbox, ctx, dir } = await setup({ "ação antiga.md": "um\ndois\ntrês\nquatro\n", "remoção.txt": "x\n" });
    await rename(path.join(dir, "ação antiga.md"), path.join(dir, "ação nova.md"));
    await rm(path.join(dir, "remoção.txt"));
    await write(dir, { "relatório de ação.md": "linha\n", "app.txt": "base\nmais\n" });
    await writeFile(path.join(dir, "ícone.bin"), Buffer.from([0, 1, 0]));
    const diff = await sandbox.getCumulativeDiff(ctx);
    expect(diff.files).toHaveLength(5);
    expect(diff.files).toEqual(expect.arrayContaining([
      { path: "app.txt", status: "modified", insertions: 1, deletions: 0 },
      { path: "ação nova.md", oldPath: "ação antiga.md", status: "renamed", insertions: 0, deletions: 0 },
      { path: "relatório de ação.md", status: "added", insertions: 1, deletions: 0 },
      { path: "remoção.txt", status: "deleted", insertions: 0, deletions: 1 },
      { path: "ícone.bin", status: "binary", insertions: 0, deletions: 0 },
    ]));
    expect(diff.statText).toContain("\nrelatório de ação.md | +1 -0");
    expect(diff.statText).toContain("\nação antiga.md → ação nova.md | +0 -0");
    expect(diff.patch).toContain("+++ b/relatório de ação.md");
    expect(await checkpoint(sandbox, ctx)).toMatchObject({ filesChanged: 5, insertions: 2, deletions: 1 });

    await rename(path.join(repo, "ação antiga.md"), path.join(repo, "ação local.md"));
    await git(["add", "-A"], repo);
    await write(repo, { "edição.txt": "x" });
    expect((await sandbox.applyToOriginal(ctx)).conflicts).toEqual(["ação local.md", "edição.txt"]);
  });

  it.runIf(posix)("mantém tabulação, aspas e quebra de linha no caminho sem forjar linhas no resumo", async () => {
    const odd = 'a\tb "c"\n9 arquivos.md';
    const { repo, sandbox, ctx, dir } = await setup({ [odd]: "um\ndois\ntrês\n" });
    await rename(path.join(dir, odd), path.join(dir, odd + "2"));
    await write(dir, { ['novo\n"x"\t']: "1\n2\n" });
    const diff = await sandbox.getCumulativeDiff(ctx);
    expect(diff.files).toEqual([
      { path: odd + "2", oldPath: odd, status: "renamed", insertions: 0, deletions: 0 },
      { path: 'novo\n"x"\t', status: "added", insertions: 2, deletions: 0 },
    ]);
    expect(diff.statText.split("\n")).toHaveLength(3);
    expect(diff.statText).toContain('novo\\n"x"\\t | +2 -0');
    expect(await sandbox.applyToOriginal(ctx)).toEqual({ applied: true });
    expect(await read(repo, 'novo\n"x"\t')).toBe("1\n2\n");
  });

  it("preserva acentos na prévia alternativa de --track-changes", async () => {
    const repo = await makeTempDir("devx-layout-track-");
    await initRepository(repo);
    await write(repo, { "relatório.md": "um\n" });
    await commitAll(repo);
    await write(repo, { "relatório.md": "um\ndois\n" });
    const client = {
      start: async () => {},
      stop: async () => [],
      createSession: async () => ({
        sessionId: "s", on: () => () => {}, disconnect: async () => {},
        sendAndWait: async () => ({ data: { content: "Ok" } }),
      }),
    } as unknown as CopilotClient;
    const result = await new CopilotSdkRuntime({ clientFactory: () => client }).executeStage({
      workflowId: "w", stageId: "s", attempt: 1, prompt: "p", trackFileChanges: true,
      agent: { id: "developer", name: "Dev", description: "Dev", prompt: "Dev", tools: ["edit"], default_skills: [], sourcePath: "dev.toml" },
      subagents: [], requiredSkills: [], optionalSkillIds: [],
      skillProvider: { listSkills: async () => [], readSkill: async () => ({ content: "" }) },
      sandbox: { kind: "local", sandboxId: "l", workingDirectory: repo, originalWorkingDirectory: repo, readonly: false },
      emit: () => {},
    });
    expect(result.changePreview?.files).toEqual([{ path: "relatório.md", changeType: "modified" }]);
    expect(result.changePreview?.statText).toContain("relatório.md");
  });
});
