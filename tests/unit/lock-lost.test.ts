import { AsyncResource } from "node:async_hooks";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEmptyUsageMetrics, GitWorktreeSandbox, SessionStore, WorkflowStore, type SessionRecord } from "../../src/index.js";

// O processo fica suspenso no meio de uma operação de arquivo e outro contêiner assume a trava.
const suspended = vi.hoisted((): { at?: (name: string, target: string) => boolean; takeover?: () => Promise<void> } => ({}));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  const wrap = (name: "rename" | "writeFile" | "open" | "lstat") => async (...args: unknown[]) => {
    const target = String(args[0]);
    const matches = suspended.at?.(name, target) && suspended.takeover;
    const resume = async () => {
      const takeover = suspended.takeover!;
      suspended.at = undefined;
      await takeover();
    };
    // Gravar um temporário termina antes da suspensão; as demais operações começam depois dela.
    if (matches && name !== "writeFile") await resume();
    const result = await (fs[name] as (...all: unknown[]) => Promise<unknown>)(...args);
    if (matches && name === "writeFile") await resume();
    return result;
  };
  const wrapped = { rename: wrap("rename"), writeFile: wrap("writeFile"), open: wrap("open"), lstat: wrap("lstat") };
  return { ...fs, ...wrapped, default: { ...fs, ...wrapped } };
});

const OTHER = JSON.stringify({ pid: 1, host: "outra-maquina.invalid", token: "outro" });
const LOST = /Outro processo assumiu a trava/;
let home: string;

beforeEach(async () => {
  home = await realpath(await mkdtemp(path.join(os.tmpdir(), "devx-lock-lost-")));
});

afterEach(async () => {
  suspended.at = undefined;
  await rm(home, { recursive: true, force: true });
});

/** Fora do contexto do dono anterior, como em outro processo. */
const elsewhere = (takeover: () => Promise<void>) => AsyncResource.bind(takeover);

describe("histórico", () => {
  const session = (task: string): SessionRecord => ({
    version: 1, runId: "run-1111aaaa", workingDirectory: home, task, workflowId: "feature", workflowName: "Entrega",
    complexity: "standard", runtimeName: "mock", simulated: true, sandboxKind: "local", status: "completed",
    startedAt: "2026-12-18T10:00:00.000Z", finishedAt: "2026-12-18T10:01:30.000Z", durationMs: 90_000,
    usage: createEmptyUsageMetrics(), modelsUsed: [], usageByModel: {}, stages: [], stageRuns: [], timeline: [],
    artifacts: {}, artifactRecords: {}, loadedAgents: [], loadedSkills: [], interventions: [], decisions: [],
  });
  const file = (store: SessionStore, name: string) => path.join(store.sessionsDir, name);
  /** Outro contêiner considera a trava abandonada e grava a mesma sessão. */
  const saveElsewhere = (store: SessionStore) => async () => {
    await rm(file(store, ".sessions.lock"));
    await new SessionStore({ homeDir: home }).save(session("nova"));
  };

  it.each([
    ["antes de publicar a sessão", "writeFile", "run-1111aaaa.jsonl."],
    ["entre a consulta à trava e a renomeação", "rename", "run-1111aaaa.jsonl."],
    ["antes de publicar o índice", "writeFile", "index.jsonl."],
  ])("não sobrescreve a sessão gravada por quem assumiu a trava %s", async (_, name, prefix) => {
    const store = new SessionStore({ homeDir: home });
    await store.save(session("original"));
    suspended.at = (operation, target) => operation === name && path.basename(target).startsWith(prefix);
    suspended.takeover = elsewhere(saveElsewhere(store));
    await expect(store.save(session("antiga"))).rejects.toThrow();
    expect(suspended.at).toBeUndefined();
    const fresh = new SessionStore({ homeDir: home });
    expect((await fresh.get("run-1111aaaa"))?.task).toBe("nova");
    expect((await fresh.list({ all: true })).map((item) => item.task)).toEqual(["nova"]);
    expect((await readdir(store.sessionsDir)).sort()).toEqual(["index.jsonl", "run-1111aaaa.jsonl"]);
  });

  it("não sobrescreve a sessão quando quem assumiu a trava é uma versão que não apaga temporários", async () => {
    const store = new SessionStore({ homeDir: home });
    await store.save(session("original"));
    const target = file(store, "run-1111aaaa.jsonl");
    suspended.at = (name, tmp) => name === "writeFile" && tmp.startsWith(`${target}.`);
    suspended.takeover = async () => {
      await writeFile(file(store, ".sessions.lock"), OTHER);
      await writeFile(target, "gravado pela outra versão");
    };
    await expect(store.save(session("antiga"))).rejects.toThrow(LOST);
    expect(await readFile(target, "utf8")).toBe("gravado pela outra versão");
  });

  it.each([
    ["delete", (store: SessionStore) => store.delete("run-1111aaaa")],
    ["prune", (store: SessionStore) => store.prune({ all: true })],
  ])("%s não remove a sessão depois de perder a trava", async (_, operation) => {
    const store = new SessionStore({ homeDir: home });
    await store.save(session("original"));
    suspended.at = (name, target) => name === "open" && target === file(store, "index.jsonl");
    suspended.takeover = async () => writeFile(file(store, ".sessions.lock"), OTHER);
    await expect(operation(store)).rejects.toThrow(LOST);
    expect(await readdir(store.sessionsDir)).toContain("run-1111aaaa.jsonl");
    expect(await readFile(file(store, ".sessions.lock"), "utf8")).toBe(OTHER);
  });

  it.each([
    ["antes de publicar a sessão", "writeFile"],
    ["entre a consulta à trava e a renomeação", "rename"],
  ])("a execução grava de novo a sessão se perder a trava %s, e mantém as de quem a assumiu", async (_, name) => {
    const store = new SessionStore({ homeDir: home });
    const recorder = store.createRecorder({ workingDirectory: home, runtimeName: "mock", sandboxKind: "local" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      suspended.at = (operation, target) => operation === name && path.basename(target).startsWith("run-2222bbbb.jsonl.");
      suspended.takeover = elsewhere(saveElsewhere(store));
      recorder.onEvent({
        type: "workflow.started", timestamp: "2026-12-18T11:00:00.000Z", runId: "run-2222bbbb", task: "em andamento",
        workflowId: "feature", workflowName: "Entrega", complexity: "standard", stages: [],
      });
      // for_each, ask_user e reutilização param a execução se este flush falhar.
      await recorder.flush(true);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
    expect(suspended.at).toBeUndefined();
    const saved = await new SessionStore({ homeDir: home }).list({ all: true });
    expect(saved.map((item) => item.task)).toEqual(["em andamento", "nova"]);
  });

  it("a conversão para e informa a perda da trava, sem remover o original", async () => {
    const store = new SessionStore({ homeDir: home });
    await mkdir(store.sessionsDir, { recursive: true });
    await writeFile(file(store, "run-1111aaaa.json"), JSON.stringify(session("original")));
    suspended.at = (name, target) => name === "open" && target === file(store, "run-1111aaaa.jsonl");
    suspended.takeover = async () => writeFile(file(store, ".sessions.lock"), OTHER);
    await expect(store.migrateLegacy()).rejects.toThrow(LOST);
    expect(await readdir(store.sessionsDir)).toContain("run-1111aaaa.json");
  });
});

describe("workflows instalados", () => {
  const source = async () => {
    const dir = path.join(home, "origem");
    await mkdir(dir);
    await writeFile(path.join(dir, "workflow.toml"), `id = "meu-fluxo"
name = "Meu fluxo"
description = "Teste"
[[stages]]
id = "a"
title = "A"
kind = "script"
command = ["node", "-e", "0"]
`);
    return dir;
  };

  it("não publica o lockfile nem desfaz cópias depois de perder a trava", async () => {
    const dir = await source();
    const store = new WorkflowStore({ homeDir: home });
    const root = path.join(home, ".devx");
    const temporary = (target: string) => /^workflows\.lock\.toml\..*\.tmp$/.test(path.basename(target));
    suspended.at = (name, target) => name === "writeFile" && temporary(target);
    suspended.takeover = async () => writeFile(path.join(root, ".workflows.lock"), OTHER);
    await expect(store.add(dir)).rejects.toThrow(LOST);
    expect(existsSync(path.join(root, "workflows.lock.toml"))).toBe(false);
    // Quem assumiu a trava pode já usar esta cópia, que é identificada pelo conteúdo.
    const copies = (await readdir(root, { recursive: true })).filter((name) => name.endsWith("workflow.toml"));
    expect(copies).toHaveLength(1);
  });

  it("quem assume a trava impede a renomeação que o dono anterior ainda faria", async () => {
    const dir = await source();
    const store = new WorkflowStore({ homeDir: home });
    const root = path.join(home, ".devx");
    suspended.at = (name, target) => name === "rename" && path.basename(target).startsWith("workflows.lock.toml.");
    suspended.takeover = elsewhere(async () => {
      await rm(path.join(root, ".workflows.lock"));
      await expect(new WorkflowStore({ homeDir: home }).remove("nenhum")).rejects.toThrow("não encontrado");
    });
    await expect(store.add(dir)).rejects.toThrow("ENOENT");
    expect(existsSync(path.join(root, "workflows.lock.toml"))).toBe(false);
  });
});

describe("worktree", () => {
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const prepare = async () => {
    const repo = path.join(home, "repo");
    await mkdir(repo);
    git(repo, "init", "-q");
    for (const [key, value] of [["user.name", "T"], ["user.email", "t@local"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"]]) {
      git(repo, "config", key!, value!);
    }
    await writeFile(path.join(repo, "app.txt"), "um\n");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "base");
    const sandbox = new GitWorktreeSandbox({ homeDir: path.join(home, "casa"), runSlug: "teste", runId: "run12345" });
    const context = await sandbox.prepare(repo);
    await writeFile(path.join(context.workingDirectory, "app.txt"), "dois\n");
    const locks = path.join(context.workingDirectory, "..", "..", ".locks");
    const loseRunLock = async () => {
      const [name] = (await readdir(locks)).filter((entry) => !entry.endsWith(".queue"));
      await writeFile(path.join(locks, name!), OTHER);
    };
    return { repo, sandbox, context, dir: context.workingDirectory, loseRunLock };
  };

  it("não grava checkpoint, não reverte, não aplica nem descarta depois de perder a trava da execução", async () => {
    const { repo, sandbox, context, dir, loseRunLock } = await prepare();
    const base = context.worktree!.baseCommit;
    await sandbox.withRunLock(async () => {
      await loseRunLock();
      const meta = { stageId: "a", stageName: "A", attempt: 1 };
      await expect(sandbox.createCheckpoint(context, meta)).rejects.toThrow(LOST);
      await expect(sandbox.restoreCheckpoint(context, base)).rejects.toThrow(LOST);
      await expect(sandbox.applyToOriginal(context)).rejects.toThrow(LOST);
      await expect(sandbox.discard(context)).rejects.toThrow(LOST);
    }, repo);
    expect(git(dir, "rev-parse", "HEAD")).toBe(base);
    expect(await readFile(path.join(dir, "app.txt"), "utf8")).toBe("dois\n");
    expect(await readFile(path.join(repo, "app.txt"), "utf8")).toBe("um\n");
  });

  it("perder a trava depois de gravar o patch mantém o patch e a worktree, e avisa", async () => {
    const { repo, sandbox, context, dir, loseRunLock } = await prepare();
    await sandbox.withRunLock(async () => {
      suspended.at = (name, target) => name === "lstat" && target.endsWith("packed-refs.lock");
      suspended.takeover = loseRunLock;
      const result = await sandbox.applyToOriginal(context);
      expect(result.applied).toBe(false);
      expect(result.reason).toMatch(/gravadas no repositório original, mas a worktree foi mantida/);
    }, repo);
    expect(await readFile(path.join(repo, "app.txt"), "utf8")).toBe("dois\n");
    expect(existsSync(dir)).toBe(true);
    expect(context.worktree!.status).toBe("active");
  });

  it("perder a trava antes de gravar o patch não desfaz o que o novo dono já aplicou", async () => {
    const { repo, sandbox, context, dir, loseRunLock } = await prepare();
    await writeFile(path.join(dir, "novo.txt"), "novo\n");
    await sandbox.withRunLock(async () => {
      // app.txt já foi guardado para uma eventual restauração.
      suspended.at = (name, target) => name === "lstat" && target === path.join(repo, "novo.txt");
      suspended.takeover = async () => {
        await loseRunLock();
        await writeFile(path.join(repo, "app.txt"), "dois\n");
        await writeFile(path.join(repo, "novo.txt"), "novo\n");
      };
      const result = await sandbox.applyToOriginal(context);
      expect(result).toMatchObject({ applied: false, reason: expect.stringMatching(LOST) });
    }, repo);
    expect(suspended.at).toBeUndefined();
    expect(await readFile(path.join(repo, "app.txt"), "utf8")).toBe("dois\n");
    expect(await readFile(path.join(repo, "novo.txt"), "utf8")).toBe("novo\n");
  });

  describe("com --include-nested", () => {
    const include = { includeNested: true };
    const prepareNested = async () => {
      const prepared = await prepare();
      const inner = path.join(prepared.dir, "interno");
      await mkdir(inner);
      git(inner, "init", "-q");
      await writeFile(path.join(inner, "a.txt"), "a\n");
      const saved = path.join(`${prepared.dir}.git-internos`, "interno", ".git");
      const loseLocks = async () => {
        await prepared.loseRunLock();
        await writeFile(path.join(prepared.dir, "..", ".apply.lock"), OTHER);
      };
      /** Quem assumiu as travas já terminou. */
      const releaseLocks = async () => {
        await rm(path.join(prepared.dir, "..", ".apply.lock"), { force: true });
        await rm(path.join(prepared.dir, "..", "..", ".locks"), { recursive: true });
      };
      return { ...prepared, inner, saved, loseLocks, releaseLocks };
    };

    it("quem perdeu a trava não guarda nem devolve o .git interno", async () => {
      const { repo, sandbox, context, inner, saved, loseLocks, releaseLocks } = await prepareNested();
      await sandbox.withRunLock(async () => {
        suspended.at = (name, target) => name === "lstat" && target === saved;
        suspended.takeover = loseLocks;
        const result = await sandbox.applyToOriginal(context, include);
        expect(result).toMatchObject({ applied: false, reason: expect.stringMatching(LOST) });
      }, repo);
      expect(suspended.at).toBeUndefined();
      expect(existsSync(path.join(inner, ".git", "HEAD"))).toBe(true);
      expect(existsSync(path.dirname(path.dirname(saved)))).toBe(false);

      // Uma tentativa anterior foi interrompida, e a trava se perde antes de o .git ser devolvido.
      await releaseLocks();
      await mkdir(path.dirname(saved), { recursive: true });
      await rename(path.join(inner, ".git"), saved);
      await expect(sandbox.withRunLock(async () => {
        suspended.at = (name, target) => name === "lstat" && target === path.join(inner, ".git");
        suspended.takeover = loseLocks;
        await sandbox.applyToOriginal(context, include);
      }, repo)).rejects.toThrow(LOST);
      expect(suspended.at).toBeUndefined();
      expect(existsSync(path.join(saved, "HEAD"))).toBe(true);
      expect(existsSync(path.join(inner, ".git"))).toBe(false);
      expect(await readFile(path.join(repo, "app.txt"), "utf8")).toBe("um\n");
    });

    it("perder a trava com o .git guardado não o tira de quem a assumiu, e a próxima aplicação o recupera", async () => {
      const { repo, sandbox, context, dir, inner, saved, loseLocks, releaseLocks } = await prepareNested();
      await sandbox.withRunLock(async () => {
        suspended.at = (name, target) => name === "rename" && target === path.join(inner, ".git");
        suspended.takeover = async () => {
          // A trava se perde depois de o .git ser guardado e antes de o patch ser gravado.
          suspended.at = (name, target) => name === "lstat" && path.basename(target) === "locked";
          suspended.takeover = loseLocks;
        };
        await expect(sandbox.applyToOriginal(context, include)).rejects.toThrow(saved);
      }, repo);
      expect(suspended.at).toBeUndefined();
      expect(existsSync(path.join(saved, "HEAD"))).toBe(true);
      expect(existsSync(path.join(inner, ".git"))).toBe(false);
      expect(await readFile(path.join(repo, "app.txt"), "utf8")).toBe("um\n");

      await releaseLocks();
      const next = await sandbox.withRunLock(() => sandbox.applyToOriginal(context, include), repo);
      expect(next).toEqual({ applied: true, nestedBackup: `${dir}.git-internos` });
      expect(await readFile(path.join(repo, "interno", "a.txt"), "utf8")).toBe("a\n");
      expect(existsSync(path.join(saved, "HEAD"))).toBe(true);
    });

    it("perder a trava depois de gravar o patch informa as duas coisas, e uma reversão posterior não apaga o .git", async () => {
      const { repo, sandbox, context, inner, saved, loseLocks, releaseLocks } = await prepareNested();
      await sandbox.withRunLock(async () => {
        suspended.at = (name, target) => name === "lstat" && target.endsWith("packed-refs.lock");
        suspended.takeover = loseLocks;
        const { applied, reason } = await sandbox.applyToOriginal(context, include);
        expect(applied).toBe(false);
        expect(reason).toMatch(/gravadas no repositório original, mas a worktree foi mantida/);
        expect(reason).toContain(saved);
      }, repo);
      expect(await readFile(path.join(repo, "interno", "a.txt"), "utf8")).toBe("a\n");
      expect(existsSync(path.join(saved, "HEAD"))).toBe(true);
      expect(existsSync(path.join(inner, ".git"))).toBe(false);

      await releaseLocks();
      await sandbox.withRunLock(async () => {
        expect((await sandbox.applyToOriginal(context, include)).reason).toMatch(/alterações locais não commitadas/);
        expect(existsSync(path.join(inner, ".git", "HEAD"))).toBe(true);
        await sandbox.restoreCheckpoint(context, context.worktree!.headCommit);
      }, repo);
      expect(existsSync(path.join(inner, ".git", "HEAD"))).toBe(true);
    });
  });
});
