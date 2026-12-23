import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  MockAgentRuntime,
  RecordReplayRuntime,
  parseCassette,
  serializeCassette,
  createHarness,
  type AgentRuntime,
  type HarnessEvent,
  type StageRunRequest,
} from "../../src/index.js";

const REPO_ROOT = process.cwd();

describe("Record & Replay cassette testing harness", () => {
  it("records a workflow execution to disk and replays it offline identically in milliseconds", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "devx-cassette-"));
    const cassettePath = path.join(tmpDir, "quick-fix.cassette.jsonl");

    try {
      // 1. Record pass (in real use, innerRuntime is CopilotSdkRuntime)
      const sourceRuntime = new MockAgentRuntime({
        scripts: {
          implement: {
            chunks: ["Patching ", "target file..."],
            invokeSkills: ["repo-analysis"],
            tools: [{ name: "edit", argsSummary: "README.md" }],
          },
          test: {
            output: "STATUS: PASS - all checks green",
          },
          review: {
            output: "Approved cleanly.",
          },
        },
      });

      const recorder = new RecordReplayRuntime({
        mode: "record",
        cassettePath,
        innerRuntime: sourceRuntime,
      });

      const recordHarness = createHarness({
        workingDirectory: REPO_ROOT,
        runtime: recorder,
      });

      const recordedEvents: HarnessEvent[] = [];
      recordHarness.engine.subscribe((event) => recordedEvents.push(event));
      const recordedState = await recordHarness.engine.run({
        task: "Fix typo in README",
        workflowId: "quick-fix",
        workingDirectory: REPO_ROOT,
        autoApprove: true,
      });
      expect(recordedState.status).toBe("completed");

      // A duplicate in a historical cassette must not reach subscribers twice.
      const cassette = parseCassette(await readFile(cassettePath, "utf8"));
      const events: HarnessEvent[] = cassette.interactions[0].events;
      events.push(events.find((event) => event.type === "usage.recorded")!);
      await writeFile(cassettePath, serializeCassette(cassette));

      // 2. Replay pass (100% offline, zero LLM calls, deterministic events)
      const replayer = new RecordReplayRuntime({
        mode: "replay",
        cassettePath,
      });

      const replayHarness = createHarness({
        workingDirectory: REPO_ROOT,
        runtime: replayer,
      });

      const replayedEvents: HarnessEvent[] = [];
      replayHarness.engine.subscribe((e) => replayedEvents.push(e));

      const t0 = Date.now();
      const replayedState = await replayHarness.engine.run({
        task: "Fix typo in README",
        workflowId: "quick-fix",
        workingDirectory: REPO_ROOT,
        autoApprove: true,
      });
      const elapsedMs = Date.now() - t0;

      expect(replayedState.status).toBe("completed");
      const usage = (events: HarnessEvent[]) => events.filter((event) => event.type === "usage.recorded");
      expect(usage(recordedEvents)).toHaveLength(3);
      expect(usage(replayedEvents)).toEqual(usage(recordedEvents));
      expect(replayedState.usage).toEqual(recordedState.usage);
      expect(replayedState.usage?.calls).toBe(3);
      expect(replayedState.artifacts).toEqual(recordedState.artifacts);
      expect(replayHarness.skillRegistry.getLoadedIds()).toContain("repo-analysis");
      expect(replayedEvents.some((e) => e.type === "skill.invoked")).toBe(true);
      expect(replayedEvents.some((e) => e.type === "tool.started")).toBe(true);
      expect(elapsedMs).toBeLessThan(1000);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});

it("uma consulta de modelos não sobrescreve uma gravação preexistente", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "devx-cassette-"));
  try {
    const cassettePath = path.join(dir, "original.jsonl");
    await writeFile(cassettePath, "original");
    const runtime = new RecordReplayRuntime({ mode: "record", cassettePath, innerRuntime: new MockAgentRuntime() });
    await runtime.listModels();
    await runtime.stop();
    expect(await readFile(cassettePath, "utf8")).toBe("original");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("grava o cassette e conclui a execução mesmo se o SDK falhar ao encerrar", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "devx-cassette-"));
  try {
    const cassettePath = path.join(dir, "gravacao.jsonl");
    const innerRuntime = Object.assign(new MockAgentRuntime(), {
      stop: async () => { throw new AggregateError([new Error("runtime.shutdown timed out")], "Erro ao encerrar."); },
    });
    const { engine } = createHarness({
      workingDirectory: REPO_ROOT, homeDir: dir,
      runtime: new RecordReplayRuntime({ mode: "record", cassettePath, innerRuntime }),
    });
    const avisos: string[] = [];
    engine.subscribe(event => { if (event.type === "runtime.warning") avisos.push(event.message); });
    const options = { task: "teste", workflowId: "quick-fix", workingDirectory: REPO_ROOT, autoApprove: true };
    expect((await engine.run(options)).status).toBe("completed");
    expect(avisos).toEqual([expect.stringContaining("runtime.shutdown timed out")]);
    expect(parseCassette(await readFile(cassettePath, "utf8")).interactions).toHaveLength(3);

    // O aviso também diz quando o próprio cassette não pôde ser gravado.
    const bloqueado = createHarness({
      workingDirectory: REPO_ROOT, homeDir: dir,
      runtime: new RecordReplayRuntime({ mode: "record", cassettePath: path.join(cassettePath, "x.jsonl"), innerRuntime: new MockAgentRuntime() }),
    }).engine;
    avisos.length = 0;
    bloqueado.subscribe(event => { if (event.type === "runtime.warning") avisos.push(event.message); });
    expect((await bloqueado.run(options)).status).toBe("completed");
    expect(avisos).toEqual([expect.stringContaining("Não foi possível gravar o cassette")]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("reproduz a gravação de um workflow cujo ID lembra uma chave e mantém o texto livre oculto", async () => {
  const id = "sk-pagamentos-servico-backend";
  const dir = await mkdtemp(path.join(os.tmpdir(), "devx-cassette-"));
  try {
    const cassettePath = path.join(dir, "c.jsonl");
    await writeFile(path.join(dir, "fluxo.toml"),
      `id = "${id}"\nname = "Fluxo"\ndescription = "d"\nversion = "1"\n[[stages]]\nid = "${id}"\ntitle = "Etapa"\nagent = "developer"\nprompt_template = "{{task}}"\n`);
    const run = (runtime: RecordReplayRuntime) => createHarness({ workingDirectory: dir, workflowDirs: [dir], sessionStore: null, runtime })
      .engine.run({ task: "Teste", workingDirectory: dir, workflowId: id, autoApprove: true });
    const innerRuntime = new MockAgentRuntime({ defaultDelayMs: 0, scripts: { [id]: { output: `Use ${id}` } } });
    expect((await run(new RecordReplayRuntime({ mode: "record", cassettePath, innerRuntime }))).status).toBe("completed");
    const replayed = await run(new RecordReplayRuntime({ mode: "replay", cassettePath }));
    expect(replayed.stageResults).toMatchObject([{ stageId: id, status: "passed", output: "Use [REDACTED]" }]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("reproduz formulários e skills de uma etapa cujo ID lembra uma chave", async () => {
  const id = "sk-pagamentos-servico-backend";
  const dir = await mkdtemp(path.join(os.tmpdir(), "devx-cassette-"));
  try {
    const cassettePath = path.join(dir, "c.jsonl");
    const lidas: string[] = [];
    const request = {
      workflowId: id, stageId: id, attempt: 1, agent: { id }, requiredSkills: [], askUser: true, askUserMode: "elicitation",
      emit: () => {}, skillProvider: { listSkills: async () => [], readSkill: async (name: string) => { lidas.push(name); return ""; } },
      onElicitationRequest: async () => ({ action: "accept", content: { ok: true } }),
    } as unknown as StageRunRequest;
    const innerRuntime = {
      name: "interno",
      executeStage: async (req: StageRunRequest) => {
        for (const message of ["Um?", "Dois?"]) {
          await req.onElicitationRequest!({ message, requestedSchema: { type: "object", properties: { ok: { type: "boolean" } } } });
        }
        req.emit({ type: "skill.invoked", timestamp: "2026-12-18T10:00:00.000Z", stageId: id, skillName: id, trigger: "t" });
        return { status: "passed", output: "ok" };
      },
    } as unknown as AgentRuntime;
    const record = new RecordReplayRuntime({ mode: "record", cassettePath, innerRuntime });
    await record.start();
    await record.executeStage(request);
    await record.stop();
    const replayed = await new RecordReplayRuntime({ mode: "replay", cassettePath }).executeStage(request);
    expect(replayed.userInputs?.map(item => item.id)).toEqual([`${id}-el1`, `${id}-el2`]);
    expect(lidas).toEqual([id]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
