import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  MockAgentRuntime,
  SessionStore,
  createHarness,
  renderPromptTemplate,
  type GateDecision,
  type HarnessEvent,
  type HumanApprovalRequest,
} from "../../src/index.js";

const REPO_ROOT = process.cwd();

describe("WorkflowEngine full orchestration flows", () => {
  it("runs adaptive feature workflow with plan revision loop, test failure -> dev fix loop, and final approval", async () => {
    let sawRevisionFeedbackInPlan = false;
    let sawTestFailureInImplement = false;

    const runtime = new MockAgentRuntime({
      scripts: {
        "plan#1": {
          output: "Plan v1: Add export button without tests.",
          tools: [{ name: "glob", argsSummary: "src/**/*.ts" }],
        },
        "plan#2": (req) => {
          sawRevisionFeedbackInPlan = req.prompt.includes("Add fast Vitest tests");
          return {
            output: "Plan v2: Add export service + fast Vitest unit tests.",
          };
        },
        "implement#1": {
          output: "Implemented export service (missing edge case).",
        },
        "test#1/verify-and-test/test#1": {
          status: "failed",
          error: "O agente informou falha na etapa",
          output: "STATUS: FAIL - CSV vazio sem cabeçalho",
        },
        "implement#2": (req) => {
          sawTestFailureInImplement =
            req.prompt.includes("O agente informou falha na etapa") && req.prompt.includes("CSV vazio sem cabeçalho");
          return {
            output: "Fixed empty CSV header handling.",
          };
        },
        "test#2/verify-and-test/test#1": {
          status: "passed",
          output: "STATUS: PASS - 14/14 tests passed in 180ms",
        },
        "review#1": {
          output: "LGTM: clean types, edge case covered, fast tests.",
          invokeSkills: ["security-audit"],
        },
      },
    });

    const harness = createHarness({
      workingDirectory: REPO_ROOT,
      runtime,
    });

    const gateHistory: string[] = [];
    const approvalHandler = (req: HumanApprovalRequest): GateDecision => {
      gateHistory.push(`${req.stageId}#${req.attempt}`);
      if (req.stageId === "plan" && req.attempt === 1) {
        return { action: "revise", feedback: "Add fast Vitest tests to the plan." };
      }
      return { action: "approve" };
    };

    const state = await harness.engine.run({
      task: "Add CSV export feature to reports module",
      workingDirectory: REPO_ROOT,
      approvalHandler,
    });

    expect(state.workflowId).toBe("feature");
    expect(state.complexity).toBe("standard");
    expect(state.status).toBe("completed");
    expect(sawRevisionFeedbackInPlan).toBe(true);
    expect(sawTestFailureInImplement).toBe(true);
    expect(gateHistory).toEqual(["plan#1", "plan#2", "review#1"]);
    expect(state.artifacts["plan"]).toContain("Plan v2");
    expect(state.artifacts["test_report"]).toContain("14/14 tests passed");
    expect(state.stageResults.map((r) => `${r.stageId}#${r.attempt}:${r.status}`)).toEqual([
      "plan#1:passed",
      "plan#2:passed",
      "implement#1:passed",
      "test#1:failed",
      "implement#2:passed",
      "test#2:passed",
      "review#1:passed",
    ]);

    // Optional skill `security-audit` was loaded on demand ONLY during review!
    expect(
      state.loadHistory.some(
        (e) => e.kind === "skill" && e.id === "security-audit" && e.stageId === "review",
      ),
    ).toBe(true);
  });

  it("injects developer mid-run interventions into subsequent stage prompts", async () => {
    let sawIntervention = false;
    const runtime = new MockAgentRuntime({
      scripts: {
        implement: (req) => {
          sawIntervention = req.prompt.includes("Use node:path for Windows compatibility");
          return { output: "Implemented with Windows-safe path handling." };
        },
      },
    });

    const harness = createHarness({
      workingDirectory: REPO_ROOT,
      runtime,
    });

    harness.engine.intervene("Use node:path for Windows compatibility");

    const state = await harness.engine.run({
      task: "Fix typo in logger path",
      workflowId: "quick-fix",
      workingDirectory: REPO_ROOT,
      autoApprove: true,
    });

    expect(state.status).toBe("completed");
    expect(sawIntervention).toBe(true);
  });

  it("aborts cleanly at the plan approval gate without loading downstream agents or skills", async () => {
    const runtime = new MockAgentRuntime();
    const harness = createHarness({
      workingDirectory: REPO_ROOT,
      runtime,
    });

    const state = await harness.engine.run({
      task: "Add user notifications feature",
      workflowId: "feature",
      workingDirectory: REPO_ROOT,
      approvalHandler: () => ({ action: "abort", feedback: "Scope changed" }),
    });

    expect(state.status).toBe("aborted");
    // Only planner + its skills were loaded; developer/tester/reviewer were NEVER loaded!
    expect(harness.agentRegistry.getLoadedIds()).toEqual(["planner"]);
    expect(harness.skillRegistry.getLoadedIds()).toEqual([
      "implementation-planning",
      "repo-analysis",
    ]);
  });
});

it("mantém cifrões e marcadores literais dentro da tarefa", () => {
  const task = "$& $$ {{feedback}} {{artifacts.plan}}";
  expect(renderPromptTemplate("{{task}} {{artifacts.plan}}", {
    task, workflowName: "teste", complexity: "simple", artifacts: { plan: "plano" }, interventions: [],
  })).toBe(task + " plano");
});

it("libera o sandbox mesmo com falhas ao iniciar e encerrar o runtime", async () => {
  const runtime = {
    name: "teste",
    start: vi.fn(async () => { throw new Error("início"); }),
    stop: vi.fn(async () => { throw new Error("fim"); }),
    executeStage: vi.fn(),
  };
  const harness = createHarness({ workingDirectory: REPO_ROOT, runtime });
  const dispose = vi.spyOn(harness.sandbox, "dispose");
  await expect(harness.engine.run({ task: "teste", workingDirectory: REPO_ROOT })).rejects.toThrow("início");
  expect(runtime.stop).toHaveBeenCalledOnce();
  expect(dispose).toHaveBeenCalledOnce();
  expect(runtime.executeStage).not.toHaveBeenCalled();
});

it("mantém a execução concluída e avisa quando o runtime falha ao encerrar", async () => {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), "devx-stop-"));
  try {
    const segredo = `ghp_${"a1B2".repeat(8)}`;
    const runtime = Object.assign(new MockAgentRuntime(), {
      stop: vi.fn(async () => { throw new AggregateError([new Error(`shutdown timed out ${segredo}`)], "Erro ao encerrar."); }),
    });
    const sessionStore = new SessionStore({ homeDir });
    const { engine, sandbox } = createHarness({ workingDirectory: REPO_ROOT, homeDir, runtime, sessionStore });
    const dispose = vi.spyOn(sandbox, "dispose");
    const events: HarnessEvent[] = [];
    engine.subscribe(event => events.push(event));
    const run = (options = {}) => engine.run({
      task: "teste", workingDirectory: REPO_ROOT, workflowId: "quick-fix", autoApprove: true, ...options });

    const state = await run();
    expect(state.status).toBe("completed");
    expect(dispose).toHaveBeenCalledOnce();
    expect(events.at(-1)?.type).toBe("workflow.completed");
    const aviso = events.find(event => event.type === "runtime.warning");
    expect(aviso).toMatchObject({ code: "runtime_stop_failed", message: expect.stringContaining("shutdown timed out") });
    expect(JSON.stringify(aviso)).not.toContain(segredo);
    const record = await sessionStore.get(state.runId);
    expect(record?.status).toBe("completed");
    expect(record?.timeline).toContainEqual(expect.objectContaining({ label: "aviso", meta: "runtime_stop_failed" }));

    // Uma execução que já falhou preserva o erro original.
    vi.spyOn(runtime, "executeStage").mockRejectedValue(new Error("erro original"));
    await expect(run()).rejects.toThrow("erro original");
    expect(dispose).toHaveBeenCalledTimes(2);
    expect((await sessionStore.list({ all: true }))[0]).toMatchObject({ status: "failed", error: "erro original" });
  } finally {
    await rm(homeDir, { recursive: true, force: true });
  }
});

it("limita revisões, evita execuções simultâneas e descarta orientações pendentes ao terminar", async () => {
  const runtime = new MockAgentRuntime();
  const { engine } = createHarness({ workingDirectory: REPO_ROOT, runtime });
  const options = { task: "teste", workingDirectory: REPO_ROOT, workflowId: "feature" };
  const first = engine.run({ ...options, approvalHandler: () => {
    engine.intervene("somente nesta tarefa");
    return { action: "revise" };
  } });
  await expect(engine.run(options)).rejects.toThrow("em andamento");
  expect((await first).status).toBe("failed");
  expect(runtime.calls).toHaveLength(4);
  await engine.run({ ...options, autoApprove: true });
  expect(runtime.calls[4]?.prompt).not.toContain("somente nesta tarefa");
});

it("cancela uma aprovação sem resposta e não inicia a próxima etapa", async () => {
  const runtime = new MockAgentRuntime();
  const { engine } = createHarness({ workingDirectory: REPO_ROOT, runtime });
  const controller = new AbortController();
  const state = await engine.run({
    task: "teste", workflowId: "feature", workingDirectory: REPO_ROOT, signal: controller.signal,
    approvalHandler: () => {
      controller.abort();
      return new Promise<GateDecision>(() => {});
    },
  });
  expect(state.status).toBe("aborted");
  expect(runtime.calls).toHaveLength(1);
});
