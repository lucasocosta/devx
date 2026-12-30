import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildResumePlan,
  RecordReplayRuntime,
  MockAgentRuntime,
  SessionStore,
  WorkflowStore,
  createHarness,
  formatSessionDetailCli,
  type HarnessEvent,
} from "../../src/index.js";
import { runCli } from "../../src/cli.js";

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

describe("Pacote 1 (integration): steering ao vivo, max_tool_turns e orçamento", () => {
  it("entrega steering imediatamente no turno ativo sem duplicar na fila, faz fallback quando steer falha e enfileira durante parallel", async () => {
    const homeDir = await makeTempDir("devx-steer-home-");
    const workDir = await makeTempDir("devx-steer-work-");

    const pkgDir = path.join(homeDir, "pkg-steer");
    await mkdir(path.join(pkgDir, "agents"), { recursive: true });
    await writeFile(
      path.join(pkgDir, "agents", "reader.toml"),
      `
id = "reader"
name = "Leitor"
role = "Leitura"
description = "Agente somente leitura"
tools = ["view", "grep"]
max_tool_turns = 10
prompt = "Leia e analise."
`,
      "utf8",
    );
    await writeFile(
      path.join(pkgDir, "workflow.toml"),
      `
id = "wf-steer"
name = "Fluxo Steering"
description = "Testa steering ao vivo, fallback e parallel"

[[stages]]
id = "s1"
title = "Etapa 1"
agent = "reader"
max_tool_turns = 4
prompt_template = "Primeira etapa: {{task}}"

[[stages]]
id = "lenses"
kind = "parallel"
title = "Lentes"
concurrency = 2

[[stages.branches]]
id = "lens-a"
title = "Lente A"
agent = "reader"
max_tool_turns = 3
prompt_template = "Lente A"
[[stages.branches.outputs]]
key = "a"
mode = "capture"

[[stages.branches]]
id = "lens-b"
title = "Lente B"
agent = "reader"
prompt_template = "Lente B"
[[stages.branches.outputs]]
key = "b"
mode = "capture"

[[stages]]
id = "s2"
title = "Etapa 2"
agent = "reader"
prompt_template = "Segunda etapa: {{task}}"
`,
      "utf8",
    );

    const store = new WorkflowStore({ homeDir });
    await store.add(pkgDir);

    let releaseS1!: () => void;
    const s1Started = new Promise<void>((resolve) => {
      releaseS1 = resolve;
    });
    let allowS1Finish!: () => void;
    const s1Barrier = new Promise<void>((resolve) => {
      allowS1Finish = resolve;
    });

    let releaseParallel!: () => void;
    const parallelStarted = new Promise<void>((resolve) => {
      releaseParallel = resolve;
    });
    let allowParallelFinish!: () => void;
    const parallelBarrier = new Promise<void>((resolve) => {
      allowParallelFinish = resolve;
    });

    const runtime = new MockAgentRuntime({
      scripts: {
        s1: async () => {
          releaseS1();
          await s1Barrier;
          return { output: "S1 recebeu: {{live_steering}}" };
        },
        "lenses#1/lens-a#1": async () => {
          releaseParallel();
          await parallelBarrier;
          return { output: "Parecer A" };
        },
        "lenses#1/lens-b#1": async () => {
          await parallelBarrier;
          return { output: "Parecer B" };
        },
        s2: { output: "S2 concluída" },
      },
    });

    const sessionStore = new SessionStore({ homeDir });
    const { engine } = createHarness({
      workingDirectory: workDir,
      homeDir,
      workflowStore: store,
      sessionStore,
      runtime,
    });

    const events: HarnessEvent[] = [];
    engine.subscribe((ev) => events.push(ev));

    const runPromise = engine.run({
      task: "Testar steering",
      workflowId: "wf-steer",
      workingDirectory: workDir,
      autoApprove: true,
    });

    await s1Started;
    // 1) Steering imediato durante etapa agent única
    const d1 = await engine.intervene("Foque no módulo de autenticação");
    expect(d1).toBe("immediate");
    expect(runtime.receivedSteerings).toHaveLength(1);
    expect(runtime.receivedSteerings[0]?.prompt).toBe("Foque no módulo de autenticação");

    // 2) Fallback para fila quando runtime.steer retorna false
    const origSteer = runtime.steer.bind(runtime);
    runtime.steer = async () => false;
    const d2 = await engine.intervene("Nota de fallback para próxima etapa");
    expect(d2).toBe("queued");
    const sent: string[] = [];
    runtime.steer = async (_, text) => {
      sent.push(text);
      return new Promise<boolean>(() => {});
    };
    const pending = [engine.intervene("pendente A"), engine.intervene("pendente B")];
    await Promise.resolve();
    expect(sent).toEqual(["pendente A"]);
    allowS1Finish();
    expect(await Promise.all(pending)).toEqual(["queued", "queued"]);
    runtime.steer = origSteer;

    // 3) Durante etapa parallel, intervene SEMPRE enfileira
    await parallelStarted;
    const d3 = await engine.intervene("Nota durante parallel");
    expect(d3).toBe("queued");
    allowParallelFinish();

    const state = await runPromise;
    expect(state.status).toBe("completed");

    // S1 recebeu steering ao vivo no output
    expect(state.stageResults[0]?.output).toContain("Foque no módulo de autenticação");

    // S2 recebeu APENAS as mensagens enfileiradas (não duplicou a mensagem immediate!)
    const s2Call = runtime.calls.find((c) => c.stageId === "s2");
    expect(s2Call).toBeDefined();
    expect(s2Call!.prompt).not.toContain("Foque no módulo de autenticação");
    expect(s2Call!.prompt).toContain("Nota de fallback para próxima etapa");
    expect(s2Call!.prompt).toMatch(/pendente A[\s\S]*pendente B[\s\S]*Nota durante parallel/);

    // Precedência de max_tool_turns: stage (4) > agent (10), branch-a (3) > agent (10), branch-b herda agent (10)
    expect(runtime.calls.find((c) => c.stageId === "s1")?.maxToolTurns).toBe(4);
    expect(runtime.calls.find((c) => c.stageId === "lens-a")?.maxToolTurns).toBe(3);
    expect(runtime.calls.find((c) => c.stageId === "lens-b")?.maxToolTurns).toBe(10);
    expect(s2Call!.maxToolTurns).toBe(10);

    // Eventos human.intervention e histórico preservam delivery
    const interventionEvents = events.filter((e) => e.type === "human.intervention");
    expect(interventionEvents.map((e) => e.delivery)).toEqual(["immediate", "queued", "queued", "queued", "queued"]);

    const saved = await sessionStore.get(state.runId);
    expect(saved?.interventions.map((i) => i.delivery)).toEqual(["immediate", "queued", "queued", "queued", "queued"]);
    const detailText = formatSessionDetailCli(saved!);
    expect(detailText).toContain("[ao vivo]");
    expect(detailText).toContain("[enfileirado]");
  });

  it("bloqueia nova etapa agent e retry sem disparar on_fail quando orçamento (max_ai_credits / max_calls) é excedido", async () => {
    const homeDir = await makeTempDir("devx-budget-home-");
    const workDir = await makeTempDir("devx-budget-work-");

    const pkgDir = path.join(homeDir, "pkg-budget");
    await mkdir(pkgDir, { recursive: true });
    await writeFile(
      path.join(pkgDir, "workflow.toml"),
      `
id = "wf-budget"
name = "Fluxo Orçamento"
description = "Testa bloqueio terminal de orçamento"

[budget]
max_ai_credits = 1.0

[[stages]]
id = "step1"
title = "Passo 1"
agent = "planner"
max_attempts = 3
prompt_template = "Passo 1: {{task}}"

[[stages]]
id = "step2"
title = "Passo 2"
agent = "developer"
max_attempts = 3
on_fail = "step1"
prompt_template = "Passo 2: {{task}}"
`,
      "utf8",
    );

    const store = new WorkflowStore({ homeDir });
    await store.add(pkgDir);

    // Caso 1: step1 gasta 1.25 credits >= limite 1.0 do workflow.toml -> step2 é bloqueado sem retry nem on_fail
    const rt1 = new MockAgentRuntime({
      scripts: {
        step1: { output: "Passo 1 ok", aiCredits: 1.25 },
        step2: { output: "Não deveria rodar" },
      },
    });
    const h1 = createHarness({
      workingDirectory: workDir,
      homeDir,
      workflowStore: store,
      sessionStore: null,
      runtime: rt1,
    });
    const st1 = await h1.engine.run({
      task: "Testar limite de créditos",
      workflowId: "wf-budget",
      workingDirectory: workDir,
      autoApprove: true,
    });
    expect(st1.status).toBe("failed");
    expect(st1.budget).toEqual({ maxAiCredits: 1.0 });
    expect(rt1.calls.map((c) => c.stageId)).toEqual(["step1"]);
    expect(st1.stageResults.at(-1)?.error).toMatch(/Orçamento excedido.*1,250 AI credits.*1,000 AI credits/);

    const fractional = new MockAgentRuntime({
      scripts: {
        step1: { output: "OK", aiCredits: 0.1 },
        step2: { output: "Erro", status: "failed", aiCredits: 0.7 },
      },
    });
    const hf = createHarness({ workingDirectory: workDir, homeDir, workflowStore: store, sessionStore: null, runtime: fractional });
    const fractions = await hf.engine.run({
      task: "Somar créditos", workflowId: "wf-budget", workingDirectory: workDir, autoApprove: true, maxAiCredits: 0.8,
    });
    expect(fractions.stageResults.map(result => result.stageId)).toEqual(["step1", "step2"]);
    expect(fractions.stageResults.at(-1)?.error).toContain("Orçamento excedido");

    // Caso 2: step1 falha na tentativa 1 e esgota maxCalls=1 -> bloqueia retry (tentativa 2) sem chamar step1 de novo
    const rt2 = new MockAgentRuntime({
      scripts: {
        "step1#1": { output: "Falhou", status: "failed", aiCredits: 0.1 },
        "step1#2": { output: "Não deveria rodar" },
      },
    });
    const h2 = createHarness({
      workingDirectory: workDir,
      homeDir,
      workflowStore: store,
      sessionStore: null,
      runtime: rt2,
    });
    const st2 = await h2.engine.run({
      task: "Testar limite de chamadas em retry",
      workflowId: "wf-budget",
      workingDirectory: workDir,
      autoApprove: true,
      maxCalls: 1,
    });
    expect(st2.status).toBe("failed");
    expect(rt2.calls).toHaveLength(1);
    expect(st2.stageResults).toHaveLength(1);
    const cassettePath = path.join(workDir, "budget.jsonl");
    for (const mode of ["record", "replay"] as const) {
      const runtime = new RecordReplayRuntime({ mode, cassettePath, innerRuntime: mode === "record" ? rt1 : undefined });
      const { engine } = createHarness({ homeDir, workingDirectory: workDir, workflowStore: store, sessionStore: null, runtime });
      const result = await engine.run({ task: "Orçamento", workflowId: "wf-budget", workingDirectory: workDir, autoApprove: true });
      expect(result.usage?.calls).toBe(1);
      expect(result.stageResults.at(-1)?.error).toContain("Orçamento excedido");
    }
    expect(st2.stageResults.at(-1)?.error).toMatch(/Orçamento excedido.*1 chamada realizada >= limite de 1 chamada/);
  });

  it("bloqueia for_each e parallel de forma limpa e terminal quando o orçamento é atingido", async () => {
    const homeDir = await makeTempDir("devx-budget-tree-home-");
    const workDir = await makeTempDir("devx-budget-tree-work-");

    const childDir = path.join(homeDir, "pkg-child");
    await mkdir(childDir, { recursive: true });
    await writeFile(
      path.join(childDir, "workflow.toml"),
      `
id = "child-item"
name = "Filho"
description = "Processa um item"

[[stages]]
id = "work"
title = "Trabalhar"
agent = "developer"
prompt_template = "Item {{artifacts.item}}"
[[stages.outputs]]
key = "res"
mode = "capture"
`,
      "utf8",
    );

    const parentDir = path.join(homeDir, "pkg-parent");
    await mkdir(path.join(parentDir, "agents"), { recursive: true });
    await writeFile(
      path.join(parentDir, "agents", "reader.toml"),
      `
id = "reader"
name = "Leitor"
role = "Leitura"
description = "Somente leitura"
tools = ["view"]
prompt = "Analise."
`,
      "utf8",
    );
    await writeFile(
      path.join(parentDir, "workflow.toml"),
      `
id = "parent-budget"
name = "Pai"
description = "for_each com orçamento"

[dependencies]
child-item = "../pkg-child"

[[stages]]
id = "batch"
kind = "workflow"
workflow = "child-item"
for_each = "items"
title = "Lote"
max_attempts = 2
[[stages.outputs]]
key = "results"
from = "res"
mode = "capture"
`,
      "utf8",
    );

    const parallelDir = path.join(homeDir, "pkg-parallel");
    await mkdir(path.join(parallelDir, "agents"), { recursive: true });
    await writeFile(
      path.join(parallelDir, "agents", "reader.toml"),
      `
id = "reader"
name = "Leitor"
role = "Leitura"
description = "Somente leitura"
tools = ["view"]
prompt = "Analise."
`,
      "utf8",
    );
    await writeFile(
      path.join(parallelDir, "workflow.toml"),
      `
id = "parallel-budget"
name = "Paralelo"
description = "parallel com orçamento"

[[stages]]
id = "lenses"
kind = "parallel"
title = "Lentes"
concurrency = 2
max_attempts = 2

[[stages.branches]]
id = "b1"
title = "B1"
agent = "reader"
prompt_template = "B1"
[[stages.branches.outputs]]
key = "o1"
mode = "capture"

[[stages.branches]]
id = "b2"
title = "B2"
agent = "reader"
prompt_template = "B2"
[[stages.branches.outputs]]
key = "o2"
mode = "capture"
`,
      "utf8",
    );

    const store = new WorkflowStore({ homeDir });
    await store.add(childDir);
    await store.add(parentDir);
    await store.add(parallelDir);

    // for_each: 2 itens, limite maxCalls=1 -> item 1 roda, item 2 é bloqueado sem retry do pai
    const rtBatch = new MockAgentRuntime({
      scripts: {
        work: { output: "ok", aiCredits: 0.5 },
      },
    });
    const hBatch = createHarness({
      workingDirectory: workDir,
      homeDir,
      workflowStore: store,
      sessionStore: null,
      runtime: rtBatch,
    });
    const stBatch = await hBatch.engine.run({
      task: "Rodar lote",
      workflowId: "parent-budget",
      workingDirectory: workDir,
      autoApprove: true,
      maxCalls: 1,
      initialArtifacts: { items: { content: '["um", "dois"]' } },
    });
    expect(stBatch.status).toBe("failed");
    expect(rtBatch.calls).toHaveLength(1);
    expect(stBatch.stageResults.at(-1)?.error).toContain("Orçamento excedido");

    // parallel (concurrency = 2): b1 consome 1 chamada, b2 é bloqueado sem retry
    const rtPar = new MockAgentRuntime({
      scripts: {
        "lenses#1/b1#1": { output: "ok b1", aiCredits: 0.5 },
        "lenses#1/b2#1": { output: "não deve rodar" },
      },
    });
    const hPar = createHarness({
      workingDirectory: workDir,
      homeDir,
      workflowStore: store,
      sessionStore: null,
      runtime: rtPar,
    });
    const stPar = await hPar.engine.run({
      task: "Rodar paralelo",
      workflowId: "parallel-budget",
      workingDirectory: workDir,
      autoApprove: true,
      maxCalls: 1,
    });
    expect(stPar.status).toBe("failed");
    expect(rtPar.calls.map((c) => c.stageId)).toEqual(["b1"]);
    expect(stPar.stageResults.at(-1)?.error).toContain("Orçamento excedido");
  });

  it("respeita precedência de orçamento CLI > config.toml > workflow.toml via runCli", async () => {
    const homeDir = await makeTempDir("devx-cli-budget-home-");
    const workDir = await makeTempDir("devx-cli-budget-work-");

    // workflow.toml com max_calls = 1 (falharia na 2ª etapa do fluxo de 2 etapas)
    const pkgDir = path.join(homeDir, "pkg-prec");
    await mkdir(pkgDir, { recursive: true });
    await writeFile(
      path.join(pkgDir, "workflow.toml"),
      `
id = "wf-prec"
name = "Precedência"
description = "Testa precedência de orçamento"

[budget]
max_calls = 1

[[stages]]
id = "a"
title = "A"
agent = "planner"
prompt_template = "A: {{task}}"

[[stages]]
id = "b"
title = "B"
agent = "developer"
prompt_template = "B: {{task}}"
`,
      "utf8",
    );

    const store = new WorkflowStore({ homeDir });
    await store.add(pkgDir);

    const prevHome = process.env.HOME;
    const prevProfile = process.env.USERPROFILE;
    process.env.USERPROFILE = homeDir;
    process.env.HOME = homeDir;
    try {
      // 1) Sem config.toml nem CLI -> usa workflow.toml (max_calls = 1) -> falha (código 1)
      const codeFromWorkflow = await runCli([
        "run",
        "teste",
        "--workflow",
        "wf-prec",
        "--cwd",
        workDir,
        "--mock",
        "--headless",
        "-y",
      ]);
      expect(codeFromWorkflow).toBe(1);
      const sessions = new SessionStore();
      const [first] = await sessions.list({ workingDirectory: workDir });
      expect(first?.budget?.maxCalls).toBe(1);
      const resume = (id: string, limit: number) => runCli([
        "resume", id, "--max-calls", String(limit), "--mock", "--headless", "-y",
      ]);
      expect(await resume(first!.runId, 1)).toBe(1);
      const blocked = (await sessions.list({ workingDirectory: workDir })).find(s => s.runId === first!.runId)!;
      expect(blocked.usage.calls).toBe(1);
      expect(blocked.resumeCount).toBe(1);
      expect(await resume(blocked.runId, 2)).toBe(0);

      // 2) config.toml define max_calls = 2 -> sobrescreve workflow.toml -> passa (código 0)
      await mkdir(path.join(workDir, ".devx"), { recursive: true });
      await writeFile(
        path.join(workDir, ".devx", "config.toml"),
        `[budget]\nmax_calls = 2\n`,
        "utf8",
      );
      const codeFromConfig = await runCli([
        "run",
        "teste",
        "--workflow",
        "wf-prec",
        "--cwd",
        workDir,
        "--mock",
        "--headless",
        "-y",
      ]);
      expect(codeFromConfig).toBe(0);

      // 3) CLI --max-calls 1 -> sobrescreve config.toml -> falha (código 1)
      const codeFromCli = await runCli([
        "run",
        "teste",
        "--workflow",
        "wf-prec",
        "--cwd",
        workDir,
        "--mock",
        "--headless",
        "-y",
        "--max-calls",
        "1",
      ]);
      expect(codeFromCli).toBe(1);
    } finally {
      if (prevProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = prevProfile;
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
    }
  });
});

describe("Transições com orçamento esgotado", () => {
  it.each(["verdict", "on_fail", "revise", "approve"])("controla a transição %s e preserva a fila em gate e script", async (transition) => {
    const homeDir = await makeTempDir("devx-transition-home-");
    const workingDirectory = await makeTempDir("devx-transition-work-");
    const pkg = path.join(homeDir, "transitions");
    await mkdir(pkg);
    const gate = transition === "revise" || transition === "approve";
    await writeFile(path.join(pkg, "workflow.toml"), `
id = "transitions"
name = "Transições"
description = "Orçamento no redirecionamento"
[[stages]]
id = "review"
title = "Revisão"
agent = "reviewer"
prompt_template = "{{task}}"
max_attempts = 2
${gate ? 'gate = "approval"' : 'on_fail = "recover"'}
${transition === "verdict" ? '[stages.on]\nfix = "recover"\nok = "complete"' : ""}
[[stages]]
id = "recover"
title = "Recuperação"
kind = "script"
command = ["true"]
[[stages]]
id = "finish"
title = "Final"
agent = "developer"
prompt_template = "{{task}}"
`);
    const workflowStore = new WorkflowStore({ homeDir });
    await workflowStore.add(pkg);
    const runtime = new MockAgentRuntime({
      scripts: { review: { output: "VERDICT: fix", status: transition === "on_fail" ? "failed" : "passed" } },
    });
    const { engine } = createHarness({ homeDir, workingDirectory, workflowStore, runtime, sessionStore: null });
    const queued: Array<Promise<string | undefined>> = [];
    engine.subscribe(event => {
      if (event.type === "tool.started" && event.stageId === "recover") queued.push(engine.intervene("durante script"));
    });
    const state = await engine.run({
      workflowId: "transitions", task: "teste", workingDirectory, maxCalls: transition === "approve" ? 2 : 1,
      approvalHandler: async () => {
        queued.push(engine.intervene("durante gate"));
        return { action: transition === "revise" ? "revise" : "approve" };
      },
    });
    if (transition === "approve") {
      expect(state.status).toBe("completed");
      expect(await Promise.all(queued)).toEqual(["queued", "queued"]);
      expect(runtime.calls.at(-1)?.prompt).toContain("durante script");
      expect(runtime.receivedSteerings).toHaveLength(0);
    } else {
      expect(state.status).toBe("failed");
      expect(state.stageResults.map(result => result.stageId)).toEqual(["review"]);
      expect(state.stageResults[0]?.error).toContain("Orçamento excedido");
    }
  });
});

it("soma toda a cadeia de retomadas no orçamento, mesmo quando as sessões anteriores não tinham teto", async () => {
  const cadeia = async (tetos: Array<number | undefined>, apagar?: number, inPlaceFrom = Infinity) => {
    const homeDir = await makeTempDir("devx-cadeia-home-");
    const workDir = await makeTempDir("devx-cadeia-work-");
    const pkgDir = path.join(homeDir, "pkg-cadeia");
    await mkdir(pkgDir);
    await writeFile(path.join(pkgDir, "workflow.toml"), `id = "cadeia"
name = "Cadeia"
description = "Duas etapas"
[[stages]]
id = "um"
title = "Um"
agent = "planner"
prompt_template = "Um"
[[stages]]
id = "dois"
title = "Dois"
agent = "developer"
max_attempts = 1
prompt_template = "Dois"
`);
    const store = new WorkflowStore({ homeDir });
    await store.add(pkgDir);
    const sessionStore = new SessionStore({ homeDir });
    const runtime = new MockAgentRuntime({ scripts: { dois: { status: "failed", output: "", error: "quebrou", aiCredits: 0.5 } } });
    const { engine } = createHarness({ workingDirectory: workDir, homeDir, runtime, sessionStore });
    const sessoes: Array<{ anterior?: number; chamadas: number }> = [];
    let runId: string | undefined;
    const ids: string[] = [];
    for (const maxCalls of tetos) {
      const antes = runtime.calls.length;
      const plano = runId
        ? await buildResumePlan((await sessionStore.get(runId))!, { homeDir, newRun: ids.length < inPlaceFrom })
        : { task: "Cadeia", workflowId: "cadeia", workingDirectory: workDir };
      const state = await engine.run({ ...plano, autoApprove: true, ...(maxCalls ? { maxCalls } : {}) });
      runId = state.runId;
      ids.push(runId);
      sessoes.push({ anterior: state.budget?.previousUsage?.calls, chamadas: runtime.calls.length - antes });
      if (apagar === ids.length) await rm(path.join(homeDir, ".devx", "sessions", `${ids[0]}.jsonl`));
    }
    return sessoes;
  };

  expect((await cadeia([undefined, undefined, 3, 4], undefined, 2)).slice(-2)).toEqual([
    { anterior: 2, chamadas: 0 }, { anterior: 2, chamadas: 1 },
  ]);
  expect(await cadeia([undefined, undefined, 3])).toEqual([
    { anterior: undefined, chamadas: 2 }, { anterior: undefined, chamadas: 1 }, { anterior: 3, chamadas: 0 },
  ]);
  // Uma sessão intermediária com teto já guarda o acumulado e não pode ser somada de novo.
  expect((await cadeia([undefined, undefined, 9, 9])).at(-1)).toEqual({ anterior: 4, chamadas: 1 });
  expect((await cadeia([undefined, 3])).at(-1)).toEqual({ anterior: 2, chamadas: 1 });
  // Se a sessão mais antiga saiu do histórico, conta o que ainda existe.
  expect((await cadeia([undefined, undefined, 9], 2)).at(-1)).toEqual({ anterior: 1, chamadas: 1 });
});

it("na retomada o id local não colide com a sessão real r1 e o evento desta só conta uma vez", async () => {
  const homeDir = await makeTempDir("devx-retomada-custo-");
  const workingDirectory = await makeTempDir("devx-retomada-proj-");
  const runtime = new MockAgentRuntime({ scripts: {
    implement: req => {
      for (let i = 0; i < 2; i++) req.emit({
        type: "usage.recorded", timestamp: new Date().toISOString(), agentId: req.agent.id, stageId: req.stageId,
        usageId: "mock-usage-quick-fix-implement-1", sourceSessionId: "r1", model: "modelo",
        aiCredits: 1, aiCreditsStatus: "complete", inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, reasoningTokens: 0,
      });
      return { status: "failed", output: "", error: "falha" };
    },
  } });
  const { engine, sessionStore } = createHarness({ homeDir, workingDirectory, runtime });
  const initial = await engine.run({ task: "teste", workingDirectory, workflowId: "quick-fix", autoApprove: true });
  expect(initial.usage?.calls).toBe(3);
  for (const calls of [5, 7]) {
    const plan = await buildResumePlan((await sessionStore!.get(initial.runId))!);
    const state = await engine.run({ ...plan, autoApprove: true, maxCalls: 7 });
    const saved = (await sessionStore!.get(initial.runId))!;
    expect(state.usage?.calls).toBe(calls);
    expect(saved.usage).toEqual(state.usage);
    expect(saved.usageKeys).toEqual([JSON.stringify(["r1", "mock-usage-quick-fix-implement-1"])]);
    expect(saved.stageRuns.reduce((sum, run) => sum + run.usage.calls, 0)).toBe(calls);
  }
});
