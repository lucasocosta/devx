import { spawn, spawnSync } from "node:child_process";
import { lstat, mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { withFileLock } from "../../src/core/file-lock.js";

// Executa uma ação de outro processo no instante em que a trava seria removida.
const race = vi.hoisted((): { guard?: () => Promise<void> } => ({}));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  const open = async (...args: Parameters<typeof fs.open>) => {
    const action = race.guard;
    if (action && String(args[0]).endsWith(".reap")) {
      race.guard = undefined;
      await action();
    }
    return fs.open(...args);
  };
  return { ...fs, open, default: { ...fs, open } };
});

const LOCK_MODULE = pathToFileURL(path.resolve("src/core/file-lock.ts")).href;
const deadPid = spawnSync(process.execPath, ["-e", ""]).pid;
const dead = (token = "a") => JSON.stringify({ pid: deadPid, token, createdAt: 1 });
let dir: string;
let lock: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "devx-lock-"));
  lock = path.join(dir, ".lock");
});

afterEach(async () => {
  race.guard = undefined;
  await rm(dir, { recursive: true, force: true });
});

const elapsed = async (operation: () => Promise<unknown>) => {
  const started = performance.now();
  await operation();
  return performance.now() - started;
};

it("recupera na hora a trava de um processo encerrado, inclusive com uma remoção interrompida", async () => {
  await writeFile(lock, dead());
  expect(await elapsed(() => withFileLock(lock, "teste", async () => {}))).toBeLessThan(2_000);

  await writeFile(lock, dead());
  await writeFile(`${lock}.${(await lstat(lock)).ino}.reap`, dead("b"));
  expect(await elapsed(() => withFileLock(lock, "teste", async () => {}))).toBeLessThan(2_000);
  expect(await readdir(dir)).toEqual([]);
});

it.each([
  ["vazia", ""],
  ["parcial", '{"pid":99999'],
  ["sem PID", '{"token":"x"}'],
  ["de outra máquina", JSON.stringify({ pid: deadPid, host: "outra-maquina.invalid" })],
])("espera 60 s antes de descartar uma trava %s", async (_, content) => {
  await writeFile(lock, content);
  let entered = false;
  const operation = withFileLock(lock, "teste", async () => { entered = true; });
  await new Promise((done) => setTimeout(done, 200));
  expect(entered).toBe(false);
  expect(await readFile(lock, "utf8")).toBe(content);
  await utimes(lock, 1, 1);
  await operation;
  expect(await readdir(dir)).toEqual([]);
});

it("não remove a trava que outro processo assumiu depois da primeira leitura", async () => {
  await writeFile(lock, dead());
  const live = JSON.stringify({ pid: process.pid, host: os.hostname(), token: "novo" });
  race.guard = async () => {
    await rm(lock);
    await writeFile(lock, live);
  };
  let entered = false;
  const operation = withFileLock(lock, "teste", async () => { entered = true; });
  await vi.waitFor(() => expect(race.guard).toBeUndefined());
  await new Promise((done) => setTimeout(done, 200));
  expect(entered).toBe(false);
  expect(await readFile(lock, "utf8")).toBe(live);
  await rm(lock);
  await operation;
});

it("dois processos nunca têm a trava ao mesmo tempo, mesmo quando os donos morrem com ela", async () => {
  const [workers, rounds] = [4, 12];
  const inside = path.join(dir, "dentro");
  const counter = path.join(dir, "contador");
  await writeFile(counter, "0");
  await writeFile(lock, dead());
  // Cada processo soma ao contador sem atomicidade e morre com a trava na última rodada.
  const script = `
    import { withFileLock } from ${JSON.stringify(LOCK_MODULE)};
    import { readFile, rm, writeFile } from "node:fs/promises";
    const [lock, inside, counter] = process.argv.slice(1);
    for (let round = 1; round <= ${rounds}; round++) {
      await withFileLock(lock, "teste", async () => {
        await writeFile(inside, "", { flag: "wx" });
        const value = Number(await readFile(counter, "utf8"));
        await new Promise((done) => setImmediate(done));
        await writeFile(counter, String(value + 1));
        await rm(inside);
        if (round === ${rounds}) {
          process.kill(process.pid, "SIGKILL");
          await new Promise(() => setInterval(() => {}, 1000));
        }
      });
    }`;
  const errors = await Promise.all(Array.from({ length: workers }, () => new Promise<string>((done) => {
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script, lock, inside, counter],
      { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", () => done(stderr));
  })));
  expect(errors).toEqual(Array(workers).fill(""));
  await withFileLock(lock, "teste", async () => {});
  expect(await readFile(counter, "utf8")).toBe(String(workers * rounds));
  expect(await readdir(dir)).toEqual(["contador"]);
}, 30_000);

it("serializa muitos candidatos à mesma trava abandonada", async () => {
  for (let round = 0; round < 6; round++) {
    await writeFile(lock, dead(String(round)));
    let inside = 0;
    await Promise.all(Array.from({ length: 8 }, () => withFileLock(lock, "teste", async () => {
      expect(++inside).toBe(1);
      await new Promise((done) => setImmediate(done));
      inside--;
    })));
  }
  expect(await readdir(dir)).toEqual([]);
}, 30_000);
