import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

it("não confunde o PID gravado por outra máquina com um processo local", async () => {
  await writeFile(lock, JSON.stringify({ pid: process.pid, host: "outra-maquina.invalid" }));
  await utimes(lock, 1, 1);
  expect(await elapsed(() => withFileLock(lock, "teste", async () => {}))).toBeLessThan(2_000);
});

it("renova a trava durante uma operação longa", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    await withFileLock(lock, "teste", async () => {
      await utimes(lock, 1, 1);
      vi.advanceTimersByTime(15_000);
      await vi.waitFor(async () => expect(Date.now() - (await lstat(lock)).mtimeMs).toBeLessThan(10_000));
    });
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

describe.skipIf(!existsSync("/proc/self/stat"))("no Linux", () => {
  it("espera 60 s por uma trava de outro contêiner com o mesmo nome de máquina", async () => {
    await writeFile(lock, JSON.stringify({ pid: deadPid, host: os.hostname(), ns: "pid:[1]" }));
    let entered = false;
    const operation = withFileLock(lock, "teste", async () => { entered = true; });
    await new Promise((done) => setTimeout(done, 200));
    expect(entered).toBe(false);
    await utimes(lock, 1, 1);
    await operation;
  });

  it("recupera na hora a trava cujo PID já pertence a outro processo", async () => {
    let own = "";
    await withFileLock(lock, "teste", async () => { own = await readFile(lock, "utf8"); });
    const { start, ...rest } = JSON.parse(own);
    expect(start).toMatch(/^\d+$/);
    await writeFile(lock, JSON.stringify({ ...rest, start: String(Number(start) - 1) }));
    expect(await elapsed(() => withFileLock(lock, "teste", async () => {}))).toBeLessThan(2_000);
  });

  it("recupera na hora a trava de um processo morto que o pai não recolheu", async () => {
    const parent = spawn("sh", ["-c", "sleep 0.2 & echo $!; exec sleep 30"], { stdio: ["ignore", "pipe", "ignore"] });
    try {
      const pid = Number(await new Promise<string>((done) => parent.stdout.once("data", (data) => done(String(data)))));
      await vi.waitFor(async () => expect(await readFile(`/proc/${pid}/stat`, "utf8")).toContain(") Z "));
      await writeFile(lock, JSON.stringify({ pid, host: os.hostname() }));
      expect(await elapsed(() => withFileLock(lock, "teste", async () => {}))).toBeLessThan(2_000);
    } finally {
      parent.kill("SIGKILL");
    }
  });
});

describe("com outra visão do sistema", () => {
  /** Carrega a trava como se /proc respondesse de outra forma. */
  const loadWith = async (readlink: (file: string) => string, readFile?: (file: string) => string) => {
    vi.resetModules();
    vi.doMock("node:fs", async (original) => {
      const fs = await original<typeof import("node:fs")>();
      return { ...fs, readlinkSync: readlink, readFileSync: readFile ?? fs.readFileSync };
    });
    return import("../../src/core/file-lock.js");
  };
  const missing = () => { throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }); };
  afterEach(() => {
    vi.doUnmock("node:fs");
    vi.resetModules();
  });

  it("fora do Linux, a trava também diz onde o PID vale", async () => {
    // Sem isso, o WSL procuraria entre os seus processos o PID de um devx do Windows com o mesmo nome de máquina.
    const { withFileLock: elsewhere } = await loadWith(missing, missing);
    let own: { ns?: string } = {};
    await elsewhere(lock, "teste", async () => { own = JSON.parse(await readFile(lock, "utf8")); });
    expect(own.ns).toBe(process.platform);
  });

  it.skipIf(!existsSync("/proc/self/stat"))("ignora um /proc em que o mesmo PID é de outro processo", async () => {
    const parent = spawn("sh", ["-c", "sleep 0.2 & echo $!; exec sleep 30"], { stdio: ["ignore", "pipe", "ignore"] });
    try {
      const pid = Number(await new Promise<string>((done) => parent.stdout.once("data", (data) => done(String(data)))));
      await vi.waitFor(async () => expect(await readFile(`/proc/${pid}/stat`, "utf8")).toContain(") Z "));
      const { withFileLock: inside } = await loadWith((file) => file === "/proc/self" ? "1" : "pid:[2]");
      let own: { start?: string } = {};
      await inside(lock, "teste", async () => { own = JSON.parse(await readFile(lock, "utf8")); });
      expect(own.start).toBeUndefined();

      const held = JSON.stringify({ ...own, pid });
      await writeFile(lock, held);
      let entered = false;
      const operation = inside(lock, "teste", async () => { entered = true; });
      await new Promise((done) => setTimeout(done, 200));
      expect(entered).toBe(false);
      await rm(lock);
      await operation;
    } finally {
      parent.kill("SIGKILL");
    }
  });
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
