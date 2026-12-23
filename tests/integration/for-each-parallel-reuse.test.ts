import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MockAgentRuntime,
  RecordReplayRuntime,
  parseCassette,
  SessionStore,
  WorkflowStore,
  buildResumePlan,
  runDoctor,
  publishParallelArtifacts,
  createHarness,
  formatSessionDetailCli,
} from "../../src/index.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

async function installWorkflow(homeDir: string, id: string, toml: string) {
  const pkgDir = path.join(homeDir, `pkg-${id}`);
  await mkdir(pkgDir, { recursive: true });
  await writeFile(path.join(pkgDir, "workflow.toml"), toml, "utf8");
  const store = new WorkflowStore({ homeDir });
  await store.add(pkgDir);
}

describe("P1.2 e P1.3: Integração no WorkflowEngine (for_each, parallel, reuse_session e procedência)", () => {
  it("restaura o primeiro arquivo se uma escrita posterior falhar", async () => {
    const cwd = await makeTempDir("devx-p12-publish-");
    const first = path.join(cwd, "first.md");
    const second = path.join(cwd, "second.md");
    await writeFile(first, "original");
    const signal = new AbortController().signal;
    vi.spyOn(signal, "throwIfAborted").mockImplementationOnce(() => {}).mockImplementationOnce(() => {
      throw new Error("interrupção");
    });
    await expect(publishParallelArtifacts([
      { absolutePath: first, content: "novo" }, { absolutePath: second, content: "outro" },
    ], cwd, signal)).rejects.toThrow("interrupção");
    expect(await readFile(first, "utf8")).toBe("original");
    await expect(readFile(second)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("executa for_each em ordem topológica, persiste checkpoint por item e retoma do item pendente sem refazer o anterior", async () => {
    const homeDir = await makeTempDir("devx-p12-fe-home-");
    const workingDirectory = await makeTempDir("devx-p12-fe-proj-");

    await installWorkflow(
      homeDir,
      "item-worker",
      `
id = "item-worker"
name = "Executar Item"
description = "Sub-workflow por item"

[[stages]]
id = "do-item"
title = "Fazer item"
agent = "developer"
max_attempts = 1
prompt_template = "Item={{artifacts.item_id}} ({{artifacts.item_index}}/{{artifacts.item_total}})\\nConcluídos: {{artifacts.completed_items}}\\nPayload: {{artifacts.item}}"
[[stages.outputs]]
key = "item_result"
mode = "capture"
required = true
`,
    );

    await installWorkflow(
      homeDir,
      "batch-parent",
      `
id = "batch-parent"
name = "Lote for_each"
description = "Testa for_each sequencial com retomada"

[dependencies]
item-worker = "../pkg-item-worker"

[artifacts]
dir = ".devx/specs/batch"

[[stages]]
id = "plan"
title = "Planejar"
agent = "planner"
prompt_template = "Planeje {{task}}"
[[stages.outputs]]
key = "tasks_json"
path = "{{artifacts_dir}}/tasks.json"
mode = "capture"
required = true

[[stages]]
id = "execute-items"
title = "Executar Itens"
kind = "workflow"
workflow = "item-worker"
for_each = "tasks_json"
max_items = 10
max_item_steps = 5
max_attempts = 1
[[stages.inputs]]
key = "tasks_json"
required = true
[[stages.outputs]]
key = "relatorio_md"
from = "item_result"
path = "{{artifacts_dir}}/relatorio.md"
required = true
[[stages.outputs]]
key = "relatorio_json"
from = "item_result"
path = "{{artifacts_dir}}/relatorio.json"
required = true
`,
    );

    const executedItemsRun1: string[] = [];
    // Lista onde T3 aparece primeiro mas depende de T1 -> ordenação topológica estável: T1 -> T3 -> T2
    const tasksList = JSON.stringify([
      { id: "T3", title: "Finalizar", depends_on: ["T1"] },
      { id: "T1", title: "Preparar base" },
      { id: "T2", title: "Documentar" },
    ]);

    const runtime1 = new MockAgentRuntime({
      scripts: {
        plan: { output: tasksList },
        "execute-items#1/item[T1]/item-worker/do-item#1": async (req) => {
          executedItemsRun1.push("T1");
          expect(req.prompt).toContain("Item=T1 (1/3)");
          return { output: "Feito T1" };
        },
        "execute-items#1/item[T3]/item-worker/do-item#1": async (req) => {
          executedItemsRun1.push("T3");
          expect(req.prompt).toContain("Item=T3 (2/3)");
          return { output: "Feito T3" };
        },
        "execute-items#1/item[T2]/item-worker/do-item#1": async () => {
          executedItemsRun1.push("T2");
          return { status: "failed", output: "Erro transitório em T2", error: "Falha em T2" };
        },
      },
    });

    const sessionStore = new SessionStore({ homeDir });
    const harness1 = createHarness({ workingDirectory, homeDir, runtime: runtime1, sessionStore });
    const state1 = await harness1.engine.run({
      workingDirectory,
      task: "Rodar lote com retomada",
      workflowId: "batch-parent",
    });

    expect(state1.status).toBe("failed");
    expect(executedItemsRun1).toEqual(["T1", "T3", "T2"]);
    expect(state1.forEachCheckpoints?.["execute-items"]?.completedItems.map((c) => c.id)).toEqual(["T1", "T3"]);

    // Carrega sessão salva e cria plano de retomada automática
    const saved1 = await sessionStore.get(state1.runId);
    expect(saved1?.forEachCheckpoints?.["execute-items"]?.completedItems).toHaveLength(2);
    const resumePlan = await buildResumePlan(saved1!, { workingDirectory });
    expect(resumePlan.fromStage).toBe("execute-items");
    expect(resumePlan.initialForEachCheckpoints?.["execute-items"]?.completedItems.map((c) => c.id)).toEqual([
      "T1",
      "T3",
    ]);

    expect((await buildResumePlan(saved1!, { workingDirectory, fromStage: "plan" })).initialForEachCheckpoints).toBeUndefined();
    const doctor = await runDoctor({ ...harness1, workingDirectory, homeDir, workflowId: "batch-parent" });
    expect(doctor.checks.find(check => check.id === "workflow.batch-parent")?.status).toBe("ok");
    // Retomada: T1 e T3 NÃO devem rodar novamente! Deve rodar apenas T2.
    const executedItemsRun2: string[] = [];
    const runtime2 = new MockAgentRuntime({
      scripts: {
        "execute-items#1/item[T1]/item-worker/do-item#1": async () => {
          executedItemsRun2.push("T1-NAO-DEVERIA");
          return { output: "erro" };
        },
        "execute-items#1/item[T3]/item-worker/do-item#1": async () => {
          executedItemsRun2.push("T3-NAO-DEVERIA");
          return { output: "erro" };
        },
        "execute-items#1/item[T2]/item-worker/do-item#1": async (req) => {
          executedItemsRun2.push("T2");
          expect(req.prompt).toContain("1. T1 — Preparar base");
          expect(req.prompt).toContain("2. T3 — Finalizar");
          expect(req.prompt).toContain("Item=T2 (3/3)");
          return { output: "Feito T2" };
        },
      },
    });

    const harness2 = createHarness({ workingDirectory, homeDir, runtime: runtime2, sessionStore });
    const state2 = await harness2.engine.run({
      workingDirectory,
      task: resumePlan.task,
      workflowId: resumePlan.workflowId,
      fromStage: resumePlan.fromStage,
      automaticResume: resumePlan.automaticResume,
      initialArtifacts: resumePlan.initialArtifacts,
      initialForEachCheckpoints: resumePlan.initialForEachCheckpoints,
      resumedFromRunId: resumePlan.resumedFromRunId,
    });

    expect(state2.status).toBe("completed");
    expect(executedItemsRun2).toEqual(["T2"]);
    expect(state2.artifacts.relatorio_md).toContain("## [1/3] T1 — Preparar base\n\nFeito T1");
    expect(state2.artifacts.relatorio_md).toContain("## [2/3] T3 — Finalizar\n\nFeito T3");
    expect(state2.artifacts.relatorio_md).toContain("## [3/3] T2 — Documentar\n\nFeito T2");

    const parsedJsonOut = JSON.parse(state2.artifacts.relatorio_json!);
    expect(parsedJsonOut).toEqual([
      { id: "T1", title: "Preparar base", value: "Feito T1" },
      { id: "T3", title: "Finalizar", value: "Feito T3" },
      { id: "T2", title: "Documentar", value: "Feito T2" },
    ]);
    const execStageRes = state2.stageResults.find((r) => r.stageId === "execute-items");
    expect(execStageRes?.forEachProgress).toEqual({ total: 3, completed: 3, reused: 2 });
    expect((await sessionStore.get(state2.runId))?.forEachCheckpoints).toBeUndefined();

    const retry = createHarness({ workingDirectory, homeDir, runtime: new MockAgentRuntime() });
    for (const change of ["list", "truncated", "empty", "complexity"]) {
      const plan = structuredClone(resumePlan);
      const item = plan.initialForEachCheckpoints!["execute-items"]!.completedItems[0]!;
      if (change === "list") plan.initialArtifacts.tasks_json = { content: tasksList.replace("Documentar", "Nova") };
      if (change === "truncated") item.exports.item_result = "Fei";
      if (change === "empty") item.exports.item_result = "";
      if (change === "complexity") plan.complexityOverride = plan.complexityOverride === "simple" ? "complex" : "simple";
      const rerun = await retry.engine.run(plan);
      expect(rerun.status).toBe("completed");
      expect(rerun.stageResults.at(-1)?.forEachProgress?.reused).toBe(0);
    }
    const capped = await retry.engine.run({ ...resumePlan, initialForEachCheckpoints: {}, maxTotalSteps: 2 });
    expect(capped.status).toBe("failed");
    expect(capped.forEachCheckpoints?.["execute-items"]?.completedItems).toHaveLength(1);

    await installWorkflow(homeDir, "outer", `
id = "outer"
name = "Outer"
description = "Nested test"
[dependencies]
batch-parent = "../pkg-batch-parent"
[[stages]]
id = "outer-step"
title = "Outer"
kind = "workflow"
workflow = "batch-parent"
for_each = "tasks"
`);
    const nested = createHarness({ workingDirectory, homeDir, mock: true });
    const runNested = () => nested.engine.run({ workingDirectory, workflowId: "outer", task: "Testar",
      initialArtifacts: { tasks: { content: '["a"]' } } });
    await expect(runNested()).rejects.toThrow(/for_each aninhado/);
    vi.spyOn(nested.workflowRegistry, "validateReferences").mockResolvedValue({ valid: true, errors: [] });
    await expect(runNested()).rejects.toThrow(/for_each aninhado/);
  });

  it("executa kind=parallel somente leitura com isolamento de revisor cego, cancelamento de irmão em falha e validação de agente mutável", async () => {
    const homeDir = await makeTempDir("devx-p12-par-home-");
    const workingDirectory = await makeTempDir("devx-p12-par-proj-");

    await installWorkflow(
      homeDir,
      "lentes-paralelas",
      `
id = "lentes-paralelas"
name = "Lentes Paralelas"
description = "Revisor cego + cobertura em paralelo"

[artifacts]
dir = ".devx/specs/lentes"

[[stages]]
id = "prep"
title = "Preparar"
agent = "planner"
prompt_template = "Crie plano para {{task}}"
[[stages.outputs]]
key = "plan"
path = "{{artifacts_dir}}/plan.md"
mode = "capture"

[[stages]]
id = "diff-stage"
title = "Coletar Diff"
agent = "developer"
prompt_template = "Gere diff para {{task}}"
[[stages.outputs]]
key = "diff"
path = "{{artifacts_dir}}/diff.md"
mode = "capture"

[[stages]]
id = "revisao-paralela"
title = "Lentes"
kind = "parallel"
gate = "approval"
concurrency = 2
max_attempts = 1

[[stages.branches]]
id = "cego"
title = "Revisor Cego"
agent = "reviewer"
prompt_template = "Diff: {{artifacts.diff}} {{artifact_paths.diff}} {{artifact_paths.plan}} | Plan secreto: {{artifacts.plan}}"
[[stages.branches.inputs]]
key = "diff"
[[stages.branches.outputs]]
key = "parecer_cego"
path = "{{artifacts_dir}}/parecer-cego.md"
mode = "capture"

[[stages.branches]]
id = "cobertura"
title = "Revisor Cobertura"
agent = "reviewer"
prompt_template = "Plan: {{artifacts.plan}} | Diff: {{artifacts.diff}}"
[[stages.branches.inputs]]
key = "plan"
[[stages.branches.inputs]]
key = "diff"
[[stages.branches.outputs]]
key = "parecer_cobertura"
path = "{{artifacts_dir}}/parecer-cobertura.md"
mode = "capture"

[[stages]]
id = "triagem"
title = "Triagem"
agent = "architect"
prompt_template = "Cego={{artifacts.parecer_cego}}\\nCob={{artifacts.parecer_cobertura}}"
[[stages.inputs]]
key = "parecer_cego"
[[stages.inputs]]
key = "parecer_cobertura"
`,
    );

    let cegoPrompt = "";
    let cegoReadOnly = false;
    let maxConcurrent = 0;
    let activeNow = 0;
    const runtime = new MockAgentRuntime({
      scripts: {
        prep: { output: "SEGREDO_DO_PLANO" },
        "diff-stage": { output: "DIFF_LIMPO" },
        "revisao-paralela#1/cego#1": async (req) => {
          activeNow += 1;
          maxConcurrent = Math.max(maxConcurrent, activeNow);
          cegoPrompt = req.prompt;
          cegoReadOnly = Boolean(req.readOnlyStrict);
          await new Promise((r) => setTimeout(r, 30));
          activeNow -= 1;
          return { output: "Parecer cego OK" };
        },
        "revisao-paralela#1/cobertura#1": async (req) => {
          activeNow += 1;
          maxConcurrent = Math.max(maxConcurrent, activeNow);
          expect(req.readOnlyStrict).toBe(true);
          expect(req.prompt).toContain("SEGREDO_DO_PLANO");
          await new Promise((r) => setTimeout(r, 30));
          activeNow -= 1;
          return { output: "Parecer cobertura OK" };
        },
        triagem: async (req) => {
          expect(req.prompt).toContain("Parecer cego OK");
          expect(req.prompt).toContain("Parecer cobertura OK");
          return { output: "Triagem concluída" };
        },
      },
    });

    const cassettePath = path.join(workingDirectory, "parallel-cassette.jsonl");
    const recordRuntime = new RecordReplayRuntime({ mode: "record", cassettePath, innerRuntime: runtime });
    const sessionStore = new SessionStore({ homeDir });
    const harness = createHarness({ workingDirectory, homeDir, runtime: recordRuntime, sessionStore });

    const state = await harness.engine.run({
      approvalHandler: async req => {
        const draft = req.producedArtifacts!.find(a => a.key === "parecer_cego")!;
        expect(draft.path).toContain(".calls");
        await writeFile(draft.path!, "Parecer cego OK editado");
        return { action: "approve" };
      },
      workingDirectory,
      task: "Revisar em paralelo",
      workflowId: "lentes-paralelas",
    });

    expect(state.status).toBe("completed");
    expect(state.artifacts.parecer_cego).toContain("editado");
    expect(state.stageResults.find(r => r.stageId === "revisao-paralela")?.output).toContain("editado");
    expect(cegoPrompt).not.toContain("plan.md");
    expect(cegoPrompt).toContain("diff.md");
    const history = await sessionStore.get(state.runId);
    expect(history?.stageRuns.filter(run => run.parentStageKey === "revisao-paralela#1")
      .map(run => run.usage.calls)).toEqual([1, 1]);
    expect(maxConcurrent).toBe(2);
    expect(cegoReadOnly).toBe(true);
    // Prova de isolamento do revisor cego: não recebeu o conteúdo do plano!
    expect(cegoPrompt).not.toContain("SEGREDO_DO_PLANO");
    expect(cegoPrompt).toContain("(ainda não produzido)");

    const parResult = state.stageResults.find((r) => r.stageId === "revisao-paralela");
    expect(parResult?.parallelBranches).toEqual([
      { id: "cego", agentId: "reviewer", status: "passed", deliveredInputs: ["diff"] },
      { id: "cobertura", agentId: "reviewer", status: "passed", deliveredInputs: ["diff", "plan"] },
    ]);

    // Replay do cassette com parallel funciona offline sem reexecutar agentes
    const replayRuntime = new RecordReplayRuntime({ mode: "replay", cassettePath });
    const replayHarness = createHarness({ workingDirectory, homeDir, runtime: replayRuntime });
    const replayed = await replayHarness.engine.run({
      autoApprove: true,
      workingDirectory,
      task: "Revisar em paralelo",
      workflowId: "lentes-paralelas",
    });
    expect(replayed.status).toBe("completed");
    expect(replayed.artifacts.parecer_cego).toBe("Parecer cego OK");

    const invalidGate = await replayHarness.engine.run({
      workingDirectory, task: "Revisar em paralelo", workflowId: "lentes-paralelas",
      approvalHandler: async req => {
        await writeFile(req.producedArtifacts![1]!.path!, "");
        return { action: "approve" };
      },
    });
    expect(invalidGate.status).toBe("failed");
    expect(invalidGate.artifacts.parecer_cego).toBeUndefined();
    expect(await readFile(path.join(workingDirectory, ".devx/specs/lentes/parecer-cego.md"), "utf8")).toBe("Parecer cego OK");

    // Falha em um branch cancela o irmão via AbortSignal e não publica nada
    let siblingAborted = false;
    const failRuntime = new MockAgentRuntime({
      scripts: {
        prep: { output: "P" },
        "diff-stage": { output: "D" },
        "revisao-paralela#1/cego#1": async () => ({ status: "failed", output: "", error: "Quebrou cego" }),
        "revisao-paralela#1/cobertura#1": async (req) => {
          await new Promise<void>((resolve) => {
            if (req.signal?.aborted) {
              siblingAborted = true;
              resolve();
              return;
            }
            req.signal?.addEventListener("abort", () => {
              siblingAborted = true;
              resolve();
            }, { once: true });
            setTimeout(resolve, 200);
          });
          return { status: "failed", output: "", error: "Abortado" };
        },
      },
    });
    const failHarness = createHarness({ workingDirectory, homeDir, runtime: failRuntime });
    const failState = await failHarness.engine.run({
      workingDirectory,
      task: "Falha paralela",
      workflowId: "lentes-paralelas",
    });
    expect(failState.status).toBe("failed");
    expect(siblingAborted).toBe(true);
    expect(failState.artifacts.parecer_cego).toBeUndefined();
    expect(failState.artifacts.parecer_cobertura).toBeUndefined();

    // Validação estática bloqueia agente mutável (developer) dentro de parallel
    await installWorkflow(
      homeDir,
      "parallel-mutavel",
      `
id = "parallel-mutavel"
name = "Inválido"
description = "Usa developer em parallel"
[[stages]]
id = "p"
title = "P"
kind = "parallel"
[[stages.branches]]
id = "a"
title = "A"
agent = "developer"
prompt_template = "x"
[[stages.branches.outputs]]
key = "oa"
[[stages.branches]]
id = "b"
title = "B"
agent = "reviewer"
prompt_template = "y"
[[stages.branches.outputs]]
key = "ob"
`,
    );
    const badHarness = createHarness({ workingDirectory, homeDir, mock: true });
    const invalid = await runDoctor({ ...badHarness, workingDirectory, homeDir, workflowId: "parallel-mutavel" });
    expect(invalid.checks.find(check => check.id === "workflow.parallel-mutavel")?.status).toBe("error");
    await expect(
      badHarness.engine.run({ workingDirectory, task: "Teste", workflowId: "parallel-mutavel" }),
    ).rejects.toThrow(/somente leitura|tools/i);
  });

  it("reutiliza sessão em loop com reuse_session=true, trata fallback e grava procedência no histórico sem vazar sdkSessionId no cassette", async () => {
    const homeDir = await makeTempDir("devx-p13-home-");
    const workingDirectory = await makeTempDir("devx-p13-proj-");

    await installWorkflow(
      homeDir,
      "loop-reuse",
      `
id = "loop-reuse"
name = "Loop com Reuse"
description = "Testa reuse_session=true"

[[stages]]
id = "implement"
title = "Implementar"
agent = "developer"
reuse_session = true
max_attempts = 4
prompt_template = "Implemente {{task}}\\nFeedback: {{feedback}}"
[[stages.outputs]]
key = "code_notes"
mode = "capture"

[[stages]]
id = "review"
title = "Revisar"
agent = "reviewer"
max_attempts = 4
prompt_template = "Revise {{artifacts.code_notes}}"
[stages.on]
patch = "implement"
pass = "next"
[[stages.inputs]]
key = "code_notes"
`,
    );

    const seenResumeIds: Array<string | undefined> = [];
    let reviewCount = 0;
    const innerRuntime = new MockAgentRuntime({
      scripts: {
        implement: async (req) => {
          seenResumeIds.push(req.resumeSessionId);
          req.emit({ type: "usage.recorded", timestamp: new Date().toISOString(), stageId: req.stageId,
            agentId: req.agent.id, usageId: "fixed", sourceSessionId: "private-session-id",
            aiCredits: 1, aiCreditsStatus: "complete", inputTokens: 1, outputTokens: 2,
            cacheReadTokens: 0, reasoningTokens: 0 });
          if (req.attempt === 3) {
            return { output: "Código v3", failResume: "Sessão anterior expirada" };
          }
          return { output: `Código v${req.attempt}` };
        },
        review: async () => {
          reviewCount += 1;
          if (reviewCount < 3) return { output: `Corrigir #${reviewCount}\nVERDICT: patch` };
          return { output: "Aprovado\nVERDICT: pass" };
        },
      },
    });

    const cassettePath = path.join(workingDirectory, "reuse-cassette.jsonl");
    const recordRuntime = new RecordReplayRuntime({ mode: "record", cassettePath, innerRuntime });
    const sessionStore = new SessionStore({ homeDir });
    const harness = createHarness({ workingDirectory, homeDir, runtime: recordRuntime, sessionStore });

    const state = await harness.engine.run({
      workingDirectory,
      task: "Implementar com reuse_session",
      workflowId: "loop-reuse",
    });

    expect(state.status).toBe("completed");
    expect(seenResumeIds[0]).toBeUndefined();
    expect(seenResumeIds[1]).toBeTruthy();
    expect(seenResumeIds[2]).toBe(seenResumeIds[1]);

    const implResults = state.stageResults.filter((r) => r.stageId === "implement");
    expect(implResults.map((r) => r.sessionMode)).toEqual(["fresh", "resumed", "resumed_fallback"]);
    expect(implResults[2]?.sessionFallbackReason).toContain("Sessão anterior expirada");

    const saved = await sessionStore.get(state.runId);
    const detail = formatSessionDetailCli(saved!);
    expect(detail).toContain("sessão: sessão retomada");
    expect(detail).toContain("sessão: fallback para sessão nova");
    expect(detail).toContain("entradas entregues: code_notes");

    // Cassette v3 NÃO guarda sdkSessionId real
    const cassette = parseCassette(await readFile(cassettePath, "utf8"));
    expect(JSON.stringify(cassette)).not.toContain("private-session-id");
    expect(JSON.stringify(cassette)).not.toContain("mock-session-");
    expect(state.usage?.calls).toBe(7);
    const plan = await buildResumePlan(saved!, { workingDirectory, fromStage: "implement" });
    expect(plan.initialUsageKeys).toHaveLength(1);
    const next = await harness.engine.run({ ...plan, modelOverride: "outro-modelo" });
    expect(seenResumeIds.at(-1)).toBeUndefined();
    expect(next.usage?.calls).toBe(2);
    expect((await sessionStore.get(next.runId))?.usage.calls).toBe(2);
    const failedRuntime = new MockAgentRuntime({ scripts: {
      implement: { status: "failed", output: "falhou" },
    } });
    const failedHarness = createHarness({ workingDirectory, homeDir, runtime: failedRuntime });
    const failed = await failedHarness.engine.run(plan);
    expect(failed.status).toBe("failed");
    expect(failedRuntime.calls[0]?.resumeSessionId).toBeTruthy();
    expect(failedRuntime.calls.slice(1).every(call => !call.resumeSessionId)).toBe(true);
    expect(failed.reusableSessions?.implement).toBeUndefined();
    const controller = new AbortController();
    const cancelledRuntime = new MockAgentRuntime({ scripts: {
      implement: async () => {
        controller.abort(new Error("interrompido"));
        throw controller.signal.reason;
      },
    } });
    const cancelled = createHarness({ workingDirectory, homeDir, sessionStore, runtime: cancelledRuntime });
    await expect(cancelled.engine.run({ ...plan, signal: controller.signal })).rejects.toThrow("interrompido");
    expect(cancelledRuntime.calls[0]?.resumeSessionId).toBeTruthy();
    const latest = (await sessionStore.list({ workingDirectory })).find(s => s.status === "aborted");
    expect(latest).toBeDefined();
    expect((await sessionStore.get(latest!.runId))?.reusableSessions?.implement).toBeUndefined();
    expect(cassette.version).toBe(3);
    for (const inter of cassette.interactions) {
      expect(inter.response.sdkSessionId).toBeUndefined();
    }
  });
});

it("conta branches no limite por item e aplica on_fail uma vez após esperar pelos irmãos", async () => {
  const homeDir = await makeTempDir("devx-limites-home-");
  const workingDirectory = await makeTempDir("devx-limites-proj-");
  await installWorkflow(homeDir, "lenses", `
id = "lenses"
name = "Lentes"
description = "Contagem"
[[stages]]
id = "grupo"
title = "Grupo"
kind = "parallel"
on_fail = "fallback"
${["um", "dois"].map(id => `
[[stages.branches]]
id = "${id}"
title = "${id}"
agent = "reviewer"
prompt_template = "Revise"
[[stages.branches.outputs]]
key = "${id}"
`).join("")}
[[stages]]
id = "fallback"
title = "Reparar"
agent = "planner"
prompt_template = "Reparar"
`);
  await installWorkflow(homeDir, "limit", `
id = "limit"
name = "Limite"
description = "Loop"
[dependencies]
lenses = "../pkg-lenses"
[[stages]]
id = "batch"
kind = "workflow"
title = "Lote"
workflow = "lenses"
for_each = "tasks"
max_item_steps = 2
max_attempts = 1
`);
  const runtime = new MockAgentRuntime({ scripts: {
    um: { status: "failed", output: "erro" }, dois: { status: "failed", output: "erro" },
    fallback: { output: "recuperado" },
  } });
  const harness = createHarness({ workingDirectory, homeDir, runtime });
  const report = await runDoctor({ ...harness, workingDirectory, homeDir, workflowId: "limit" });
  expect(report.checks.find(c => c.id === "workflow.limit")?.status).toBe("ok");
  const run = { workingDirectory, task: "Limites" };
  const direct = await harness.engine.run({ ...run, workflowId: "lenses" });
  expect(direct.status).toBe("completed");
  expect(direct.stageResults.map(s => s.stageId)).toEqual(["grupo", "fallback"]);
  expect(direct.artifacts.um).toBeUndefined();
  expect(direct.artifacts.dois).toBeUndefined();
  const capped = await harness.engine.run({ ...run, workflowId: "limit",
    initialArtifacts: { tasks: { content: '["um"]' } } });
  expect(capped.status).toBe("failed");
  expect(capped.stageResults.at(-1)?.error).toMatch(/limite local/i);
  expect(runtime.calls.filter(c => c.stageId === "fallback")).toHaveLength(1);
});

it.each(["limpa", "sem detach", "erro", "cancelada", "expirada"] as const)(
  "reuso após revisão humana com sessão %s", async (caso) => {
    const detached = caso !== "sem detach";
    const homeDir = await makeTempDir("devx-reuse-gate-home-");
    const workingDirectory = await makeTempDir("devx-reuse-gate-repo-");
    await installWorkflow(homeDir, "gate-reuse", `
id = "gate-reuse"
name = "Revisão com reuso"
description = "Mantém a conversa ao receber feedback humano"
[[stages]]
id = "implement"
title = "Implementar"
agent = "developer"
reuse_session = true
gate = "approval"
max_attempts = 2
prompt_template = "{{task}} Feedback: {{feedback}}"
  `);
    const calls: Array<{ resume?: string; prompt: string }> = [];
    const runtime = {
      name: "mock-gate-reuse",
      scriptMode: "mock" as const,
      async executeStage(req: import("../../src/index.js").StageRunRequest) {
        calls.push({ resume: req.resumeSessionId, prompt: req.prompt });
        if (req.attempt === 2 && caso !== "limpa" && detached) {
          return { status: "failed" as const, output: "", invokedSkills: [], error: "interrompida",
            sdkSessionId: "sessao-gate-limpa", sessionDetached: true,
            userInputFailure: caso === "cancelada" ? "cancelled" as const
              : caso === "expirada" ? "failed" as const : undefined };
        }
        return { status: "passed" as const, output: "Pronto", invokedSkills: [],
          sdkSessionId: "sessao-gate-limpa", sessionDetached: detached,
          sessionMode: req.resumeSessionId ? "resumed" as const : "fresh" as const };
      },
    };
    const harness = createHarness({ workingDirectory, homeDir, runtime });
    const state = await harness.engine.run({ workingDirectory, task: "Implemente", workflowId: "gate-reuse",
      approvalHandler: async req => req.attempt === 1
        ? { action: "revise", feedback: "Ajuste a validação da porta" }
        : { action: "approve" },
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]?.resume).toBeUndefined();
    expect(calls[1]?.resume).toBe(detached ? "sessao-gate-limpa" : undefined);
    expect(calls[1]?.prompt).toContain("Ajuste a validação da porta");
    if (caso !== "limpa" && detached) {
      expect(state.status).toBe(caso === "cancelada" ? "aborted" : "failed");
      expect(state.reusableSessions?.implement).toBeUndefined();
      const saved = await harness.sessionStore!.get(state.runId);
      expect(saved).toBeDefined();
      expect(saved?.reusableSessions?.implement).toBeUndefined();
      return;
    }
    expect(state.status).toBe("completed");
    expect(state.stageResults.map(result => result.sessionMode)).toEqual(["fresh", detached ? "resumed" : "fresh"]);
  },
);

it("redige credenciais em eventos e respostas persistidos no cassette", async () => {
  const homeDir = await makeTempDir("devx-cassette-redact-home-");
  const workingDirectory = await makeTempDir("devx-cassette-redact-repo-");
  await installWorkflow(homeDir, "cassette-redact", `
id = "cassette-redact"
name = "Cassette com redação"
description = "Não grava credenciais em claro"
[[stages]]
id = "implement"
title = "Implementar"
agent = "developer"
prompt_template = "{{task}}"
`);
  const secret = "sk-ant-api03-" + "abcD1234".repeat(5);
  const innerRuntime = new MockAgentRuntime({ scripts: { implement: req => {
    req.emit({ type: "agent.message", timestamp: new Date().toISOString(), stageId: req.stageId,
      agentId: req.agent.id, content: `Resposta: ${secret}` });
    return { output: `Resposta: ${secret}` };
  } } });
  const cassettePath = path.join(workingDirectory, "cassette.jsonl");
  const runtime = new RecordReplayRuntime({ mode: "record", cassettePath, innerRuntime });
  const harness = createHarness({ workingDirectory, homeDir, runtime });
  const state = await harness.engine.run({ task: "Teste", workingDirectory, workflowId: "cassette-redact" });
  expect(state.status).toBe("completed");
  const raw = await readFile(cassettePath, "utf8");
  expect(raw).not.toContain(secret);
  const cassette = parseCassette(raw);
  expect(cassette.interactions[0]?.response.output).toBe("Resposta: [REDACTED]");
  expect(cassette.interactions[0]?.events.find((e: { type: string }) => e.type === "agent.message")?.content)
    .toBe("Resposta: [REDACTED]");
});
