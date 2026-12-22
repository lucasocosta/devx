import { execFile } from "node:child_process";
import { access, chmod, lstat, mkdir, mkdtemp, readFile, readdir, readlink, rename, rm, symlink, writeFile } from "node:fs/promises";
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

describe("worktree com repositórios Git internos", () => {
  for (const commits of [true, false]) {
    it(`não aplica nem remove a worktree com repositório aninhado ${commits ? "com" : "sem"} commits e aceita a correção do usuário`, async () => {
      const { repo, sandbox, ctx, dir, wt } = await setup();
      const inner = path.join(dir, "novo-app");
      await initRepository(inner);
      await write(inner, { "main.ts": "código\n" });
      if (commits) await commitAll(inner);
      expect((await checkpoint(sandbox, ctx)).filesChanged).toBe(1);
      // A etapa seguinte muda apenas o conteúdo interno.
      await write(inner, { "main.ts": "código final\n", "src/novo.ts": "novo\n" });
      await checkpoint(sandbox, ctx, "s2");
      await write(dir, { "app.txt": "alterado\n" });

      const result = await sandbox.applyToOriginal(ctx);
      expect(result.applied).toBe(false);
      expect(result.reason).toMatch(/aninhado.*novo-app.*Remova a pasta \.git interna.*mova o repositório/);
      await expect(sandbox.keepBranch(ctx, { removeWorktreeDir: true })).rejects.toThrow(/aninhado.*novo-app/);
      expect(wt.status).toBe("active");
      expect(await git(["status", "--porcelain"], repo)).toBe("");
      expect(await git(["branch", "--list", wt.branch], repo)).toContain(wt.branch);
      expect(await read(inner, "main.ts")).toBe("código final\n");

      // Manter a pasta continua permitido e não impede uma aplicação posterior.
      await sandbox.keepBranch(ctx);
      expect(wt.status).toBe("kept");
      await rm(path.join(inner, ".git"), { recursive: true, force: true, maxRetries: 5 });
      expect(await sandbox.applyToOriginal(ctx)).toEqual({ applied: true });
      expect(await read(repo, "app.txt")).toBe("alterado\n");
      expect(await read(repo, "novo-app/main.ts")).toBe("código final\n");
      expect(await read(repo, "novo-app/src/novo.ts")).toBe("novo\n");
    });
  }

  it("aplica o restante depois que o repositório aninhado sai da worktree e descarta quando pedido", async () => {
    const { repo, sandbox, ctx, dir } = await setup();
    await initRepository(path.join(dir, "ferramentas", "lib"));
    await write(dir, { "ferramentas/lib/x": "x", "novo.txt": "novo\n" });
    await commitAll(path.join(dir, "ferramentas", "lib"));
    await checkpoint(sandbox, ctx);
    expect((await sandbox.applyToOriginal(ctx)).reason).toContain("ferramentas/lib");
    await rm(path.join(dir, "ferramentas", "lib"), { recursive: true, force: true, maxRetries: 5 });
    expect(await sandbox.applyToOriginal(ctx)).toEqual({ applied: true });
    expect(await git(["status", "--porcelain", "-uall"], repo)).toBe("?? novo.txt");

    const other = await setup();
    await initRepository(path.join(other.dir, "novo-app"));
    await other.sandbox.discard(other.ctx);
    expect(await exists(other.dir)).toBe(false);
    expect(await readdir(path.dirname(other.dir))).toEqual([]);
  });

  it("não bloqueia repositórios em pastas ignoradas e os preserva na reversão", async () => {
    const { repo, sandbox, ctx, dir, wt } = await setup({ ".gitignore": "node_modules/\nvendor/\n" });
    for (const name of ["node_modules/pacote", "vendor/lib"]) {
      await initRepository(path.join(dir, name));
      await write(path.join(dir, name), { "index.js": "x" });
      await commitAll(path.join(dir, name));
    }
    await sandbox.restoreCheckpoint(ctx, wt.baseCommit);
    expect(await read(dir, "vendor/lib/index.js")).toBe("x");
    await write(dir, { "app.txt": "alterado\n" });
    expect((await sandbox.getCumulativeDiff(ctx)).statText).not.toContain("Aviso");
    expect(await sandbox.applyToOriginal(ctx)).toEqual({ applied: true });
    expect(await git(["status", "--porcelain", "-uall"], repo)).toBe("M app.txt");
  });

  it("bloqueia .git interno em pasta versionada", async () => {
    const { repo, sandbox, ctx, dir, wt } = await setup({ "backend/api.ts": "api\n" });
    await initRepository(path.join(dir, "backend"));
    await write(dir, { "backend/api.ts": "api 2\n" });
    expect((await sandbox.applyToOriginal(ctx)).reason).toMatch(/aninhado.*backend/);
    expect(wt.status).toBe("active");
    await rm(path.join(dir, "backend", ".git"), { recursive: true, force: true, maxRetries: 5 });
    expect(await sandbox.applyToOriginal(ctx)).toEqual({ applied: true });
    expect(await read(repo, "backend/api.ts")).toBe("api 2\n");
  });

  describe("aplicação com includeNested", () => {
    const include = { includeNested: true };
    const nestedApp = async (dir: string, commits = true) => {
      const inner = path.join(dir, "novo-app");
      await initRepository(inner);
      await write(inner, { "main.ts": "um\n", ".gitignore": "*.log\n" });
      if (commits) await commitAll(inner);
      await write(inner, { "main.ts": "dois\n", "src/ação.ts": "novo\n", "saida.log": "ignorado\n" });
      return inner;
    };

    for (const commits of [true, false]) {
      it(`aplica como arquivos comuns e guarda o histórico (${commits ? "com" : "sem"} commits)`, async () => {
        const { repo, sandbox, ctx, dir, wt } = await setup({ "backend/api.ts": "api\n" });
        const inner = await nestedApp(dir, commits);
        const head = commits ? await git(["rev-parse", "HEAD"], inner) : undefined;
        await initRepository(path.join(dir, "backend"));
        await write(dir, { "backend/api.ts": "api 2\n" });
        await checkpoint(sandbox, ctx);

        const result = await sandbox.applyToOriginal(ctx, include);
        expect(result.reason).toBeUndefined();
        expect(result.applied).toBe(true);
        expect(wt.status).toBe("applied");
        expect(await git(["-c", "core.quotePath=false", "status", "--porcelain", "-uall"], repo)).toBe(
          "M backend/api.ts\n?? novo-app/.gitignore\n?? novo-app/main.ts\n?? novo-app/src/ação.ts");
        expect(await read(repo, "novo-app/main.ts")).toBe("dois\n");
        expect(await exists(path.join(repo, "novo-app", ".git"))).toBe(false);
        expect(await exists(dir)).toBe(false);
        // Movido para o projeto, o .git guardado volta a funcionar, inclusive com o que não tinha commit.
        await rename(path.join(result.nestedBackup!, "novo-app", ".git"), path.join(repo, "novo-app", ".git"));
        expect(await git(["-c", "core.quotePath=false", "status", "--porcelain", "-uall"], path.join(repo, "novo-app")))
          .toBe(commits ? "M main.ts\n?? src/ação.ts" : "?? .gitignore\n?? main.ts\n?? src/ação.ts");
        if (head) expect(await git(["rev-parse", "HEAD"], path.join(repo, "novo-app"))).toBe(head);
        expect(await exists(path.join(result.nestedBackup!, "backend", ".git", "HEAD"))).toBe(true);
      });
    }

    it("em conflito, não sobrescreve nada, devolve o repositório interno e o preserva em uma reversão", async () => {
      const { repo, sandbox, ctx, dir, wt } = await setup();
      const inner = await nestedApp(dir);
      const state = async () => [await git(["log", "--format=%H"], inner), await git(["status", "--porcelain"], inner)];
      const before = await state();
      await write(repo, { "novo-app/main.ts": "do projeto\n" });
      await commitAll(repo);
      const result = await sandbox.applyToOriginal(ctx, include);
      expect(result).toMatchObject({ applied: false, conflicts: ["novo-app/main.ts"] });
      expect(result.nestedBackup).toBeUndefined();
      expect(await read(repo, "novo-app/main.ts")).toBe("do projeto\n");
      expect(await state()).toEqual(before);
      expect(await readdir(path.dirname(dir))).toEqual([path.basename(dir)]);
      expect(wt.status).toBe("active");
      // Sem a opção, a aplicação continua recusada.
      expect((await sandbox.applyToOriginal(ctx)).reason).toMatch(/aninhado.*novo-app/);
      await sandbox.restoreCheckpoint(ctx, wt.headCommit);
      expect((await state())[0]).toBe(before[0]);

      await git(["rm", "-q", "novo-app/main.ts"], repo);
      await git(["commit", "-qm", "libera"], repo);
      expect(await sandbox.applyToOriginal(ctx, include)).toMatchObject({ applied: true, nestedBackup: expect.any(String) });
      expect(await read(repo, "novo-app/src/ação.ts")).toBe("novo\n");
    });

    it("recusa quando algum arquivo se perderia ou seria exposto", async () => {
      const cases: Array<[RegExp, Record<string, string>, (inner: string, dir: string) => Promise<unknown>]> = [
        // Versionado no repositório interno, mas ignorado pelo projeto.
        [/se perderiam: novo-app\/dist\/app\.js/, { ".gitignore": "dist/\n" }, async inner => {
          await write(inner, { "dist/app.js": "x" });
          await commitAll(inner);
        }],
        // Ignorado só pelo .git/info/exclude do repositório interno.
        [/entrariam no projeto: novo-app\/local\.txt/, {}, async inner => {
          await write(inner, { ".git/info/exclude": "local.txt\n", "local.txt": "segredo" });
        }],
        [/contém outros repositórios: lib/, {}, async inner => {
          await initRepository(path.join(inner, "lib"));
          await write(inner, { "lib/x": "x" });
          await commitAll(path.join(inner, "lib"));
        }],
        [/aponta para outro lugar/, {}, async (inner, dir) => {
          await rename(path.join(inner, ".git"), path.join(dir, "..", "outro-git"));
          await write(inner, { ".git": `gitdir: ${path.join(dir, "..", "outro-git")}\n` });
        }],
      ];
      for (const [reason, files, change] of cases) {
        const { repo, sandbox, ctx, dir, wt } = await setup(files);
        const inner = await nestedApp(dir);
        await change(inner, dir);
        const log = await git(["log", "--format=%H"], inner);
        const result = await sandbox.applyToOriginal(ctx, include);
        expect(result.reason).toMatch(reason);
        expect(result.applied).toBe(false);
        expect(await git(["log", "--format=%H"], inner)).toBe(log);
        expect(await git(["status", "--porcelain"], repo)).toBe("");
        expect(wt.status).toBe("active");
        expect((await readdir(path.dirname(dir))).filter(name => name.endsWith(".git-internos"))).toEqual([]);
      }
    });

    it("retoma uma tentativa interrompida sem pular as verificações", async () => {
      const { repo, sandbox, ctx, dir } = await setup({ ".gitignore": "dist/\n" });
      const inner = await nestedApp(dir);
      await write(inner, { ".git/info/exclude": "local.txt\n", "local.txt": "segredo\n" });
      const status = await git(["status", "--porcelain"], inner);
      // Uma queda deixa o .git guardado e os arquivos na worktree.
      const saved = path.join(`${dir}.git-internos`, "novo-app", ".git");
      const interrupt = async () => {
        await mkdir(path.dirname(saved), { recursive: true });
        await rename(path.join(inner, ".git"), saved);
      };
      await interrupt();
      expect((await sandbox.applyToOriginal(ctx)).reason).toMatch(/aninhado.*novo-app/);
      expect(await git(["status", "--porcelain"], inner)).toBe(status);
      await interrupt();
      expect((await sandbox.applyToOriginal(ctx, include)).reason).toMatch(/entrariam no projeto: novo-app\/local\.txt/);
      await rm(path.join(inner, "local.txt"));
      await write(inner, { "dist/app.js": "x" });
      await interrupt();
      expect((await sandbox.applyToOriginal(ctx, include)).reason).toMatch(/se perderiam: novo-app\/dist\/app\.js/);
      expect(await git(["status", "--porcelain"], repo)).toBe("");
      await rm(path.join(inner, "dist"), { recursive: true });
      await interrupt();
      expect(await sandbox.applyToOriginal(ctx, include)).toEqual({ applied: true, nestedBackup: `${dir}.git-internos` });
      expect(await exists(path.join(saved, "HEAD"))).toBe(true);
      // Queda depois da limpeza e antes de a sessão ser salva.
      ctx.worktree!.status = "active";
      await expect(sandbox.applyToOriginal(ctx)).rejects.toThrow(`histórico dos repositórios internos está em ${dir}.git-internos`);
    });

    it("não sobrescreve um histórico guardado quando há outro repositório no lugar", async () => {
      const { sandbox, ctx, dir } = await setup();
      const inner = await nestedApp(dir);
      const saved = path.join(`${dir}.git-internos`, "novo-app", ".git");
      await mkdir(path.dirname(saved), { recursive: true });
      await rename(path.join(inner, ".git"), saved);
      await initRepository(inner);
      const refused = await sandbox.applyToOriginal(ctx, include);
      expect(refused.reason).toContain(`Já existe um histórico guardado em ${saved}`);
      expect(await exists(path.join(inner, ".git", "HEAD"))).toBe(true);
      expect(await exists(path.join(saved, "HEAD"))).toBe(true);
    });

    it("não muda a aplicação sem repositórios internos nem libera submódulos alterados", async () => {
      const plain = await setup();
      await write(plain.dir, { "app.txt": "alterado\n" });
      expect(await plain.sandbox.applyToOriginal(plain.ctx, include)).toEqual({ applied: true });

      const { sandbox, ctx, dir } = await setup({}, async repo => {
        await initRepository(path.join(repo, "lib"));
        await write(repo, { "lib/a.ts": "a\n" });
        await commitAll(path.join(repo, "lib"));
        await git(["-c", "advice.addEmbeddedRepo=false", "add", "lib"], repo);
        await git(["commit", "-m", "lib"], repo);
      });
      await write(dir, { "lib/solto.ts": "solto\n" });
      expect((await sandbox.applyToOriginal(ctx, include)).reason).toMatch(/^Submódulo alterado.*lib/);
    });
  });

  it("mantém submódulos inalterados e bloqueia ponteiro, conteúdo ou remoção de submódulo", async () => {
    const source = path.join(await makeTempDir("devx-layout-lib-"), "lib");
    await initRepository(source);
    await write(source, { "lib.ts": "lib\n" });
    await commitAll(source);
    const addLibrary = async (repo: string) => {
      await git(["clone", "-c", "core.autocrlf=false", source, "lib"], repo);
      await git(["-c", "advice.addEmbeddedRepo=false", "add", "lib"], repo);
      await git(["commit", "-m", "lib"], repo);
    };
    // Submódulo não inicializado na worktree.
    const first = await setup({}, addLibrary);
    await write(first.dir, { "app.txt": "alterado\n" });
    await checkpoint(first.sandbox, first.ctx);
    expect(await first.sandbox.applyToOriginal(first.ctx)).toEqual({ applied: true });
    expect(await read(first.repo, "lib/lib.ts")).toBe("lib\n");

    const { repo, sandbox, ctx, dir, wt } = await setup({}, addLibrary);
    const lib = path.join(dir, "lib");
    // Arquivos na pasta de um submódulo não inicializado são invisíveis para o Git externo.
    await write(lib, { "solto.ts": "solto\n" });
    expect((await sandbox.applyToOriginal(ctx)).reason).toMatch(/Submódulo alterado.*lib/);
    await rm(path.join(lib, "solto.ts"));
    // Pasta removida.
    await rm(lib, { recursive: true, force: true, maxRetries: 5 });
    expect((await sandbox.applyToOriginal(ctx)).reason).toMatch(/Submódulo alterado.*lib/);
    await mkdir(lib);
    await git(["clone", "-c", "core.autocrlf=false", source, "."], lib);
    expect((await sandbox.validateExisting(ctx)).ok).toBe(true);
    // Conteúdo sem commit.
    await write(lib, { "lib.ts": "alterado\n" });
    expect((await sandbox.validateExisting(ctx)).ok).toBe(false);
    await sandbox.recordPendingChanges(ctx);
    expect((await sandbox.validateExisting(ctx)).ok).toBe(true);
    await checkpoint(sandbox, ctx);
    expect((await sandbox.validateExisting(ctx)).ok).toBe(true);
    expect((await sandbox.applyToOriginal(ctx)).reason).toMatch(/Submódulo alterado.*lib/);
    // Ponteiro alterado.
    await git(["-c", "user.name=T", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-am", "novo"], lib);
    await checkpoint(sandbox, ctx, "s2");
    expect((await sandbox.applyToOriginal(ctx)).reason).toMatch(/Submódulo alterado.*lib/);
    await git(["reset", "--hard", "HEAD~1"], lib);
    // Volta ao estado original e conclui.
    await write(dir, { "app.txt": "alterado\n" });
    expect(await sandbox.applyToOriginal(ctx)).toEqual({ applied: true });
    expect(wt.status).toBe("applied");
    expect(await read(repo, "lib/lib.ts")).toBe("lib\n");
    expect(await read(repo, "app.txt")).toBe("alterado\n");
  });

  it("mostra repositório sem commits no diff, registra a pendência e retoma", async () => {
    const { repo, homeDir, sandbox, ctx, dir, wt } = await setup();
    await initRepository(path.join(dir, "novo-app"));
    await write(dir, { "novo-app/main.ts": "código\n", "outro.txt": "outro\n" });
    for (const diff of [await sandbox.getCumulativeDiff(ctx), await sandbox.getStageDiff(ctx, wt.baseCommit)]) {
      expect(diff.files.map(file => file.path)).toEqual(["novo-app", "outro.txt"]);
      expect(diff.statText).toMatch(/Aviso: Repositório Git aninhado na worktree: novo-app/);
    }
    await sandbox.recordPendingChanges(ctx);
    expect(wt.pendingTree).toBeTruthy();
    expect(await sandbox.validateExisting(ctx)).toMatchObject({ ok: true });

    const resumed = new GitWorktreeSandbox({ homeDir, existingWorktree: structuredClone(wt) });
    const next = await resumed.prepare(repo);
    expect(next.workingDirectory).toBe(dir);
    await checkpoint(resumed, next);
    expect(await read(dir, "novo-app/main.ts")).toBe("código\n");
    expect(await resumed.validateExisting(next)).toMatchObject({ ok: true });
    await write(dir, { "externo.txt": "x" });
    expect(await resumed.validateExisting(next)).toMatchObject({ ok: false });
  });

  it("reverte repositórios internos criados na etapa e preserva os de etapas aprovadas", async () => {
    const { sandbox, ctx, dir, wt } = await setup({ "backend/api.ts": "api\n", "web/w.ts": "web\n" });
    const create = async (suffix: string, tracked: string) => {
      await initRepository(path.join(dir, "vazio-" + suffix));
      await initRepository(path.join(dir, "novo", "com-" + suffix));
      await write(dir, { [`vazio-${suffix}/a`]: "a", [`novo/com-${suffix}/b`]: "b" });
      await commitAll(path.join(dir, "novo", "com-" + suffix));
      await initRepository(path.join(dir, tracked));
    };
    await create("aprovado", "backend");
    const approved = await checkpoint(sandbox, ctx);
    await create("rejeitado", "web");
    // O agente também pode ter preparado o repositório no índice ou tirado um aprovado dele.
    await git(["-c", "advice.addEmbeddedRepo=false", "add", "novo/com-rejeitado"], dir);
    await git(["rm", "--cached", "-f", "novo/com-aprovado"], dir);
    await sandbox.restoreCheckpoint(ctx, approved.afterCommit);

    expect((await readdir(dir)).sort()).toEqual([".git", "app.txt", "backend", "novo", "vazio-aprovado", "web"]);
    expect(await readdir(path.join(dir, "novo"))).toEqual(["com-aprovado"]);
    expect(await read(dir, "vazio-aprovado/a")).toBe("a");
    expect(await read(dir, "novo/com-aprovado/b")).toBe("b");
    expect(await exists(path.join(dir, "backend", ".git"))).toBe(true);
    expect(await readdir(path.join(dir, "web"))).toEqual(["w.ts"]);

    // A reversão até a base remove também o que já havia entrado em checkpoint.
    await sandbox.restoreCheckpoint(ctx, wt.baseCommit);
    expect((await readdir(dir)).sort()).toEqual([".git", "app.txt", "backend", "web"]);
    expect(await readdir(path.join(dir, "backend"))).toEqual(["api.ts"]);
    expect((await sandbox.getCumulativeDiff(ctx)).filesChanged).toBe(0);
  });

  it("não apaga .git interno quando o checkpoint é de uma versão sem esse registro", async () => {
    const { sandbox, ctx, dir, wt } = await setup({ "backend/api.ts": "api\n" });
    await write(dir, { "app.txt": "etapa 1\n" });
    await initRepository(path.join(dir, "backend"));
    const old = await checkpoint(sandbox, ctx);
    delete wt.checkpoints[0]!.nestedGitDirs;
    await sandbox.restoreCheckpoint(ctx, old.afterCommit);
    expect(await exists(path.join(dir, "backend", ".git"))).toBe(true);
  });
});

describe("worktree com sparse-checkout", () => {
  const files = { "apps/a.txt": "a\n", "apps/b.txt": "b\n", "libs/f.txt": "f\n", "libs/g.txt": "g\n" };
  const cases = [
    { name: "cone", args: ["set", "--cone", "apps"] },
    { name: "sem cone", args: ["set", "--no-cone", "/app.txt", "/apps/"] },
  ];

  for (const { name, args } of cases) {
    it(`mantém arquivos ausentes em checkpoint, diff, reversão, retomada e aplicação (${name})`, async () => {
      const { repo, homeDir, sandbox, ctx, dir, wt } = await setup(files, repo => git(["sparse-checkout", ...args], repo));
      expect(await exists(path.join(dir, "libs", "f.txt"))).toBe(false);
      expect(await checkpoint(sandbox, ctx, "vazia")).toMatchObject({ filesChanged: 0 });
      expect(await git(["status", "--porcelain"], dir)).toBe("");

      await write(dir, { "apps/a.txt": "alterado\n", "libs/novo.txt": "novo\n" });
      await rm(path.join(dir, "apps", "b.txt"));
      expect((await sandbox.getCumulativeDiff(ctx)).files.map(file => [file.path, file.status])).toEqual([
        ["apps/a.txt", "modified"], ["apps/b.txt", "deleted"], ["libs/novo.txt", "added"],
      ]);
      const saved = await checkpoint(sandbox, ctx);
      expect(saved.filesChanged).toBe(3);
      expect(await git(["status", "--porcelain"], dir)).toBe("");

      await write(dir, { "apps/a.txt": "ruim\n", "libs/ruim.txt": "ruim\n" });
      await sandbox.restoreCheckpoint(ctx, saved.afterCommit);
      expect(await read(dir, "apps/a.txt")).toBe("alterado\n");
      expect(await exists(path.join(dir, "libs", "ruim.txt"))).toBe(false);
      expect(await exists(path.join(dir, "libs", "f.txt"))).toBe(false);

      await sandbox.recordPendingChanges(ctx);
      expect(wt.pendingTree).toBeUndefined();
      expect(await sandbox.validateExisting(ctx)).toMatchObject({ ok: true });
      await write(dir, { "libs/pendente.txt": "p\n" });
      expect(await sandbox.validateExisting(ctx)).toMatchObject({ ok: false });
      await sandbox.recordPendingChanges(ctx);
      const resumed = new GitWorktreeSandbox({ homeDir, existingWorktree: wt });
      const next = await resumed.prepare(repo);

      await resumed.keepBranch(next);
      expect(next.worktree!.status).toBe("kept");
      expect(await git(["diff", "--name-status", next.worktree!.baseCommit, wt.branch], repo)).toBe(
        "M\tapps/a.txt\nD\tapps/b.txt\nA\tlibs/novo.txt\nA\tlibs/pendente.txt");
      expect(await resumed.applyToOriginal(next)).toEqual({ applied: true });
      expect(await read(repo, "apps/a.txt")).toBe("alterado\n");
      expect(await read(repo, "libs/novo.txt")).toBe("novo\n");
      expect(await exists(path.join(repo, "apps", "b.txt"))).toBe(false);
      expect(await git(["ls-files", "-v", "libs"], repo)).toBe("S libs/f.txt\nS libs/g.txt");
    });
  }

  it("recupera uma sessão cujo índice perdeu as marcas de sparse-checkout", async () => {
    const { repo, sandbox, ctx, dir } = await setup(files, repo => git(["sparse-checkout", "set", "--cone", "apps"], repo));
    await write(dir, { "apps/a.txt": "alterado\n" });
    await checkpoint(sandbox, ctx);
    await git(["read-tree", "HEAD"], dir);
    expect(await git(["status", "--porcelain"], dir)).toContain("libs/f.txt");
    expect(await sandbox.validateExisting(ctx)).toMatchObject({ ok: true });
    expect(await sandbox.applyToOriginal(ctx)).toEqual({ applied: true });
    expect(await git(["status", "--porcelain"], repo)).toBe("M apps/a.txt");
  });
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
    stale.worktree!.headCommit = "1".repeat(40);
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
    await expect(other.sandbox.applyToOriginal(other.ctx)).rejects.toThrow(/não existem mais/);
    // Queda depois da limpeza e antes de salvar a sessão: não resta nada a apagar.
    await other.sandbox.discard(other.ctx);
    expect(other.wt.status).toBe("discarded");
  });

  it("aplica uma única vez quando a mesma sessão é aplicada ao mesmo tempo", async () => {
    for (const removed of [false, true]) for (const shared of [false, true]) {
      const { repo, homeDir, sandbox, ctx, dir, wt } = await setup();
      await write(dir, { "app.txt": "alterado\n", "novo.txt": "novo\n" });
      if (removed) await sandbox.keepBranch(ctx, { removeWorktreeDir: true });
      const contexts = [ctx, shared ? ctx : structuredClone(ctx), shared ? ctx : structuredClone(ctx)];
      const results = await Promise.all(contexts.map(context => new GitWorktreeSandbox({ homeDir }).applyToOriginal(context)));
      expect(results.filter(result => result.applied)).toHaveLength(1);
      for (const result of results.filter(item => !item.applied)) expect(result.reason).toMatch(/já aplicou ou descartou a worktree/);
      expect(await read(repo, "app.txt")).toBe("alterado\n");
      expect(await git(["status", "--porcelain"], repo)).toBe("M app.txt\n?? novo.txt");
      expect(await git(["branch", "--list", wt.branch], repo)).toBe("");
      expect(await git(["worktree", "list", "--porcelain"], repo)).not.toContain(wt.branch);
      expect(await readdir(path.dirname(dir))).toEqual([]);
    }
  });

  it("reconhece o checkpoint final gravado antes de uma queda, mas não commits de terceiros", async () => {
    for (const removed of [false, true]) {
      const { repo, sandbox, ctx, dir, wt } = await setup();
      await write(dir, { "app.txt": "alterado\n" });
      const before = structuredClone(ctx);
      await sandbox.keepBranch(ctx, { removeWorktreeDir: removed });
      expect(wt.headCommit).not.toBe(wt.baseCommit);
      expect(await sandbox.applyToOriginal(before)).toEqual({ applied: true });
      expect(await read(repo, "app.txt")).toBe("alterado\n");
    }

    const { repo, sandbox, ctx, dir } = await setup();
    await write(dir, { "app.txt": "externo\n" });
    await git(["commit", "-am", "devx checkpoint: final (tentativa 1)"], dir);
    expect(await sandbox.applyToOriginal(ctx)).toMatchObject({ applied: false, reason: expect.stringContaining("diverge") });
    expect(await read(repo, "app.txt")).toBe("base\n");
  });

  it("mostra o diff a partir da branch quando a pasta já não existe, sem recriá-la", async () => {
    const { repo, sandbox, ctx, dir } = await setup();
    await write(dir, { "app.txt": "alterado\n", "novo.txt": "x\n" });
    await sandbox.keepBranch(ctx, { removeWorktreeDir: true });
    const diff = await sandbox.getCumulativeDiff(ctx);
    expect(diff.files.map(file => file.path)).toEqual(["app.txt", "novo.txt"]);
    expect(diff.patch).toContain("+alterado");
    expect(await exists(dir)).toBe(false);
    expect(await git(["status", "--porcelain"], repo)).toBe("");
    await git(["branch", "-D", ctx.worktree!.branch], repo);
    await expect(sandbox.getCumulativeDiff(ctx)).rejects.toThrow(/pasta e a branch .* não existem mais/);
  });

  it("não apaga uma pasta que deixou de ser a worktree e indica como prosseguir", async () => {
    const damage: Record<string, (dir: string, repo: string) => Promise<unknown>> = {
      "sem .git": dir => rm(path.join(dir, ".git")),
      "vínculo removido": async (dir, repo) => rm(path.join(repo, ".git", "worktrees", path.basename(dir)), { recursive: true }),
      "outra branch": dir => git(["switch", "-c", "outra"], dir),
    };
    for (const [name, apply] of Object.entries(damage)) for (const action of ["apply", "discard"] as const) {
      const { repo, homeDir, sandbox, ctx, dir, wt } = await setup();
      await write(dir, { "app.txt": "alterado\n" });
      await checkpoint(sandbox, ctx);
      await write(dir, { "desconhecido.txt": "conteúdo não salvo\n" });
      await apply(dir, repo);
      const run = () => action === "apply" ? sandbox.applyToOriginal(ctx) : sandbox.discard(ctx);
      await expect(run(), name).rejects.toThrow(/mova a pasta para outro lugar/);
      expect(await read(dir, "desconhecido.txt")).toBe("conteúdo não salvo\n");
      expect(await git(["branch", "--list", wt.branch], repo)).toContain(wt.branch);
      const saved = path.join(homeDir, "guardada");
      await rename(dir, saved);
      await run();
      expect(wt.status).toBe(action === "apply" ? "applied" : "discarded");
      expect(await read(repo, "app.txt")).toBe(action === "apply" ? "alterado\n" : "base\n");
      expect(await read(saved, "desconhecido.txt")).toBe("conteúdo não salvo\n");
    }
  });
});

describe("pasta e arquivo de mesmo nome", () => {
  const files = { "d/a.txt": "a\n", "d/sub/b.txt": "b\n", "d.txt": "vizinho\n", "f": "arquivo\n" };
  /** Conteúdo, destino dos links e permissões de tudo o que há no repositório, fora o .git. */
  async function tree(root: string, dir = ""): Promise<string[]> {
    const lines: string[] = [];
    for (const entry of (await readdir(path.join(root, dir), { withFileTypes: true })).sort((a, b) => a.name < b.name ? -1 : 1)) {
      if (!dir && entry.name === ".git") continue;
      const name = path.posix.join(dir, entry.name);
      const mode = posix ? ((await lstat(path.join(root, name))).mode & 0o777).toString(8) : "";
      if (entry.isDirectory()) lines.push(`${name}/ ${mode}`, ...await tree(root, name));
      else if (entry.isSymbolicLink()) lines.push(`${name} -> ${await readlink(path.join(root, name))}`);
      else lines.push(`${name} ${mode} ${await read(root, name)}`);
    }
    return lines;
  }
  const replace = async (dir: string, name: string, content: Record<string, string> | string) => {
    await rm(path.join(dir, name), { recursive: true });
    if (typeof content === "string") await writeFile(path.join(dir, name), content);
    else await write(path.join(dir, name), content);
  };
  const swaps: Array<[string, (dir: string) => Promise<unknown>]> = [
    ["pasta por arquivo", dir => replace(dir, "d", "novo\n")],
    ["arquivo por pasta", dir => replace(dir, "f", { "x/y.txt": "y\n", "z.txt": "z\n" })],
    ["os dois ao mesmo tempo", async dir => {
      await replace(dir, "d", "novo\n");
      await replace(dir, "f", { "a.txt": "a\n" });
      await write(dir, { "app.txt": "alterado\n", "outra/c.txt": "c\n" });
    }],
    ...(posix ? [
      ["pasta por link", async (dir: string) => { await rm(path.join(dir, "d"), { recursive: true }); await symlink("fora", path.join(dir, "d")); }],
      ["link por pasta", (dir: string) => replace(dir, "link", { "a.txt": "do patch\n" })],
    ] satisfies typeof swaps : []),
  ];
  async function prepare() {
    const outside = await makeTempDir("devx-layout-fora-");
    await write(outside, { "a.txt": "de fora\n" });
    const setupResult = await setup(files, async repo => {
      await writeFile(path.join(repo, ".gitignore"), "*.log\n");
      if (posix) {
        await symlink(outside, path.join(repo, "link"));
        await chmod(path.join(repo, "d", "sub"), 0o750);
        await chmod(path.join(repo, "d", "a.txt"), 0o600);
      }
      await commitAll(repo);
    });
    return { ...setupResult, outside };
  }

  it.each(swaps)("aplica a troca de %s", async (_name, change) => {
    const { repo, sandbox, ctx, dir, outside } = await prepare();
    await change(dir);
    const strip = (lines: string[]) => lines.map(line => line.replace(/ \d{3}(?= |$)/, ""));
    const expected = strip((await tree(dir)).filter(line => !line.startsWith(".git ")));
    expect(await sandbox.applyToOriginal(ctx)).toEqual({ applied: true });
    expect(strip(await tree(repo))).toEqual(expected);
    expect(await read(outside, "a.txt")).toBe("de fora\n");
  });

  it.each(swaps)("devolve o original se a limpeza falhar depois da troca de %s", async (_name, change) => {
    const { repo, sandbox, ctx, dir, wt, outside } = await prepare();
    const before = await tree(repo);
    await change(dir);
    await checkpoint(sandbox, ctx);
    const lock = path.join(repo, ".git", "refs", "heads", wt.branch + ".lock");
    await writeFile(lock, "");
    expect(await sandbox.applyToOriginal(ctx)).toMatchObject({ applied: false, reason: expect.stringContaining("bloqueada") });
    expect(await tree(repo)).toEqual(before);
    expect(await read(outside, "a.txt")).toBe("de fora\n");
    await rm(lock);
    expect(await sandbox.applyToOriginal(ctx)).toEqual({ applied: true });
  });

  it.each(swaps)("devolve o original se o Git falhar no meio da troca de %s", async (_name, change) => {
    const { repo, sandbox, ctx, dir, outside } = await prepare();
    // O filtro só falha ao gravar o último arquivo do patch no original.
    await git(["config", "filter.quebra.clean", "cat"], repo);
    await git(["config", "filter.quebra.smudge", "false"], repo);
    await git(["config", "filter.quebra.required", "true"], repo);
    await mkdir(path.join(repo, ".git", "info"), { recursive: true });
    await writeFile(path.join(repo, ".git", "info", "attributes"), "zz.txt filter=quebra\n");
    const before = await tree(repo);
    await change(dir);
    await write(dir, { "zz.txt": "z\n" });
    expect(await sandbox.applyToOriginal(ctx)).toMatchObject({ applied: false, reason: expect.stringContaining("não conseguiu gravar") });
    expect(await tree(repo)).toEqual(before);
    expect(await read(outside, "a.txt")).toBe("de fora\n");
    expect(await sandbox.validateExisting(ctx)).toMatchObject({ ok: true });
  });

  it.runIf(posix)("devolve as permissões de uma pasta que o Git removeu e recriou", async () => {
    const { repo, sandbox, ctx, dir, wt } = await prepare();
    await chmod(path.join(repo, "d"), 0o700);
    const before = await tree(repo);
    await replace(dir, "d", { "sub": "novo\n" });
    await checkpoint(sandbox, ctx);
    await writeFile(path.join(repo, ".git", "refs", "heads", wt.branch + ".lock"), "");
    expect(await sandbox.applyToOriginal(ctx)).toMatchObject({ applied: false });
    expect(await tree(repo)).toEqual(before);
  });

  it("recusa trocar uma pasta que tem conteúdo ignorado e não altera nada", async () => {
    for (const extra of ["d/local.log", "d/sub/local.log", "d/vazia/", "d/interno/.git/HEAD.log"]) {
      const { repo, sandbox, ctx, dir } = await prepare();
      if (extra.endsWith("/")) await mkdir(path.join(repo, extra));
      else await write(repo, { [extra]: "só existe aqui\n" });
      const before = await tree(repo);
      await replace(dir, "d", "novo\n");
      const result = await sandbox.applyToOriginal(ctx);
      expect(result, extra).toMatchObject({ applied: false, reason: expect.stringMatching(/pasta "d" tem conteúdo que a worktree não exclui/) });
      expect(await tree(repo)).toEqual(before);
      expect(await sandbox.validateExisting(ctx)).toMatchObject({ ok: true });
    }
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
    await initRepository(path.join(dir, 'app\n"y"'));
    expect((await sandbox.applyToOriginal(ctx)).reason).toContain('app\\n"y"');
    await rm(path.join(dir, 'app\n"y"'), { recursive: true });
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
