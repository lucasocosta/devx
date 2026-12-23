import { link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../../src/cli.js";
import {
  MockAgentRuntime,
  RecordReplayRuntime,
  SessionStore,
  createEmptyUsageMetrics,
  createHarness,
  migrateCassette,
  parseCassette,
  runDoctor,
  type SessionRecord,
} from "../../src/index.js";

// Simula a morte do processo na n-ésima operação de escrita: a operação fica pela metade
// e nenhuma outra, inclusive as limpezas em `finally`, chega ao disco.
const crash = vi.hoisted(() => ({ at: Infinity, count: 0 }));
// Executa outra operação no meio de uma leitura: logo após o primeiro lstat ou antes de abrir o arquivo.
const race = vi.hoisted((): { lstat?: () => Promise<void>; open?: () => Promise<void> } => ({}));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  const guard = (name: "rename" | "rm" | "writeFile") => async (...args: unknown[]) => {
    if (++crash.count >= crash.at) {
      if (name === "writeFile" && crash.count === crash.at && typeof args[1] === "string") {
        await fs.writeFile(args[0] as string, args[1].slice(0, args[1].length / 2));
      }
      throw new Error("processo encerrado");
    }
    return (fs[name] as (...a: unknown[]) => Promise<unknown>)(...args);
  };
  const open = async (...args: Parameters<typeof fs.open>) => {
    if (crash.count >= crash.at) throw new Error("processo encerrado");
    if (String(args[0]).endsWith("run-a1.json")) await race.open?.();
    return fs.open(...args);
  };
  const lstat = async (file: string) => {
    try {
      return await fs.lstat(file);
    } finally {
      await race.lstat?.();
    }
  };
  const mocked = { ...fs, open, lstat, rename: guard("rename"), rm: guard("rm"), writeFile: guard("writeFile") };
  return { ...mocked, default: mocked };
});

let home: string;
let dir: string;

beforeEach(async () => {
  crash.at = Infinity;
  home = await mkdtemp(path.join(os.tmpdir(), "devx-jsonl-"));
  dir = path.join(home, ".devx", "sessions");
  await mkdir(dir, { recursive: true });
});

afterEach(async () => {
  crash.at = Infinity;
  race.lstat = race.open = undefined;
  vi.restoreAllMocks();
  await rm(home, { recursive: true, force: true });
});

function session(runId: string, overrides: Partial<SessionRecord> = {}): SessionRecord {
  const usage = { ...createEmptyUsageMetrics(), aiCredits: 0.1, aiCreditsReportedCalls: 1, aiCreditsStatus: "complete" as const, calls: 1, inputTokens: 10 };
  return {
    version: 1, runId, workingDirectory: home, task: `Tarefa ${runId}\u2028ação`, workflowId: "feature", workflowName: "Feature",
    complexity: "standard", runtimeName: "copilot-sdk", simulated: false, sandboxKind: "local", status: "failed",
    startedAt: "2026-12-18T10:00:00.000Z", durationMs: 5, usage, modelsUsed: ["m"], usageByModel: { m: usage },
    stages: [
      { id: "plan", title: "Plano", agent: "planner", gate: "none", status: "completed" },
      { id: "test", title: "Teste", agent: "tester", gate: "none", status: "failed" },
    ],
    stageRuns: [{
      key: "plan#1", stageId: "plan", stageTitle: "Plano", agentId: "planner", attempt: 1, gate: "none", status: "completed",
      startedAt: "2026-12-18T10:00:00.000Z", startedAtMs: 1, requiredSkills: [], optionalSkills: [], loadedSkills: [],
      invokedSkills: [], subagents: [], tools: [], toolCounts: { total: 0, ok: 0, error: 0 }, output: "a\nb", usage,
    }],
    timeline: [{ kind: "stage", id: "tl-1", stageKey: "plan#1" }],
    artifacts: { plan: "# Plano\n" },
    artifactRecords: { plan: { key: "plan", content: "# Plano\n", stageId: "plan", source: "stage-capture" } },
    loadedAgents: [], loadedSkills: [], interventions: [],
    decisions: [{ timestamp: "2026-12-18T10:00:00.000Z", stageId: "plan", action: "approve" }],
    ...overrides,
  };
}

/** Mesmo formato gravado pela v1.1.0. */
const writeLegacy = (record: SessionRecord) =>
  writeFile(path.join(dir, `${record.runId}.json`), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
const files = async () => (await readdir(dir)).sort();
const withoutResume = ({ resumePoint: _, ...record }: SessionRecord) => record;

describe("migração do histórico JSON para JSON Lines", () => {
  it("converte no primeiro uso, preserva conteúdo e métricas e remove os arquivos antigos", async () => {
    const records = [session("run-a1"), session("run-b2", { status: "completed" }), session("run-c3", { simulated: true })];
    for (const record of records) await writeLegacy(record);
    await writeFile(path.join(dir, "index.json"), "{}");

    const store = new SessionStore({ homeDir: home });
    expect((await store.list({ all: true })).map((s) => s.runId).sort()).toEqual(["run-a1", "run-b2", "run-c3"]);
    expect(await files()).toEqual(["index.jsonl", "run-a1.jsonl", "run-b2.jsonl", "run-c3.jsonl"]);
    for (const record of records) expect(withoutResume((await store.get(record.runId))!)).toEqual(record);
    const stats = await store.stats({ all: true });
    expect(stats).toMatchObject({ totalSessions: 2, excludedSimulatedCount: 1, successRate: 50 });
    expect(stats.usage.aiCredits).toBeCloseTo(0.2);
    if (process.platform !== "win32") expect((await stat(path.join(dir, "run-a1.jsonl"))).mode & 0o777).toBe(0o600);
    expect(await store.migrateLegacy()).toEqual({ dryRun: false, migrated: [], failed: [] });
  });

  it("mantém registros inválidos e links intactos e informa o motivo sem expor conteúdo", async () => {
    await writeLegacy(session("run-ok1"));
    await writeFile(path.join(dir, "run-ruim.json"), "SEGREDO {");
    await writeFile(path.join(dir, "run-outro.json"), JSON.stringify(session("run-diferente")));
    await writeLegacy(session("run-hard"));
    await link(path.join(dir, "run-hard.json"), path.join(home, "copia"));
    if (process.platform !== "win32") await symlink(path.join(home, "copia"), path.join(dir, "run-link.json"));

    const store = new SessionStore({ homeDir: home });
    const before = await files();
    const plan = await store.migrateLegacy({ dryRun: true });
    expect(await files()).toEqual(before);
    const report = await store.migrateLegacy();
    expect(report).toEqual({ ...plan, dryRun: false });
    expect(report.migrated).toEqual(["run-ok1"]);
    expect(report.failed.map((f) => f.file).sort()).toEqual(["run-hard.json", "run-outro.json", "run-ruim.json"]);
    expect(JSON.stringify(report)).not.toContain("SEGREDO");
    expect(await readFile(path.join(dir, "run-ruim.json"), "utf8")).toBe("SEGREDO {");
    expect((await store.list({ all: true })).map((s) => s.runId)).toEqual(["run-ok1"]);
  });

  it("não altera valores antigos, nem os que a redação atual mascararia, e protege só o índice", async () => {
    const secret = "ghp_" + "B7a9".repeat(9);
    const record = session("run-a1", { task: `Use ${secret}`, workingDirectory: path.join(home, "sk-learn-classification-demo") });
    await writeLegacy(record);
    const store = new SessionStore({ homeDir: home });
    expect((await store.migrateLegacy()).migrated).toEqual(["run-a1"]);
    expect(withoutResume((await store.get("run-a1"))!)).toEqual(record);
    expect(await readFile(path.join(dir, "index.jsonl"), "utf8")).not.toContain(secret);
    expect((await store.list({ workingDirectory: record.workingDirectory })).map((s) => s.runId)).toEqual(["run-a1"]);
  });

  it("lê uma sessão legada pelo ID mesmo sem converter e considera o arquivo mais recente se houver dois", async () => {
    const store = new SessionStore({ homeDir: home });
    await writeLegacy(session("run-a1"));
    expect((await store.get("run-a1"))?.status).toBe("failed");
    expect(await files()).toEqual(["run-a1.json"]);
    await store.migrateLegacy();

    // Uma v1.1.0 ainda aberta grava o fim da execução depois da conversão.
    await writeLegacy(session("run-a1", { status: "completed" }));
    await utimes(path.join(dir, "run-a1.json"), new Date(), new Date(Date.now() + 5_000));
    expect((await store.list({ all: true }))[0]?.status).toBe("completed");
    expect((await store.get("run-a1"))?.status).toBe("completed");

    // Resto de uma conversão interrompida: a cópia nova prevalece.
    await writeLegacy(session("run-a1", { status: "aborted" }));
    await utimes(path.join(dir, "run-a1.json"), new Date(0), new Date(0));
    expect((await store.list({ all: true }))[0]?.status).toBe("completed");
    expect(await files()).toEqual(["index.jsonl", "run-a1.jsonl"]);
  });

  it("converte uma única vez com instâncias concorrentes, sem perder gravações novas", async () => {
    for (let i = 0; i < 12; i++) await writeLegacy(session(`run-old${i}`));
    await Promise.all(Array.from({ length: 6 }, (_, i) => {
      const store = new SessionStore({ homeDir: home });
      return i % 2 ? store.list({ all: true }) : store.save(session(`run-new${i}`));
    }));
    const store = new SessionStore({ homeDir: home });
    expect(await store.list({ all: true })).toHaveLength(15);
    expect((await files()).filter((f) => f.endsWith(".json"))).toEqual([]);
  });

  it.each(["lstat", "open"] as const)("uma leitura sem trava encontra a sessão se outro processo a converte durante %s", async (operation) => {
    await writeLegacy(session("run-a1"));
    let converted = 0;
    race[operation] = async () => {
      race[operation] = undefined;
      converted = (await new SessionStore({ homeDir: home }).migrateLegacy()).migrated.length;
    };
    expect((await new SessionStore({ homeDir: home }).get("run-a1"))?.runId).toBe("run-a1");
    expect(converted).toBe(1);
  });

  it("converte em lotes para não reter a trava e mantém o histórico completo durante o processo", async () => {
    for (let i = 0; i < 120; i++) await writeLegacy(session(`run-m${i}`));
    const other = new SessionStore({ homeDir: home });
    // Uma gravação comum converte no máximo um lote, e a listagem já enxerga tudo.
    await other.save(session("run-novo"));
    expect((await files()).filter((f) => f.endsWith(".json"))).toHaveLength(70);
    const [report] = await Promise.all([
      new SessionStore({ homeDir: home }).migrateLegacy(),
      other.save(session("run-novo2")).then(async () => expect(await other.list({ all: true })).toHaveLength(122)),
    ]);
    expect(report.failed).toEqual([]);
    expect((await files()).filter((f) => f.endsWith(".json"))).toEqual([]);
    expect(await other.list({ all: true })).toHaveLength(122);
  });

  it("o doctor informa a conversão pendente sem alterar arquivos", async () => {
    await writeLegacy(session("run-a1"));
    const harness = createHarness({ homeDir: home, workingDirectory: home, mock: true });
    const check = async () => (await runDoctor({ ...harness, workingDirectory: home, mock: true }))
      .checks.find((c) => c.id === "sessions.store");
    expect(await check()).toMatchObject({ status: "ok", message: expect.stringContaining("devx history migrate") });
    expect(await files()).toEqual(["run-a1.json"]);
    await writeFile(path.join(dir, "run-ruim.json"), "{");
    expect((await check())?.status).toBe("warn");
  });
});

describe("índice depois da conversão", () => {
  const usual = async (count: number) => {
    const store = new SessionStore({ homeDir: home });
    for (let i = 0; i < count; i++) await writeLegacy(session(`run-i${i}`, { status: "running" }));
    while (await store.list({ all: true }) && (await files()).some((name) => name.endsWith(".json")));
    return store;
  };
  /** Uma versão antiga ainda aberta termina a execução e deixa uma worktree com alterações. */
  const finish = async (runId: string) => {
    const worktreePath = path.join(home, `wt-${runId}`);
    await mkdir(worktreePath);
    await writeLegacy(session(runId, { status: "completed", durationMs: 9, worktree: {
      enabled: true, originalRoot: home, worktreePath, branch: `devx/${runId}`, baseCommit: "a", headCommit: "a", status: "kept", checkpoints: [],
    } }));
  };

  it.each([1, 55])("mostra o estado convertido e preserva a worktree na limpeza (%i sessões)", async (count) => {
    const store = await usual(count);
    for (let i = 0; i < count; i++) await finish(`run-i${i}`);
    expect((await store.migrateLegacy()).migrated).toHaveLength(count);
    expect(await store.list({ all: true, status: "completed" })).toHaveLength(count);
    const pruned = await store.prune({ all: true });
    expect(pruned.removed).toEqual([]);
    expect(pruned.keptWorktrees).toHaveLength(count);
  });

  it("não reaproveita o índice se a conversão automática para antes de publicá-lo", async () => {
    const store = await usual(3);
    await finish("run-i1");
    // A exclusão converte os registros pendentes e falha sem gravar o índice.
    await expect(store.delete("run-inexistente")).rejects.toThrow(/não encontrada/);
    expect(await files()).not.toContain("run-i1.json");
    expect((await store.prune({ all: true })).keptWorktrees.map((s) => s.runId)).toEqual(["run-i1"]);
  });
});

describe("queda em qualquer operação de disco", () => {
  const ids = ["run-a1", "run-b2", "run-c3"];
  // Criada durante o teste, quando `home` já existe.
  const updated = () => session("run-b2", { status: "completed" });
  const scenarios: Array<{ name: string; legacy: boolean; run: (store: SessionStore) => Promise<unknown>; may: Record<string, Array<string | undefined>> }> = [
    { name: "conversão", legacy: true, run: (s) => s.migrateLegacy(), may: {} },
    { name: "gravação sobre legado", legacy: true, run: (s) => s.save(updated()), may: { "run-b2": ["failed", "completed"] } },
    { name: "atualização", legacy: false, run: (s) => s.save(updated()), may: { "run-b2": ["failed", "completed"] } },
    { name: "sessão nova", legacy: false, run: (s) => s.save(session("run-d4")), may: { "run-d4": [undefined, "failed"] } },
    { name: "exclusão", legacy: false, run: (s) => s.delete("run-b2"), may: { "run-b2": ["failed", undefined] } },
    { name: "limpeza", legacy: true, run: (s) => s.prune({ all: true }), may: Object.fromEntries(ids.map((id) => [id, ["failed", undefined]])) },
  ];

  it.each(scenarios)("$name: nenhuma sessão é perdida ou corrompida", async ({ legacy, run, may }) => {
    let points = 0;
    for (let at = 1; ; at++) {
      await rm(dir, { recursive: true, force: true });
      await mkdir(dir, { recursive: true });
      if (legacy) for (const id of ids) await writeLegacy(session(id));
      else for (const id of ids) await new SessionStore({ homeDir: home }).save(session(id));

      crash.count = 0;
      crash.at = at;
      const error = await run(new SessionStore({ homeDir: home })).then(() => undefined, (e: Error) => e);
      const finished = crash.count < at;
      if (finished) expect(error).toBeUndefined();
      crash.at = Infinity;
      // A queda simulada mantém este processo vivo. Com o dono encerrado, o devx descartaria a trava pelo PID.
      await rm(path.join(dir, ".sessions.lock"), { force: true });

      const store = new SessionStore({ homeDir: home });
      const listed = new Map((await store.list({ all: true })).map((s) => [s.runId, s.status as string]));
      for (const id of new Set([...ids, ...Object.keys(may)])) {
        const status = (await store.get(id))?.status;
        expect(may[id] ?? ["failed"], `ponto ${at}, ${id}`).toContain(status);
        expect(listed.get(id), `índice no ponto ${at}, ${id}`).toBe(status);
      }
      expect((await files()).filter((f) => f.endsWith(".json"))).toEqual([]);
      if (finished) break;
      points++;
    }
    expect(points).toBeGreaterThan(3);
  });
});

describe("cassettes", () => {
  it("grava uma linha por etapa, converte o formato antigo sem perdas e reproduz ambos", async () => {
    const run = async (runtime: RecordReplayRuntime) => {
      const harness = createHarness({ homeDir: home, workingDirectory: home, sessionStore: null, runtime });
      const state = await harness.engine.run({ task: "Corrigir", workingDirectory: home, workflowId: "quick-fix", autoApprove: true });
      await runtime.stop();
      return state.stageResults.map(({ stageId, status, output }) => ({ stageId, status, output }));
    };
    const current = path.join(home, "novo.jsonl");
    const recorded = await run(new RecordReplayRuntime({ mode: "record", cassettePath: current, innerRuntime: new MockAgentRuntime({ defaultDelayMs: 0 }) }));
    const raw = await readFile(current, "utf8");
    const cassette = parseCassette(raw);
    expect(raw.trimEnd().split("\n")).toHaveLength(cassette.interactions.length + 2);

    const legacy = path.join(home, "antigo.json");
    await writeFile(legacy, JSON.stringify(cassette, null, 2));
    const { target } = await migrateCassette(legacy);
    expect(target).toBe(path.join(home, "antigo.jsonl"));
    expect(await readFile(target, "utf8")).toBe(raw);
    for (const cassettePath of [current, legacy, target]) {
      expect(await run(new RecordReplayRuntime({ mode: "replay", cassettePath }))).toEqual(recorded);
    }
    await expect(migrateCassette(legacy)).rejects.toThrow(/já existe/);
    await expect(migrateCassette(target)).rejects.toThrow(/já está em JSON Lines/);
    await writeFile(current, raw.slice(0, raw.lastIndexOf('{"type":"end"')));
    await expect(run(new RecordReplayRuntime({ mode: "replay", cassettePath: current }))).rejects.toThrow(/incompleto/);
  });
});

it("devx history migrate verifica, converte sessões e cassettes e sinaliza falhas", async () => {
  vi.spyOn(os, "homedir").mockReturnValue(home);
  const out: string[] = [];
  vi.spyOn(console, "log").mockImplementation((text) => { out.push(String(text)); });
  vi.spyOn(console, "error").mockImplementation((text) => { out.push(String(text)); });
  const cli = async (...args: string[]) => {
    out.length = 0;
    return { code: await runCli(["history", "migrate", ...args]), text: out.join("\n") };
  };
  await writeLegacy(session("run-a1"));
  expect(await cli("--dry-run")).toMatchObject({ code: 0, text: expect.stringContaining("Nenhum arquivo foi alterado") });
  expect(await files()).toEqual(["run-a1.json"]);
  const done = await cli("--json");
  expect(JSON.parse(done.text)).toEqual({ dryRun: false, migrated: ["run-a1"], failed: [] });
  expect(await cli()).toEqual({ code: 0, text: "Nenhuma sessão em JSON para converter." });

  const cassette = path.join(home, "c.json");
  await writeFile(cassette, JSON.stringify({ version: 1, recordedAt: "", interactions: [] }));
  const mixed = await cli(cassette, path.join(home, "ausente.json"));
  expect(mixed.code).toBe(1);
  expect(mixed.text).toContain(path.join(home, "c.jsonl"));
  expect(mixed.text).toContain("ausente.json");
  expect(await readFile(cassette, "utf8")).toContain('"version":1');
});
