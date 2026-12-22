import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { SessionStore } from "../../src/core/session-store.js";

vi.mock("node:module", async (original) => {
  const mocked = {
    ...await original<typeof import("node:module")>(),
    createRequire: () => () => { throw new Error("Cannot find module '../../package.json'"); },
  };
  return { ...mocked, default: mocked };
});

it("o histórico funciona sem o package.json ao lado do código", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "devx-sem-pacote-"));
  try {
    const dir = path.join(home, ".devx", "sessions");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "run-ruim.jsonl"), "{");
    const store = new SessionStore({ homeDir: home });
    expect(await store.list()).toEqual([]);
    expect(await store.listUnreadable()).toEqual(["run-ruim"]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
