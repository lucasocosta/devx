import { execFile } from "node:child_process";
import { access, chmod, mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  GitWorktreeSandbox,
  checkGitWorktreeReadiness,
  loadDevxConfig,
} from "../../src/index.js";

const execFileAsync = promisify(execFile);

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function git(args: string[], cwd: string): Promise<string> {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  const res = await execFileAsync("git", args, { cwd, env, encoding: "utf8" });
  return res.stdout.trim();
}

async function initGitRepo(withCommit = true): Promise<string> {
  const dir = await makeTempDir("devx-wt-repo-");
  await git(["init"], dir);
  await git(["config", "core.autocrlf", "false"], dir);
  await git(["config", "user.name", "Tester"], dir);
  await git(["config", "user.email", "tester@local"], dir);
  await git(["config", "commit.gpgsign", "false"], dir);
  if (withCommit) {
    await writeFile(path.join(dir, "app.txt"), "linha 1\nlinha 2\n", "utf8");
    await git(["add", "app.txt"], dir);
    await git(["commit", "-m", "commit inicial"], dir);
  }
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("GitWorktreeSandbox (unit)", () => {
  it("recusa diretório não-Git, repo sem commits e árvore suja no repo original", async () => {
    const homeDir = await makeTempDir("devx-wt-home-");
    const sandbox = new GitWorktreeSandbox({ homeDir, runSlug: "teste" });

    // 1. Diretório não-Git
    const plainDir = await makeTempDir("devx-wt-plain-");
    await expect(sandbox.prepare(plainDir)).rejects.toThrow(/não é um repositório Git/i);

    // 2. Repo Git sem commits
    const emptyRepo = await initGitRepo(false);
    await expect(sandbox.prepare(emptyRepo)).rejects.toThrow(/não possui nenhum commit/i);

    // 3. Árvore suja (untracked)
    const dirtyRepo = await initGitRepo(true);
    await writeFile(path.join(dirtyRepo, "rascunho.txt"), "sujo\n", "utf8");
    await expect(sandbox.prepare(dirtyRepo)).rejects.toThrow(/alteração\(ões\) local\(is\) não commitada/i);

    const readiness = await checkGitWorktreeReadiness(dirtyRepo);
    expect(readiness.isGitRepo).toBe(true);
    expect(readiness.hasHeadCommit).toBe(true);
    expect(readiness.isClean).toBe(false);
    expect(readiness.dirtyCount).toBe(1);
  });

  it("cria worktree isolada, gera checkpoints, diffs por etapa/acumulado e reverte etapa sem afetar repo original", async () => {
    const homeDir = await makeTempDir("devx-wt-home-");
    const repo = await initGitRepo(true);
    const sandbox = new GitWorktreeSandbox({ homeDir, runSlug: "feature", runId: "run12345" });

    const ctx = await sandbox.prepare(repo);
    expect(ctx.kind).toBe("git-worktree");
    expect(ctx.workingDirectory).not.toBe(repo);
    expect(ctx.originalWorkingDirectory).toBeTruthy();
    expect(ctx.worktree?.branch).toBe("devx/feature-run12345");
    expect(ctx.worktree?.status).toBe("active");

    // Etapa 1: edita arquivo e cria checkpoint
    const beforeStage1 = await sandbox.getHeadCommit(ctx);
    await writeFile(path.join(ctx.workingDirectory, "app.txt"), "linha 1\nlinha 2\nlinha 3\n", "utf8");
    await writeFile(path.join(ctx.workingDirectory, "novo.txt"), "arquivo novo\n", "utf8");

    const stage1Diff = await sandbox.getStageDiff(ctx, beforeStage1);
    expect(stage1Diff.filesChanged).toBe(2);
    expect(stage1Diff.insertions).toBeGreaterThanOrEqual(2);

    const cp1 = await sandbox.createCheckpoint(ctx, {
      stageId: "implement",
      stageName: "Implementar",
      attempt: 1,
      beforeCommit: beforeStage1,
    });
    expect(cp1).not.toBeNull();
    expect(cp1!.filesChanged).toBe(2);
    expect(cp1!.afterCommit).not.toBe(beforeStage1);

    // Repo original permanece intocado
    expect(await readFile(path.join(repo, "app.txt"), "utf8")).toBe("linha 1\nlinha 2\n");
    await expect(access(path.join(repo, "novo.txt"))).rejects.toThrow();

    // Etapa 2: faz alteração ruim + cria untracked, depois reverte para cp1
    const beforeStage2 = await sandbox.getHeadCommit(ctx);
    await writeFile(path.join(ctx.workingDirectory, "app.txt"), "QUEBRADO\n", "utf8");
    await writeFile(path.join(ctx.workingDirectory, "lixo.tmp"), "temporário\n", "utf8");

    await sandbox.restoreCheckpoint(ctx, beforeStage2);

    expect(await readFile(path.join(ctx.workingDirectory, "app.txt"), "utf8")).toBe(
      "linha 1\nlinha 2\nlinha 3\n",
    );
    await expect(access(path.join(ctx.workingDirectory, "lixo.tmp"))).rejects.toThrow();
    expect(await readFile(path.join(ctx.workingDirectory, "novo.txt"), "utf8")).toBe("arquivo novo\n");

    const cumDiff = await sandbox.getCumulativeDiff(ctx);
    expect(cumDiff.filesChanged).toBe(2);

    // dispose() NUNCA remove worktree ativa
    await sandbox.dispose(ctx);
    await expect(access(ctx.workingDirectory)).resolves.toBeUndefined();

    // discard() remove worktree e branch sem tocar no repo original
    await sandbox.discard(ctx);
    expect(ctx.worktree?.status).toBe("discarded");
    await expect(access(ctx.workingDirectory)).rejects.toThrow();
    const branches = await git(["branch", "--list", "devx/feature-run12345"], repo);
    expect(branches).toBe("");
    expect(await readFile(path.join(repo, "app.txt"), "utf8")).toBe("linha 1\nlinha 2\n");
  });

  it("applyToOriginal aplica limpo sem conflito e preserva repo + worktree quando há conflito", async () => {
    const homeDir = await makeTempDir("devx-wt-home-");

    // Caso 1: aplicação limpa
    const repoClean = await initGitRepo(true);
    const sbClean = new GitWorktreeSandbox({ homeDir, runSlug: "apply-ok", runId: "ok1" });
    const ctxClean = await sbClean.prepare(repoClean);
    await writeFile(path.join(ctxClean.workingDirectory, "app.txt"), "linha 1\nlinha 2 editada\n", "utf8");
    await writeFile(path.join(ctxClean.workingDirectory, "extra.md"), "# Extra\n", "utf8");
    await sbClean.createCheckpoint(ctxClean, { stageId: "s1", stageName: "S1", attempt: 1 });

    const okRes = await sbClean.applyToOriginal(ctxClean);
    expect(okRes.applied).toBe(true);
    expect(ctxClean.worktree?.status).toBe("applied");
    expect(await readFile(path.join(repoClean, "app.txt"), "utf8")).toBe("linha 1\nlinha 2 editada\n");
    expect(await readFile(path.join(repoClean, "extra.md"), "utf8")).toBe("# Extra\n");
    await expect(access(ctxClean.workingDirectory)).rejects.toThrow();

    // Caso 2: conflito quando repo original divergiu
    const repoConflict = await initGitRepo(true);
    const sbConflict = new GitWorktreeSandbox({ homeDir, runSlug: "apply-err", runId: "err1" });
    const ctxConflict = await sbConflict.prepare(repoConflict);
    await writeFile(path.join(ctxConflict.workingDirectory, "app.txt"), "versao worktree\n", "utf8");
    await sbConflict.createCheckpoint(ctxConflict, { stageId: "s1", stageName: "S1", attempt: 1 });

    // Repo original recebe outro commit conflitante no mesmo arquivo
    await writeFile(path.join(repoConflict, "app.txt"), "versao original divergente\n", "utf8");
    await git(["add", "app.txt"], repoConflict);
    await git(["commit", "-m", "divergência no original"], repoConflict);

    const conflictRes = await sbConflict.applyToOriginal(ctxConflict);
    expect(conflictRes.applied).toBe(false);
    expect(conflictRes.reason).toMatch(/Conflito/i);
    // Repo original permanece intacto e worktree preservada!
    expect(await readFile(path.join(repoConflict, "app.txt"), "utf8")).toBe("versao original divergente\n");
    await expect(access(ctxConflict.workingDirectory)).resolves.toBeUndefined();

    // Limpeza
    await sbConflict.discard(ctxConflict);
  });

  it("validateExisting detecta HEAD divergente e diretório removido", async () => {
    const homeDir = await makeTempDir("devx-wt-home-");
    const repo = await initGitRepo(true);
    const sb = new GitWorktreeSandbox({ homeDir, runSlug: "val", runId: "v1" });
    const ctx = await sb.prepare(repo);

    expect((await sb.validateExisting(ctx)).ok).toBe(true);

    // Altera HEAD externamente
    await writeFile(path.join(ctx.workingDirectory, "externo.txt"), "x\n", "utf8");
    await git(["add", "externo.txt"], ctx.workingDirectory);
    await git(
      ["-c", "user.name=Ext", "-c", "user.email=ext@local", "-c", "commit.gpgsign=false", "commit", "-m", "ext"],
      ctx.workingDirectory,
    );

    const headMismatch = await sb.validateExisting(ctx);
    expect(headMismatch.ok).toBe(false);
    expect(headMismatch.reason).toMatch(/diverge do último checkpoint/i);

    // Remove diretório da worktree
    await sb.discard(ctx);
    ctx.worktree!.status = "active";
    const missingRes = await sb.validateExisting(ctx);
    expect(missingRes.ok).toBe(false);
    expect(missingRes.reason).toMatch(/não existe mais no disco/i);
  });

  it("recusa subpastas, caminhos adulterados, branches trocadas e referências que parecem opções", async () => {
    const repo = await initGitRepo();
    const homeDir = await makeTempDir("devx-wt-home-");
    const sandbox = new GitWorktreeSandbox({ homeDir });
    const sub = path.join(repo, "sub");
    await mkdir(sub);
    await expect(sandbox.prepare(sub)).rejects.toThrow(/raiz/);
    const ctx = await sandbox.prepare(repo);
    const wt = ctx.worktree!;
    await expect(sandbox.restoreCheckpoint(ctx, "--help")).rejects.toThrow(/inválido/);
    await expect(sandbox.getStageDiff(ctx, "--output=fora")).rejects.toThrow(/inválido/);
    for (const worktreePath of ["", repo, wt.worktreePath + "/../" + path.basename(wt.worktreePath)]) {
      await expect(sandbox.discard({ ...ctx, workingDirectory: worktreePath, worktree: { ...wt, worktreePath } })).rejects.toThrow();
    }
    for (const branch of ["--help", "main", "devx/outra"]) {
      await expect(sandbox.discard({ ...ctx, worktree: { ...wt, branch } })).rejects.toThrow();
    }
    await git(["worktree", "lock", wt.worktreePath], repo);
    await expect(sandbox.discard(ctx)).rejects.toThrow(/bloqueada/);
    await git(["worktree", "unlock", wt.worktreePath], repo);
    expect(await git(["status", "--porcelain"], repo)).toBe("");
    await sandbox.discard(ctx);
  });

  it.runIf(process.platform !== "win32")("bloqueia escape por symlink e não lê destinos dos links durante o diff", async () => {
    const repo = await initGitRepo();
    const homeDir = await makeTempDir("devx-wt-home-");
    const outside = await makeTempDir("devx-wt-outside-");
    const root = path.join(homeDir, "link");
    await symlink(outside, root);
    await expect(new GitWorktreeSandbox({ worktreesRoot: root }).prepare(repo)).rejects.toThrow(/redirecionada/);
    const sandbox = new GitWorktreeSandbox({ homeDir });
    const ctx = await sandbox.prepare(repo);
    const secret = path.join(outside, "segredo");
    await writeFile(secret, "conteúdo privado");
    await symlink(secret, path.join(ctx.workingDirectory, "ponte"));
    expect((await sandbox.getCumulativeDiff(ctx)).patch).not.toContain("conteúdo privado");
    const moved = ctx.workingDirectory + "-salva";
    await rename(ctx.workingDirectory, moved);
    await symlink(repo, ctx.workingDirectory);
    await expect(sandbox.restoreCheckpoint(ctx, ctx.worktree!.baseCommit)).rejects.toThrow();
    await expect(sandbox.discard(ctx)).rejects.toThrow();
    await rm(ctx.workingDirectory);
    await rename(moved, ctx.workingDirectory);
    await sandbox.discard(ctx);
  });

  it("aplica o estado final sem checkpoint prévio, inclusive renomeações, binários e exclusões", async () => {
    const repo = await initGitRepo();
    const homeDir = await makeTempDir("devx-wt-home-");
    await writeFile(path.join(repo, "antigo"), "apagar");
    await writeFile(path.join(repo, ".gitignore"), ".env\n");
    await git(["add", "-A"], repo);
    await git(["commit", "-m", "base"], repo);
    await git(["config", "--unset", "user.name"], repo);
    await git(["config", "--unset", "user.email"], repo);
    await git(["config", "commit.gpgsign", "true"], repo);
    await git(["config", "status.showUntrackedFiles", "no"], repo);
    const sandbox = new GitWorktreeSandbox({ homeDir });
    const ctx = await sandbox.prepare(repo);
    const dir = ctx.workingDirectory;
    const bytes = Buffer.from([0, 255, 235, 0, 22]);
    await rename(path.join(dir, "app.txt"), path.join(dir, "-novo"));
    if (process.platform !== "win32") await chmod(path.join(dir, "-novo"), 0o755);
    await rm(path.join(dir, "antigo"));
    await writeFile(path.join(dir, "dados.bin"), bytes);
    await writeFile(path.join(dir, ".env"), "NUNCA PUBLICAR");
    await writeFile(path.join(dir, "com espaço"), Buffer.from([255, 97, 10]));
    const diff = await sandbox.getCumulativeDiff(ctx);
    expect(diff.patch).not.toContain("NUNCA PUBLICAR");
    expect(diff.filesChanged).toBe(4);
    expect(diff.files.some(f => f.status === "renamed" && f.oldPath === "app.txt")).toBe(true);
    expect((await sandbox.applyToOriginal(ctx)).applied).toBe(true);
    expect(await readFile(path.join(repo, "dados.bin"))).toEqual(bytes);
    expect(await readFile(path.join(repo, "com espaço"))).toEqual(Buffer.from([255, 97, 10]));
    for (const name of ["app.txt", "antigo", ".env"]) await expect(access(path.join(repo, name))).rejects.toThrow();
    if (process.platform !== "win32") expect((await stat(path.join(repo, "-novo"))).mode & 0o111).toBeTruthy();
  });

  it("bloqueia colisões e preserva ignorados na reversão, inclusive quando .gitignore é novo", async () => {
    const repo = await initGitRepo();
    const sandbox = new GitWorktreeSandbox({ homeDir: await makeTempDir("devx-wt-home-") });
    const ctx = await sandbox.prepare(repo);
    await writeFile(path.join(ctx.workingDirectory, ".gitignore"), ".env\n");
    await writeFile(path.join(ctx.workingDirectory, ".env"), "segredo");
    await writeFile(path.join(ctx.workingDirectory, "novo"), "worktree");
    await writeFile(path.join(repo, "novo"), "original");
    expect((await sandbox.applyToOriginal(ctx)).applied).toBe(false);
    expect(await readFile(path.join(repo, "novo"), "utf8")).toBe("original");
    expect(ctx.worktree!.status).toBe("active");
    await sandbox.restoreCheckpoint(ctx, ctx.worktree!.baseCommit);
    expect(await readFile(path.join(ctx.workingDirectory, ".env"), "utf8")).toBe("segredo");
    await sandbox.discard(ctx);
  });

  it("valida mudanças pendentes por conteúdo e finaliza um diff vazio", async () => {
    const repo = await initGitRepo();
    const sandbox = new GitWorktreeSandbox({ homeDir: await makeTempDir("devx-wt-home-") });
    const ctx = await sandbox.prepare(repo);
    const pending = path.join(ctx.workingDirectory, "pendente");
    await writeFile(pending, "um");
    expect((await sandbox.validateExisting(ctx)).ok).toBe(false);
    await sandbox.recordPendingChanges(ctx);
    expect((await sandbox.validateExisting(ctx)).ok).toBe(true);
    await writeFile(pending, "dois");
    expect((await sandbox.validateExisting(ctx)).ok).toBe(false);
    await sandbox.restoreCheckpoint(ctx, ctx.worktree!.baseCommit);
    expect(await sandbox.applyToOriginal(ctx)).toEqual({ applied: true });
    expect(await git(["status", "--porcelain"], repo)).toBe("");
  });

  it("desfaz a aplicação se a limpeza falhar e preserva a branch para tentar novamente", async () => {
    const repo = await initGitRepo();
    const sandbox = new GitWorktreeSandbox({ homeDir: await makeTempDir("devx-wt-home-") });
    const ctx = await sandbox.prepare(repo);
    await writeFile(path.join(ctx.workingDirectory, "app.txt"), "mudança");
    await writeFile(path.join(ctx.workingDirectory, "novo"), "novo");
    await sandbox.createCheckpoint(ctx, { stageId: "s1", stageName: "Teste", attempt: 1 });
    const lock = path.join(repo, ".git", "refs", "heads", ctx.worktree!.branch + ".lock");
    await writeFile(lock, "");
    const result = await sandbox.applyToOriginal(ctx);
    expect(result.applied).toBe(false);
    expect(result.reason).toMatch(/bloqueada/);
    expect(await git(["status", "--porcelain"], repo)).toBe("");
    expect(await readFile(path.join(repo, "app.txt"), "utf8")).toBe("linha 1\nlinha 2\n");
    expect((await sandbox.validateExisting(ctx)).ok).toBe(true);
    await rm(lock);
    expect((await sandbox.applyToOriginal(ctx)).applied).toBe(true);
  });

  it("serializa operações da mesma worktree entre instâncias", async () => {
    const homeDir = await makeTempDir("devx-wt-home-");
    const options = { homeDir, runId: "concorrente" };
    const order: string[] = [];
    await Promise.all([1, 2].map(() => new GitWorktreeSandbox(options).withRunLock(async () => {
      order.push("início");
      await new Promise(resolve => setTimeout(resolve, 60));
      order.push("fim");
    })));
    expect(order).toEqual(["início", "fim", "início", "fim"]);
  });

  it("impede que .devx/config.toml local sobrescreva sandbox.worktree_finalize", async () => {
    const root = await makeTempDir("devx-wt-cfg-");
    const homeDir = path.join(root, "home");
    const projectDir = path.join(root, "proj");
    await mkdir(path.join(homeDir, ".devx"), { recursive: true });
    await mkdir(path.join(projectDir, ".devx"), { recursive: true });

    await writeFile(
      path.join(homeDir, ".devx", "config.toml"),
      '[sandbox]\nworktree_finalize = "keep"\n',
      "utf8",
    );
    await writeFile(
      path.join(projectDir, ".devx", "config.toml"),
      '[sandbox]\nworktree_finalize = "discard"\ntrack_file_changes = true\n',
      "utf8",
    );

    const loaded = await loadDevxConfig(projectDir, homeDir);
    expect(loaded.config.sandbox?.worktree_finalize).toBe("keep");
    expect(loaded.config.sandbox?.track_file_changes).toBe(true);
  });
});
