import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertLockHeld, LockLostError, withFileLock } from "../../src/core/file-lock.js";

// Executa uma ação de outro processo no instante em que a trava seria removida.
const race = vi.hoisted((): {
  guard?: () => Promise<void>; afterRead?: { file: string; action: () => Promise<void> }; opened: string[]; read: string[];
} => ({ opened: [], read: [] }));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  const link = async (...args: Parameters<typeof fs.link>) => {
    const action = race.guard;
    if (action && String(args[1]).endsWith(".reap")) {
      race.guard = undefined;
      await action();
    }
    return fs.link(...args);
  };
  /** Executa a ação logo depois da leitura, pelo caminho ou pelo arquivo aberto. */
  const finishRead = async (file: string) => {
    const pending = race.afterRead;
    if (pending?.file !== file) return;
    race.afterRead = undefined;
    await pending.action();
  };
  const open = async (...args: Parameters<typeof fs.open>) => {
    race.opened.push(String(args[0]));
    const handle = await fs.open(...args);
    const read = handle.readFile.bind(handle) as (...all: unknown[]) => Promise<unknown>;
    return Object.assign(handle, {
      readFile: async (...all: unknown[]) => {
        const content = await read(...all);
        await finishRead(String(args[0]));
        return content;
      },
    });
  };
  const readFile = async (...args: Parameters<typeof fs.readFile>) => {
    race.read.push(String(args[0]));
    const content = await fs.readFile(...args);
    await finishRead(String(args[0]));
    return content;
  };
  return { ...fs, link, open, readFile, default: { ...fs, link, open, readFile } };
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
  race.afterRead = undefined;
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
    import { assertLockHeld, LockLostError, withFileLock } from ${JSON.stringify(LOCK_MODULE)};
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
      }, { waitMs: 25_000 });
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

describe("fila de espera", () => {
  const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

  it("atende por ordem de chegada, mesmo quem acabou de soltar a trava e já a quer de novo", async () => {
    const order: string[] = [];
    const waiting: Promise<void>[] = [];
    await withFileLock(lock, "teste", async () => {
      for (const name of ["a", "b", "c"]) {
        waiting.push(withFileLock(lock, "teste", async () => {
          order.push(name);
          await pause(5);
        }));
        await vi.waitFor(async () => expect(await readdir(`${lock}.queue`)).toHaveLength(waiting.length));
      }
    });
    await withFileLock(lock, "teste", async () => { order.push("de novo"); });
    await Promise.all(waiting);
    expect(order).toEqual(["a", "b", "c", "de novo"]);
    expect(await readdir(dir)).toEqual([]);
  });

  it("não espera por quem morreu ou foi suspenso na fila", async () => {
    await mkdir(`${lock}.queue`);
    const ticket = (n: number) => path.join(`${lock}.queue`, `00000000000${n}-0000000${n}-0000-4000-8000-000000000000`);
    await writeFile(ticket(1), dead());
    expect(await elapsed(() => withFileLock(lock, "teste", async () => {}))).toBeLessThan(900);
    expect(await readdir(dir)).toEqual([]);

    await mkdir(`${lock}.queue`);
    await writeFile(ticket(1), JSON.stringify({ pid: process.pid, host: os.hostname() }));
    await writeFile(ticket(2), JSON.stringify({ pid: 1, host: "outra-maquina.invalid" }));
    await writeFile(ticket(3), "");
    const waited = await elapsed(() => withFileLock(lock, "teste", async () => {}));
    expect(waited).toBeGreaterThan(900);
    expect(waited).toBeLessThan(4_000);
    expect(await readdir(dir)).toEqual([]);
  });

  it("não relê a fila inteira a cada consulta", async () => {
    // Com muitos processos, só essas leituras já ocupavam a máquina e as esperas passavam de 5 s.
    const size = 60;
    await mkdir(`${lock}.queue`);
    for (let n = 1; n <= size; n++) {
      await writeFile(path.join(`${lock}.queue`, `${String(n).padStart(12, "0")}-00000000-0000-4000-8000-000000000000`),
        JSON.stringify({ pid: process.pid, host: os.hostname() }));
    }
    race.read = [];
    const operation = withFileLock(lock, "teste", async () => {});
    await pause(700);
    const reads = race.read.length;
    await rm(`${lock}.queue`, { recursive: true });
    await operation;
    expect(reads).toBeGreaterThanOrEqual(size);
    expect(reads).toBeLessThan(size * 3);
  });

  it("continua funcionando se a pasta da fila não puder ser usada", async () => {
    await writeFile(`${lock}.queue`, "");
    await withFileLock(lock, "teste", async () => {});
    expect(await readdir(dir)).toEqual([".lock.queue"]);
  });

  it("consegue a trava entre gravações seguidas de uma versão que não conhece a fila", async () => {
    let stop = false;
    let written = 0;
    const old = (async () => {
      while (!stop) {
        // Como a v1.1.0 e a v1.2.0: cria, grava, remove e já tenta de novo.
        try {
          await writeFile(lock, JSON.stringify({ pid: process.pid, token: "antigo" }), { flag: "wx" });
        } catch {
          await pause(40);
          continue;
        }
        await pause(5);
        await rm(lock);
        written++;
      }
    })();
    for (let round = 0; round < 5; round++) await withFileLock(lock, "teste", async () => {});
    stop = true;
    await old;
    expect(written).toBeGreaterThan(0);
  });
});

it("publica a trava já com o conteúdo, sem deixá-la vazia se o processo cair", async () => {
  race.opened = [];
  await withFileLock(lock, "teste", async () => expect(JSON.parse(await readFile(lock, "utf8")).pid).toBe(process.pid));
  expect(race.opened).not.toContain(lock);
});

describe("trava assumida por outro processo", () => {
  const other = JSON.stringify({ pid: 1, host: "outra-maquina.invalid", token: "outro" });

  it.each([["substituída", other], ["removida", undefined]])("o dono anterior percebe a trava %s", async (_, content) => {
    await withFileLock(lock, "teste", async () => {
      await assertLockHeld();
      await rm(lock);
      if (content) await writeFile(lock, content);
      await expect(assertLockHeld()).rejects.toThrow(LockLostError);
      await expect(assertLockHeld(lock)).rejects.toThrow("Outro processo assumiu a trava de teste");
      await assertLockHeld(`${lock}-outra`);
    });
    expect(await readdir(dir)).toEqual(content ? [".lock"] : []);
  });

  it("confere também as travas externas, mas não as já devolvidas", async () => {
    const inner = path.join(dir, ".interna");
    let late!: () => Promise<void>;
    await withFileLock(lock, "externa", async () => {
      await withFileLock(inner, "interna", async () => {
        late = async () => { await pauseTick(); await assertLockHeld(); };
        await rm(lock);
        await assertLockHeld(inner);
        await expect(assertLockHeld()).rejects.toThrow("externa");
      });
    });
    await late();
  });
  const pauseTick = () => new Promise((done) => setImmediate(done));

  /** As duas renovações: a de antes de cada gravação e a periódica. */
  const renewals: Array<[string, () => Promise<unknown>]> = [
    ["antes de gravar", () => expect(assertLockHeld()).rejects.toThrow(LockLostError)],
    ["periódica", async () => {
      vi.advanceTimersByTime(15_000);
      await new Promise((done) => setTimeout(done, 50));
    }],
  ];

  describe.each(renewals)("renovação %s", (_, renew) => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] }); });
    afterEach(() => { vi.useRealTimers(); });

    it("não renova a trava do novo dono", async () => {
      await withFileLock(lock, "teste", async () => {
        await writeFile(lock, other);
        await utimes(lock, 1, 1);
        await renew();
        expect((await lstat(lock)).mtimeMs).toBe(1_000);
      });
    });

    it("não renova a trava assumida logo depois da consulta ao dono", async () => {
      await withFileLock(lock, "teste", async () => {
        race.afterRead = {
          file: lock,
          action: async () => {
            await rename(lock, `${lock}.anterior`);
            await writeFile(lock, other);
            await utimes(lock, 1, 1);
          },
        };
        await renew();
        expect(race.afterRead).toBeUndefined();
        expect((await lstat(lock)).mtimeMs).toBe(1_000);
      });
      expect(await readFile(lock, "utf8")).toBe(other);
    });
  });

  it("a consulta antes de gravar renova a trava do próprio dono", async () => {
    await withFileLock(lock, "teste", async () => {
      await utimes(lock, 1, 1);
      await assertLockHeld();
      expect(Date.now() - (await lstat(lock)).mtimeMs).toBeLessThan(10_000);
    });
  });
});
