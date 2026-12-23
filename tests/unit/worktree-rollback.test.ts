import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitWorktreeSandbox } from "../../src/index.js";

type Operation = "copyFile" | "unlink" | "symlink" | "rename" | "rm" | "lstat" | "readFile";
// Falha uma operação de arquivo, ou executa uma ação de outro programa antes dela.
const disk = vi.hoisted((): {
  fails?: (name: string, target: string) => boolean;
  before?: { name: string; target: (file: string) => boolean; action: () => Promise<unknown> };
  /** Troca o caminho recebido, para imitar um disco que não diferencia maiúsculas. */
  resolve?: (file: string) => string;
  /** Troca o destino lido de um link. */
  link?: (target: string) => string;
} => ({}));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  // Em copyFile, symlink e rename, o destino é o segundo argumento.
  const wrap = (name: Operation, index: number) => async (...args: unknown[]) => {
    const target = String(args[index]);
    const { before } = disk;
    if (before?.name === name && before.target(target)) {
      disk.before = undefined;
      await before.action();
    }
    if (disk.fails?.(name, target)) throw Object.assign(new Error(`EIO: i/o error, ${name} '${target}'`), { code: "EIO" });
    const paths = args.map(arg => typeof arg === "string" && name !== "symlink" ? disk.resolve?.(arg) ?? arg : arg);
    return (fs[name] as (...all: unknown[]) => Promise<unknown>)(...paths);
  };
  const wrapped = {
    copyFile: wrap("copyFile", 1), symlink: wrap("symlink", 1), rename: wrap("rename", 1),
    unlink: wrap("unlink", 0), rm: wrap("rm", 0), lstat: wrap("lstat", 0), readFile: wrap("readFile", 0),
    readlink: async (file: string) => {
      const target = await fs.readlink(file);
      return disk.link?.(target) ?? target;
    },
  };
  return { ...fs, ...wrapped, default: { ...fs, ...wrapped } };
});

const posix = process.platform !== "win32";
const OTHER = JSON.stringify({ pid: 1, host: "outra-maquina.invalid", token: "outro" });
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
let home: string;
let tmp: string;

beforeEach(async () => {
  home = await realpath(await mkdtemp(path.join(os.tmpdir(), "devx-rollback-")));
  tmp = path.join(home, "tmp");
  await mkdir(tmp);
  for (const name of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(name, tmp);
});

afterEach(async () => {
  disk.fails = undefined;
  disk.before = undefined;
  disk.resolve = undefined;
  disk.link = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true, maxRetries: 5 });
});

const base: Record<string, string> = { "a.txt": "a\n", "b.txt": "b\n", "d/c.txt": "c\n", "d/sub/e.txt": "e\n", "sai.txt": "sai\n" };

async function prepare(configure?: (repo: string) => Promise<unknown>) {
  const repo = path.join(home, "repo");
  await mkdir(path.join(repo, "d", "sub"), { recursive: true });
  git(repo, "init", "-q");
  for (const [key, value] of [["user.name", "T"], ["user.email", "t@local"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"], ["core.safecrlf", "false"]]) {
    git(repo, "config", key!, value!);
  }
  for (const [name, content] of Object.entries(base)) await writeFile(path.join(repo, name), content);
  await configure?.(repo);
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "base");
  const sandbox = new GitWorktreeSandbox({ homeDir: path.join(home, "casa"), runSlug: "teste", runId: "run12345" });
  const context = await sandbox.prepare(repo);
  const dir = context.workingDirectory;
  /** Com a branch bloqueada, a limpeza falha depois que o Git já gravou o patch. */
  const lock = path.join(repo, ".git", "refs", "heads", `${context.worktree!.branch}.lock`);
  const blockCleanup = async () => {
    await sandbox.createCheckpoint(context, { stageId: "a", stageName: "A", attempt: 1 });
    await writeFile(lock, "");
  };
  const change = async (files: Record<string, string>) => {
    for (const [name, content] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
      await writeFile(path.join(dir, name), content);
    }
  };
  const afterPatch = (action: () => Promise<unknown>) => {
    disk.before = { name: "lstat", target: file => file === lock, action };
  };
  const read = (name: string) => readFile(path.join(repo, name), "utf8").catch(() => undefined);
  return { repo, sandbox, context, dir, lock, blockCleanup, change, afterPatch, read, branch: context.worktree!.branch };
}

/** Pastas com cópias de segurança que ficaram. */
const kept = async () => (await readdir(tmp)).filter(name => name.startsWith("devx-apply-")).map(name => path.join(tmp, name));

const changes = { "a.txt": "a novo\n", "b.txt": "b novo\n", "d/c.txt": "c novo\n", "novo/n.txt": "n\n" };

describe("restauração incompleta", () => {
  it("mantém as cópias, restaura os demais arquivos, informa tudo e permite repetir a aplicação", async () => {
    const { repo, sandbox, context, dir, lock, blockCleanup, change, read } = await prepare();
    await change(changes);
    await rm(path.join(dir, "sai.txt"));
    await blockCleanup();
    disk.fails = (name, target) => name === "copyFile" && target === path.join(repo, "b.txt");
    const result = await sandbox.applyToOriginal(context);
    disk.fails = undefined;

    const [backup, ...others] = await kept();
    expect(others).toEqual([]);
    expect(result.applied).toBe(false);
    expect(result.reason).toContain("bloqueada pelo Git");
    expect(result.reason).toContain("Não foi possível desfazer: b.txt (EIO).");
    expect(result.reason).toContain(backup!);
    expect(result.reason).toContain("devx worktree apply");
    expect([await read("a.txt"), await read("d/c.txt"), await read("sai.txt")]).toEqual(["a\n", "c\n", "sai\n"]);
    expect(existsSync(path.join(repo, "novo"))).toBe(false);
    for (const name of ["a.txt", "b.txt", "d/c.txt", "sai.txt"]) {
      expect(await readFile(path.join(backup!, name), "utf8")).toBe(base[name]);
    }
    expect(context.worktree!.status).toBe("active");

    // Seguindo a mensagem, o projeto volta ao estado anterior e a aplicação pode ser repetida.
    await writeFile(path.join(repo, "b.txt"), await readFile(path.join(backup!, "b.txt")));
    expect(git(repo, "status", "--porcelain")).toBe("");
    await rm(lock);
    expect(await sandbox.applyToOriginal(context)).toEqual({ applied: true });
    expect([await read("b.txt"), await read("novo/n.txt")]).toEqual(["b novo\n", "n\n"]);
    expect(await kept()).toEqual([backup]);
  });

  it("um arquivo que não pode ser removido não impede a restauração dos outros", async () => {
    const { repo, sandbox, context, blockCleanup, change, read } = await prepare();
    await change(changes);
    await blockCleanup();
    disk.fails = (name, target) => name === "unlink" && [path.join(repo, "a.txt"), path.join(repo, "novo", "n.txt")].includes(target);
    const { reason } = await sandbox.applyToOriginal(context);
    const [backup] = await kept();
    expect(reason).toContain("Não foi possível desfazer: a.txt (EIO), novo/n.txt (EIO).");
    expect(reason).toContain(backup!);
    expect([await read("a.txt"), await read("b.txt"), await read("d/c.txt")]).toEqual(["a novo\n", "b\n", "c\n"]);
    expect(await readFile(path.join(backup!, "a.txt"), "utf8")).toBe("a\n");
  });

  it("devolve o que puder de uma pasta trocada por arquivo", async () => {
    const { repo, sandbox, context, dir, blockCleanup, read } = await prepare();
    await rm(path.join(dir, "d"), { recursive: true });
    await writeFile(path.join(dir, "d"), "virou arquivo\n");
    await blockCleanup();
    disk.fails = (name, target) => name === "copyFile" && target === path.join(repo, "d", "c.txt");
    const { reason } = await sandbox.applyToOriginal(context);
    const [backup] = await kept();
    expect(reason).toContain("d/c.txt (EIO)");
    expect(await read("d/sub/e.txt")).toBe("e\n");
    expect(await readFile(path.join(backup!, "d", "c.txt"), "utf8")).toBe("c\n");
  });

  it.runIf(posix)("guarda também os links e as permissões", async () => {
    const { repo, sandbox, context, dir, blockCleanup } = await prepare(async repo => {
      await symlink("a.txt", path.join(repo, "link"));
      await chmod(path.join(repo, "b.txt"), 0o600);
    });
    await rm(path.join(dir, "link"));
    await writeFile(path.join(dir, "link"), "virou arquivo\n");
    await writeFile(path.join(dir, "b.txt"), "b novo\n");
    await blockCleanup();
    disk.fails = (name, target) => name === "symlink" && target === path.join(repo, "link");
    const { reason } = await sandbox.applyToOriginal(context);
    const [backup] = await kept();
    expect(reason).toContain("link (EIO)");
    expect(await readlink(path.join(backup!, "link"))).toBe("a.txt");
    expect((await lstat(path.join(repo, "b.txt"))).mode & 0o777).toBe(0o600);
  });

  it("não deixa cópias quando tudo foi restaurado, e um resto nelas não muda o resultado", async () => {
    const { sandbox, context, lock, blockCleanup, change, read } = await prepare();
    await change(changes);
    await blockCleanup();
    const { reason } = await sandbox.applyToOriginal(context);
    expect(reason).not.toContain("devx-apply-");
    expect(await kept()).toEqual([]);
    expect(await read("a.txt")).toBe("a\n");
    await rm(lock);
    disk.fails = (name, target) => name === "rm" && path.basename(target).startsWith("devx-apply-");
    expect(await sandbox.applyToOriginal(context)).toEqual({ applied: true });
    expect(await read("a.txt")).toBe("a novo\n");
  });
});

describe("edição externa durante a aplicação", () => {
  it.each([
    ["alterado", "a.txt", "a novo\nmais uma linha\n"],
    ["encurtado", "longo.txt", "um\n"],
    ["criado no lugar de um excluído", "sai.txt", "voltou\n"],
    ["novo e alterado", "novo/n.txt", "n editado\n"],
  ])("mantém o arquivo %s depois do patch e avisa", async (_, name, content) => {
    const { repo, sandbox, context, dir, lock, blockCleanup, change, afterPatch, read } = await prepare();
    await change({ ...changes, "longo.txt": "um\ndois\n" });
    await rm(path.join(dir, "sai.txt"));
    await blockCleanup();
    afterPatch(() => writeFile(path.join(repo, name), content));
    const result = await sandbox.applyToOriginal(context);
    expect(disk.before).toBeUndefined();
    const [backup] = await kept();
    expect(result.applied).toBe(false);
    expect(result.reason).toContain("bloqueada pelo Git");
    expect(result.reason).toContain(`mudaram durante a aplicação e ficaram como estão: ${name}.`);
    expect(result.reason).toContain(backup!);
    expect(await read(name)).toBe(content);
    if (base[name]) expect(await readFile(path.join(backup!, name), "utf8")).toBe(base[name]);
    // O restante do patch foi desfeito.
    expect([await read("b.txt"), await read("d/c.txt")]).toEqual(["b\n", "c\n"]);

    // Resolvida a edição, a aplicação pode ser repetida.
    await rm(path.join(repo, name));
    if (base[name]) await writeFile(path.join(repo, name), base[name]);
    await rm(lock);
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect(await sandbox.applyToOriginal(context)).toEqual({ applied: true });
  });

  it("mantém o arquivo editado entre a verificação e a gravação do patch", async () => {
    const { repo, sandbox, context, change, read } = await prepare();
    await change(changes);
    // As cópias ficam prontas em ordem: a.txt já foi guardado e o Git ainda não gravou nada.
    disk.before = {
      name: "lstat", target: file => file === path.join(repo, "d", "c.txt"),
      action: () => writeFile(path.join(repo, "a.txt"), "editado agora\n"),
    };
    const { applied, reason } = await sandbox.applyToOriginal(context);
    expect(disk.before).toBeUndefined();
    expect(applied).toBe(false);
    expect(reason).toContain("O Git não conseguiu gravar o patch.");
    expect(reason).toContain("ficaram como estão: a.txt.");
    expect([await read("a.txt"), await read("b.txt")]).toEqual(["editado agora\n", "b\n"]);
  });

  it("desfaz um arquivo que o Git deixou pela metade", async () => {
    const { repo, sandbox, context, change, read } = await prepare();
    git(repo, "config", "filter.quebra.clean", "cat");
    git(repo, "config", "filter.quebra.smudge", "false");
    git(repo, "config", "filter.quebra.required", "true");
    await mkdir(path.join(repo, ".git", "info"), { recursive: true });
    await writeFile(path.join(repo, ".git", "info", "attributes"), "b.txt filter=quebra\n");
    await change(changes);
    const { reason } = await sandbox.applyToOriginal(context);
    expect(reason).toMatch(/O Git não conseguiu gravar o patch\.$/);
    expect([await read("a.txt"), await read("b.txt")]).toEqual(["a\n", "b\n"]);
    expect(await kept()).toEqual([]);
  });

  it.each(["true", "false"])("a conversão de fim de linha não conta como edição (autocrlf=%s)", async (autocrlf) => {
    const { repo, sandbox, context, dir, blockCleanup, change } = await prepare(async repo => {
      git(repo, "config", "core.autocrlf", autocrlf);
      await writeFile(path.join(repo, ".gitattributes"), "a.txt eol=lf\nb.txt text eol=crlf\n");
      await writeFile(path.join(repo, "b.txt"), "b\r\n");
    });
    const before = await Promise.all(["a.txt", "b.txt", "d/c.txt"].map(name => readFile(path.join(repo, name), "utf8")));
    await change({ ...changes, ".gitattributes": "a.txt text eol=crlf\nb.txt eol=lf\nd/c.txt text eol=crlf\n" });
    await blockCleanup();
    const { reason } = await sandbox.applyToOriginal(context);
    expect(reason).toMatch(/bloqueada pelo Git/);
    expect(reason).not.toContain("ficaram como estão");
    expect(await Promise.all(["a.txt", "b.txt", "d/c.txt"].map(name => readFile(path.join(repo, name), "utf8")))).toEqual(before);
    expect(await kept()).toEqual([]);
    expect(existsSync(dir)).toBe(true);
  });

  it.runIf(posix)("não grava fora do projeto se uma pasta virar link", async () => {
    const { repo, sandbox, context, blockCleanup, change, afterPatch, read } = await prepare();
    const outside = path.join(home, "fora");
    await mkdir(outside);
    await chmod(outside, 0o711);
    await change(changes);
    await blockCleanup();
    afterPatch(async () => {
      await rm(path.join(repo, "d"), { recursive: true });
      await symlink(outside, path.join(repo, "d"));
    });
    const { reason } = await sandbox.applyToOriginal(context);
    expect(reason).toContain("d/c.txt (a pasta não existe mais ou é um link)");
    expect(await readdir(outside)).toEqual([]);
    expect((await lstat(outside)).mode & 0o777).toBe(0o711);
    expect(await read("a.txt")).toBe("a\n");
    expect(await kept()).toHaveLength(1);
  });
});

describe("o que o patch gravou não conta como edição", () => {
  const lines = Array.from({ length: 30 }, (_, i) => `linha ${i}\n`).join("");

  it("quando o projeto avançou depois da criação da worktree", async () => {
    const { repo, sandbox, context, lock, blockCleanup, change, afterPatch, read } = await prepare(repo => writeFile(path.join(repo, "longo.txt"), lines));
    await change({ ...changes, "longo.txt": `${lines}fim\n` });
    await blockCleanup();
    await writeFile(path.join(repo, "longo.txt"), `início\n${lines}`);
    git(repo, "commit", "-qam", "avanço");
    const { reason } = await sandbox.applyToOriginal(context);
    expect(reason).toContain("bloqueada pelo Git");
    expect(reason).not.toContain("ficaram como estão");
    expect(await read("longo.txt")).toBe(`início\n${lines}`);
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect(await readdir(tmp)).toEqual([]);

    // Uma edição de verdade continua sendo mantida.
    afterPatch(() => writeFile(path.join(repo, "longo.txt"), `início\n${lines}fim\neditado\n`));
    const second = await sandbox.applyToOriginal(context);
    expect(second.reason).toContain("ficaram como estão: longo.txt.");
    expect(await read("longo.txt")).toBe(`início\n${lines}fim\neditado\n`);
    expect(await readFile(path.join((await kept())[0]!, "longo.txt"), "utf8")).toBe(`início\n${lines}`);

    git(repo, "checkout", "-q", "--", ".");
    await rm(lock);
    expect(await sandbox.applyToOriginal(context)).toEqual({ applied: true });
    expect(await read("longo.txt")).toBe(`início\n${lines}fim\n`);
  });

  it("nem o arquivo que já voltou ao conteúdo anterior por outro nome ou programa", async () => {
    const { repo, sandbox, context, blockCleanup, change, read } = await prepare();
    await change(changes);
    await blockCleanup();
    disk.before = { name: "copyFile", target: file => file === path.join(repo, "a.txt"), action: () => writeFile(path.join(repo, "b.txt"), base["b.txt"]!) };
    const { reason } = await sandbox.applyToOriginal(context);
    expect(disk.before).toBeUndefined();
    expect(reason).not.toContain("Não foi possível desfazer");
    expect([await read("a.txt"), await read("b.txt")]).toEqual(["a\n", "b\n"]);
    expect(await kept()).toEqual([]);
  });

  it("quando o patch retira o atributo com que o Git gravou os arquivos", async () => {
    const { repo, sandbox, context, dir, blockCleanup } = await prepare(repo =>
      writeFile(path.join(repo, ".gitattributes"), "*.u16 text working-tree-encoding=UTF-16LE eol=lf\n"));
    await writeFile(path.join(dir, ".gitattributes"), "# nada\n");
    await writeFile(path.join(dir, "novo.u16"), "novo\n");
    await blockCleanup();
    let written: Buffer | undefined;
    disk.before = {
      name: "unlink", target: file => file === path.join(repo, ".gitattributes"),
      action: async () => { written = await readFile(path.join(repo, "novo.u16")); },
    };
    const { reason } = await sandbox.applyToOriginal(context);
    expect(written).toEqual(Buffer.from("novo\n", "utf16le"));
    expect(reason).not.toContain("ficaram como estão");
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect(await kept()).toEqual([]);
  });

  it.runIf(posix)("quando o Windows devolve o destino de um link com barras invertidas", async () => {
    const { repo, sandbox, context, dir, blockCleanup, afterPatch } = await prepare();
    await symlink("d/c.txt", path.join(dir, "link"));
    await blockCleanup();
    afterPatch(async () => {
      vi.spyOn(process, "platform", "get").mockReturnValue("win32");
      disk.link = target => target.replaceAll("/", "\\");
    });
    const { reason } = await sandbox.applyToOriginal(context);
    expect(reason).not.toContain("ficaram como estão");
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect(await kept()).toEqual([]);
  });
});

describe.runIf(process.platform === "linux")("nomes que só diferem em maiúsculas", () => {
  it("cada arquivo volta com o próprio conteúdo se a pasta temporária não os diferencia", async () => {
    const { repo, sandbox, context, blockCleanup, change, read } = await prepare(async repo => {
      await writeFile(path.join(repo, "LEIA"), "maiúsculas\n");
      await writeFile(path.join(repo, "leia"), "minúsculas\n");
    });
    await change({ LEIA: "1\n", leia: "2\n" });
    await blockCleanup();
    // Só as cópias ficam em um disco assim.
    disk.resolve = file => path.basename(path.dirname(file)).startsWith("devx-apply-") ? path.join(path.dirname(file), path.basename(file).toLowerCase()) : file;
    await sandbox.applyToOriginal(context);
    expect([await read("LEIA"), await read("leia")]).toEqual(["maiúsculas\n", "minúsculas\n"]);
    expect(git(repo, "status", "--porcelain")).toBe("");
  });
});

describe("trava perdida", () => {
  const loseRunLock = async (dir: string) => {
    const locks = path.join(dir, "..", "..", ".locks");
    const [name] = (await readdir(locks)).filter(entry => !entry.endsWith(".queue"));
    await writeFile(path.join(locks, name!), OTHER);
  };

  it("durante a restauração, interrompe tudo e mantém as cópias e o erro original", async () => {
    const { repo, sandbox, context, dir, blockCleanup, change, read } = await prepare();
    await change(changes);
    await blockCleanup();
    await sandbox.withRunLock(async () => {
      // A trava se perde depois de a.txt voltar e antes de b.txt.
      disk.before = { name: "copyFile", target: file => file === path.join(repo, "a.txt"), action: () => loseRunLock(dir) };
      const { applied, reason } = await sandbox.applyToOriginal(context);
      expect(applied).toBe(false);
      expect(reason).toContain("bloqueada pelo Git");
      expect(reason).toContain("Outro processo assumiu a trava de worktree");
      expect(reason).toContain((await kept())[0]!);
    }, repo);
    expect(await read("a.txt")).toBe("a\n");
    expect(await read("b.txt")).toBeUndefined();
    expect(await readFile(path.join((await kept())[0]!, "b.txt"), "utf8")).toBe("b\n");
  });

  it("antes de o Git gravar, não deixa cópias que ninguém usaria", async () => {
    const { repo, sandbox, context, dir, change, read } = await prepare();
    await change(changes);
    await sandbox.withRunLock(async () => {
      disk.before = { name: "lstat", target: file => file === path.join(repo, "d", "c.txt"), action: () => loseRunLock(dir) };
      const { reason } = await sandbox.applyToOriginal(context);
      expect(reason).toMatch(/Outro processo assumiu a trava de worktree/);
      expect(reason).not.toContain("devx-apply-");
    }, repo);
    expect(await kept()).toEqual([]);
    expect(await read("a.txt")).toBe("a\n");
  });
});

describe("limpeza da worktree que falha e não pode ser desfeita", () => {
  it("informa onde ficou a pasta da worktree, sem perder o erro original", async () => {
    const { repo, sandbox, context, dir, branch, change, read } = await prepare();
    await change(changes);
    await sandbox.createCheckpoint(context, { stageId: "a", stageName: "A", attempt: 1 });
    disk.before = {
      name: "rename", target: file => path.basename(file).startsWith(".remover-"),
      // O Git recusa apagar a branch e a pasta não volta.
      action: async () => {
        await writeFile(path.join(repo, ".git", "refs", "heads", `${branch}.lock`), "");
        disk.fails = (name, target) => name === "rename" && target === dir;
      },
    };
    const { applied, reason } = await sandbox.applyToOriginal(context);
    disk.fails = undefined;
    expect(applied).toBe(false);
    const [trash] = (await readdir(path.dirname(dir))).filter(name => name.startsWith(".remover-"));
    expect(reason).toContain("update-ref");
    expect(reason).toContain(path.join(path.dirname(dir), trash!));
    expect(await readFile(path.join(path.dirname(dir), trash!, "a.txt"), "utf8")).toBe("a novo\n");
    expect(await read("a.txt")).toBe("a\n");
  });

  it("devolve os demais históricos internos quando um deles falha, e informa os dois erros", async () => {
    const { sandbox, context, dir, change } = await prepare();
    await change({ "x/um.txt": "1\n", "y/dois.txt": "2\n", ".gitignore": "y/dois.txt\n" });
    for (const name of ["x", "y"]) git(path.join(dir, name), "init", "-q");
    const saved = (name: string) => path.join(`${dir}.git-internos`, name, ".git");
    disk.fails = (name, target) => name === "rename" && target === path.join(dir, "y", ".git");
    const { reason } = await sandbox.applyToOriginal(context, { includeNested: true });
    disk.fails = undefined;
    // y/dois.txt se perderia: é a falha original.
    expect(reason).toContain("ignora arquivos do repositório interno");
    expect(reason).toContain(saved("y"));
    expect(existsSync(path.join(saved("y"), "HEAD"))).toBe(true);
    expect(existsSync(path.join(dir, "x", ".git", "HEAD"))).toBe(true);
  });
});
