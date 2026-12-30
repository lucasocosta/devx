import { mkdir, mkdtemp, readFile, readdir, stat, symlink, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MockAgentRuntime,
  SESSION_JSONL,
  SessionStore,
  buildResumePlan,
  computeResumePoint,
  formatSessionDetailCli,
  isSimulatedRuntime,
  createEmptyUsageMetrics,
  createHarness,
  decodeJsonl,
  encodeJsonl,
  mergeUsageMetrics,
  type SessionRecord,
} from "../../src/index.js";
import { withFileLock } from "../../src/core/file-lock.js";

const INDEX_LAYOUT = { kind: "index", fields: ["sessions"] };
const readIndex = (raw: string) => (decodeJsonl(raw, INDEX_LAYOUT) as { sessions: unknown[] }).sessions;

let tmpHome: string;
let projectA: string;
let projectB: string;

beforeEach(async () => {
  tmpHome = await mkdtemp(path.join(os.tmpdir(), "devx-sessions-home-"));
  projectA = await mkdtemp(path.join(os.tmpdir(), "devx-sessions-proj-a-"));
  projectB = await mkdtemp(path.join(os.tmpdir(), "devx-sessions-proj-b-"));
});

afterEach(async () => {
  await rm(tmpHome, { recursive: true, force: true });
  await rm(projectA, { recursive: true, force: true });
  await rm(projectB, { recursive: true, force: true });
});

function makeSyntheticSession(overrides: Partial<SessionRecord>): SessionRecord {
  const baseUsage = {
    aiCredits: 0.12,
    aiCreditsReportedCalls: 2,
    aiCreditsStatus: "complete" as const,
    premiumCost: 0,
    inputTokens: 1500,
    outputTokens: 600,
    cacheReadTokens: 200,
    reasoningTokens: 0,
    calls: 2,
  };
  return {
    version: 1,
    runId: "run-1111aaaa",
    workingDirectory: projectA,
    task: "Implementar cache de consultas",
    workflowId: "feature",
    workflowName: "Entrega de Funcionalidade",
    complexity: "standard",
    runtimeName: "copilot-sdk",
    simulated: false,
    sandboxKind: "local",
    status: "completed",
    startedAt: "2026-12-18T10:00:00.000Z",
    finishedAt: "2026-12-18T10:01:30.000Z",
    durationMs: 90_000,
    usage: baseUsage,
    modelsUsed: ["claude-sonnet-4.5"],
    usageByModel: { "claude-sonnet-4.5": baseUsage },
    stages: [
      { id: "plan", title: "Analisar e Planejar", agent: "planner", gate: "approval", status: "completed", durationMs: 20_000 },
      { id: "implement", title: "Implementar", agent: "developer", gate: "none", status: "completed", durationMs: 70_000 },
    ],
    stageRuns: [],
    timeline: [],
    artifacts: {},
    artifactRecords: {},
    loadedAgents: ["planner", "developer"],
    loadedSkills: ["repo-analysis"],
    interventions: [],
    decisions: [],
    ...overrides,
  };
}

describe("SessionStore, metrics aggregation, and resume plans", () => {
  it("merges UsageMetrics accurately across complete, partial, and unavailable records", () => {
    const empty = createEmptyUsageMetrics();
    const complete = {
      aiCredits: 0.1,
      aiCreditsReportedCalls: 2,
      aiCreditsStatus: "complete" as const,
      premiumCost: 1,
      inputTokens: 1000,
      outputTokens: 500,
      cacheReadTokens: 100,
      reasoningTokens: 50,
      calls: 2,
    };
    const unavailable = {
      aiCredits: 0,
      aiCreditsReportedCalls: 0,
      aiCreditsStatus: "unavailable" as const,
      premiumCost: 0.5,
      inputTokens: 400,
      outputTokens: 200,
      cacheReadTokens: 0,
      reasoningTokens: 0,
      calls: 1,
    };

    expect(mergeUsageMetrics(empty, complete)).toEqual(complete);
    const merged = mergeUsageMetrics(complete, unavailable);
    expect(merged.aiCreditsStatus).toBe("partial");
    expect(merged.aiCredits).toBeCloseTo(0.1);
    expect(merged.aiCreditsReportedCalls).toBe(2);
    expect(merged.calls).toBe(3);
    expect(merged.inputTokens).toBe(1400);
    expect(merged.outputTokens).toBe(700);
    expect(merged.premiumCost).toBeCloseTo(1.5);
    expect(mergeUsageMetrics(complete, complete).aiCreditsStatus).toBe("complete");
    expect(mergeUsageMetrics(unavailable, unavailable).aiCreditsStatus).toBe("unavailable");
    expect(mergeUsageMetrics({ ...complete, aiCreditsStatus: "partial" }, complete).aiCreditsStatus).toBe("partial");
  });

  it("records full workflow execution metrics, steps, tools, interventions, and artifacts automatically", async () => {
    const store = new SessionStore({ homeDir: tmpHome });
    const runtime = new MockAgentRuntime({
      defaultDelayMs: 0,
      scripts: {
        plan: {
          output: "## Plano\nCriar endpoint /health",
          aiCredits: 0.025,
          inputTokens: 800,
          outputTokens: 250,
          tools: [
            { name: "view", argsSummary: "src/server.ts", resultSummary: "120 linhas" },
            { name: "grep", argsSummary: "health", resultSummary: "0 resultados" },
          ],
          contextWindow: { currentTokens: 12000, tokenLimit: 200000 },
        },
        implement: {
          output: "Endpoint /health implementado.",
          aiCredits: 0.04,
          inputTokens: 1200,
          outputTokens: 400,
          tools: [
            {
              name: "edit",
              argsSummary: "src/server.ts",
              fileEdits: [{ kind: "edit", path: "src/server.ts" }],
            },
          ],
        },
        test: { output: "Todos os testes passaram.", aiCredits: 0.015, inputTokens: 600, outputTokens: 180 },
        review: { output: "Revisão aprovada.", aiCredits: 0.01, inputTokens: 500, outputTokens: 150 },
      },
    });
    const harness = createHarness({
      workingDirectory: projectA,
      homeDir: tmpHome,
      sessionStore: store,
      runtime,
    });

    const state = await harness.engine.run({
      task: "Adicionar endpoint de healthcheck",
      workingDirectory: projectA,
      workflowId: "feature",
      autoApprove: true,
    });

    expect(state.status).toBe("completed");

    const listed = await store.list({ workingDirectory: projectA });
    expect(listed).toHaveLength(1);
    expect(listed[0]!.runId).toBe(state.runId);
    expect(listed[0]!.status).toBe("completed");
    expect(listed[0]!.simulated).toBe(true);
    expect(listed[0]!.completedStages).toBe(4);
    expect(listed[0]!.totalStages).toBe(4);
    expect(listed[0]!.usage.aiCredits).toBeCloseTo(0.09);
    expect(listed[0]!.usage.calls).toBe(4);
    expect(listed[0]!.toolCalls).toBeGreaterThan(0);

    // Prefix resolution works both with and without "run-" prefix
    const shortPrefix = state.runId.slice(4, 8);
    const loaded = await store.get(shortPrefix);
    expect(loaded).toBeDefined();
    expect(loaded!.runId).toBe(state.runId);
    expect(loaded!.stageRuns.filter((s) => !s.parentStageKey)).toHaveLength(4);
    expect(loaded!.stageRuns[0]!.tools.length).toBeGreaterThan(0);
    expect(loaded!.stageRuns[0]!.usage.aiCredits).toBeCloseTo(0.025);
    expect(loaded!.loadedAgents).toContain("planner");
    expect(loaded!.loadedSkills.length).toBeGreaterThan(0);
    expect(loaded!.resumePoint).toBeUndefined();
  });

  it("filters sessions by project, status, workflow, rebuilds corrupted index, and computes stats", async () => {
    const store = new SessionStore({ homeDir: tmpHome });
    await store.save(
      makeSyntheticSession({
        runId: "run-aaaa1111",
        workingDirectory: projectA,
        workflowId: "feature",
        status: "completed",
        startedAt: "2026-12-17T10:00:00.000Z",
        durationMs: 60_000,
      }),
    );
    await store.save(
      makeSyntheticSession({
        runId: "run-bbbb2222",
        workingDirectory: projectA,
        workflowId: "quick-fix",
        workflowName: "Correção Rápida",
        status: "failed",
        startedAt: "2026-12-18T11:00:00.000Z",
        durationMs: 30_000,
        stages: [
          { id: "fix", title: "Corrigir", agent: "developer", gate: "none", status: "failed" },
        ],
      }),
    );
    await store.save(
      makeSyntheticSession({
        runId: "run-cccc3333",
        workingDirectory: projectA,
        runtimeName: "mock",
        simulated: true,
        status: "completed",
        startedAt: "2026-12-18T12:00:00.000Z",
      }),
    );
    await store.save(
      makeSyntheticSession({
        runId: "run-dddd4444",
        workingDirectory: projectB,
        workflowId: "sdd",
        workflowName: "SDD",
        status: "completed",
        startedAt: "2026-12-18T13:00:00.000Z",
      }),
    );

    // Project filter
    const projAList = await store.list({ workingDirectory: projectA });
    expect(projAList.map((s) => s.runId)).toEqual(["run-cccc3333", "run-bbbb2222", "run-aaaa1111"]);

    // Global list
    const allList = await store.list({ all: true });
    expect(allList).toHaveLength(4);

    // Stats exclude simulated runs by default
    const projAStats = await store.stats({ workingDirectory: projectA });
    expect(projAStats.totalSessions).toBe(2);
    expect(projAStats.excludedSimulatedCount).toBe(1);
    expect(projAStats.successRate).toBe(50);
    expect(projAStats.usage.aiCredits).toBeCloseTo(0.24);
    expect(projAStats.byWorkflow).toHaveLength(2);
    expect(projAStats.byModel[0]!.model).toBe("claude-sonnet-4.5");

    // Include simulated
    const withSim = await store.stats({ workingDirectory: projectA, includeSimulated: true });
    expect(withSim.totalSessions).toBe(3);
    expect(withSim.excludedSimulatedCount).toBe(0);

    // Corrupt index.jsonl and verify self-healing rebuild
    await writeFile(path.join(store.sessionsDir, "index.jsonl"), "{ invalid json", "utf8");
    const recovered = await store.list({ all: true });
    expect(recovered).toHaveLength(4);

    // Delete & prune
    await store.delete("run-cccc3333");
    expect((await store.list({ workingDirectory: projectA })).length).toBe(2);

    const pruned = await store.prune({ workingDirectory: projectA, keep: 1 });
    expect(pruned.removed.map((r) => r.runId)).toEqual(["run-aaaa1111"]);
    expect((await store.list({ workingDirectory: projectA })).map((s) => s.runId)).toEqual(["run-bbbb2222"]);
    // Project B untouched
    expect((await store.list({ workingDirectory: projectB })).map((s) => s.runId)).toEqual(["run-dddd4444"]);
  });

  it("builds a resume plan from a failed session and executes from the failed stage reusing artifacts", async () => {
    const store = new SessionStore({ homeDir: tmpHome });

    // 1. Run fails on `test` stage after `plan` and `implement` succeed
    const failingRuntime = new MockAgentRuntime({
      defaultDelayMs: 0,
      scripts: {
        plan: { output: "## Plano\nImplementar parser CSV" },
        implement: { output: "Parser CSV implementado com sucesso." },
        "test#1": { status: "failed", output: "Falha no teste unitário", error: "AssertionError: expected 2 to be 3" },
        "test#2": { status: "failed", output: "Falha persistente", error: "AssertionError: expected 2 to be 3" },
        "test#3": { status: "failed", output: "Falha persistente 3", error: "AssertionError: expected 2 to be 3" },
      },
    });
    const harness1 = createHarness({
      workingDirectory: projectA,
      homeDir: tmpHome,
      sessionStore: store,
      runtime: failingRuntime,
    });

    const failedState = await harness1.engine.run({
      task: "Criar parser CSV robusto",
      workingDirectory: projectA,
      workflowId: "feature",
      autoApprove: true,
    });
    expect(failedState.status).toBe("failed");

    const failedSession = await store.get(failedState.runId);
    expect(failedSession).toBeDefined();
    expect(failedSession!.status).toBe("failed");
    expect(failedSession!.resumePoint?.fromStage).toBe("test");

    // 2. Build resume plan (continua in-place na mesma run por padrão)
    const plan = await buildResumePlan(failedSession!);
    expect(plan.fromStage).toBe("test");
    expect(plan.workflowId).toBe("feature");
    expect(plan.continueInPlace).toBe(true);
    expect(plan.continueRunId).toBe(failedState.runId);
    expect(plan.resumedFromRunId).toBeUndefined();
    expect(Object.keys(plan.initialArtifacts)).toContain("plan");
    expect(Object.keys(plan.initialArtifacts)).toContain("implementation");

    // 3. Resume on a new runtime and verify earlier stages remain completed in-place
    const executedStages: string[] = [];
    const resumeRuntime = new MockAgentRuntime({
      defaultDelayMs: 0,
      scripts: {
        test: { output: "Testes CSV passaram 100%." },
        review: { output: "Revisão aprovada." },
      },
    });
    const harness2 = createHarness({
      workingDirectory: projectA,
      homeDir: tmpHome,
      sessionStore: store,
      runtime: resumeRuntime,
    });
    harness2.engine.subscribe((ev) => {
      if (ev.type === "stage.started" && !ev.parentStageKey) executedStages.push(ev.stageId);
    });

    const resumedState = await harness2.engine.run({
      ...plan,
      autoApprove: true,
    });

    expect(resumedState.status).toBe("completed");
    expect(resumedState.runId).toBe(failedState.runId);
    expect(resumedState.resumeCount).toBe(1);
    expect(resumedState.stageStatuses.plan).toBe("completed");
    expect(resumedState.stageStatuses.implement).toBe("completed");
    expect(executedStages).toEqual(["test", "review"]);

    const allSessions = await store.list({ workingDirectory: projectA });
    expect(allSessions).toHaveLength(1);
    const savedResumed = await store.get(resumedState.runId);
    expect(savedResumed?.runId).toBe(failedState.runId);
    expect(savedResumed?.resumeCount).toBe(1);
    expect(savedResumed?.status).toBe("completed");

    // Attempting to resume a completed session without --from-stage gives a clear error; with --from-stage forks a new run
    await expect(buildResumePlan(savedResumed!)).rejects.toThrow(/já foi concluída/i);
    const forkPlan = await buildResumePlan(savedResumed!, { fromStage: "review" });
    expect(forkPlan.continueInPlace).toBe(false);
    expect(forkPlan.continueRunId).toBeUndefined();
    expect(forkPlan.resumedFromRunId).toBe(failedState.runId);
  });

  it("prefers updated workspace artifact files on disk when building a resume plan", async () => {
    const store = new SessionStore({ homeDir: tmpHome });
    const specRel = ".devx/specs/demo/spec.md";
    const specAbs = path.join(projectA, specRel);
    await writeFile(path.join(projectA, "placeholder.txt"), "ok", "utf8");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(path.dirname(specAbs), { recursive: true });
    await writeFile(specAbs, "# Spec editada manualmente\n\n## Requisitos\nNovo requisito", "utf8");

    const session = makeSyntheticSession({
      runId: "run-disk1234",
      status: "aborted",
      workflowId: "sdd",
      stages: [
        { id: "spec", title: "Especificar", agent: "planner", gate: "approval", status: "completed" },
        { id: "plan", title: "Planejar", agent: "architect", gate: "approval", status: "pending" },
      ],
      artifactRecords: {
        spec: {
          key: "spec",
          content: "# Spec antiga no snapshot",
          path: specAbs,
          relativePath: specRel,
          stageId: "spec",
          source: "stage-file",
        },
        captureOnly: {
          key: "captureOnly",
          content: "Resumo em memória",
          stageId: "spec",
          source: "stage-capture",
        },
      },
    });
    await store.save(session);

    const plan = await buildResumePlan(session);
    expect(plan.fromStage).toBe("plan");
    expect(plan.initialArtifacts.spec).toEqual({ path: specRel });
    expect(plan.initialArtifacts.captureOnly).toEqual({ content: "Resumo em memória" });
  });
});

it("serializa instâncias, repara o índice e rejeita IDs inseguros, vazios ou ambíguos", async () => {
  const store = new SessionStore({ homeDir: tmpHome });
  const index = path.join(store.sessionsDir, "index.jsonl");
  await Promise.all(["run-abc1", "run-abc2", "run-abc3"].map((runId) =>
    new SessionStore({ homeDir: tmpHome }).save(makeSyntheticSession({ runId })),
  ));
  expect(readIndex(await readFile(index, "utf8"))).toHaveLength(3);
  for (const runId of ["index", "INDEX", "../fora", "a/b"]) {
    await expect(store.save(makeSyntheticSession({ runId }))).rejects.toThrow();
  }
  await expect(store.delete("abc")).rejects.toThrow(/ambíguo/);
  await expect(store.get("abc")).rejects.toThrow(/ambíguo/);
  expect(await store.get("inexistente")).toBeUndefined();
  await writeFile(index, encodeJsonl({ version: 1, sessions: [null] }, INDEX_LAYOUT));
  if (process.platform !== "win32") {
    await symlink(path.join(store.sessionsDir, "run-abc1.jsonl"), path.join(store.sessionsDir, "run-link.jsonl"));
  }
  expect(await store.list()).toHaveLength(3);
  expect(readIndex(await readFile(index, "utf8"))).toHaveLength(3);
  if (process.platform !== "win32") expect(await store.get("run-link")).toBeUndefined();
  await store.prune({ keep: 1 });
  await expect(store.delete(" ")).rejects.toThrow(/ID/);
  expect(await store.list()).toHaveLength(1);
});

describe("arquivos temporários de gravações interrompidas", () => {
  const id = "5c30e1ed-7879-4c22-9114-88e82bb4ec85";
  const leftovers = [`run-morta.jsonl.${id}.tmp`, `run-morta.json.${id}.tmp`, `index.jsonl.${id}.tmp`, `.index-dirty.${id}.tmp`];
  const others = ["notas.tmp", `notas.txt.${id}.tmp`, `run-morta.jsonl.${id}.tmp.bak`, "run-morta.jsonl.copia.tmp"];

  async function interrupted() {
    const store = new SessionStore({ homeDir: tmpHome });
    await store.save(makeSyntheticSession({ runId: "run-abc1" }));
    await store.save(makeSyntheticSession({ runId: "run-abc2" }));
    for (const name of [...leftovers, ...others]) await writeFile(path.join(store.sessionsDir, name), "conteúdo da sessão");
    await mkdir(path.join(store.sessionsDir, `run-pasta.jsonl.${id}.tmp`));
    return store;
  }
  const temporary = async (store: SessionStore) =>
    (await readdir(store.sessionsDir)).filter(name => name.includes(".tmp") && !name.startsWith("run-pasta")).sort();

  it.each([
    ["delete", (store: SessionStore) => store.delete("run-abc1")],
    ["prune", (store: SessionStore) => store.prune({ all: true })],
    ["save", (store: SessionStore) => store.save(makeSyntheticSession({ runId: "run-abc3" }))],
  ] as const)("%s remove só os do devx", async (_name, operation) => {
    const store = await interrupted();
    await operation(store);
    expect(await temporary(store)).toEqual([...others].sort());
    expect(await readdir(store.sessionsDir)).toContain(`run-pasta.jsonl.${id}.tmp`);
  });

  it("não toca em arquivos enquanto outra gravação tem a trava", async () => {
    const store = await interrupted();
    let pruned: Promise<unknown> | undefined;
    await withFileLock(path.join(store.sessionsDir, ".sessions.lock"), "histórico", async () => {
      pruned = store.prune({ all: true });
      await new SessionStore({ homeDir: tmpHome }).list();
      await new Promise(resolve => setTimeout(resolve, 150));
      expect(await temporary(store)).toEqual([...leftovers, ...others].sort());
    });
    await pruned;
    expect(await temporary(store)).toEqual([...others].sort());
  });

  it("gravações simultâneas não removem o temporário uma da outra", async () => {
    const runIds = Array.from({ length: 12 }, (_, index) => `run-par${index}`);
    await Promise.all(runIds.map(runId => new SessionStore({ homeDir: tmpHome }).save(makeSyntheticSession({ runId }))));
    const store = new SessionStore({ homeDir: tmpHome });
    expect((await store.list()).map(item => item.runId).sort()).toEqual([...runIds].sort());
    expect(await temporary(store)).toEqual([]);
  });
});

it("recalcula a retomada e exclui artefatos posteriores e caminhos inseguros", async () => {
  await writeFile(path.join(projectB, "segredo"), "externo");
  await symlink(projectB, path.join(projectA, "link"), "junction");
  const session = makeSyntheticSession({
    status: "awaiting_approval",
    resumePoint: { fromStage: "plan", reason: "desatualizado", availableArtifacts: [] },
    artifacts: { now: "rascunho", later: "antigo", legacy: "pré-carregado" },
    artifactRecords: {
      now: { key: "now", stageId: "implement", content: "rascunho", source: "stage-capture" },
      later: { key: "later", stageId: "test", content: "antigo", source: "stage-capture" },
      spec: { key: "spec", stageId: "plan", relativePath: "link/segredo", content: "cópia", source: "stage-file" },
      other: { key: "other", path: path.join(projectB, "segredo"), content: "seguro", source: "preloaded" },
    },
  });
  session.stages[1]!.status = "awaiting_approval";
  session.stages.push({ ...session.stages[1]!, id: "test", status: "pending" });
  expect(computeResumePoint(session)?.availableArtifacts).toEqual(["spec", "other", "legacy"]);
  expect((await buildResumePlan(session)).initialArtifacts).toEqual({
    spec: { content: "cópia" }, other: { content: "seguro" }, legacy: { content: "pré-carregado" },
  });
  session.status = "completed";
  await expect(buildResumePlan(session)).rejects.toThrow(/concluída/);
  await expect(buildResumePlan(session, { fromStage: "ausente" })).rejects.toThrow(/não existe/);
  expect((await buildResumePlan(session, { fromStage: "plan" })).initialArtifacts).not.toHaveProperty("spec");
});

it("separa tentativas, sub-workflows e métricas deduplicadas e não reutiliza conteúdo truncado", async () => {
  const store = new SessionStore({ homeDir: tmpHome });
  const recorder = store.createRecorder({ workingDirectory: projectA, runtimeName: "cassette-record", sandboxKind: "local" });
  const timestamp = new Date().toISOString();
  const session = makeSyntheticSession({});
  recorder.onEvent({ ...session, type: "workflow.started", runtimeName: "cassette-record", timestamp });
  const stage = { type: "stage.started" as const, stageId: "plan", agentId: "planner", stageTitle: "Plano",
    requiredSkills: [], optionalSkills: [], subagents: [], timestamp, attempt: 1 };
  recorder.onEvent(stage);
  recorder.onEvent({ ...stage, attempt: 2 });
  const scope = { parentStageKey: "plan#2", rootStageId: "plan", callPath: "plan#2/plan#1" };
  recorder.onEvent({ ...stage, ...scope });
  for (const sourceSessionId of ["a", "a", "b"]) {
    recorder.onEvent({ ...scope, type: "usage.recorded", timestamp, stageId: "plan", agentId: "planner",
      usageId: "id", sourceSessionId, aiCreditsStatus: "complete", aiCredits: 1, model: "constructor",
      inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, reasoningTokens: 0 });
  }
  recorder.onEvent({ type: "artifact.saved", timestamp, key: "spec", source: "preloaded", content: "x".repeat(300000) });
  await recorder.flush();
  const saved = (await store.get(session.runId))!;
  expect(saved.stageRuns.map((s) => s.usage.calls)).toEqual([0, 0, 2]);
  expect(saved.usageByModel["constructor"]?.calls).toBe(2);
  expect(saved.usage.calls).toBe(2);
  expect(saved.stages[0]?.attempt).toBe(2);
  expect(saved.resumePoint?.fromStage).toBe("plan");
  expect(saved.simulated).toBe(false);
  expect(isSimulatedRuntime("cassette-replay")).toBe(true);
  expect(isSimulatedRuntime("mock-cassette-record")).toBe(true);
  await expect(buildResumePlan(saved)).rejects.toThrow(/truncado/);
  expect((await buildResumePlan(saved, { overrideKeys: ["spec"] })).loadedArtifacts).toEqual([]);
});

it("registra cancelamento com motivo personalizado e tolera falhas de persistência", async () => {
  const store = new SessionStore({ homeDir: tmpHome });
  const { engine } = createHarness({ homeDir: tmpHome, workingDirectory: projectA, sessionStore: store,
    runtime: new MockAgentRuntime({ defaultDelayMs: 0 }) });
  const opts = { task: "Teste", workflowId: "quick-fix", workingDirectory: projectA, autoApprove: true };
  await expect(engine.run({ ...opts, fromStage: "ausente" })).rejects.toThrow();
  expect(await store.list()).toHaveLength(0);
  const controller = new AbortController();
  controller.abort(new Error("interrompido"));
  await expect(engine.run({ ...opts, signal: controller.signal })).rejects.toThrow(/interrompido/);
  expect((await store.list())[0]?.status).toBe("aborted");
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  const save = vi.spyOn(store, "save").mockRejectedValue(new Error("EIO"));
  try {
    expect((await engine.run(opts)).status).toBe("completed");
    expect(warning).toHaveBeenCalledTimes(1);
  } finally {
    warning.mockRestore();
    save.mockRestore();
  }
});

it("filtra período, workflow e simulações antes de agregar e limpar", async () => {
  const store = new SessionStore({ homeDir: tmpHome });
  for (const [i, workflowId] of ["feature", "feature", "feature", "sdd"].entries()) {
    await store.save(makeSyntheticSession({ workflowId, runId: `run-t${i}`, simulated: i > 0,
      startedAt: new Date(Date.now() - i * 86400000).toISOString() }));
  }
  expect((await store.stats({ workflowId: "feature", days: 2, includeSimulated: true })).totalSessions).toBe(2);
  expect((await store.stats({ days: 2 })).excludedSimulatedCount).toBe(1);
  expect((await store.prune({ simulatedOnly: true, keep: 1 })).removed.map((s) => s.runId)).toEqual(["run-t2", "run-t3"]);
});

it("recupera a atualização interrompida e neutraliza controles do terminal na saída humana", async () => {
  const store = new SessionStore({ homeDir: tmpHome });
  const record = makeSyntheticSession({ status: "running" });
  await store.save(record);
  record.status = "completed";
  record.task = "Teste\x1b[2J";
  record.error = "\x1b]52;c;dados\x07";
  await writeFile(path.join(store.sessionsDir, ".index-dirty"), record.runId);
  await writeFile(path.join(store.sessionsDir, record.runId + ".jsonl"), encodeJsonl(record, SESSION_JSONL));
  expect((await store.list())[0]?.status).toBe("completed");
  expect(formatSessionDetailCli(record)).not.toMatch(/[\x1b\x07]/);
  expect((await store.get(record.runId))?.task).toBe(record.task);
});

it("preserves completion order and subsequent messages when reopening parallel tool calls", async () => {
  const store = new SessionStore({ homeDir: tmpHome });
  const recorder = store.createRecorder({ workingDirectory: projectA, runtimeName: "mock", sandboxKind: "local" });
  const timestamp = new Date().toISOString();
  const session = makeSyntheticSession({});
  recorder.onEvent({ ...session, type: "workflow.started", timestamp });
  const scope = { timestamp, stageId: "plan", agentId: "planner" };
  recorder.onEvent({ ...scope, type: "stage.started", stageTitle: "Plano", requiredSkills: [],
    optionalSkills: [], subagents: [], attempt: 1 });
  await recorder.flush();
  const first = { ...scope, toolCallId: "first", toolName: "view" };
  const second = { ...first, toolCallId: "second" };
  recorder.onEvent({ ...first, type: "tool.started" });
  recorder.onEvent({ ...second, type: "tool.started" });
  recorder.onEvent({ ...second, type: "tool.completed", success: true });
  recorder.onEvent({ ...first, type: "tool.completed", success: false });
  await store.save(recorder.currentRecord!);
  expect((await store.get(session.runId))?.stageRuns[0]?.lastCompletedToolId).toBe("first");

  recorder.onEvent({ ...scope, type: "agent.message", content: "Plano" });
  await store.save(recorder.currentRecord!);
  expect((await store.get(session.runId))?.stageRuns[0]).toMatchObject({
    outputSummary: "Plano", lastCompletedToolId: null,
    tools: [{ status: "error" }, { status: "ok" }],
  });
});

it("redige respostas humanas, formulários, erros e orientações no registro e no índice", async () => {
  const secret = "ghp_" + "B7a9".repeat(9);
  const store = new SessionStore({ homeDir: tmpHome });
  const timestamp = new Date().toISOString();
  const original = makeSyntheticSession({
    task: `Configure ${secret}`, error: secret,
    userInputs: [{ id: "resposta-1", timestamp, workflowId: "feature", stageId: "plan", attempt: 1,
      question: "Confirme", answer: secret, wasFreeform: true, mode: "elicitation", action: "accept",
      fields: { valor: secret, lista: [secret, "ok"], autorizado: true } }],
    interventions: [{ timestamp, message: secret, delivery: "immediate" }],
    decisions: [{ timestamp, stageId: "plan", action: "revise", feedback: secret }],
    timeline: [{ kind: "event", id: "evento-1", entryKind: "error", label: "Erro", detail: secret }],
  });
  await store.save(original);
  const raw = await readFile(path.join(store.sessionsDir, `${original.runId}.jsonl`), "utf8");
  const index = await readFile(path.join(store.sessionsDir, "index.jsonl"), "utf8");
  expect(raw + index).not.toContain(secret);
  const saved = await store.get(original.runId);
  expect(saved?.userInputs?.[0]?.answer).toBe("[REDACTED]");
  expect(saved?.userInputs?.[0]?.fields).toEqual({ valor: "[REDACTED]", lista: ["[REDACTED]", "ok"], autorizado: true });
  expect(saved?.interventions[0]?.message).toBe("[REDACTED]");
  expect(saved?.decisions[0]?.feedback).toBe("[REDACTED]");
  expect(saved?.error).toBe("[REDACTED]");
  expect(original.error).toBe(secret);
  // Simula um registro anterior à redação e a reconstrução do índice.
  await writeFile(path.join(store.sessionsDir, `${original.runId}.jsonl`), encodeJsonl(original, SESSION_JSONL));
  await rm(path.join(store.sessionsDir, "index.jsonl"));
  expect((await store.list())[0]?.task).toBe("Configure [REDACTED]");
  expect(await readFile(path.join(store.sessionsDir, "index.jsonl"), "utf8")).not.toContain(secret);
});

it("preserva identificadores e caminhos que lembram uma chave, sem deixar de redigir o texto livre", async () => {
  const id = "sk-pagamentos-servico-backend";
  const dir = path.join(projectA, id);
  await mkdir(dir);
  const store = new SessionStore({ homeDir: tmpHome });
  const usage = createEmptyUsageMetrics();
  const record = makeSyntheticSession({
    runId: `run-${id}`, resumedFromRunId: id, workingDirectory: dir, workflowId: id, status: "failed", task: `Ajuste ${id}`,
    stages: [{ id, title: id, agent: "planner", gate: "none", status: "failed" }],
    stageRuns: [{
      key: `${id}#1`, stageId: id, stageTitle: "Etapa", agentId: "planner", attempt: 1, gate: "none", status: "failed",
      callPath: `${id}#1`, startedAt: "2026-12-18T10:00:00.000Z", startedAtMs: 1, requiredSkills: [], optionalSkills: [],
      loadedSkills: [], invokedSkills: [], subagents: [], tools: [], toolCounts: { total: 0, ok: 0, error: 0 }, usage, output: id,
    }],
    timeline: [{ kind: "stage", id: "tl-1", stageKey: `${id}#1` }],
    pendingJump: { target: id, source: id, feedback: id },
    artifactRecords: { spec: { key: "spec", content: id, path: path.join(dir, "spec.md"), relativePath: `${id}/spec.md`, stageId: id, source: "stage-file" } },
    // As chaves de um formulário são livres e não protegem o valor.
    userInputs: [{ id: "r1", timestamp: "2026-12-18T10:00:00.000Z", workflowId: id, stageId: id, attempt: 1, question: "?",
      answer: id, wasFreeform: true, fields: { workingDirectory: id, branch: id, path: id } }],
    worktree: { enabled: true, originalRoot: dir, worktreePath: path.join(dir, "wt"), branch: `devx/${id}`, status: "active",
      baseCommit: "a".repeat(40), headCommit: "b".repeat(40),
      checkpoints: [{ stageId: id, stageName: id, attempt: 1, beforeCommit: "a".repeat(40), afterCommit: "b".repeat(40),
        filesChanged: 0, insertions: 0, deletions: 0, createdAt: "2026-12-18T10:00:00.000Z" }] },
  });
  await store.save(record);

  const [listed] = await store.list({ workingDirectory: dir });
  expect(listed).toMatchObject({ runId: record.runId, resumedFromRunId: id, workflowId: id, resumableFromStage: id,
    task: "Ajuste [REDACTED]",
    worktree: { originalRoot: dir, worktreePath: path.join(dir, "wt"), branch: `devx/${id}` } });
  const saved = (await store.get(record.runId))!;
  expect(saved.worktree).toEqual({ ...record.worktree, checkpoints: [{ ...record.worktree!.checkpoints[0], stageName: "[REDACTED]" }] });
  expect(saved).toMatchObject({
    workingDirectory: dir, resumePoint: { fromStage: id }, pendingJump: { target: id, source: id, feedback: "[REDACTED]" },
    stages: [{ id, title: "[REDACTED]" }], stageRuns: [{ key: `${id}#1`, stageId: id, output: "[REDACTED]" }],
    timeline: [{ stageKey: `${id}#1` }],
    artifactRecords: { spec: { ...record.artifactRecords.spec, content: "[REDACTED]" } },
    userInputs: [{ stageId: id, answer: "[REDACTED]", fields: { workingDirectory: "[REDACTED]", branch: "[REDACTED]", path: "[REDACTED]" } }],
  });
});

it("preserva os rascunhos de artefatos, os repositórios internos e os demais identificadores do registro", async () => {
  const id = "sk-pagamentos-servico-backend";
  const store = new SessionStore({ homeDir: tmpHome });
  const usage = createEmptyUsageMetrics();
  const at = "2026-12-18T10:00:00.000Z";
  const diff = { filesChanged: 1, insertions: 1, deletions: 0 };
  const record = makeSyntheticSession({
    runId: "run-rascunho", status: "failed", loadedAgents: [id], loadedSkills: [id], usageKeys: [`${id}:1`],
    stages: [{ id: "plan", title: "Plano", agent: id, gate: "none", status: "completed" },
      { id: "code", title: "Código", agent: id, gate: "none", status: "failed" }],
    stageRuns: [{
      key: "code#1", stageId: "code", stageTitle: "Código", agentId: id, attempt: 1, gate: "none", status: "failed",
      startedAt: at, startedAtMs: 1, requiredSkills: [id], optionalSkills: [id], customTools: [id], mcpServers: [id],
      loadedSkills: [{ id, trigger: "t", fromCache: false }], invokedSkills: [id], subagents: [{ name: id, displayName: "Sub", status: "ok" }],
      tools: [{ toolCallId: id, stageKey: "code#1", stageId: "code", agentId: id, toolName: "edit", mcpServer: id, status: "ok",
        startedAtMs: 1, fileEdits: [{ kind: "update", path: `/r/${id}/a.ts` }] }],
      toolCounts: { total: 1, ok: 1, error: 0 }, lastCompletedToolId: id, deliveredInputs: [id],
      forEachProgress: { total: 1, completed: 0, reused: 0, failedItemId: id },
      parallelBranches: [{ id, agentId: id, status: "passed", deliveredInputs: [id] }], usage,
    }],
    artifactRecords: { spec: { key: "spec", content: "APROVADO", relativePath: `${id}/spec.md`, stageId: "plan", source: "stage-file" } },
    draftArtifacts: [{ key: id, relativePath: `${id}/spec.md`, backupPath: `${id}/copia.md` }],
    attachments: [{ kind: "file", displayName: "a.md", relativePath: `${id}/a.md` }],
    projectContextSources: [{ relativePath: `${id}/AGENTS.md`, chars: 1, originalChars: 1, truncated: false, origin: "auto" }],
    permissionDecisions: [{ id, timestamp: at, workflowId: id, stageId: id, rootStageId: id, parentStageKey: id, attempt: 1,
      category: "read", source: "devx", target: "x", decision: "denied" }],
    worktree: { enabled: true, originalRoot: projectA, worktreePath: path.join(projectA, "wt"), branch: "devx/x", status: "active",
      baseCommit: "a".repeat(40), headCommit: "b".repeat(40), checkpoints: [{ stageId: "plan", stageName: "Plano", rootStageId: id,
        attempt: 1, beforeCommit: "a".repeat(40), afterCommit: "b".repeat(40), ...diff, createdAt: at, nestedGitDirs: [`libs/${id}`] }],
      finalDiffSummary: { ...diff, statText: "", files: [{ path: `${id}/b.ts`, oldPath: `${id}/a.ts`, status: "renamed", insertions: 1, deletions: 0 }] } },
  } as unknown as Partial<SessionRecord>);
  await store.save(record);
  const saved = (await store.get(record.runId))!;
  const { resumePoint, ...rest } = saved;
  expect(rest).toEqual(JSON.parse(JSON.stringify(record)));
  expect(resumePoint).toMatchObject({ fromStage: "code", availableArtifacts: ["spec"] });

  // Sem o caminho do rascunho, a retomada tomaria o arquivo em disco por aprovado.
  await mkdir(path.join(projectA, id));
  await writeFile(path.join(projectA, id, "spec.md"), "RASCUNHO");
  await writeFile(path.join(projectA, id, "copia.md"), "APROVADO");
  delete saved.worktree;
  expect((await buildResumePlan(saved)).initialArtifacts).toEqual({ spec: { content: "APROVADO" } });
});

it("mantém o índice válido com registros ilegíveis, tenta de novo se mudarem e só os exclui a pedido", async () => {
  const store = new SessionStore({ homeDir: tmpHome });
  for (const runId of ["run-ok", "run-ruim", "run-parcial"]) await store.save(makeSyntheticSession({ runId }));
  const file = (runId: string, ext = "jsonl") => path.join(store.sessionsDir, `${runId}.${ext}`);
  const good = await readFile(file("run-ruim"), "utf8");
  await writeFile(file("run-ruim"), "{");
  await writeFile(file("run-parcial"), good.slice(0, good.length / 2));
  await writeFile(file("run-legado", "json"), "{");
  await rm(path.join(store.sessionsDir, "index.jsonl"));

  const ids = async (s = store) => (await s.list({ all: true })).map((item) => item.runId);
  expect(await ids()).toEqual(["run-ok"]);
  expect(await store.listUnreadable()).toEqual(["run-legado", "run-parcial", "run-ruim"]);
  // Um índice válido é usado como está, sem nova publicação.
  expect(await store.inspectIndex(projectA)).toBe(1);
  const index = await stat(path.join(store.sessionsDir, "index.jsonl"));
  await ids();
  expect((await stat(path.join(store.sessionsDir, "index.jsonl"))).ino).toBe(index.ino);

  // Salvar e limpar outras sessões não toca nos ilegíveis.
  await store.save(makeSyntheticSession({ runId: "run-novo" }));
  expect((await store.prune({ all: true })).removed.map((s) => s.runId).sort()).toEqual(["run-novo", "run-ok"]);
  expect(await store.listUnreadable()).toEqual(["run-legado", "run-parcial", "run-ruim"]);

  // Restaurado por fora, o registro volta ao histórico.
  await writeFile(file("run-ruim"), good);
  expect(await ids()).toEqual(["run-ruim"]);
  // Uma nova gravação substitui o registro ilegível.
  await store.save(makeSyntheticSession({ runId: "run-parcial" }));
  expect((await ids()).sort()).toEqual(["run-parcial", "run-ruim"]);

  expect(await store.delete("lega")).toEqual({ runId: "run-legado" });
  expect(await store.listUnreadable()).toEqual([]);
  expect(await readdir(store.sessionsDir)).toEqual(["index.jsonl", "run-parcial.jsonl", "run-ruim.jsonl"]);
});

it("não esconde um registro que outra versão do devx recusou", async () => {
  const store = new SessionStore({ homeDir: tmpHome });
  await store.save(makeSyntheticSession({ runId: "run-a1" }));
  const file = path.join(store.sessionsDir, "run-a1.jsonl");
  const info = await stat(file);
  await writeFile(path.join(store.sessionsDir, "index.jsonl"), encodeJsonl({ version: 1, sessions: [],
    unreadable: [{ runId: "run-a1", signature: `0.0.1/${info.ino}:${info.size}:${info.ctimeMs}/-` }] }, INDEX_LAYOUT));
  expect((await store.list({ all: true })).map((s) => s.runId)).toEqual(["run-a1"]);
});

it("recarrega snapshots, filtra decisões automáticas, alterações no disco e sobreposições acumuladas", async () => {
  const store = new SessionStore({ homeDir: tmpHome });
  const approved = { status: "passed", gateAction: "approve", attempt: 1, autoApproved: false } as const;
  const record = makeSyntheticSession({
    status: "blocked", resumeCount: 3, artifactsDir: path.join(projectA, "docs"),
    stageDecisions: { plan: approved, implement: approved },
    artifactRecords: {
      plan: { key: "plan", content: "original", stageId: "plan", source: "preloaded", relativePath: "plan.md" },
      code: { key: "code", content: "texto", stageId: "implement", source: "stage-capture" },
    },
    blocker: { stageId: "test", source: "verdict", createdAt: new Date().toISOString(),
      reason: "falha", actionRequired: "corrigir", diagnosticPaths: ["erro.txt"] },
  });
  record.stages.push({ ...record.stages[1]!, id: "test", status: "blocked" });
  await writeFile(path.join(projectA, "plan.md"), "original");
  await store.save(record);
  const saved = (await store.get(record.runId))!;
  expect(saved).toMatchObject(record);
  expect((await buildResumePlan(saved)).initialStageDecisions).toEqual(record.stageDecisions);
  expect((await buildResumePlan(saved, { newRun: true })).initialStageDecisions).toBeUndefined();
  expect((await buildResumePlan({ ...saved, status: "completed" }, { fromStage: "test" })).initialStageDecisions).toBeUndefined();
  expect((await buildResumePlan(saved, { overrideKeys: ["code"] })).initialStageDecisions).toEqual({ plan: approved });
  for (const key of ["extra", "plan"]) {
    expect((await buildResumePlan(saved, { overrideKeys: [key] })).initialStageDecisions).toBeUndefined();
  }
  saved.stageDecisions!.implement!.autoApproved = true;
  expect((await buildResumePlan(saved)).initialStageDecisions).toEqual({ plan: approved });
  await writeFile(path.join(projectA, "plan.md"), "alterado");
  expect((await buildResumePlan(saved)).initialStageDecisions).toBeUndefined();
  saved.stages[0]!.status = "failed";
  expect(computeResumePoint(saved)?.availableArtifacts).toEqual([]);
});

it("recusa caminhos inseguros antes de criar pastas ou substituir a sessão", async () => {
  const store = new SessionStore({ homeDir: tmpHome });
  const saved = makeSyntheticSession({ status: "failed" });
  saved.stages[1]!.status = "failed";
  await store.save(saved);
  const plan = await buildResumePlan(saved);
  const { engine } = createHarness({ homeDir: tmpHome, workingDirectory: projectA, sessionStore: store, runtime: new MockAgentRuntime() });
  await symlink(projectB, path.join(projectA, "link"), "junction");
  for (const continueArtifactsDir of ["", projectA, path.join(projectB, "new"), "link/new", "x/../docs", "..\\bad", "C:\\bad"]) {
    await expect(engine.run({ ...plan, continueArtifactsDir, autoApprove: true })).rejects.toThrow(/artefato inválido/);
  }
  expect(await readdir(projectB)).toEqual([]);
  expect(await readdir(projectA)).toEqual(["link"]);
  expect((await store.get(saved.runId))?.resumeCount).toBeUndefined();
  await expect(engine.run({ ...plan, continueRunId: "run-12345678" })).rejects.toThrow(/indisponível/);
});

it("deduplica uso por sessão de origem e contabiliza ids locais repetidos em cada retomada", async () => {
  const store = new SessionStore({ homeDir: tmpHome });
  const meta = { workingDirectory: projectA, runtimeName: "mock", sandboxKind: "local" };
  let record = makeSyntheticSession({ status: "failed" });
  const timestamp = "2026-12-20T10:00:00.000Z";
  const stage = { type: "stage.started" as const, stageId: "plan", agentId: "planner", stageTitle: "Plano",
    requiredSkills: [], optionalSkills: [], timestamp, attempt: 1 };
  for (let i = 1; i <= 3; i++) {
    const recorder = store.createRecorder({ ...meta, continueSession: record });
    recorder.onEvent({ ...record, type: "workflow.started", resumedInPlace: true, resumeCount: i, fromStage: "plan", timestamp });
    recorder.onEvent(stage);
    const scope = { parentStageKey: "plan#1", rootStageId: "plan", callPath: "plan#1/plan#1" };
    recorder.onEvent({ ...stage, ...scope });
    recorder.onEvent({ ...scope, type: "tool.started", toolName: "read", toolCallId: "t", stageId: "plan", agentId: "planner", timestamp });
    for (const sourceSessionId of ["r2", "r2", undefined, undefined]) {
      recorder.onEvent({ ...scope, type: "usage.recorded", timestamp, stageId: "plan", agentId: "planner",
        usageId: "id", sourceSessionId, aiCreditsStatus: "complete", aiCredits: 1, model: "modelo",
        inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, reasoningTokens: 0 });
    }
    recorder.onEvent({ type: "workflow.completed", timestamp: "2026-12-20T10:00:01.000Z",
      state: { ...record, stageStatuses: { plan: "failed" }, stageResults: [], loadHistory: [], finishedAt: undefined } });
    await recorder.flush();
    record = (await store.get(record.runId))!;
    expect(record.durationMs).toBe(90000 + i * 1000);
    expect(record.usage.calls).toBe(2 + i + 1);
    expect(record.usageByModel.modelo?.calls).toBe(i + 1);
    expect(record.usageKeys).toEqual([JSON.stringify(["r2", "id"])]);
    const child = record.stageRuns.at(-1)!;
    expect(child.parentStageKey).toBe(record.stageRuns.at(-2)?.key);
    expect(child.tools[0]?.stageKey).toBe(child.key);
  }
  expect(record.stageRuns.map(r => r.key)).toEqual(["plan#1", "plan#1/plan#1", "plan#1@r2", "plan#1/plan#1@r2", "plan#1@r3", "plan#1/plan#1@r3"]);
  expect(record.timeline.filter(t => t.kind === "stage").map(t => t.stageKey)).toEqual(record.stageRuns.map(r => r.key));
});

it("mantém o detalhe longo do bloqueio e a ação no registro, com resumo curto no índice", async () => {
  const store = new SessionStore({ homeDir: tmpHome });
  const recorder = store.createRecorder({ workingDirectory: projectA, runtimeName: "mock", sandboxKind: "local" });
  const record = makeSyntheticSession({ status: "blocked" });
  const timestamp = new Date().toISOString();
  const blocker = { stageId: "plan", source: "verdict" as const, createdAt: timestamp,
    reason: "falha ".repeat(500) + "fim", actionRequired: "ação ".repeat(500) + "fim", diagnosticPaths: ["log.txt"] };
  recorder.onEvent({ ...record, type: "workflow.started", timestamp });
  recorder.onEvent({ type: "workflow.completed", timestamp,
    state: { ...record, stageStatuses: { plan: "blocked" }, stageResults: [], loadHistory: [], blocker } });
  await recorder.flush();
  expect((await store.get(record.runId))?.blocker).toEqual(blocker);
  expect((await store.list())[0]?.blocker?.reason.length).toBeLessThan(320);
});

it("mantém artifactsDir sob a raiz informada quando o projeto é aberto por link e retoma in-place por qualquer caminho", async () => {
  const store = new SessionStore({ homeDir: tmpHome });
  const linkDir = path.join(path.dirname(projectA), `${path.basename(projectA)}-link`);
  await symlink(projectA, linkDir, "junction");
  try {
    const runtime = new MockAgentRuntime({
      scripts: {
        spec: { output: "## Objetivo\nOk\n\n## Requisitos\n- R1\n\n## Critérios de Aceite\n- C1" },
        plan: { output: "## Arquitetura\nOk" },
      },
    });
    const { engine } = createHarness({ homeDir: tmpHome, workingDirectory: linkDir, sessionStore: store, runtime });
    const first = await engine.run({
      task: "Criar spec em raiz por link",
      workflowId: "sdd",
      workingDirectory: linkDir,
      approvalHandler: async (req) => ({ action: req.stageId === "spec" ? "approve" : "abort" }),
    });
    expect(first.status).toBe("aborted");
    expect(first.artifactsDir).toBe(path.join(linkDir, ".devx", "specs", "criar-spec-em-raiz-por-link"));
    // Passar um artefato sob state.artifactsDir de volta para o motor sob linkDir funciona sem falso escape
    const saved = (await store.get(first.runId))!;
    const planViaLink = await buildResumePlan(saved);
    const resumedViaLink = await engine.run({
      ...planViaLink,
      workingDirectory: linkDir,
      initialArtifacts: { spec: path.join(first.artifactsDir!, "spec.md") },
      approvalHandler: async () => ({ action: "abort" }),
    });
    expect(resumedViaLink.runId).toBe(first.runId);
    expect(resumedViaLink.artifactsDir).toBe(first.artifactsDir);

    // Retomar a mesma sessão abrindo pela raiz real também funciona in-place
    const saved2 = (await store.get(first.runId))!;
    const planViaReal = await buildResumePlan(saved2);
    const { engine: realEngine } = createHarness({ homeDir: tmpHome, workingDirectory: projectA, sessionStore: store, runtime });
    const resumedViaReal = await realEngine.run({
      ...planViaReal,
      workingDirectory: projectA,
      autoApprove: true,
    });
    expect(resumedViaReal.runId).toBe(first.runId);
    expect(resumedViaReal.status).toBe("completed");
    expect(resumedViaReal.artifactsDir).toBe(path.join(projectA, ".devx", "specs", "criar-spec-em-raiz-por-link"));
  } finally {
    await rm(linkDir, { recursive: true, force: true });
  }
});
