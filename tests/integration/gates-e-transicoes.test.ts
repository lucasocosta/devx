import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { CopilotClient } from "@microsoft/copilot-sdk";
import { afterEach, expect, it, vi } from "vitest";
import {
  CopilotSdkRuntime,
  GitWorktreeSandbox,
  MockAgentRuntime,
  MockScriptExecutor,
  WorkflowStore,
  buildResumePlan,
  createHarness,
  type GateDecision,
  type CreateHarnessOptions,
  type MockAgentRuntimeOptions,
  type SessionRecord,
  type WorkflowRunState,
} from "../../src/index.js";

const tempDirs: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) await rm(tempDirs.pop()!, { recursive: true, force: true });
});

async function setup(workflows: Record<string, string>, options: (root: string) => Partial<CreateHarnessOptions> = () => ({})) {
  const root = await mkdtemp(path.join(os.tmpdir(), "devx-gates-"));
  tempDirs.push(root);
  const homeDir = path.join(root, "home");
  const workingDirectory = path.join(root, "proj");
  await mkdir(workingDirectory, { recursive: true });
  for (const [id, body] of Object.entries(workflows)) {
    await mkdir(path.join(root, id));
    await writeFile(path.join(root, id, "workflow.toml"), `id = "${id}"\nname = "${id}"\ndescription = "teste"\n${body}`);
  }
  const store = new WorkflowStore({ homeDir });
  for (const id of Object.keys(workflows)) await store.add(path.join(root, id));
  const scripts: NonNullable<MockAgentRuntimeOptions["scripts"]> = {};
  const runtime = new MockAgentRuntime({ scripts });
  const { runtime: _, ...harness } = createHarness({ homeDir, workingDirectory, runtime, ...options(root) });
  return { root, homeDir, workingDirectory, scripts, runtime, ...harness };
}

const stage = (id: string, extra = "") =>
  `[[stages]]\nid = "${id}"\ntitle = "${id}"\nagent = "developer"\nprompt_template = "${id}|{{interventions}}|{{feedback}}"\n${extra}\n`;

/** Responde aos gates na ordem informada e aprova os demais. */
const answers = (...decisions: GateDecision[]) => async () => decisions.shift() ?? { action: "approve" as const };

it.each([
  ["revise", 'gate = "approval"\non_reject = "implement"\nmax_attempts = 5', "PARECER-2"],
  ["on_fail", 'on_fail = "implement"\nmax_attempts = 5', "DEFEITO na revisão"],
])("leva à retomada o motivo de %s quando o destino esgotou as tentativas", async (kind, extra, expected) => {
  const { engine, runtime, scripts, sessionStore, workingDirectory } = await setup({
    p: stage("implement", "max_attempts = 2") + stage("review", extra),
  });
  let failing = kind === "on_fail";
  scripts.review = () => failing ? { status: "failed", output: "", error: "DEFEITO na revisão" } : { output: "ok" };
  const state = await engine.run({ workingDirectory, task: "t", workflowId: "p",
    approvalHandler: answers({ action: "revise", feedback: "PARECER-1" }, { action: "revise", feedback: "PARECER-2" }) });
  expect(state.status).toBe("failed");
  expect(state.stopReason).toContain('Etapa "implement" atingiu o limite de tentativas (2/2)');
  expect(state.stageStatuses.review).toBe("failed");

  const plan = await buildResumePlan((await sessionStore!.get(state.runId))!);
  expect(plan.fromStage).toBe("implement");
  expect(plan.initialFeedback).toContain(expected);

  failing = false;
  runtime.calls.length = 0;
  const resumed = await engine.run({ ...plan, approvalHandler: answers() });
  expect(resumed.status).toBe("completed");
  expect(runtime.calls[0]).toMatchObject({ stageId: "implement", attempt: 1 });
  expect(runtime.calls[0]?.prompt).toContain(expected);
});

it("leva à retomada o parecer de uma etapa que rejeita a si mesma ou esgota o limite global", async () => {
  const { engine, sessionStore, workingDirectory } = await setup({ p: stage("review", 'gate = "approval"\nmax_attempts = 2') });
  for (const maxTotalSteps of [1, 9]) {
    const state = await engine.run({ workingDirectory, task: "t", workflowId: "p", maxTotalSteps,
      approvalHandler: () => ({ action: "revise", feedback: "REFAZER" }) });
    expect(state.status).toBe("failed");
    const plan = await buildResumePlan((await sessionStore!.get(state.runId))!);
    expect(plan).toMatchObject({ fromStage: "review", initialFeedback: "REFAZER" });
  }
});

// `aprovar` só contém a aprovação obrigatória no neto, dentro de um for_each.
const nested = {
  neto: stage("decidir", 'gate = "approval"\ngate_allow_skip = false\nmax_attempts = 1'),
  filho: `[dependencies]\nneto = "../neto"\n` + stage("preparar") +
    `[[stages]]\nid = "lote"\ntitle = "lote"\nkind = "workflow"\nworkflow = "neto"\nfor_each = "itens"\nmax_attempts = 1\n`,
};
const approvalStage = (extra = "") =>
  `[[stages]]\nid = "aprovar"\ntitle = "aprovar"\nkind = "workflow"\nworkflow = "filho"\ngates = "skip"\nmax_attempts = 1\n${extra}\n` +
  `[[stages.inputs]]\nkey = "itens"\n`;
const parentHead = `[dependencies]\nfilho = "../filho"\n`;
const itens = { itens: { content: '["a","b"]' } };

it("--from-stage e a retomada exigem a aprovação obrigatória de sub-workflows em qualquer nível", async () => {
  const { engine, scripts, runtime, sessionStore, workingDirectory } = await setup({
    ...nested, p: parentHead + approvalStage() + stage("deploy", "max_attempts = 1"),
  });
  const base = { workingDirectory, task: "t", workflowId: "p", initialArtifacts: itens };
  await expect(engine.run({ ...base, fromStage: "deploy", autoApprove: true }))
    .rejects.toThrow('"aprovar › lote › decidir"');

  // Sem decisão registrada, nem a sessão nem o motor deixam começar depois.
  const pending = await engine.run({ ...base, autoApprove: true });
  expect(pending.stageStatuses.aprovar).toBe("failed");
  const saved = (await sessionStore!.get(pending.runId))!;
  await expect(buildResumePlan(saved, { fromStage: "deploy" })).rejects.toThrow(/aprovação obrigatória de "aprovar"/);
  await expect(engine.run({ ...base, fromStage: "deploy", resumedFromRunId: pending.runId }))
    .rejects.toThrow(/aprovação obrigatória/);
  expect(runtime.calls.some(call => call.stageId === "deploy")).toBe(false);

  // Depois de aprovado, a retomada continua, inclusive em cadeia.
  scripts.deploy = () => ({ status: "failed", output: "", error: "rede" });
  let state = await engine.run({ ...base, approvalHandler: answers() });
  for (let i = 0; i < 2; i++) {
    expect(state.stageStatuses).toMatchObject({ deploy: "failed" });
    state = await engine.run({ ...await buildResumePlan((await sessionStore!.get(state.runId))!), autoApprove: true });
  }
  delete scripts.deploy;
  const done = await engine.run({ ...await buildResumePlan((await sessionStore!.get(state.runId))!), autoApprove: true });
  expect(done.status).toBe("completed");
});

it("retoma sessões anteriores à marcação do sub-workflow somente com a decisão registrada", async () => {
  const { engine, scripts, sessionStore, workingDirectory } = await setup({
    ...nested, p: parentHead + approvalStage() + stage("deploy", "max_attempts = 1"),
  });
  scripts.deploy = () => ({ status: "failed", output: "", error: "rede" });
  const base = { workingDirectory, task: "t", workflowId: "p", initialArtifacts: itens };
  const first = await engine.run({ ...base, approvalHandler: answers() });
  const second = await engine.run({ ...await buildResumePlan((await sessionStore!.get(first.runId))!, { newRun: true }), autoApprove: true });
  // A v1.1.0 gravava gateAllowSkip = true na etapa que contém o sub-workflow e não listava as aprovações.
  const legacy = async (runId: string, change: (record: SessionRecord) => void = () => {}) => {
    const record = (await sessionStore!.get(runId))!;
    record.stages[0]!.gateAllowSkip = true;
    delete record.stages[0]!.mandatoryApprovals;
    change(record);
    await sessionStore!.save(record);
  };
  await legacy(first.runId);
  await legacy(second.runId);
  delete scripts.deploy;
  const resume = async (runId: string) =>
    engine.run({ ...await buildResumePlan((await sessionStore!.get(runId))!, { newRun: true }), autoApprove: true });
  expect((await resume(first.runId)).status).toBe("completed");
  expect((await resume(second.runId)).status).toBe("completed");

  await legacy(first.runId, record => { record.decisions = []; });
  await expect(resume(first.runId)).rejects.toThrow(/aprovação obrigatória/);
  await expect(resume(second.runId)).rejects.toThrow(/aprovação obrigatória/);
});

it.each([
  ["veredito", stage("tri", '[stages.on]\nrapido = "deploy"\nnormal = "next"') + approvalStage()],
  ["on_fail", stage("tri", 'on_fail = "deploy"') + approvalStage()],
  ["on_reject", stage("tri", 'gate = "approval"\non_reject = "deploy"') + approvalStage()],
  ["on_fail da própria etapa", stage("tri") + approvalStage('on_fail = "deploy"').replace("max_attempts = 1", "max_attempts = 2")],
])("recusa salto por %s sobre a aprovação de um sub-workflow", async (_kind, stages) => {
  const { engine, runtime, workingDirectory } = await setup({ ...nested, p: parentHead + stages + stage("deploy") });
  await expect(engine.run({ workingDirectory, task: "t", workflowId: "p", initialArtifacts: itens, approvalHandler: answers() }))
    .rejects.toThrow('"aprovar › lote › decidir"');
  expect(runtime.calls).toHaveLength(0);
});

it("o motor também recusa o salto quando a validação das referências não o detecta", async () => {
  for (const [extra, approvalHandler] of [
    ['[stages.on]\nrapido = "deploy"', undefined],
    ['on_fail = "deploy"', undefined],
    ['gate = "approval"\non_reject = "deploy"', answers({ action: "revise", feedback: "x" })],
  ] as const) {
    const { engine, runtime, scripts, workflowRegistry, workingDirectory } = await setup({
      ...nested, p: parentHead + stage("tri", extra.replace("deploy", "tri")) + approvalStage() + stage("deploy"),
    });
    await workflowRegistry.discover();
    const tri = workflowRegistry.get("p")!.stages[0]!;
    if (tri.on) tri.on.rapido = "deploy";
    if (tri.on_fail) tri.on_fail = "deploy";
    if (tri.on_reject) tri.on_reject = "deploy";
    workflowRegistry.validateReferences = async () => ({ valid: true, errors: [] });
    scripts.tri = () => extra.startsWith("on_fail") ? { status: "failed", output: "", error: "x" } : { output: "VERDICT: rapido" };
    const state = await engine.run({ workingDirectory, task: "t", workflowId: "p", initialArtifacts: itens, approvalHandler });
    expect(state.status).toBe("failed");
    expect(state.stopReason).toContain('"aprovar › lote › decidir"');
    expect(runtime.calls.map(call => call.stageId)).toEqual(["tri"]);
  }
});

it("permite o salto quando a aprovação do sub-workflow não vale para a complexidade ou já ficou para trás", async () => {
  const conditional = { neto: stage("ok") + stage("decidir", 'gate = "approval"\ngate_allow_skip = false\nwhen_complexity = ["complex"]') };
  const { engine, scripts, runtime, workingDirectory } = await setup({ ...conditional,
    p: `[dependencies]\nneto = "../neto"\n` +
      `[[stages]]\nid = "aprovar"\ntitle = "aprovar"\nkind = "workflow"\nworkflow = "neto"\n` +
      stage("tri", '[stages.on]\nrapido = "deploy"') + stage("meio") + stage("deploy") });
  scripts.tri = { output: "VERDICT: rapido" };
  const base = { workingDirectory, task: "t", workflowId: "p", autoApprove: true };
  expect((await engine.run({ ...base, fromStage: "tri", complexityOverride: "simple" })).status).toBe("completed");
  expect(runtime.calls.map(call => call.stageId)).toEqual(["tri", "deploy"]);
  await expect(engine.run({ ...base, fromStage: "tri", complexityOverride: "complex" })).rejects.toThrow(/obrigatória/);
});

it("devolve à fila a orientação de uma tentativa que falhou antes de chegar ao agente ou ao script", async () => {
  let hookRuns = 0;
  const stdins: string[] = [];
  const { engine, runtime, workingDirectory } = await setup({
    p: stage("um") + stage("dois", '[[stages.before]]\nname = "pre"\ncommand = ["pre"]') + stage("tres") +
      `[[stages]]\nid = "quatro"\ntitle = "quatro"\nkind = "script"\ncommand = ["exec"]\n[[stages.before]]\nname = "pre"\ncommand = ["pre"]\n`,
  }, () => ({ scriptExecutor: new MockScriptExecutor({
    pre: () => ++hookRuns % 2 ? { exitCode: 1, stderr: "instável" } : { exitCode: 0 },
    exec: request => { stdins.push(request.stdin ?? ""); return { exitCode: 0 }; },
  }) }));
  let duringHook: string | undefined;
  engine.subscribe(event => {
    if (event.type === "stage.completed" && event.result.stageId === "um") void engine.intervene("PRIMEIRA");
    if (event.type === "tool.started" && event.toolName === "hook" && !duringHook) void engine.intervene(duringHook = "SEGUNDA");
    if (event.type === "stage.completed" && event.result.stageId === "tres") void engine.intervene("PARA O SCRIPT");
  });
  const state = await engine.run({ workingDirectory, task: "t", workflowId: "p", autoApprove: true });
  expect(state.status).toBe("completed");
  const prompt = (id: string) => runtime.calls.filter(call => call.stageId === id).map(call => call.prompt);
  expect(prompt("dois")).toHaveLength(1);
  expect(prompt("dois")[0]).toContain("dois|PRIMEIRA\n- SEGUNDA|");
  expect(prompt("tres")[0]).not.toContain("PRIMEIRA");
  expect(stdins.map(text => JSON.parse(text).interventions)).toEqual([["PARA O SCRIPT"]]);
});

it("devolve à fila a orientação quando a ferramenta é recusada, sem repetir o que o agente já recebeu", async () => {
  const { root, engine, runtime, scripts, workingDirectory } = await setup({
    p: stage("um") + stage("dois", 'custom_tools = ["ferramenta"]\nmax_attempts = 3'),
  }, root => ({ toolDirs: [path.join(root, "tools")] }));
  await mkdir(path.join(root, "tools"));
  await writeFile(path.join(root, "tools", "ferramenta.toml"),
    'id = "ferramenta"\nname = "Ferramenta"\ndescription = "teste"\ncommand = ["x"]\n');
  engine.subscribe(event => {
    if (event.type === "stage.completed" && event.result.stageId === "um") void engine.intervene("ORIENTAÇÃO");
  });
  scripts["dois#2"] = { status: "failed", output: "", error: "falhou depois de receber" };
  let prompts = 0;
  const state = await engine.run({ workingDirectory, task: "t", workflowId: "p", permissions: { mode: "ask" },
    permissionHandler: () => ({ action: ++prompts === 1 ? "deny" : "approve_session" }) });
  expect(state.status).toBe("completed");
  expect(runtime.calls.filter(call => call.stageId === "dois").map(call => [call.attempt, call.prompt.includes("ORIENTAÇÃO")]))
    .toEqual([[2, true], [3, false]]);
});

it("devolve à fila a orientação quando a sessão do Copilot não abre a tempo", async () => {
  const prompts: string[] = [];
  let sessions = 0;
  const client = {
    start: async () => {}, stop: async () => [],
    createSession: () => ++sessions === 2 ? new Promise(() => {}) : Promise.resolve({
      sessionId: `s${sessions}`, on: () => () => {}, disconnect: async () => {}, abort: async () => {},
      sendAndWait: async ({ prompt }: { prompt: string }) => { prompts.push(prompt); return { data: { content: "ok" } }; },
    }),
  };
  const { homeDir, workingDirectory } = await setup({ p: stage("um") + stage("dois", "max_attempts = 2") });
  const { engine } = createHarness({ homeDir, workingDirectory,
    runtime: new CopilotSdkRuntime({ stageTimeoutMs: 200, clientFactory: () => client as unknown as CopilotClient }) });
  engine.subscribe(event => {
    if (event.type === "stage.completed" && event.result.stageId === "um") void engine.intervene("ORIENTAÇÃO");
  });
  const state = await engine.run({ workingDirectory, task: "t", workflowId: "p", autoApprove: true });
  expect(state.stageResults.map(item => `${item.stageId}:${item.status}`)).toEqual(["um:passed", "dois:failed", "dois:passed"]);
  expect(prompts.map(prompt => prompt.includes("ORIENTAÇÃO"))).toEqual([false, true]);
});

const report = (extra = "") => stage("review", `max_attempts = 1\n[[stages.outputs]]\nkey = "rep"\nmode = "file"\npath = "rep.md"\n[stages.on]\npass = "next"\npatch = "corrigir"\n${extra}`) +
  stage("fim", "\n") + stage("corrigir", "\n");

it.each([
  { name: "mantém o veredito da resposta", file: "# Achados\n", edited: "# Achados revisados\n", verdict: "pass", next: "fim" },
  { name: "mantém o veredito se o arquivo só o repete", file: "R\nVERDICT: pass\n", edited: "R2\nVERDICT: pass\n", verdict: "pass", next: "fim" },
  { name: "mantém o veredito se o marcador do arquivo for removido", file: "R\nVERDICT: pass\n", edited: "R2\n", verdict: "pass", next: "fim" },
  { name: "adota o veredito alterado no arquivo", file: "R\nVERDICT: pass\n", edited: "R\nVERDICT: patch\n", verdict: "patch", next: "corrigir" },
  { name: "adota o veredito acrescentado ao arquivo", file: "R\n", edited: "R\nVERDICT: patch\n", verdict: "patch", next: "corrigir" },
  { name: "mantém o veredito se a citação acima do marcador não o altera", file: "R\nVERDICT: pass\n", edited: "> R\nVERDICT: pass\n", verdict: "pass", next: "fim" },
  { name: "mantém o veredito se a dúvida já estava no arquivo", file: "> R\nVERDICT: patch\n", edited: "R2\n\n> R\nVERDICT: patch\n", verdict: "pass", next: "fim" },
  { name: "recusa um veredito inválido no arquivo", file: "R\n", edited: "R\nVERDICT: talvez\n", verdict: undefined, next: undefined, error: 'Veredito inválido "talvez"' },
  { name: "não ignora um veredito alterado logo abaixo de uma citação", file: "R\nVERDICT: pass\n", edited: "> R\nVERDICT: patch\n", verdict: undefined, next: undefined, error: "Veredito ausente" },
  { name: "não ignora vereditos que se contradizem", file: "R\n", edited: "VERDICT: pass\n\n> R\nVERDICT: patch\n", verdict: undefined, next: undefined, error: "Veredito ausente" },
])("edição no gate de relatório mode=file: $name", async ({ file, edited, verdict, next, error }: { file: string; edited: string; verdict?: string; next?: string; error?: string }) => {
  const { engine, runtime, scripts, workingDirectory } = await setup({ p: report().replace("max_attempts = 1", 'max_attempts = 1\ngate = "approval"') });
  const target = path.join(workingDirectory, "rep.md");
  scripts.review = async () => { await writeFile(target, file); return { output: "Relatório pronto.\nVERDICT: pass" }; };
  const state = await engine.run({ workingDirectory, task: "t", workflowId: "p", approvalHandler: async () => {
    await writeFile(target, edited);
    return { action: "approve" };
  } });
  expect(state.stageResults[0]?.verdict).toBe(verdict);
  expect(runtime.calls[1]?.stageId).toBe(next);
  if (verdict) expect(state.artifacts.rep).toBe(edited);
  else expect(state.stopReason).toContain(error);
});

it("hook after que reformata o relatório mode=file não perde o veredito, mas não pode alterá-lo", async () => {
  for (const [formatted, status, error] of [["# R", "completed", ""], ["# R\nVERDICT: patch", "failed", "alterou o veredito"], ["> R\nVERDICT: patch", "failed", "Veredito ausente"]] as const) {
    const { engine, scripts, workingDirectory } = await setup(
      { p: report('[[stages.after]]\nname = "fmt"\ncommand = ["fmt"]') },
      root => ({ scriptExecutor: new MockScriptExecutor({ fmt: async () => {
        await writeFile(path.join(root, "proj", "rep.md"), formatted);
        return { exitCode: 0 };
      } }) }));
    scripts.review = async () => {
      await writeFile(path.join(workingDirectory, "rep.md"), "# R  ");
      return { output: "Pronto.\nVERDICT: pass" };
    };
    const state = await engine.run({ workingDirectory, task: "t", workflowId: "p", autoApprove: true });
    expect(state.status).toBe(status);
    if (status === "failed") expect(state.stopReason).toContain(error);
    else expect(state.stageResults[0]?.verdict).toBe("pass");
  }
});

async function worktreeSetup(body: string | Record<string, string>, ignore = "") {
  const env = await setup(typeof body === "string" ? { p: body } : body);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: env.workingDirectory, encoding: "utf8" });
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  await writeFile(path.join(env.workingDirectory, "README.md"), "projeto\n");
  if (ignore) await writeFile(path.join(env.workingDirectory, ".gitignore"), ignore);
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@local", "-c", "commit.gpgsign=false", "commit", "-qm", "inicial");
  const sandboxOverride = new GitWorktreeSandbox({ homeDir: env.homeDir, runSlug: "p", runId: "gates" });
  for (const id of ["um", "dois", "tres"]) {
    env.scripts[id] = async req => {
      await writeFile(path.join(req.sandbox.workingDirectory, `${id}-${req.attempt}.txt`), id);
      return { output: "ok" };
    };
  }
  return { ...env, base: { workingDirectory: env.workingDirectory, task: "t", workflowId: "p", sandboxOverride } };
}
const gate = 'gate = "approval"\nmax_attempts = 5';
const revert = { action: "revise" as const, feedback: "refazer", revertChanges: true };
const files = (state: WorkflowRunState, ...names: string[]) =>
  names.filter(name => existsSync(path.join(state.worktree!.worktreePath, `${name}.txt`)));

it.each([
  ["pular no gate", stage("um", gate), [{ action: "skip" as const }]],
  ["on_reject", stage("um", `${gate}\non_reject = "dois"`), [{ action: "revise" as const, feedback: "x" }]],
  ["on_fail", stage("um", 'on_fail = "dois"'), []],
  ["veredito", stage("um", '[stages.on]\nok = "dois"'), []],
])("--worktree: depois de %s, reverter a etapa seguinte preserva o trabalho anterior", async (kind, first, decisions) => {
  const { engine, scripts, base } = await worktreeSetup(first + stage("dois", gate));
  scripts.um = async req => {
    await writeFile(path.join(req.sandbox.workingDirectory, "um-1.txt"), "um");
    return kind === "on_fail" ? { status: "failed", output: "", error: "x" } : { output: "VERDICT: ok" };
  };
  const diffs: string[][] = [];
  const reply = answers(...decisions, revert);
  const state = await engine.run({ ...base, approvalHandler: request => {
    if (request.stageId === "dois") diffs.push(request.diffSummary!.files.map(file => file.path));
    return reply();
  } });
  expect(state.status).toBe("completed");
  expect(diffs).toEqual([["dois-1.txt"], ["dois-2.txt"]]);
  expect(files(state, "um-1", "dois-1", "dois-2")).toEqual(["um-1", "dois-2"]);
  expect(state.worktree?.checkpoints.map(cp => cp.stageId)).toEqual(["um", "dois"]);
});

it("--worktree: a falha de um bloco paralelo preserva a etapa pulada antes dele", async () => {
  const branch = (id: string) => `[[stages.branches]]\nid = "${id}"\ntitle = "${id}"\nagent = "reviewer"\nprompt_template = "x"\n[[stages.branches.outputs]]\nkey = "${id}"\n`;
  const { engine, scripts, base } = await worktreeSetup(stage("um", gate) +
    `[[stages]]\nid = "rev"\ntitle = "rev"\nkind = "parallel"\nmax_attempts = 1\n${branch("r1")}${branch("r2")}`);
  scripts.r1 = { status: "failed", output: "", error: "timeout" };
  const state = await engine.run({ ...base, approvalHandler: answers({ action: "skip" }) });
  expect(state.status).toBe("failed");
  expect(files(state, "um-1")).toEqual(["um-1"]);
});

it("--worktree: a revisão da mesma etapa continua revertendo todas as tentativas dela", async () => {
  const { engine, base } = await worktreeSetup(stage("um") + stage("dois", gate));
  const state = await engine.run({ ...base, approvalHandler: answers({ action: "revise", feedback: "x" }, revert) });
  expect(files(state, "um-1", "dois-1", "dois-2", "dois-3")).toEqual(["um-1", "dois-3"]);
});

it("--worktree: retomar depois de uma etapa interrompida preserva o trabalho pendente dela", async () => {
  const { engine, homeDir, sessionStore, base } = await worktreeSetup(stage("um", gate) + stage("dois", gate));
  const first = await engine.run({ ...base, approvalHandler: answers({ action: "abort" }) });
  expect(first.status).toBe("aborted");
  const plan = await buildResumePlan((await sessionStore!.get(first.runId))!, { homeDir, fromStage: "dois" });
  const state = await engine.run({ ...plan, approvalHandler: answers(revert),
    sandboxOverride: new GitWorktreeSandbox({ homeDir, existingWorktree: plan.worktree }) });
  expect(state.status).toBe("completed");
  expect(files(state, "um-1", "dois-1", "dois-2")).toEqual(["um-1", "dois-2"]);
  expect((await sessionStore!.get(state.runId))?.worktree?.checkpoints.map(cp => cp.stageId)).toEqual(["um", "dois"]);
});

const specFlow = (mode: "capture" | "file", specExtra = "", planExtra = "") =>
  stage("spec", `gate = "approval"\nmax_attempts = 5\n${specExtra}\n[[stages.outputs]]\nkey = "spec"\nmode = "${mode}"\npath = "docs/spec.md"`) +
  stage("plan", `gate = "approval"\non_reject = "spec"\nmax_attempts = 5\n${planExtra}\n[[stages.inputs]]\nkey = "spec"\ninject = "path"`);

/** A especificação N grava "v<N>"; devolve o conteúdo em disco que cada etapa encontrou. */
async function specSetup(mode: "capture" | "file", specExtra = "", planExtra = "", options?: Parameters<typeof setup>[1]) {
  const env = await setup({ p: specFlow(mode, specExtra, planExtra) }, options);
  const file = path.join(env.workingDirectory, "docs", "spec.md");
  const read = () => readFile(file, "utf8").catch(() => undefined);
  const seen: string[] = [];
  let version = 0;
  env.scripts.spec = async () => {
    seen.push(`spec:${await read()}`);
    version++;
    if (mode === "file") {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, `v${version}`);
    }
    return { output: `v${version}` };
  };
  env.scripts.plan = async () => { seen.push(`plan:${await read()}`); return { output: "plano" }; };
  const drafts = async () => (await readdir(path.join(env.workingDirectory, ".devx"), { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile() && entry.parentPath.includes(".calls")).map(entry => path.join(entry.parentPath, entry.name));
  return { ...env, file, read, seen, drafts, base: { workingDirectory: env.workingDirectory, task: "t", workflowId: "p" } };
}
const again = { action: "revise" as const, feedback: "de novo" };

for (const mode of ["capture", "file"] as const) {
  it(`mode=${mode}: pular a segunda versão mantém no disco a especificação aprovada`, async () => {
    const { engine, base, read, seen, drafts } = await specSetup(mode);
    const state = await engine.run({ ...base, approvalHandler: answers({ action: "approve" }, again, { action: "skip" }) });
    expect(state.status).toBe("completed");
    expect(await read()).toBe("v1");
    expect(state.artifacts.spec).toBe("v1");
    expect(seen).toEqual(["spec:undefined", "plan:v1", "spec:v1", "plan:v1"]);
    // O rascunho recusado continua disponível para consulta, sem sobrar cópia do aprovado.
    expect(await Promise.all((await drafts()).map(name => readFile(name, "utf8")))).toEqual(["v2"]);
  });

  it(`mode=${mode}: abortar a segunda versão restaura a aprovada, e a retomada parte dela`, async () => {
    const { engine, base, read, seen, sessionStore } = await specSetup(mode);
    const state = await engine.run({ ...base, approvalHandler: answers({ action: "approve" }, again, { action: "abort" }) });
    expect(state.status).toBe("aborted");
    expect(await read()).toBe("v1");
    const plan = await buildResumePlan((await sessionStore!.get(state.runId))!, { fromStage: "spec" });
    seen.length = 0;
    const resumed = await engine.run({ ...plan, approvalHandler: answers({ action: "abort" }) });
    expect(seen).toEqual(["spec:v1"]);
    expect(resumed.status).toBe("aborted");
    expect(await read()).toBe("v1");
  });

  it(`mode=${mode}: a queda no gate não transforma o rascunho em artefato aprovado`, async () => {
    const { root, engine, base, read, seen, sessionStore, drafts } = await specSetup(mode);
    const snapshot = path.join(root, "queda");
    let record: SessionRecord | undefined;
    const reply = answers({ action: "approve" }, again, { action: "abort" });
    let gates = 0;
    let runId = "";
    engine.subscribe(event => { if (event.type === "workflow.started") runId = event.runId; });
    const state = await engine.run({ ...base, approvalHandler: async request => {
      if (++gates === 3) {
        expect(await readFile(request.producedArtifacts!.find(item => item.key === "spec")!.path!, "utf8")).toBe("v2");
        await cp(base.workingDirectory, snapshot, { recursive: true });
        record = structuredClone(await sessionStore!.get(runId));
      }
      return reply();
    } });
    // Volta o disco e o histórico ao instante da queda.
    await rm(base.workingDirectory, { recursive: true });
    await cp(snapshot, base.workingDirectory, { recursive: true });
    await sessionStore!.save(record!);
    expect(await read()).toBe("v2");

    const plan = await buildResumePlan((await sessionStore!.get(state.runId))!, { fromStage: "plan" });
    seen.length = 0;
    const resumed = await engine.run({ ...plan, approvalHandler: answers() });
    expect(resumed.status).toBe("completed");
    expect(resumed.artifacts.spec).toBe("v1");
    expect(seen).toEqual(["plan:v1"]);
    expect(await read()).toBe("v1");
    expect(await Promise.all((await drafts()).map(name => readFile(name, "utf8")))).toEqual(["v2"]);
  });

  it(`mode=${mode}: aprovar publica a edição feita no gate, e refazer a etapa mostra o rascunho ao agente`, async () => {
    const { engine, base, file, read, seen, drafts } = await specSetup(mode);
    let gates = 0;
    const state = await engine.run({ ...base, approvalHandler: async () => {
      gates++;
      if (gates === 2 || gates === 3) return again;
      if (gates === 4) await writeFile(file, "v3 editada");
      return { action: "approve" };
    } });
    expect(state.status).toBe("completed");
    expect(seen).toEqual(["spec:undefined", "plan:v1", "spec:v1", "spec:v2", "plan:v3 editada"]);
    expect(await read()).toBe("v3 editada");
    expect(state.artifacts.spec).toBe("v3 editada");
    expect(await drafts()).toEqual([]);
  });
}

/** `disk.full` faz falhar toda gravação do histórico. */
function fillDisk(sessionStore: { save(record: SessionRecord): Promise<unknown> }) {
  const disk = { full: false };
  const save = sessionStore.save.bind(sessionStore);
  sessionStore.save = async record => {
    if (disk.full) throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
    return save(record);
  };
  vi.spyOn(console, "warn").mockImplementation(() => {});
  return disk;
}

for (const mode of ["capture", "file"] as const) {
  it(`mode=${mode}: sem gravar o registro do rascunho, a etapa não regrava o arquivo aprovado`, async () => {
    const { engine, base, read, seen, sessionStore, drafts } = await specSetup(mode);
    const disk = fillDisk(sessionStore!);
    let runId = "";
    engine.subscribe(event => { if (event.type === "workflow.started") runId = event.runId; });
    const reply = answers({ action: "approve" }, again);
    await expect(engine.run({ ...base, approvalHandler: async request => {
      if (request.stageId === "plan") {
        await vi.waitFor(async () => expect((await sessionStore!.get(runId))!.stages[1]!.status).toBe("awaiting_approval"));
        disk.full = true;
      }
      return reply();
    } })).rejects.toThrow(/histórico antes de refazer "docs\/spec\.md".*foi mantido.*devx resume run-\w+/);
    expect(seen).toEqual(["spec:undefined", "plan:v1"]);
    expect(await read()).toBe("v1");
    expect(await drafts()).toEqual([]);

    // Mesmo sem ter gravado o motivo da parada, a sessão continua retomável.
    disk.full = false;
    seen.length = 0;
    const saved = (await sessionStore!.get(runId))!;
    const plan = async (fromStage?: string) => buildResumePlan(saved, fromStage ? { fromStage } : {});
    const fromSpec = await plan("spec");
    // A retomada, ainda sem gravação própria, também não pode regravar o que a sessão anterior aprovou.
    disk.full = true;
    await expect(engine.run({ ...fromSpec, approvalHandler: answers() })).rejects.toThrow(/foi mantido/);
    expect(seen).toEqual([]);
    expect(await read()).toBe("v1");

    disk.full = false;
    const resumed = await engine.run({ ...await plan(), approvalHandler: answers() });
    expect(resumed.status).toBe("completed");
    expect(resumed.artifacts.spec).toBe("v1");
    expect(seen).toEqual(["plan:v1"]);
  });
}

it("falha de gravação do histórico segue como aviso quando nenhum arquivo aprovado corre risco", async () => {
  // Nada foi aprovado ainda.
  const first = await specSetup("capture");
  const disk = fillDisk(first.sessionStore!);
  first.engine.subscribe(event => { if (event.type === "stage.started") disk.full = true; });
  expect((await first.engine.run({ ...first.base, approvalHandler: answers() })).status).toBe("completed");

  // Nenhuma sessão chegou ao disco, ou a execução não usa histórico: não há retomada que confunda o rascunho.
  const never = await specSetup("capture");
  fillDisk(never.sessionStore!).full = true;
  const off = await specSetup("capture");
  const none = await specSetup("capture", "", "", () => ({ sessionStore: null }));
  for (const [env, extra] of [[never, {}], [off, { recordHistory: false }], [none, {}]] as const) {
    const state = await env.engine.run({ ...env.base, ...extra, approvalHandler: answers({ action: "approve" }, again, { action: "skip" }) });
    expect(state.status).toBe("completed");
    expect(env.seen).toEqual(["spec:undefined", "plan:v1", "spec:v1", "plan:v1"]);
    expect(await env.read()).toBe("v1");
  }
});

it("--worktree: sem gravar o registro do rascunho, a execução só para se a sessão puder ser retomada", async () => {
  for (const behind of [false, true]) {
    const { engine, scripts, runtime, homeDir, sessionStore, base } = await worktreeSetup(specFlow("capture"));
    let version = 0;
    scripts.spec = () => ({ output: `v${++version}` });
    const disk = fillDisk(sessionStore!);
    if (!behind) {
      // Falha somente a gravação do rascunho: o commit da etapa anterior já está no histórico.
      const save = sessionStore!.save.bind(sessionStore);
      sessionStore!.save = record => {
        if (record.draftArtifacts) return Promise.reject(new Error("ENOSPC"));
        return save(record);
      };
    }
    let runId = "";
    engine.subscribe(event => { if (event.type === "workflow.started") runId = event.runId; });
    const reply = answers({ action: "approve" }, again);
    const run = engine.run({ ...base, approvalHandler: async request => {
      // O commit de "plan" vem depois desta resposta e fica fora do histórico.
      if (behind && request.stageId === "plan") disk.full = true;
      return reply();
    } });
    if (behind) {
      expect((await run).status).toBe("completed");
      expect(version).toBe(2);
      continue;
    }
    await expect(run).rejects.toThrow(/foi mantido/);
    expect(version).toBe(1);
    const plan = await buildResumePlan((await sessionStore!.get(runId))!, { homeDir });
    expect(plan.fromStage).toBe("spec");
    runtime.calls.length = 0;
    const resumed = await engine.run({ ...plan, recordHistory: false, approvalHandler: answers(),
      sandboxOverride: new GitWorktreeSandbox({ homeDir, existingWorktree: plan.worktree }) });
    expect(resumed.status).toBe("completed");
    expect(runtime.calls.map(call => call.stageId)).toEqual(["spec", "plan"]);
  }
});

it("a versão aprovada continua protegida em uma cadeia de retomadas da mesma etapa", async () => {
  const { engine, base, read, seen, sessionStore } = await specSetup("capture");
  const next = async (runId: string, before?: () => Promise<unknown>) => engine.run({
    ...await buildResumePlan((await sessionStore!.get(runId))!, { fromStage: "spec" }),
    approvalHandler: async () => { await before?.(); return { action: "abort" }; },
  });
  let state = await engine.run({ ...base, approvalHandler: answers({ action: "approve" }, { action: "abort" }) });
  // A partir da segunda retomada, a sessão anterior já não lista a especificação.
  for (let i = 0; i < 3; i++) {
    state = await next(state.runId);
    expect(state.status).toBe("aborted");
    expect(await read()).toBe("v1");
  }

  // Uma queda no meio da cadeia também não interrompe a proteção.
  let record: SessionRecord | undefined;
  let backup = "";
  let runId = "";
  engine.subscribe(event => { if (event.type === "workflow.started") runId = event.runId; });
  await next(state.runId, async () => {
    record = structuredClone(await sessionStore!.get(runId));
    backup = path.join(base.workingDirectory, record!.draftArtifacts![0]!.backupPath!);
    expect(await readFile(backup, "utf8")).toBe("v1");
  });
  await sessionStore!.save(record!);
  await writeFile(backup, "v1");
  await writeFile(path.join(base.workingDirectory, "docs", "spec.md"), "rascunho da queda");
  seen.length = 0;
  await next(record!.runId);
  expect(seen).toEqual(["spec:v1"]);
  expect(await read()).toBe("v1");
});

it("restaura byte a byte um arquivo aprovado que não é texto UTF-8", async () => {
  const { engine, scripts, base, file, drafts } = await specSetup("file");
  const versions = [Buffer.from([0x89, 0x50, 0xff, 0x00, 0x80]), Buffer.from("especifica\xe7\xe3o", "latin1")];
  let version = 0;
  scripts.spec = async () => {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, versions[version++]!);
    return { output: "ok" };
  };
  scripts.plan = { output: "plano" };
  const state = await engine.run({ ...base, approvalHandler: answers({ action: "approve" }, again, { action: "skip" }) });
  expect(state.status).toBe("completed");
  expect(await readFile(file)).toEqual(versions[0]);
  expect(await Promise.all((await drafts()).map(name => readFile(name)))).toEqual([versions[1]]);
});

it("falha depois de gravar a segunda versão devolve a aprovada ao destino de on_fail", async () => {
  let checks = 0;
  const { engine, base, read, seen } = await specSetup("file",
    'on_fail = "plan"\n[[stages.after]]\nname = "conferir"\ncommand = ["conferir"]', "",
    () => ({ scriptExecutor: new MockScriptExecutor({ conferir: () => ({ exitCode: ++checks === 2 ? 1 : 0, stderr: "x" }) }) }));
  const state = await engine.run({ ...base, approvalHandler: answers({ action: "approve" }, again) });
  expect(state.status).toBe("completed");
  expect(seen).toEqual(["spec:undefined", "plan:v1", "spec:v1", "plan:v1"]);
  expect(await read()).toBe("v1");
});

it("sem versão aprovada, a etapa pulada deixa o arquivo onde está, como antes", async () => {
  const { engine, base, read, drafts } = await specSetup("capture");
  await engine.run({ ...base, approvalHandler: answers({ action: "skip" }) });
  expect(await read()).toBe("v1");
  expect(await drafts()).toEqual([]);
});

it("--worktree: a especificação aprovada volta ao disco e nenhuma cópia dela entra no diff do gate", async () => {
  const { engine, scripts, base } = await worktreeSetup(specFlow("capture"));
  let version = 0;
  scripts.spec = () => ({ output: `v${++version}` });
  const diffs: string[][] = [];
  const reply = answers({ action: "approve" }, again, { action: "skip" });
  const state = await engine.run({ ...base, approvalHandler: request => {
    if (request.stageId === "spec") diffs.push(request.diffSummary!.files.map(item => item.path));
    return reply();
  } });
  expect(state.status).toBe("completed");
  expect(diffs).toEqual([["docs/spec.md"], ["docs/spec.md"]]);
  expect(await readFile(path.join(state.worktree!.worktreePath, "docs", "spec.md"), "utf8")).toBe("v1");
});

const wrapper = (extra: string) =>
  `[dependencies]\nfilho = "../filho"\n[[stages]]\nid = "spec"\ntitle = "spec"\nkind = "workflow"\nworkflow = "filho"\n${extra}\n`;

for (const ignore of ["", "docs/\n.devx/\n"]) {
  const place = ignore ? "ignorado pelo Git" : "no Git";
  it.each([
    ["capture", { p: specFlow("capture") }],
    ["file", { p: specFlow("file") }],
    ["sub-workflow", {
      filho: stage("escrever", '[[stages.outputs]]\nkey = "texto"\nmode = "capture"'),
      p: wrapper('gate = "approval"\nmax_attempts = 5\n[[stages.outputs]]\nkey = "spec"\nfrom = "texto"\npath = "docs/spec.md"') +
        stage("plan", 'gate = "approval"\non_reject = "spec"\nmax_attempts = 5\n[[stages.inputs]]\nkey = "spec"\ninject = "path"'),
    }],
  ])(`--worktree: reverter a segunda versão (%s, ${place}) mantém a aprovada em memória, no disco e na retomada`, async (kind, workflows) => {
    const { engine, scripts, runtime, homeDir, sessionStore, base } = await worktreeSetup(workflows, ignore);
    let version = 0;
    scripts[kind === "sub-workflow" ? "escrever" : "spec"] = async req => {
      const output = `v${++version}`;
      if (kind === "file") {
        await mkdir(path.join(req.sandbox.workingDirectory, "docs"), { recursive: true });
        await writeFile(path.join(req.sandbox.workingDirectory, "docs", "spec.md"), output);
      }
      return { output };
    };
    let runId = "";
    let recorded: SessionRecord | undefined;
    engine.subscribe(event => { if (event.type === "workflow.started") runId = event.runId; });
    const reply = answers({ action: "approve" }, again, revert, { action: "skip" }, { action: "abort" });
    let gates = 0;
    const state = await engine.run({ ...base, approvalHandler: async () => {
      // No gate da terceira versão, a reversão da segunda já foi registrada.
      if (++gates === 4) recorded = structuredClone(await sessionStore!.get(runId));
      return reply();
    } });
    const read = () => readFile(path.join(state.worktree!.worktreePath, "docs", "spec.md"), "utf8");
    expect(state.stopReason).not.toContain("ausente");
    expect(state).toMatchObject({ status: "aborted", artifacts: { spec: "v1" }, stageStatuses: { spec: "skipped", plan: "failed" } });
    expect(await read()).toBe("v1");
    expect(recorded?.artifactRecords.spec).toMatchObject({ content: "v1", relativePath: "docs/spec.md" });

    const plan = await buildResumePlan((await sessionStore!.get(state.runId))!, { homeDir });
    expect(plan).toMatchObject({ fromStage: "plan", initialArtifacts: { spec: { path: "docs/spec.md" } } });
    runtime.calls.length = 0;
    const resumed = await engine.run({ ...plan, approvalHandler: answers(),
      sandboxOverride: new GitWorktreeSandbox({ homeDir, existingWorktree: plan.worktree }) });
    expect(resumed).toMatchObject({ status: "completed", artifacts: { spec: "v1" } });
    expect(runtime.calls.map(call => call.stageId)).toEqual(["plan"]);
    expect(await read()).toBe("v1");
  });
}

it("--worktree: a reversão descarta o que só o trabalho rejeitado produziu", async () => {
  // Sem saídas declaradas, a tentativa que falha expõe a resposta como artefato.
  const { engine, scripts, homeDir, base } = await worktreeSetup(
    stage("spec", gate) + stage("plan", `${gate}\non_reject = "spec"`));
  for (const approvedFirst of [false, true]) {
    let version = 0;
    const failing = approvedFirst ? 2 : 1;
    scripts.spec = () => ++version === failing
      ? { status: "failed", output: `falha ${version}`, error: "rede" } : { output: `v${version}` };
    const state = await engine.run({ ...base,
      sandboxOverride: new GitWorktreeSandbox({ homeDir, runSlug: "p", runId: `r${failing}` }),
      approvalHandler: answers(...(approvedFirst ? [{ action: "approve" as const }, again] : []), revert, { action: "skip" }) });
    expect(state.status).toBe("completed");
    expect(state.artifacts.spec).toBe(approvedFirst ? "v1" : undefined);
  }
});

it.each([
  ["on_reject", 'gate = "approval"\non_reject = "a"\nmax_attempts = 5', "PARECER"],
  ["on_fail", 'on_fail = "a"\nmax_attempts = 5', "DEFEITO"],
  ["veredito", '[stages.on]\nvolta = "a"\nok = "next"', "ACHADO"],
  ["rejeição da própria etapa", "", "PARECER"],
])("leva à retomada o parecer de %s quando o destino falha por conta própria", async (kind, extra, expected) => {
  const self = kind === "rejeição da própria etapa";
  const { engine, runtime, scripts, sessionStore, workingDirectory } = await setup({
    p: stage("a", `max_attempts = 2${self ? '\ngate = "approval"' : ""}`) + stage("m") + (self ? "" : stage("b", extra)) });
  let broken = true;
  scripts.a = req => broken && req.attempt === 2 ? { status: "failed", output: "", error: "rede" } : { output: "ok" };
  scripts.b = () => !broken ? { output: "VERDICT: ok" }
    : kind === "on_fail" ? { status: "failed", output: "", error: "DEFEITO" } : { output: "ACHADO\nVERDICT: volta" };
  const state = await engine.run({ workingDirectory, task: "t", workflowId: "p",
    approvalHandler: answers({ action: "revise", feedback: "PARECER" }) });
  expect(state).toMatchObject({ status: "failed", stageStatuses: { a: "failed", m: "pending" } });

  const plan = await buildResumePlan((await sessionStore!.get(state.runId))!);
  expect(plan.fromStage).toBe("a");
  expect(plan.initialFeedback).toContain(expected);

  broken = false;
  runtime.calls.length = 0;
  const resumed = await engine.run({ ...plan, approvalHandler: answers() });
  expect(resumed.status).toBe("completed");
  expect(runtime.calls.map(call => call.stageId)).toEqual(self ? ["a", "m"] : ["a", "m", "b"]);
  expect(runtime.calls[0]?.prompt).toContain(expected);
  // Entregue e atendido, o parecer não volta em outra retomada.
  expect((await sessionStore!.get(resumed.runId))?.pendingJump).toBeUndefined();
});

it.each([
  ["on_reject", 'gate = "approval"\non_reject = "a"\nmax_attempts = 5', "PARECER"],
  ["on_fail", 'on_fail = "a"\nmax_attempts = 5', "DEFEITO"],
])("a etapa que devolveu o trabalho por %s roda de novo na retomada, mesmo com uma versão já aprovada", async (kind, extra, expected) => {
  const { engine, runtime, scripts, sessionStore, workingDirectory } = await setup({
    p: stage("a", "max_attempts = 2") +
      stage("b", `${extra}\n[[stages.outputs]]\nkey = "bk"\nmode = "capture"`) +
      stage("c", 'gate = "approval"\non_reject = "b"\nmax_attempts = 5') });
  for (const blocked of [false, true]) {
    let broken = true;
    let runs = 0;
    scripts.a = req => broken && !blocked && req.attempt === 2 ? { status: "failed", output: "", error: "rede" } : { output: "ok" };
    scripts.b = () => broken && ++runs > 1 && kind === "on_fail"
      ? { status: "failed", output: "", error: "DEFEITO" } : { output: "ok" };
    const refuse = { action: "revise" as const, feedback: "PARECER" };
    const state = await engine.run({ workingDirectory, task: "t", workflowId: "p", approvalHandler: request =>
      request.stageId === "c" || request.attempt > 1 ? refuse : { action: "approve" } });
    expect(state.status).toBe("failed");
    const plan = await buildResumePlan((await sessionStore!.get(state.runId))!);
    expect(plan.fromStage).toBe("a");
    expect(plan.initialFeedback).toContain(expected);
    broken = false;
    runtime.calls.length = 0;
    expect((await engine.run({ ...plan, approvalHandler: answers() })).status).toBe("completed");
    expect(runtime.calls.map(call => call.stageId)).toEqual(["a", "b", "c"]);
  }
});

it.each([
  ["on_reject", 'gate = "approval"\non_reject = "a"\nmax_attempts = 5', "PARECER", 1],
  ["veredito", '[stages.on]\nvolta = "a"\nok = "next"', "ACHADO", 1],
  ["on_reject com destino que falha", 'gate = "approval"\non_reject = "a"\nmax_attempts = 5', "PARECER", 2],
])("o parecer barrado dentro do sub-workflow chega à nova tentativa do pai e à retomada: %s", async (kind, extra, expected, attempts) => {
  const { engine, runtime, scripts, sessionStore, workingDirectory } = await setup({
    filho: stage("a", `max_attempts = ${attempts}`) + stage("b", extra),
    meio: `[dependencies]\nfilho = "../filho"\n[[stages]]\nid = "interno"\ntitle = "interno"\nkind = "workflow"\nworkflow = "filho"\nmax_attempts = 1\n`,
    p: `[dependencies]\nmeio = "../meio"\n[[stages]]\nid = "externo"\ntitle = "externo"\nkind = "workflow"\nworkflow = "meio"\nmax_attempts = 2\n`,
  });
  let broken = true;
  scripts.a = req => broken && req.attempt === 2 ? { status: "failed", output: "", error: "rede" } : { output: "ok" };
  scripts.b = () => ({ output: broken ? "ACHADO\nVERDICT: volta" : "VERDICT: ok" });
  const state = await engine.run({ workingDirectory, task: "t", workflowId: "p",
    approvalHandler: () => ({ action: "revise", feedback: "PARECER" }) });
  expect(state.status).toBe("failed");
  const first = attempts === 1 ? 2 : 3;
  expect(runtime.calls.map(call => call.stageId)).toEqual(attempts === 1 ? ["a", "b", "a", "b"] : ["a", "b", "a", "a", "b", "a"]);
  expect(runtime.calls[0]?.prompt).not.toContain(expected);
  expect(runtime.calls[first]?.prompt).toContain(expected);

  const plan = await buildResumePlan((await sessionStore!.get(state.runId))!);
  expect(plan.fromStage).toBe("externo");
  expect(plan.initialFeedback).toContain(expected);
  broken = false;
  runtime.calls.length = 0;
  expect((await engine.run({ ...plan, approvalHandler: answers() })).status).toBe("completed");
  expect(runtime.calls[0]?.prompt).toContain(expected);
});

it("o parecer já atendido dentro do sub-workflow não volta quando outra etapa falha", async () => {
  const { engine, runtime, scripts, sessionStore, workingDirectory } = await setup({
    filho: stage("a", "max_attempts = 2") + stage("b", 'gate = "approval"\non_reject = "a"\nmax_attempts = 2') + stage("c", "max_attempts = 1"),
    p: `[dependencies]\nfilho = "../filho"\n[[stages]]\nid = "externo"\ntitle = "externo"\nkind = "workflow"\nworkflow = "filho"\nmax_attempts = 2\n`,
  });
  scripts.c = { status: "failed", output: "", error: "rede" };
  const state = await engine.run({ workingDirectory, task: "t", workflowId: "p",
    approvalHandler: answers({ action: "revise", feedback: "PARECER" }) });
  expect(state.status).toBe("failed");
  expect(runtime.calls.map(call => call.stageId)).toEqual(["a", "b", "a", "b", "c", "a", "b", "c"]);
  expect(runtime.calls.map(call => call.prompt.includes("PARECER"))).toEqual([false, false, true, false, false, false, false, false]);
  expect((await buildResumePlan((await sessionStore!.get(state.runId))!)).initialFeedback).toBeUndefined();
});

it("for_each: o parecer barrado em um item chega à nova tentativa do lote com o item identificado", async () => {
  const { engine, runtime, workingDirectory } = await setup({
    filho: stage("a", "max_attempts = 1") + stage("b", 'gate = "approval"\non_reject = "a"\nmax_attempts = 5'),
    p: `[dependencies]\nfilho = "../filho"\n[[stages]]\nid = "lote"\ntitle = "lote"\nkind = "workflow"\nworkflow = "filho"\nfor_each = "itens"\nmax_attempts = 2\n[[stages.inputs]]\nkey = "itens"\n`,
  });
  const state = await engine.run({ workingDirectory, task: "t", workflowId: "p", initialArtifacts: { itens: { content: '["x","y"]' } },
    approvalHandler: answers({ action: "approve" }, { action: "revise", feedback: "PARECER" }) });
  expect(state.status).toBe("completed");
  // O item x foi aprovado e não roda de novo.
  expect(runtime.calls.map(call => call.stageId)).toEqual(["a", "b", "a", "b", "a", "b"]);
  expect(runtime.calls[4]?.prompt).toMatch(/etapa "a" do item "item-2":\nPARECER/);
});

it("abortar o sub-workflow antes de atender o parecer o leva à retomada", async () => {
  const { engine, runtime, sessionStore, workingDirectory } = await setup({
    filho: stage("a", gate) + stage("b", `${gate}\non_reject = "a"`),
    p: `[dependencies]\nfilho = "../filho"\n[[stages]]\nid = "externo"\ntitle = "externo"\nkind = "workflow"\nworkflow = "filho"\n`,
  });
  const state = await engine.run({ workingDirectory, task: "t", workflowId: "p",
    approvalHandler: answers({ action: "approve" }, { action: "revise", feedback: "PARECER" }, { action: "abort" }) });
  expect(state.status).toBe("aborted");
  const plan = await buildResumePlan((await sessionStore!.get(state.runId))!);
  expect(plan.fromStage).toBe("externo");
  runtime.calls.length = 0;
  expect((await engine.run({ ...plan, approvalHandler: answers() })).status).toBe("completed");
  expect(runtime.calls[0]?.prompt).toContain("PARECER");
});

it.each(["", 'on_reject = "a"\n'])("uma retomada que recomeça antes não reaproveita versões carregadas de outra retomada (%s)", async onReject => {
  const output = (key: string) => `[[stages.outputs]]\nkey = "${key}"\npath = "docs/${key}.md"\nmode = "capture"`;
  const { engine, runtime, scripts, sessionStore, workingDirectory } = await setup({ p: stage("a", `max_attempts = 1\n${output("ak")}`) +
    stage("b", `${gate}\n${output("bk")}`) + stage("c", `${gate}\n${onReject}[[stages.inputs]]\nkey = "extra"\nrequired = false`) });
  let broken: string | undefined = "c";
  let version = 0;
  for (const id of ["a", "b", "c"]) scripts[id] = () =>
    broken === id ? { status: "failed", output: "", error: "rede" } : { output: `${id}${++version}` };
  const next = async (state: WorkflowRunState, fromStage?: string) =>
    buildResumePlan((await sessionStore!.get(state.runId))!, { fromStage });

  const first = await engine.run({ workingDirectory, task: "t", workflowId: "p", approvalHandler: answers(),
    initialArtifacts: { extra: { content: "do usuário" } } });
  expect(first).toMatchObject({ status: "failed", stageStatuses: { a: "completed", b: "completed", c: "failed" } });

  // A segunda sessão carrega "a" e "b" e para antes de refazê-las.
  broken = onReject ? "a" : undefined;
  const second = await engine.run({ ...await next(first),
    approvalHandler: answers(onReject ? { action: "revise", feedback: "PARECER" } : { action: "abort" }) });
  expect(second.status).not.toBe("completed");

  broken = undefined;
  runtime.calls.length = 0;
  const gates: string[] = [];
  const third = await engine.run({ ...await next(second, onReject ? undefined : "a"),
    approvalHandler: request => { gates.push(request.stageId); return { action: "approve" }; } });
  expect(third.status).toBe("completed");
  expect(runtime.calls.map(call => call.stageId)).toEqual(["a", "b", "c"]);
  expect(gates).toEqual(["b", "c"]);
  expect(third.artifacts.bk).not.toBe(first.artifacts.bk);
  expect(third.artifacts.extra).toBe("do usuário");
});

it("os artefatos fornecidos pelo usuário ainda dispensam a etapa em uma cadeia de retomadas", async () => {
  const { engine, runtime, scripts, sessionStore, workingDirectory } = await setup({ p: stage("a") +
    stage("b", '[[stages.outputs]]\nkey = "bk"\nmode = "capture"') + stage("c") });
  let broken = true;
  scripts.a = scripts.c = () => broken ? { status: "failed", output: "", error: "rede" } : { output: "ok" };
  let state = await engine.run({ workingDirectory, task: "t", workflowId: "p", initialArtifacts: { bk: { content: "do usuário" } } });
  for (const last of [false, true]) {
    broken = !last;
    state = await engine.run({ ...await buildResumePlan((await sessionStore!.get(state.runId))!) });
  }
  expect(state).toMatchObject({ status: "completed", artifacts: { bk: "do usuário" } });
  expect(runtime.calls.map(call => call.stageId)).not.toContain("b");
});

it("os achados do veredito chegam à retomada mesmo se o destino também devolver o trabalho a si mesmo", async () => {
  const { engine, runtime, scripts, sessionStore, workingDirectory } = await setup({
    filho: stage("x", "max_attempts = 1") + stage("y", 'gate = "approval"\non_reject = "x"'),
    p: `[dependencies]\nfilho = "../filho"\n[[stages]]\nid = "a"\ntitle = "a"\nkind = "workflow"\nworkflow = "filho"\nmax_attempts = 2\n` +
      `[[stages.inputs]]\nkey = "achados"\nrequired = false\n` +
      stage("c", '[[stages.outputs]]\nkey = "achados"\nmode = "capture"\n[stages.on]\nvolta = "a"\nok = "next"') });
  let reviewed = false;
  scripts.c = () => { reviewed = true; return { output: "ACHADO\nVERDICT: volta" }; };
  const state = await engine.run({ workingDirectory, task: "t", workflowId: "p",
    approvalHandler: () => reviewed ? { action: "revise", feedback: "PARECER" } : { action: "approve" } });
  expect(state.status).toBe("failed");
  expect(runtime.calls.map(call => call.stageId)).toEqual(["x", "y", "c", "x", "y"]);
  const plan = await buildResumePlan((await sessionStore!.get(state.runId))!);
  expect(plan.fromStage).toBe("a");
  expect(plan.initialFeedback).toContain("PARECER");
  expect(plan.initialArtifacts.achados?.content).toContain("ACHADO");
});

/** Guarda a sessão como ela está em disco quando a chamada começa: é o que restaria se o processo caísse ali. */
function crashPoint(sessionStore: { get(id: string): Promise<SessionRecord | undefined>; list(options: { all: boolean; limit: number }): Promise<Array<{ runId: string }>> }) {
  const point: { session?: SessionRecord } = {};
  return { point, capture: async () => {
    const [latest] = await sessionStore.list({ all: true, limit: 1 });
    point.session = structuredClone(await sessionStore.get(latest!.runId));
  } };
}

const withParecer = (calls: MockAgentRuntime["calls"]) => calls.map(call => `${call.stageId}${call.prompt.includes("PARECER") ? "!" : ""}`);

it.each([
  ["aninhado", "meio", ""],
  ["em um item de for_each", "filho", 'for_each = "itens"\n[[stages.inputs]]\nkey = "itens"\n'],
])("o parecer interno de um sub-workflow %s sobrevive à queda do processo e só volta enquanto não for atendido", async (_, child, extra) => {
  const { engine, runtime, scripts, sessionStore, workingDirectory } = await setup({
    filho: stage("z") + stage("a", "max_attempts = 3") + stage("b", `${gate}\non_reject = "a"`),
    meio: `[dependencies]\nfilho = "../filho"\n[[stages]]\nid = "interno"\ntitle = "interno"\nkind = "workflow"\nworkflow = "filho"\n`,
    p: `[dependencies]\n${child} = "../${child}"\n[[stages]]\nid = "externo"\ntitle = "externo"\nkind = "workflow"\nworkflow = "${child}"\n${extra}`,
  });
  const inBatch = Boolean(extra);
  const pending = crashPoint(sessionStore!);
  const settled = crashPoint(sessionStore!);
  let runs = { a: 0, b: 0 };
  scripts.a = async () => { if (++runs.a === (inBatch ? 3 : 2)) await pending.capture(); return { output: "ok" }; };
  scripts.b = async () => { if (++runs.b === (inBatch ? 3 : 2)) await settled.capture(); return { output: "ok" }; };
  const approve = { action: "approve" as const };
  const revise = { action: "revise" as const, feedback: "PARECER" };
  const state = await engine.run({ workingDirectory, task: "t", workflowId: "p", initialArtifacts: { itens: { content: '["x","y"]' } },
    approvalHandler: answers(...(inBatch ? [approve, revise] : [revise])) });
  expect(state.status).toBe("completed");
  expect((await sessionStore!.get(state.runId))?.pendingReviews).toBeUndefined();

  // Queda com a etapa "a" refazendo o trabalho. A retomada também cai antes de concluí-la.
  expect(pending.point.session?.stages).toMatchObject([{ id: "externo", status: "running" }]);
  await sessionStore!.save(pending.point.session!);
  let plan = await buildResumePlan((await sessionStore!.get(state.runId))!);
  expect(plan.fromStage).toBe("externo");
  expect(plan.initialFeedback).toContain("PARECER");
  const again = crashPoint(sessionStore!);
  scripts.z = async () => { if (!again.point.session) await again.capture(); return { output: "ok" }; };
  scripts.a = scripts.b = { output: "ok" };
  for (const session of [undefined, again]) {
    if (session) {
      await sessionStore!.save(session.point.session!);
      plan = await buildResumePlan((await sessionStore!.get(session.point.session!.runId))!);
    }
    runtime.calls.length = 0;
    const resumed = await engine.run({ ...plan, approvalHandler: answers() });
    expect(resumed.status).toBe("completed");
    // Só a etapa que deve atender o parecer o recebe, uma vez. O item x, já pronto, não roda de novo.
    expect(withParecer(runtime.calls)).toEqual(["z", "a!", "b"]);
    if (inBatch) expect(runtime.calls[1]?.prompt).toMatch(/etapa "a" do item "item-2":\nPARECER/);
    expect((await sessionStore!.get(resumed.runId))?.pendingReviews).toBeUndefined();
  }

  // Queda depois de "a" atender o parecer.
  await sessionStore!.save(settled.point.session!);
  plan = await buildResumePlan((await sessionStore!.get(state.runId))!);
  expect(plan).toMatchObject({ fromStage: "externo" });
  expect(plan.initialFeedback).toBeUndefined();
  runtime.calls.length = 0;
  expect((await engine.run({ ...plan, approvalHandler: answers() })).status).toBe("completed");
  expect(withParecer(runtime.calls)).toEqual(["z", "a", "b"]);
});

it("a retomada que atende o parecer interno e falha depois não o entrega outra vez", async () => {
  const { engine, runtime, scripts, sessionStore, workingDirectory } = await setup({
    filho: stage("a", "max_attempts = 1") + stage("b", 'gate = "approval"\non_reject = "a"') + stage("c", "max_attempts = 1"),
    p: `[dependencies]\nfilho = "../filho"\n[[stages]]\nid = "externo"\ntitle = "externo"\nkind = "workflow"\nworkflow = "filho"\nmax_attempts = 1\n`,
  });
  const first = await engine.run({ workingDirectory, task: "t", workflowId: "p",
    approvalHandler: answers({ action: "revise", feedback: "PARECER" }) });
  expect(first.status).toBe("failed");
  scripts.c = { status: "failed", output: "", error: "rede" };
  runtime.calls.length = 0;
  const second = await engine.run({ ...await buildResumePlan((await sessionStore!.get(first.runId))!), approvalHandler: answers() });
  expect(second.status).toBe("failed");
  expect(withParecer(runtime.calls)).toEqual(["a!", "b", "c"]);
  expect((await buildResumePlan((await sessionStore!.get(second.runId))!)).initialFeedback).toBeUndefined();
});

it.each([false, true])("o parecer interno chega ao destino de on_fail e à próxima execução da etapa pai (queda no destino: %s)", async crash => {
  const { engine, runtime, scripts, sessionStore, workingDirectory } = await setup({
    filho: stage("a", "max_attempts = 1") + stage("b", `${gate}\non_reject = "a"`) + stage("c", "max_attempts = 1"),
    p: `[dependencies]\nfilho = "../filho"\n` + stage("corrigir", "max_attempts = 4") +
      `[[stages]]\nid = "pai"\ntitle = "pai"\nkind = "workflow"\nworkflow = "filho"\non_fail = "corrigir"\nmax_attempts = 4\n`,
  });
  const { point, capture } = crashPoint(sessionStore!);
  let runs = 0;
  let failures = 0;
  scripts.corrigir = async () => { if (++runs === 2) await capture(); return { output: "ok" }; };
  scripts.c = () => failures++ ? { output: "ok" } : { status: "failed", output: "", error: "rede" };
  const state = await engine.run({ workingDirectory, task: "t", workflowId: "p",
    approvalHandler: answers({ action: "revise", feedback: "PARECER" }) });
  expect(state.status).toBe("completed");
  // Depois de atendido, a falha de "c" não o traz de volta.
  expect(withParecer(runtime.calls)).toEqual(["corrigir", "a", "b", "corrigir!", "a!", "b", "c", "corrigir", "a", "b", "c"]);
  if (!crash) return;

  await sessionStore!.save(point.session!);
  const plan = await buildResumePlan((await sessionStore!.get(state.runId))!);
  expect(plan.fromStage).toBe("corrigir");
  runtime.calls.length = 0;
  expect((await engine.run({ ...plan, approvalHandler: answers() })).status).toBe("completed");
  expect(withParecer(runtime.calls)).toEqual(["corrigir!", "a!", "b", "c"]);
});

it.each([
  ["uma nova tentativa", "", ["z", "a", "b", "a!", "a!", "a!", "b"]],
  ["on_fail para a própria etapa", 'on_fail = "a"', ["z", "a", "b", "a!", "a!", "a!", "b"]],
  ["on_fail para uma etapa anterior", 'on_fail = "z"', ["z", "a", "b", "a!", "z", "a!", "z", "a!", "b"]],
])("uma falha não descarta o parecer que a etapa deve atender: %s", async (_, extra, expected) => {
  const body = stage("z", "max_attempts = 5") + stage("a", `max_attempts = 5\n${extra}`) + stage("b", `${gate}\non_reject = "a"`);
  const { engine, runtime, scripts, sessionStore, workingDirectory } = await setup({
    filho: body, raiz: body, pai: `[dependencies]\nfilho = "../filho"\n[[stages]]\nid = "externo"\ntitle = "externo"\nkind = "workflow"\nworkflow = "filho"\n`,
  });
  for (const workflowId of ["raiz", "pai"]) {
    const { point, capture } = crashPoint(sessionStore!);
    let runs = 0;
    scripts.a = async () => {
      runs += 1;
      if (runs === 4) await capture();
      return runs === 2 || runs === 3 ? { status: "failed", output: "", error: "rede" } : { output: "ok" };
    };
    runtime.calls.length = 0;
    const state = await engine.run({ workingDirectory, task: "t", workflowId, approvalHandler: answers({ action: "revise", feedback: "PARECER" }) });
    expect(state.status).toBe("completed");
    expect(withParecer(runtime.calls), workflowId).toEqual(expected);
    expect((await sessionStore!.get(state.runId))?.pendingReviews).toBeUndefined();

    await sessionStore!.save(point.session!);
    runtime.calls.length = 0;
    const plan = await buildResumePlan((await sessionStore!.get(state.runId))!);
    expect((await engine.run({ ...plan, approvalHandler: answers() })).status).toBe("completed");
    const resumed = withParecer(runtime.calls);
    expect(resumed.filter(call => call.startsWith("a")), workflowId).toEqual(["a!"]);
    expect(resumed.filter(call => call.endsWith("!"))).toEqual(["a!"]);
  }
});

it("o parecer de um sub-workflow chega à nova tentativa quando o contrato da etapa pai reprova o resultado", async () => {
  const { engine, runtime, workingDirectory } = await setup({
    filho: stage("a", "max_attempts = 5"),
    p: `[dependencies]\nfilho = "../filho"\n[[stages]]\nid = "pai"\ntitle = "pai"\nkind = "workflow"\nworkflow = "filho"\nmax_attempts = 5\n` +
      `[[stages.after]]\nname = "h"\nscript = "scripts/h.mjs"\n` + stage("b", `${gate}\non_reject = "pai"`),
  }, () => {
    let hooks = 0;
    return { scriptExecutor: new MockScriptExecutor({ "scripts/h.mjs": () => ++hooks === 2 ? { exitCode: 1, stderr: "reprovado" } : { stdout: "ok" } }) };
  });
  const state = await engine.run({ workingDirectory, task: "t", workflowId: "p", approvalHandler: answers({ action: "revise", feedback: "PARECER" }) });
  expect(state.status).toBe("completed");
  expect(withParecer(runtime.calls)).toEqual(["a", "b", "a!", "a!", "b"]);
});

it("a sessão já tem os artefatos recebidos quando a primeira etapa começa", async () => {
  const { engine, scripts, sessionStore, workingDirectory } = await setup({ p: stage("a") });
  const save = sessionStore!.save.bind(sessionStore);
  let saved: SessionRecord | undefined;
  sessionStore!.save = async record => {
    const copy = structuredClone(record);
    await new Promise(resolve => setTimeout(resolve, 20));
    await save(copy);
    saved = copy;
  };
  let content: string | undefined;
  scripts.a = () => { content = saved?.artifactRecords.itens?.content; return { output: "ok" }; };
  await engine.run({ workingDirectory, task: "t", workflowId: "p", initialArtifacts: { itens: { content: "RECEBIDO" } }, approvalHandler: answers() });
  expect(content).toBe("RECEBIDO");
});

it("qualquer gravação da sessão tem o parecer pendente uma única vez, até a etapa que o atende concluir", async () => {
  const body = (output: string) => stage("z", "max_attempts = 5") +
    stage("a", `max_attempts = 5\non_fail = "z"\n[[stages.outputs]]\nkey = "ak"\nmode = "capture"\n${output}`) +
    stage("b", `${gate}\non_reject = "a"`);
  const { engine, runtime, scripts, sessionStore, workingDirectory } = await setup({
    filho: body(""), raiz: body('path = "a.md"'), pai: `[dependencies]\nfilho = "../filho"\n[[stages]]\nid = "externo"\ntitle = "externo"\nkind = "workflow"\nworkflow = "filho"\n`,
  });
  const save = sessionStore!.save.bind(sessionStore);
  for (const workflowId of ["raiz", "pai"]) {
    // Uma queda deixa em disco a última gravação feita.
    const saved: SessionRecord[] = [];
    sessionStore!.save = async record => { saved.push(structuredClone(record)); };
    let runs = 0;
    scripts.a = () => ++runs === 2 ? { status: "failed", output: "", error: "rede" } : { output: "ok" };
    const state = await engine.run({ workingDirectory, task: "t", workflowId, approvalHandler: answers({ action: "revise", feedback: "PARECER" }) });
    expect(state.status).toBe("completed");
    sessionStore!.save = save;
    let checked = 0;
    for (const [idx, session] of saved.entries()) {
      if (!session.stages.some(item => !["completed", "skipped"].includes(item.status))) continue;
      const rejected = session.stageRuns.findIndex(run => run.gateAction === "revise");
      const pending = rejected >= 0 && !session.stageRuns.slice(rejected).some(run => run.stageId === "a" && run.status === "completed");
      await save(session);
      runtime.calls.length = 0;
      const plan = await buildResumePlan((await sessionStore!.get(session.runId))!);
      expect((await engine.run({ ...plan, approvalHandler: answers() })).status).toBe("completed");
      const received = runtime.calls.filter(call => call.stageId === "a").map(call => call.prompt.split("PARECER").length - 1);
      expect(received, `${workflowId}, gravação ${idx} de ${saved.length}`).toEqual(pending ? [1] : received.map(() => 0));
      if (pending) checked += 1;
    }
    expect(checked).toBeGreaterThan(3);
  }
}, 60_000);

it("uma retomada interrompida antes da primeira etapa mantém o ponto, o parecer e os artefatos recebidos", async () => {
  const capture = (key: string) => `[[stages.outputs]]\nkey = "${key}"\nmode = "capture"\n`;
  const { engine, runtime, sessionStore, workingDirectory } = await setup({
    p: stage("spec", capture("spec")) + stage("a", `max_attempts = 1\n${capture("ak")}[[stages.inputs]]\nkey = "spec"`) + stage("b", `${gate}\non_reject = "a"`),
  });
  const first = await engine.run({ workingDirectory, task: "t", workflowId: "p", approvalHandler: answers({ action: "revise", feedback: "PARECER" }) });
  expect(first.status).toBe("failed");
  const plan = await buildResumePlan((await sessionStore!.get(first.runId))!);
  expect(plan).toMatchObject({ fromStage: "a" });

  // Queda logo depois da primeira gravação e Ctrl+C antes da primeira etapa.
  const save = sessionStore!.save.bind(sessionStore);
  const saved: SessionRecord[] = [];
  sessionStore!.save = async record => { saved.push(structuredClone(record)); await save(record); };
  const controller = new AbortController();
  const unsubscribe = engine.subscribe(event => { if (event.type === "workflow.started") controller.abort(); });
  runtime.calls.length = 0;
  await engine.run({ ...plan, approvalHandler: answers(), signal: controller.signal }).catch(() => {});
  unsubscribe();
  sessionStore!.save = save;
  expect(runtime.calls).toEqual([]);
  expect(saved.at(-1)!.status).toBe("aborted");
  for (const session of [saved[0]!, saved.at(-1)!]) {
    await save(session);
    const next = await buildResumePlan((await sessionStore!.get(session.runId))!);
    expect(next).toMatchObject({ fromStage: "a", initialArtifacts: { spec: {} } });
    runtime.calls.length = 0;
    expect((await engine.run({ ...next, approvalHandler: answers() })).status).toBe("completed");
    expect(withParecer(runtime.calls)).toEqual(["a!", "b"]);
  }
});

it("o parecer interno chega à retomada mesmo se o workflow mudou desde a sessão anterior", async () => {
  const child = stage("a", "max_attempts = 1") + stage("b", `${gate}\non_reject = "a"\n[[stages.outputs]]\nkey = "bk"\nmode = "capture"`);
  const parent = (extra = "") => `[dependencies]\nfilho = "../filho"\n[[stages]]\nid = "externo"\ntitle = "externo"\nkind = "workflow"\nworkflow = "filho"\nmax_attempts = 1\n${extra}`;
  const batch = 'for_each = "itens"\n[[stages.inputs]]\nkey = "itens"\n';
  for (const [change, workflows, expected] of [
    ["etapa renomeada", { filho: child.replaceAll('"a"', '"novo"').replace('"a|', '"novo|'), p: parent() }, ["novo!", "b!"]],
    ["etapa passou a iterar", { filho: child, p: parent(batch) }, ["a!", "b"]],
  ] as const) {
    const before = await setup({ filho: child, p: parent() });
    const { workingDirectory } = before;
    const first = await before.engine.run({ workingDirectory, task: "t", workflowId: "p", initialArtifacts: { itens: { content: '["x"]' } },
      approvalHandler: answers({ action: "revise", feedback: "PARECER" }) });
    expect(first.status).toBe("failed");
    const plan = await buildResumePlan((await before.sessionStore!.get(first.runId))!);
    const after = await setup(workflows, () => ({ workingDirectory, sessionStore: before.sessionStore }));
    expect((await after.engine.run({ ...plan, approvalHandler: answers() })).status, change).toBe("completed");
    expect(withParecer(after.runtime.calls), change).toEqual(expected);
  }
});

it("retomar antes da falha invalida decisões e saídas sem perder a proteção da versão publicada", async () => {
  const { engine, base, file, read, sessionStore } = await specSetup("capture");
  const first = await engine.run({ ...base, approvalHandler: answers({ action: "approve" }, { action: "abort" }) });
  const saved = async () => (await sessionStore!.get(first.runId))!;
  const next = async (fromStage?: string) => buildResumePlan(await saved(), { fromStage });
  for (let i = 1; i <= 2; i++) {
    const state = await engine.run({ ...await next(), approvalHandler: answers({ action: "abort" }) });
    expect(state).toMatchObject({ runId: first.runId, resumeCount: i, stageDecisions: { spec: { gateAction: "approve" } } });
    expect((await saved()).artifactRecords.spec?.stageId).toBe("spec");
  }
  const earlier = await next("spec");
  expect(earlier.initialStageDecisions).toBeUndefined();
  expect(earlier.initialArtifacts).not.toHaveProperty("spec");
  for (let i = 0; i < 2; i++) {
    const resumed = await engine.run({ ...await next("spec"), approvalHandler: answers({ action: "abort" }) });
    expect(resumed.stageStatuses).toMatchObject({ spec: "failed", plan: "pending" });
    const record = await saved();
    expect(record).toMatchObject({ stageDecisions: {}, artifacts: {}, artifactRecords: {} });
    expect(Object.keys(record.artifacts)).toEqual([]);
    expect(Object.keys(record.stageDecisions!)).toEqual([]);
    expect(record.draftArtifacts).toBeUndefined();
    expect(record.publishedArtifactPaths).toContain(path.relative(base.workingDirectory, file).split(path.sep).join("/"));
    expect(await read()).toBe("v1");
  }
});

it("não autoriza uma versão editada depois da montagem do plano, nem restaura a decisão no checkpoint seguinte", async () => {
  const { engine, base, file, sessionStore } = await specSetup("capture");
  const first = await engine.run({ ...base, approvalHandler: answers({ action: "approve" }, { action: "abort" }) });
  const plan = await buildResumePlan((await sessionStore!.get(first.runId))!);
  expect(plan.initialStageDecisions?.spec?.gateAction).toBe("approve");
  await writeFile(file, "outra versão");
  const state = await engine.run({ ...plan, approvalHandler: answers({ action: "abort" }) });
  expect(state.stageDecisions?.spec).toBeUndefined();
  const saved = (await sessionStore!.get(first.runId))!;
  expect(saved.artifacts.spec).toBe("outra versão");
  expect(saved.stageDecisions?.spec).toBeUndefined();
  expect((await buildResumePlan(saved)).initialStageDecisions?.spec).toBeUndefined();
});

it("não importa decisões injetadas em forks, planos desatualizados ou etapas aprovadas por -y", async () => {
  const { engine, base, sessionStore } = await specSetup("capture");
  const first = await engine.run({ ...base, approvalHandler: answers({ action: "approve" }, { action: "abort" }) });
  const original = (await sessionStore!.get(first.runId))!;
  const plan = await buildResumePlan(original);
  const fork = await buildResumePlan(original, { newRun: true });
  const clone = await engine.run({ ...fork, initialStageDecisions: plan.initialStageDecisions, approvalHandler: answers() });
  expect(clone.resumedFromRunId).toBe(first.runId);
  expect(clone.stageDecisions?.spec).toBeUndefined();
  original.stageDecisions!.spec!.autoApproved = true;
  await sessionStore!.save(original);
  const resumed = await engine.run({ ...plan, approvalHandler: answers() });
  expect(resumed.status).toBe("completed");
  expect(resumed.stageDecisions?.spec).toBeUndefined();
  const duplicate = await engine.run({ ...plan, approvalHandler: answers() });
  expect(duplicate.runId).not.toBe(first.runId);
  expect(duplicate.resumedFromRunId).toBe(first.runId);
  expect(duplicate.stageDecisions?.spec).toBeUndefined();
  expect((await sessionStore!.get(first.runId))?.resumeCount).toBe(1);
});

it("mantém até o fim o motivo e a ação de um veredito longo, inclusive ao reabrir o histórico", async () => {
  const { engine, scripts, sessionStore, workingDirectory } = await setup({
    p: stage("check", '[stages.on]\npendente = "block"\nok = "next"'),
  });
  const reason = "teste de escopo ".repeat(200) + "fim do motivo";
  const actionRequired = "verifique o contexto ".repeat(200) + "fim da ação";
  scripts.check = { output: `MOTIVO: ${reason}\nACAO: ${actionRequired}\nVERDICT: pendente` };
  const state = await engine.run({ workingDirectory, task: "t", workflowId: "p" });
  expect(state.blocker).toMatchObject({ reason, actionRequired });
  expect((await sessionStore!.get(state.runId))?.blocker).toMatchObject({ reason, actionRequired });
});

const exportReview = '[[stages.outputs]]\nkey = "review_final"\nfrom = "parecer"\npath = "docs/review.md"\n';
const exportMeta = '[[stages.outputs]]\nkey = "extra"\nfrom = "meta"\npath = "docs/meta.md"\n';
const fromReview = 'verdict_from = "review_final"\nverdict_field = "RESULTADO"\n';
const hookReview = '[[stages.after]]\nname = "conferir"\ncommand = ["conferir"]\n';

it.each(["final", "irmão", "hook"])("identifica a captura final do filho pela origem ao editar %s", async edit => {
  const executor = new MockScriptExecutor({ conferir: async req => {
    if (edit === "hook") {
      const input = JSON.parse(req.stdin!);
      await writeFile(path.join(req.workingDirectory, input.artifactPaths.review_final), "VERDICT: fim");
    }
    return { exitCode: 0 };
  } });
  const { engine, scripts, workingDirectory } = await setup({
    filho: stage("meta") + stage("parecer"),
    p: wrapper('max_attempts = 1\n[stages.on]\nver = "gate"\nfim = "complete"\n' +
      hookReview + exportMeta + (edit === "irmão" ? "" : exportReview)) + stage("publicar"),
  }, () => ({ scriptExecutor: executor }));
  // Textos iguais em artefatos distintos não tornam ambos portadores do veredito.
  scripts.meta = scripts.parecer = { output: "VERDICT: ver" };
  const state = await engine.run({ workingDirectory, task: "t", workflowId: "p", approvalHandler: async req => {
    const key = edit === "irmão" ? "extra" : "review_final";
    await writeFile(req.producedArtifacts!.find(a => a.key === key)!.path!, "VERDICT: fim");
    return { action: "approve" };
  } });
  if (edit === "hook") {
    expect(state.status).toBe("failed");
    expect(state.stopReason).toContain("alterou o veredito");
    expect(state.artifacts.review_final).toBeUndefined();
  } else {
    expect(state.status).toBe("completed");
    const verdict = edit === "final" ? "fim" : "ver";
    expect(executor.calls.map(c => JSON.parse(c.stdin!).verdict)).toEqual(["ver", verdict]);
    expect(state.stageStatuses.publicar).toBe(edit === "final" ? "pending" : "completed");
  }
});

it("complete aninhado preserva a saída final separada do único export usado por verdict_from", async () => {
  const { engine, scripts, runtime, workingDirectory } = await setup({
    neto: stage("parecer") + stage("final"),
    filho: wrapper(fromReview + '[stages.on]\nok = "complete"\n' + hookReview + exportReview)
      .replaceAll("filho", "neto").replace("docs/review.md", "{{artifacts_dir}}/review.md") + stage("ignorada"),
    p: wrapper('[stages.on]\ncontinuar = "next"') + stage("publicar"),
  });
  scripts.parecer = { output: "RESULTADO: ok" };
  scripts.final = { output: "VERDICT: continuar" };
  const state = await engine.run({ workingDirectory, task: "t", workflowId: "p" });
  expect(state.status).toBe("completed");
  expect(runtime.calls.map(c => c.stageId)).toEqual(["parecer", "final", "publicar"]);
  expect(state.stageResults[0]).toMatchObject({ verdict: "continuar", output: "VERDICT: continuar" });
});

const scriptReview = '[[stages]]\nid = "auditar"\ntitle = "Auditar"\nkind = "script"\ncommand = ["node", "-v"]\n' +
  '[[stages.outputs]]\nkey = "parecer"\nmode = "capture"\n';
it.each(["agent", "script"])("mock padrão em %s fornece o marcador pedido pelo pai", async kind => {
  const { engine, workingDirectory } = await setup({
    filho: kind === "agent" ? stage("parecer") : scriptReview + stage("meta"),
    p: wrapper((kind === "agent" ? "" : fromReview) + '[stages.on]\nerro = "fail"\nok = "next"\n' + exportReview),
  });
  const state = await engine.run({ workingDirectory, task: "t", workflowId: "p" });
  expect(state.status).toBe("completed");
  expect(state.stageResults[0]?.verdict).toBe("ok");
  expect(state.artifacts.review_final).toContain(kind === "agent" ? "VERDICT: ok" : "RESULTADO: ok");
});

it.each([false, true])("recusa stdout truncado do filho antes de interpretar block (export = %s)", async from => {
  const { engine, workingDirectory } = await setup({
    filho: scriptReview + (from ? stage("meta") : ""),
    p: wrapper('max_attempts = 1\n' + (from ? fromReview : "") + '[stages.on]\nparar = "block"\n' + exportReview),
  }, () => ({ scriptExecutor: new MockScriptExecutor({
    "auditar#1": { stdout: "VERDICT: parar\nRESULTADO: parar\n", truncated: true },
  }) }));
  const state = await engine.run({ workingDirectory, task: "t", workflowId: "p" });
  expect(state.status).toBe("failed");
  expect(state.stopReason).toMatch(/truncado/);
  expect(state.artifacts.review_final).toBeUndefined();
});

it.each(["failed", "blocked", "aborted"] as const)("filho %s não aciona o roteamento do pai", async status => {
  const { engine, scripts, workingDirectory } = await setup({
    filho: stage("parecer", 'max_attempts = 1\n' + (status === "blocked" ? '[stages.on]\nok = "block"' :
      status === "aborted" ? 'gate = "approval"' : "")),
    p: wrapper('max_attempts = 1\n[stages.on]\nok = "complete"\n' + exportReview),
  });
  scripts.parecer = { output: "VERDICT: ok", ...(status === "failed" ? { status: "failed" as const } : {}) };
  const state = await engine.run({ workingDirectory, task: "t", workflowId: "p", approvalHandler: answers({ action: "abort" }) });
  expect(state.status).toBe(status);
  expect(state.stageResults[0]?.verdict).toBeUndefined();
  expect(state.artifacts.review_final).toBeUndefined();
});

it("block no export antecede o contrato de outro export ausente, hook e aprovação", async () => {
  const executor = new MockScriptExecutor();
  const { engine, scripts, workingDirectory } = await setup({
    filho: stage("parecer", '[stages.on]\nparar = "complete"') + stage("meta"),
    p: wrapper(fromReview + 'gate = "approval"\n[stages.on]\nesperar = "block"\n' + hookReview + exportMeta + exportReview),
  }, () => ({ scriptExecutor: executor }));
  scripts.parecer = { output: "VERDICT: parar\nMOTIVO: faltam dados\nACAO: solicitar dados\nRESULTADO: esperar" };
  const state = await engine.run({ workingDirectory, task: "t", workflowId: "p", approvalHandler: answers({ action: "abort" }) });
  expect(state.status).toBe("blocked");
  expect(state.blocker).toMatchObject({ reason: "faltam dados", actionRequired: "solicitar dados" });
  expect(executor.calls).toHaveLength(0);
  expect(state.artifacts.review_final).toBeUndefined();
});

it("orienta a correção no artefato de origem quando falta o veredito ou o valor é inválido", async () => {
  const { engine, scripts, runtime, workingDirectory } = await setup({
    filho: stage("parecer") + stage("meta"),
    p: wrapper(fromReview + 'max_attempts = 3\n[stages.on]\nok = "next"\n' + exportReview),
  });
  const outputs = ["sem marcador", "RESULTADO: talvez", "RESULTADO: ok"];
  scripts.parecer = () => ({ output: outputs.shift()! });
  scripts.meta = { output: "RESULTADO: ok" };
  const state = await engine.run({ workingDirectory, task: "t", workflowId: "p" });
  expect(state.status).toBe("completed");
  const prompts = runtime.calls.filter(c => c.stageId === "parecer").map(c => c.prompt);
  expect(prompts[1]).toContain("Veredito ausente");
  expect(prompts[2]).toContain('Veredito inválido "talvez"');
  for (const prompt of prompts.slice(1)) {
    expect(prompt).toContain('"parecer"');
    expect(prompt).toContain("RESULTADO");
    expect(prompt).not.toContain("STATUS: PASS");
  }
});

it("salto de workflow não contorna aprovação aninhada nem com gates = skip", async () => {
  const { engine, runtime, workingDirectory } = await setup({
    ...nested, triagem: stage("decisao"),
    p: parentHead + 'triagem = "../triagem"\n' +
      '[[stages]]\nid = "tri"\ntitle = "Triagem"\nkind = "workflow"\nworkflow = "triagem"\n[stages.on]\nok = "deploy"\n' +
      approvalStage() + stage("deploy"),
  });
  await expect(engine.run({ workingDirectory, task: "t", workflowId: "p", initialArtifacts: itens }))
    .rejects.toThrow('"aprovar › lote › decidir"');
  expect(runtime.calls).toHaveLength(0);
});

it("mudanças em verdict_field ou verdict_from invalidam a aprovação de workflow na retomada", async () => {
  const flows = {
    filho: stage("parecer") + stage("meta"),
    p: wrapper(fromReview + 'gate_allow_skip = false\n[stages.on]\nver = "gate"\n' + exportReview + exportMeta) +
      stage("publicar", "max_attempts = 1"),
  };
  const { engine, workingDirectory, scripts, sessionStore } = await setup(flows);
  scripts.publicar = { status: "failed", output: "", error: "rede" };
  scripts.parecer = { output: "RESULTADO: ver" };
  const first = await engine.run({ workingDirectory, task: "t", workflowId: "p", approvalHandler: answers() });
  const plan = await buildResumePlan((await sessionStore!.get(first.runId))!);
  expect(plan.fromStage).toBe("publicar");
  for (const changed of [flows.p.replace("RESULTADO", "ANALISE"), flows.p.replace('"review_final"', '"extra"')]) {
    const next = await setup({ ...flows, p: changed }, () => ({ workingDirectory, sessionStore }));
    await expect(next.engine.run(plan)).rejects.toThrow(/aprovação obrigatória "spec"/);
  }
  delete scripts.publicar;
  expect((await engine.run(plan)).status).toBe("completed");
});

it("retoma fix in-place com o parecer renomeado e refaz a aprovação intermediária", async () => {
  const impl = stage("implementar", 'max_attempts = 1\n[[stages.inputs]]\nkey = "review_final"\nrequired = false\ninject = "inline"');
  const { engine, workingDirectory, runtime, scripts, sessionStore } = await setup({
    filho: stage("parecer") + stage("meta"),
    p: wrapper(fromReview + '[stages.on]\nfix = "implementar"\nok = "next"\n' + exportReview)
      .replace("[[stages]]", impl + stage("conferir", 'gate = "approval"\ngate_allow_skip = false') + "[[stages]]"),
  });
  scripts.parecer = { output: "ACHADO-88\nRESULTADO: fix" };
  scripts.meta = { output: "resumo auxiliar" };
  const first = await engine.run({ workingDirectory, task: "t", workflowId: "p", approvalHandler: answers() });
  expect(first.stopReason).toContain('Limite de tentativas de "implementar"');
  const saved = (await sessionStore!.get(first.runId))!;
  expect(saved.pendingJump).toMatchObject({ target: "implementar", source: "spec", feedback: expect.stringContaining("ACHADO-88") });
  const plan = await buildResumePlan(saved);
  expect((await engine.usableResumeArtifacts(saved, plan)).map(a => a.key)).toEqual(["review_final"]);
  expect(plan.initialFeedback).not.toContain("resumo auxiliar");
  scripts.parecer = { output: "RESULTADO: ok" };
  runtime.calls.length = 0;
  const gates: string[] = [];
  const resumed = await engine.run({ ...plan, approvalHandler: req => { gates.push(req.stageId); return { action: "approve" }; } });
  expect(resumed).toMatchObject({ status: "completed", runId: first.runId, resumeCount: 1 });
  expect(runtime.calls[0]?.prompt).toContain("ACHADO-88");
  expect(gates).toEqual(["conferir"]);
  expect((await sessionStore!.get(first.runId))?.pendingJump).toBeUndefined();
});

it.each([false, true])("gate por veredito mantém o arquivo aprovado após rejeição e queda (worktree = %s)", async worktree => {
  const flows = {
    filho: stage("parecer"),
    p: wrapper('gate = "none"\nmax_attempts = 4\n[stages.on]\nver = "gate"\n' + exportReview) +
      stage("voltar", 'gate = "approval"\non_reject = "spec"'),
  };
  const env = worktree ? await worktreeSetup(flows) : await setup(flows);
  const { engine, workingDirectory, scripts, sessionStore, homeDir } = env;
  const base = "base" in env ? env.base : { workingDirectory, task: "t", workflowId: "p" };
  let version = 0;
  scripts.parecer = () => ({ output: `v${++version}\nVERDICT: ver` });
  const { capture, point } = crashPoint(sessionStore!);
  const reply = answers({ action: "approve" }, again, { action: "revise", feedback: "ajustar" }, { action: "abort" });
  const first = await engine.run({ ...base, approvalHandler: async req => {
    if (req.stageId === "spec") {
      expect(req.producedArtifacts![0]?.relativePath).toContain(".calls/");
      if (version === 3) await capture();
    }
    return reply();
  } });
  const file = path.join(first.worktree?.worktreePath ?? workingDirectory, "docs/review.md");
  expect(await readFile(file, "utf8")).toBe("v1\nVERDICT: ver");
  expect(point.session?.status).toBe("awaiting_approval");
  await sessionStore!.save(point.session!);
  if (worktree) {
    await writeFile(file, "alteração fora do gate");
    await expect(buildResumePlan(point.session!, { homeDir })).rejects.toThrow(/inesperadas/);
    await writeFile(file, "v1\nVERDICT: ver");
  }
  const plan = await buildResumePlan(point.session!, { homeDir });
  expect(plan.fromStage).toBe("spec");
  const resumed = await engine.run({ ...plan, approvalHandler: answers({ action: "abort" }),
    ...(worktree ? { sandboxOverride: new GitWorktreeSandbox({ homeDir, existingWorktree: plan.worktree }) } : {}) });
  expect(resumed.status).toBe("aborted");
  expect(version).toBe(4);
  expect(await readFile(file, "utf8")).toBe("v1\nVERDICT: ver");
});

it("sem gate, um veredito inválido não substitui o arquivo já aprovado", async () => {
  const { engine, scripts, workingDirectory } = await setup({
    filho: stage("parecer"),
    p: wrapper('max_attempts = 1\n[stages.on]\nok = "next"\n' + exportReview),
  });
  const file = path.join(workingDirectory, "docs/review.md");
  await mkdir(path.dirname(file));
  await writeFile(file, "aprovado");
  scripts.parecer = { output: "VERDICT: desconhecido" };
  const state = await engine.run({ workingDirectory, task: "t", workflowId: "p" });
  expect(state.status).toBe("failed");
  expect(await readFile(file, "utf8")).toBe("aprovado");
});

it("edição do parecer explícito governa o salto mesmo com marcador conflitante no irmão", async () => {
  const executor = new MockScriptExecutor();
  const { engine, scripts, runtime, workingDirectory } = await setup({
    filho: stage("parecer") + stage("meta"),
    p: wrapper(fromReview + '[stages.on]\nver = "gate"\nfix = "implementar"\nok = "next"\nparar = "block"\n' +
      hookReview + exportReview + exportMeta).replace("[[stages]]", stage("implementar") + "[[stages]]"),
  }, () => ({ scriptExecutor: executor }));
  let round = 0;
  scripts.parecer = () => ({ output: ++round === 1 ? "RESULTADO: ver" : "RESULTADO: ok" });
  scripts.meta = { output: "resumo" };
  const state = await engine.run({ workingDirectory, task: "t", workflowId: "p", approvalHandler: async req => {
    expect(req.output).toBe("RESULTADO: ver");
    for (const ref of req.producedArtifacts!) {
      await writeFile(ref.path!, ref.key === "review_final" ? "ACHADO EDITADO\nRESULTADO: fix" : "RESULTADO: parar");
    }
    return { action: "approve" };
  } });
  expect(state.status).toBe("completed");
  expect(executor.calls.map(c => JSON.parse(c.stdin!).verdict)).toEqual(["ver", "fix", "ok"]);
  expect(runtime.calls.filter(c => c.stageId === "implementar")[1]?.prompt).toContain("ACHADO EDITADO");
});
