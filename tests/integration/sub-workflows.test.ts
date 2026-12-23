import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LocalScriptExecutor,
  MockAgentRuntime,
  RecordReplayRuntime,
  parseCassette,
  resolveDefaultDirectories,
  WorkflowDefinitionSchema,
  createHarness,
  type HarnessEvent,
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

describe("Fase 2 (v0.4.0): Sub-workflows compostos (kind='workflow') e verify-and-test", () => {
  it("executa verify-and-test sozinho sem insumos e exclui workflow manual do roteamento automático", async () => {
    const cwd = await makeTempDir("devx-verify-standalone-");
    const runtime = new MockAgentRuntime({
      scripts: {
        "test#1": { output: "STATUS: PASS — 12/12 testes passaram." },
      },
    });
    const harness = createHarness({ workingDirectory: cwd, runtime });

    // Roteamento automático nunca escolhe verify-and-test (manual)
    const routed = await harness.workflowRegistry.selectWorkflow("rodar verify-and-test");
    expect(routed.workflow.id).not.toBe("verify-and-test");

    // Execução explícita sozinho funciona sem nenhum input obrigatório
    const state = await harness.engine.run({
      task: "Rodar testes do repositório",
      workflowId: "verify-and-test",
      workingDirectory: cwd,
      autoApprove: true,
    });

    expect(state.status).toBe("completed");
    expect(state.artifacts["test_report"]).toContain("12/12 testes passaram");
  });

  it("compõe sub-workflows com mapeamento inputs(as)/outputs(from), gates inherit/skip, escopo isolado e créditos sem duplicação", async () => {
    const bundlesRoot = await makeTempDir("devx-subwf-bundles-");
    const projectDir = await makeTempDir("devx-subwf-proj-");

    // Sub-workflow "child-qa" com agente privado homônimo "specialist" e gate interno
    const childDir = path.join(bundlesRoot, "child-qa");
    await mkdir(path.join(childDir, "agents"), { recursive: true });
    await writeFile(
      path.join(childDir, "agents", "specialist.toml"),
      `id = "specialist"
name = "QA Specialist"
role = "qa"
description = "Especialista do filho"
prompt = "PROMPT_DO_FILHO"
`,
      "utf8",
    );
    await writeFile(
      path.join(childDir, "workflow.toml"),
      `id = "child-qa"
name = "QA Filho"
description = "Sub-workflow reutilizável"

[[stages]]
id = "check"
title = "Checar"
agent = "specialist"
gate = "approval"
max_attempts = 1
prompt_template = "Requisitos: {{artifacts.reqs}}"

  [[stages.inputs]]
  key = "reqs"
  required = true

  [[stages.outputs]]
  key = "qa_summary"
  mode = "capture"
  required = true

[[stages]]
id = "score"
title = "Pontuar"
agent = "specialist"
max_attempts = 1
prompt_template = "Pontue: {{artifacts.qa_summary}}"

  [[stages.inputs]]
  key = "qa_summary"
  required = true

  [[stages.outputs]]
  key = "qa_score"
  mode = "capture"
  required = true
`,
      "utf8",
    );

    // Workflow pai com agente privado homônimo "specialist" diferente do filho, chamando child-qa duas vezes!
    const parentDir = path.join(bundlesRoot, "parent-flow");
    await mkdir(path.join(parentDir, "agents"), { recursive: true });
    await writeFile(
      path.join(parentDir, "agents", "specialist.toml"),
      `id = "specialist"
name = "Parent Specialist"
role = "planner"
description = "Especialista do pai"
prompt = "PROMPT_DO_PAI"
`,
      "utf8",
    );
    await writeFile(
      path.join(parentDir, "workflow.toml"),
      `id = "parent-flow"
name = "Pai Composto"
description = "Chama child-qa duas vezes com múltiplos exports e gates"

[artifacts]
dir = ".devx/specs/{{run_slug}}"

[[stages]]
id = "draft"
title = "Rascunho"
agent = "specialist"
prompt_template = "Crie spec: {{task}}"

  [[stages.outputs]]
  key = "spec"
  path = "{{artifacts_dir}}/spec.md"
  mode = "capture"

[[stages]]
id = "qa-first"
kind = "workflow"
title = "QA Inicial"
workflow = "child-qa"
gates = "skip"

  [[stages.inputs]]
  key = "spec"
  as = "reqs"

  [[stages.outputs]]
  key = "first_summary"
  from = "qa_summary"
  path = "{{artifacts_dir}}/first-summary.md"

  [[stages.outputs]]
  key = "first_score"
  from = "qa_score"

[[stages]]
id = "qa-second"
kind = "workflow"
title = "QA Final"
workflow = "child-qa"
gates = "inherit"

  [[stages.inputs]]
  key = "spec"
  as = "reqs"

  [[stages.outputs]]
  key = "final_score"
  from = "qa_score"
`,
      "utf8",
    );

    const stopSpy = vi.fn(async () => {});
    const runtime = Object.assign(
      new MockAgentRuntime({
        scripts: {
          "draft#1": { output: "SPEC_CONTEUDO", aiCredits: 0.1 },
          "qa-first#1/child-qa/check#1": (req) => {
            expect(req.agent.prompt).toBe("PROMPT_DO_FILHO");
            expect(req.prompt).toContain("SPEC_CONTEUDO");
            return { output: "RESUMO_1", aiCredits: 0.2 };
          },
          "qa-first#1/child-qa/score#1": { output: "SCORE_1", aiCredits: 0.3 },
          "qa-second#1/child-qa/check#1": { output: "RESUMO_2", aiCredits: 0.4 },
          "qa-second#1/child-qa/score#1": { output: "SCORE_2", aiCredits: 0.5 },
        },
      }),
      { stop: stopSpy },
    );

    const cassettePath = path.join(projectDir, "composed-cassette.jsonl");
    const recordRuntime = new RecordReplayRuntime({
      mode: "record",
      cassettePath,
      innerRuntime: runtime,
    });

    const harness = createHarness({
      workingDirectory: projectDir,
      workflowDirs: [bundlesRoot],
      runtime: recordRuntime,
      scriptExecutor: new LocalScriptExecutor(),
    });

    const events: HarnessEvent[] = [];
    harness.engine.subscribe((e) => events.push(e));

    const gateTitles: string[] = [];
    const state = await harness.engine.run({
      task: "Fluxo composto",
      workflowId: "parent-flow",
      workingDirectory: projectDir,
      approvalHandler: async (req) => {
        gateTitles.push(req.stageTitle);
        return { action: "approve" };
      },
    });

    expect(state.status).toBe("completed");
    expect(stopSpy).toHaveBeenCalledTimes(1);
    // Apenas qa-second (gates="inherit") pediu aprovação; qa-first (gates="skip") pulou o gate interno!
    expect(gateTitles).toEqual(["QA Final › Checar"]);
    expect(state.artifacts["first_summary"]).toBe("RESUMO_1");
    expect(state.artifacts["first_score"]).toBe("SCORE_1");
    expect(state.artifacts["final_score"]).toBe("SCORE_2");
    expect(await readFile(state.artifactRecords!["first_summary"]!.path!, "utf8")).toBe("RESUMO_1");
    // Créditos somados exatamente uma vez (0.1 + 0.2 + 0.3 + 0.4 + 0.5 = 1.5)
    expect(state.usage?.aiCredits).toBeCloseTo(1.5, 5);
    // Só a raiz emitiu workflow.started/completed e artifact.saved públicos!
    expect(events.filter((e) => e.type === "workflow.started")).toHaveLength(1);
    expect(events.filter((e) => e.type === "workflow.completed")).toHaveLength(1);
    const savedKeys = events
      .filter((e): e is Extract<HarnessEvent, { type: "artifact.saved" }> => e.type === "artifact.saved")
      .map((e) => e.key);
    expect(savedKeys).toEqual(["spec", "first_summary", "first_score", "final_score"]);

    // Agente privado do pai foi usado em draft (não o do filho)
    expect(runtime.calls[0]?.agent.prompt).toBe("PROMPT_DO_PAI");

    // Cassette v2 reproduz exatamente a mesma árvore com duas chamadas distintas ao mesmo filho!
    const rawCassette = parseCassette(await readFile(cassettePath, "utf8"));
    expect(rawCassette.version).toBe(2);
    expect(rawCassette.interactions).toHaveLength(5);

    const replayHarness = createHarness({
      workingDirectory: projectDir,
      workflowDirs: [bundlesRoot],
      runtime: new RecordReplayRuntime({ mode: "replay", cassettePath }),
    });
    const replayed = await replayHarness.engine.run({
      task: "Fluxo composto",
      workflowId: "parent-flow",
      workingDirectory: projectDir,
      autoApprove: true,
    });
    expect(replayed.status).toBe("completed");
    expect(replayed.artifacts["first_score"]).toBe("SCORE_1");
    expect(replayed.artifacts["final_score"]).toBe("SCORE_2");
    expect(replayed.usage?.aiCredits).toBeCloseTo(1.5, 5);
  });

  it("detecta ciclos, permite diamante, valida saídas exportadas e propaga abort do filho", async () => {
    const bundlesRoot = await makeTempDir("devx-graph-");
    const projectDir = await makeTempDir("devx-graph-proj-");

    // Ciclo A -> B -> A
    await mkdir(path.join(bundlesRoot, "wf-a"), { recursive: true });
    await mkdir(path.join(bundlesRoot, "wf-b"), { recursive: true });
    await writeFile(
      path.join(bundlesRoot, "wf-a", "workflow.toml"),
      `id = "wf-a"
name = "A"
description = "A"
[[stages]]
id = "call-b"
kind = "workflow"
title = "Chamar B"
workflow = "wf-b"
`,
      "utf8",
    );
    await writeFile(
      path.join(bundlesRoot, "wf-b", "workflow.toml"),
      `id = "wf-b"
name = "B"
description = "B"
[[stages]]
id = "call-a"
kind = "workflow"
title = "Chamar A"
workflow = "wf-a"
`,
      "utf8",
    );

    // Diamante válido: top -> left & right -> leaf (e saída inválida em bad-export)
    for (const id of ["leaf", "left", "right", "diamond", "bad-export"]) {
      await mkdir(path.join(bundlesRoot, id), { recursive: true });
    }
    await writeFile(
      path.join(bundlesRoot, "leaf", "workflow.toml"),
      `id = "leaf"
name = "Leaf"
description = "Folha"
[[stages]]
id = "run"
title = "Run"
agent = "tester"
gate = "approval"
prompt_template = "{{task}}"
[[stages.outputs]]
key = "leaf_out"
mode = "capture"
`,
      "utf8",
    );
    await writeFile(
      path.join(bundlesRoot, "left", "workflow.toml"),
      `id = "left"
name = "Left"
description = "Left"
[[stages]]
id = "l"
kind = "workflow"
title = "L"
workflow = "leaf"
[[stages.outputs]]
key = "left_out"
from = "leaf_out"
`,
      "utf8",
    );
    await writeFile(
      path.join(bundlesRoot, "right", "workflow.toml"),
      `id = "right"
name = "Right"
description = "Right"
[[stages]]
id = "r"
kind = "workflow"
title = "R"
workflow = "leaf"
[[stages.outputs]]
key = "right_out"
from = "leaf_out"
`,
      "utf8",
    );
    await writeFile(
      path.join(bundlesRoot, "diamond", "workflow.toml"),
      `id = "diamond"
name = "Diamond"
description = "Diamante"
[[stages]]
id = "s1"
kind = "workflow"
title = "S1"
workflow = "left"
[[stages]]
id = "s2"
kind = "workflow"
title = "S2"
workflow = "right"
`,
      "utf8",
    );
    await writeFile(
      path.join(bundlesRoot, "bad-export", "workflow.toml"),
      `id = "bad-export"
name = "Bad Export"
description = "Exporta chave inexistente"
[[stages]]
id = "s1"
kind = "workflow"
title = "S1"
workflow = "leaf"
[[stages.outputs]]
key = "x"
from = "nao_existe"
`,
      "utf8",
    );

    const stopSpy = vi.fn(async () => {});
    const runtime = Object.assign(new MockAgentRuntime(), { stop: stopSpy });
    const harness = createHarness({
      workingDirectory: projectDir,
      workflowDirs: [bundlesRoot],
      runtime,
    });
    await harness.workflowRegistry.discover();

    const cycleCheck = await harness.workflowRegistry.validateReferences(
      harness.workflowRegistry.get("wf-a")!,
      harness.agentRegistry,
      harness.skillRegistry,
      harness.toolRegistry,
    );
    expect(cycleCheck.valid).toBe(false);
    expect(cycleCheck.errors.join("\n")).toMatch(/Ciclo de workflows detectado.*wf-a -> wf-b -> wf-a/);

    const badExportCheck = await harness.workflowRegistry.validateReferences(
      harness.workflowRegistry.get("bad-export")!,
      harness.agentRegistry,
      harness.skillRegistry,
      harness.toolRegistry,
    );
    expect(badExportCheck.valid).toBe(false);
    expect(badExportCheck.errors.join("\n")).toMatch(/nao_existe/);

    const diamondCheck = await harness.workflowRegistry.validateReferences(
      harness.workflowRegistry.get("diamond")!,
      harness.agentRegistry,
      harness.skillRegistry,
      harness.toolRegistry,
    );
    expect(diamondCheck.valid).toBe(true);

    // Abort dentro do filho propaga até a raiz (sem retry) e encerra runtime mesmo sem agente direto na raiz!
    const aborted = await harness.engine.run({
      task: "Abortar no filho",
      workflowId: "diamond",
      workingDirectory: projectDir,
      approvalHandler: async () => ({ action: "abort", feedback: "Parar agora" }),
    });
    expect(aborted.status).toBe("aborted");
    expect(runtime.calls).toHaveLength(1);
    expect(stopSpy).toHaveBeenCalledTimes(1);
  });
});

async function composedHarness(parent: string, child: string, output = "## OK\nOriginal") {
  const workingDirectory = await makeTempDir("devx-composition-");
  for (const [id, body] of [["parent", parent], ["child", child]] as const) {
    await writeFile(path.join(workingDirectory, id + ".toml"),
      `id = "${id}"\nname = "${id}"\ndescription = "${id}"\n${body}`);
  }
  const runtime = new MockAgentRuntime({ scripts: { check: { output } } });
  const harness = createHarness({
    workingDirectory, runtime, workflowDirs: [workingDirectory], scriptExecutor: new LocalScriptExecutor(),
  });
  return { ...harness, runtime, options: { workingDirectory, workflowId: "parent", task: "QA" } };
}

const callChild = `
[[stages]]
id = "qa"
kind = "workflow"
title = "QA"
workflow = "child"
`;
const childCheck = `
[[stages]]
id = "check"
title = "Teste"
agent = "tester"
prompt_template = "Teste"
`;

it.each(["valid", "missing", "rejected"])("promove apenas o rascunho aprovado e revalidado (%s)", async variant => {
  const { engine, options } = await composedHarness(`
[artifacts]
dir = "out"
${callChild}
gate = "approval"
max_attempts = 1
[[stages.outputs]]
key = "report"
from = "check"
required_sections = ["## OK"]
[[stages.after]]
name = "check"
command = ["node", "validate.cjs"]
`, childCheck);
  const final = path.join(options.workingDirectory, "out/report.md");
  await mkdir(path.dirname(final));
  await writeFile(final, "Aprovado");
  await writeFile(path.join(options.workingDirectory, "validate.cjs"), `
    const fs = require("node:fs");
    const data = JSON.parse(fs.readFileSync(0, "utf8"));
    const text = fs.readFileSync(data.artifactPaths.report, "utf8");
    if (text !== data.artifacts.report || text.includes("rejected")) process.exit(1);
    fs.appendFileSync("runs", "x");
  `);
  const edited = variant === "missing" ? "Sem seção" : "## OK\n" + variant;
  const state = await engine.run({ ...options, permissions: { mode: "approve-all" }, approvalHandler: async request => {
    const draft = request.producedArtifacts![0]!.path!;
    expect(draft).not.toBe(final);
    expect(await readFile(final, "utf8")).toBe("Aprovado");
    expect(await readFile(draft, "utf8")).toBe("## OK\nOriginal");
    await writeFile(draft, edited);
    return { action: "approve" };
  } });
  expect(state.status).toBe(variant === "valid" ? "completed" : "failed");
  expect(state.artifacts.report).toBe(variant === "valid" ? edited : undefined);
  expect(await readFile(final, "utf8")).toBe(variant === "valid" ? edited : "Aprovado");
  expect(await readFile(path.join(options.workingDirectory, "runs"), "utf8")).toBe(variant === "valid" ? "xx" : "x");
});

it("não exporta um insumo homônimo quando o produtor é pulado", async () => {
  const { engine, options } = await composedHarness(`${callChild}
max_attempts = 1
[[stages.inputs]]
key = "check"
[[stages.outputs]]
key = "report"
from = "check"
`, childCheck + 'gate = "approval"');
  const state = await engine.run({ ...options, initialArtifacts: { check: { content: "insumo" } },
    approvalHandler: () => ({ action: "skip" }) });
  expect(state.status).toBe("failed");
  expect(state.stageResults[0]?.error).toContain("não foi produzido");
  expect(state.artifacts.report).toBeUndefined();
});

it("encaminha revisão e intervenção ao filho na nova tentativa", async () => {
  const { engine, runtime, options } = await composedHarness(callChild + 'gate = "approval"', childCheck);
  engine.subscribe(event => {
    if (event.type === "stage.started" && event.callPath?.startsWith("qa#2/")) engine.intervene("Orientação ao vivo");
  });
  const state = await engine.run({ ...options, approvalHandler: req => req.attempt === 1
    ? { action: "revise", feedback: "Corrigir o relatório" } : { action: "approve" } });
  expect(state.status).toBe("completed");
  expect(runtime.calls[1]?.prompt).toContain("Corrigir o relatório");
  expect(runtime.calls[1]?.prompt).toContain("Orientação ao vivo");
});

it("interrompe a árvore após cancelamento no gate ou limite global", async () => {
  const { engine, runtime, options } = await composedHarness(callChild, childCheck + 'gate = "approval"');
  const controller = new AbortController();
  const state = await engine.run({ ...options, signal: controller.signal, approvalHandler: () => {
    controller.abort();
    return { action: "approve" };
  } });
  expect(state.status).toBe("aborted");
  expect(runtime.calls).toHaveLength(1);
  const failed = await engine.run({ ...options, maxTotalSteps: 1 });
  expect(failed.status).toBe("failed");
  expect(failed.stageResults).toHaveLength(1);
  expect(failed.stageResults[0]?.error).toContain("Limite global");
  expect(runtime.calls).toHaveLength(1);
});

it("rejeita colisões entre etapas e saídas do filho fora da própria chamada", async () => {
  const { engine, options } = await composedHarness(`[artifacts]
dir = "out"
${callChild}
[[stages.outputs]]
key = "report"
from = "check"
${callChild.replace('id = "qa"', 'id = "repeat"')}
[[stages.outputs]]
key = "other"
from = "check"
path = "out/report.md"
`, childCheck);
  await expect(engine.run(options)).rejects.toThrow(/Caminho de saída duplicado/);
  const unsafe = await composedHarness(`[artifacts]
dir = "out"
${callChild}`, childCheck + `
[[stages.outputs]]
key = "check"
path = "out/report.md"
`);
  await expect(unsafe.engine.run(unsafe.options)).rejects.toThrow(/fora do diretório/);
});

it("mantém feature em memória e retoma sdd com relatório pré-carregado ou test explícito", async () => {
  const workingDirectory = await makeTempDir("devx-resume-");
  const runtime = new MockAgentRuntime({ scripts: { test: { output: "Relatório novo" } } });
  const { engine } = createHarness({ workingDirectory, runtime });
  const options = { workingDirectory, task: "QA", autoApprove: true };
  const state = await engine.run({ ...options, workflowId: "feature" });
  expect(state.status).toBe("completed");
  expect(state.artifactsDir).toBeUndefined();
  await expect(readFile(path.join(workingDirectory, ".devx/specs"))).rejects.toMatchObject({ code: "ENOENT" });
  await writeFile(path.join(workingDirectory, "report.md"), "Relatório prévio");
  const initialArtifacts = {
    spec: { content: "## Objetivo\n## Requisitos\n## Critérios de Aceite" },
    plan: { content: "Plano com validação de limites" }, tasks: { content: "Tarefas" },
    implementation: { content: "Implementação" }, test_report: "report.md",
  };
  for (const fromStage of [undefined, "test"]) {
    runtime.calls.length = 0;
    const resumed = await engine.run({ ...options, workflowId: "sdd", fromStage, initialArtifacts });
    expect(resumed.status).toBe("completed");
    expect(runtime.calls.map(c => c.stageId)).toEqual(fromStage ? ["test", "review"] : ["review"]);
    if (fromStage) expect(runtime.calls[0]?.prompt).toContain("Plano com validação de limites");
    expect(runtime.calls.at(-1)?.prompt).toContain(fromStage ? "Relatório novo" : "Relatório prévio");
  }
});

it("valida também o ramo mais longo do diamante e bloqueia ciclos e profundidade em execução", async () => {
  const { engine, options, workflowRegistry, agentRegistry, skillRegistry } = await composedHarness(
    callChild + callChild.replace('"qa"', '"long"').replace('"child"', '"link1"'),
    callChild.replace('"child"', '"leaf"'),
  );
  const write = (id: string, body: string) => writeFile(path.join(options.workingDirectory, id + ".toml"),
    `id = "${id}"\nname = "${id}"\ndescription = "${id}"\n${body}`);
  await write("leaf", childCheck);
  for (let i = 1; i <= 4; i++) {
    await write("link" + i, callChild.replace('"child"', i < 4 ? `"link${i + 1}"` : '"child"'));
  }
  await workflowRegistry.discover();
  const check = await workflowRegistry.validateReferences(workflowRegistry.get("parent")!, agentRegistry, skillRegistry);
  expect(check.errors.join("\n")).toMatch(/long.*Profundidade máxima/);
  expect((await engine.run({ ...options, workflowId: "link1" })).status).toBe("completed");
  vi.spyOn(workflowRegistry, "validateReferences").mockResolvedValue({ valid: true, errors: [] });
  await expect(engine.run(options)).rejects.toThrow(/Profundidade máxima/);
  await write("leaf", callChild);
  await workflowRegistry.discover();
  await expect(engine.run(options)).rejects.toThrow(/Ciclo de workflows/);
});

it("rejeita duplicatas v2 e reproduz o test de feature gravado em v1 com escopo único", async () => {
  const workingDirectory = await makeTempDir("devx-old-cassette-");
  const cassettePath = path.join(workingDirectory, "feature.jsonl");
  const options = { task: "QA", workflowId: "feature", workingDirectory, autoApprove: true };
  const recorder = new RecordReplayRuntime({ mode: "record", cassettePath, innerRuntime: new MockAgentRuntime() });
  const original = await createHarness({ workingDirectory, runtime: recorder }).engine.run(options);
  const cassette = parseCassette(await readFile(cassettePath, "utf8"));
  const test = cassette.interactions.find((item: { stageId: string }) => item.stageId === "test");
  expect(test.callPath).toBe("test#1/verify-and-test/test#1");
  expect(test.events.every((event: { callPath?: string }) => !event.callPath)).toBe(true);
  const replay = new RecordReplayRuntime({ mode: "replay", cassettePath });
  await writeFile(cassettePath, JSON.stringify({ ...cassette, interactions: [...cassette.interactions, test] }));
  await expect(replay.start()).rejects.toThrow(/duplicada/);
  cassette.version = 1;
  delete test.callPath;
  test.workflowId = "feature";
  test.key = "feature:test#1";
  await writeFile(cassettePath, JSON.stringify(cassette));
  const { engine } = createHarness({ workingDirectory, runtime: replay });
  const paths: string[] = [];
  engine.subscribe(event => {
    if (event.type === "usage.recorded" && event.callPath) paths.push(event.callPath);
  });
  const replayed = await engine.run(options);
  expect(replayed.artifacts).toEqual(original.artifacts);
  expect(paths).toEqual(["test#1/verify-and-test/test#1"]);
});

it("reserva builtin:verify-and-test mesmo com um workflow homônimo no catálogo", async () => {
  const workingDirectory = await makeTempDir("devx-builtin-");
  await writeFile(path.join(workingDirectory, "verify-and-test.toml"),
    `id = "verify-and-test"\nname = "Override"\ndescription = "Custom"\n${childCheck}`);
  const { workflowRegistry } = createHarness({ workingDirectory, mock: true,
    workflowDirs: [...resolveDefaultDirectories().workflowDirs, workingDirectory] });
  await workflowRegistry.discover();
  expect(workflowRegistry.get("verify-and-test")?.name).toBe("Override");
  const feature = workflowRegistry.getEntry("feature");
  expect(workflowRegistry.resolveChildWorkflowEntry(feature, "verify-and-test")?.sourceKind).toBe("builtin");
});

it("exige exports explícitos e rejeita configurações incompatíveis", () => {
  const workflow = { id: "qa", kind: "workflow", title: "QA", workflow: "child" };
  const agent = { id: "check", agent: "tester", title: "Teste", prompt_template: "Teste" };
  const parse = (stage: object) => WorkflowDefinitionSchema.safeParse({
    id: "parent", name: "Parent", description: "Parent", stages: [stage],
  }).success;
  expect(parse({ ...workflow, outputs: [{ key: "x" }, { key: "y" }] })).toBe(true);
  for (const bad of [
    { ...workflow, agent: "tester" }, { ...workflow, artifact_key: "implicit" },
    { ...workflow, inputs: [{ key: "x", as: "y" }, { key: "y" }] },
    { ...agent, gates: "skip" }, { ...agent, outputs: [{ key: "x", from: "y" }] },
    { ...agent, inputs: [{ key: "x", as: "y" }] },
  ]) expect(parse(bad)).toBe(false);
});
