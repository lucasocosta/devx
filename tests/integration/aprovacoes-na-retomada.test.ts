import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  MockAgentRuntime,
  buildResumePlan,
  createHarness,
  type GateDecision,
  type HumanApprovalRequest,
  type MockAgentRuntimeOptions,
  type SessionRecord,
} from "../../src/index.js";

const tempDirs: string[] = [];
afterEach(async () => {
  while (tempDirs.length) await rm(tempDirs.pop()!, { recursive: true, force: true });
});

const GATE = 'gate = "approval"\ngate_allow_skip = false';
const agent = (id: string, extra = "", prompt = id) =>
  `[[stages]]\nid = "${id}"\ntitle = "${id}"\nagent = "developer"\nmax_attempts = 1\nprompt_template = "${prompt}"\n${extra}\n`;
const call = (id: string, workflow: string, extra = "") =>
  `[[stages]]\nid = "${id}"\ntitle = "${id}"\nkind = "workflow"\nworkflow = "${workflow}"\ngates = "skip"\nmax_attempts = 1\n${extra}\n`;
const LOTE = 'for_each = "itens"';
const itens = { itens: { content: '["a","b"]' } };

async function setup(initial: Record<string, string>) {
  const root = await mkdtemp(path.join(os.tmpdir(), "devx-aprovacoes-"));
  tempDirs.push(root);
  const homeDir = path.join(root, "home");
  const flows = path.join(root, "flows");
  const workingDirectory = path.join(root, "proj");
  await mkdir(flows);
  await mkdir(workingDirectory);
  const scripts: NonNullable<MockAgentRuntimeOptions["scripts"]> = {
    deploy: () => ({ status: "failed", output: "", error: "rede" }),
  };
  const open = () => createHarness({ homeDir, workingDirectory, workflowDirs: [flows], runtime: new MockAgentRuntime({ scripts }) });
  let harness = open();
  /** Troca as definições e reabre o devx, como em um novo comando. */
  const edit = async (workflows: Record<string, string>) => {
    for (const [id, body] of Object.entries(workflows)) {
      await writeFile(path.join(flows, `${id}.toml`), `id = "${id}"\nname = "${id}"\ndescription = "d"\n${body}`);
    }
    harness = open();
  };
  await edit(initial);
  const asked: string[] = [];
  const approve = (...decisions: GateDecision[]) => async (request: HumanApprovalRequest) => {
    asked.push(request.stageId);
    return decisions.shift() ?? { action: "approve" as const };
  };
  const run = async (options: Partial<Parameters<typeof harness.engine.run>[0]> = {}, deploy = "failed") => {
    const state = await harness.engine.run({
      workingDirectory, task: "t", workflowId: "p", initialArtifacts: itens, approvalHandler: approve(), ...options });
    expect(state.stageStatuses.deploy).toBe(deploy);
    return state.runId;
  };
  const resume = async (runId: string, fromStage?: string, handler = approve()) => {
    asked.length = 0;
    const plan = await buildResumePlan((await harness.sessionStore!.get(runId))!, {
      ...(fromStage ? { fromStage } : {}),
      newRun: true,
    });
    return harness.engine.run({ ...plan, approvalHandler: handler });
  };
  const change = async (runId: string, apply: (record: SessionRecord) => void) => {
    const record = (await harness.sessionStore!.get(runId))!;
    apply(record);
    await harness.sessionStore!.save(record);
  };
  /** Sessão sem o registro por aprovação. A versão em desenvolvimento marcava a etapa pai; as publicadas, só a etapa. */
  const legacy = (runId: string, gateAllowSkip?: boolean) => change(runId, record => {
    for (const stage of record.stages) {
      delete stage.mandatoryApprovals;
      if (gateAllowSkip !== undefined && stage.kind === "workflow") stage.gateAllowSkip = gateAllowSkip;
    }
  });
  return { edit, run, resume, approve, asked, legacy, change, scripts };
}

const base = {
  neto: agent("fazer") + agent("decidir", GATE),
  filho: agent("preparar") + call("interno", "neto"),
  p: call("aprovar", "filho") + agent("deploy"),
};
const loteDireto = { ...base, p: call("aprovar", "neto", LOTE) + agent("deploy") };
const loteInterno = {
  ...base,
  filho: agent("preparar") + call("interno", "neto", LOTE),
  p: call("aprovar", "filho", '[[stages.inputs]]\nkey = "itens"') + agent("deploy"),
};
const trees = { "sub-workflow aninhado": base, "for_each": loteDireto, "for_each aninhado": loteInterno };

const changes: Record<string, Record<string, string>> = {
  "acrescentada antes da existente": { neto: agent("orcar", GATE) + base.neto },
  "acrescentada depois da existente": { neto: base.neto + agent("publicar", GATE) },
  "existente que passou a aprovar outro trabalho": { neto: agent("fazer") + agent("decidir", GATE, "apagar o banco") },
  "existente com outra pergunta": { neto: agent("fazer") + agent("decidir", `${GATE}\ngate_message = "Publicar em produção?"`) },
  "movida para outra etapa": { neto: agent("fazer") + agent("confirmar", GATE) },
};

for (const [tree, workflows] of Object.entries(trees)) {
  it.each(Object.entries(changes))(`${tree}: a retomada pede a aprovação %s`, async (_, edited) => {
    const t = await setup(workflows);
    const first = await t.run();
    // Também em uma cadeia, na qual a sessão mais recente só pulou a etapa.
    const second = (await t.resume(first)).runId;
    await t.edit(edited);
    for (const runId of [first, second]) {
      await expect(t.resume(runId)).rejects.toThrow(/não pode pular a aprovação obrigatória "aprovar ›.*--from-stage aprovar\./);
      await expect(t.resume(runId, "deploy")).rejects.toThrow(/aprovação obrigatória/);
    }
    delete t.scripts.deploy;
    expect((await t.resume(second, "aprovar")).status).toBe("completed");
    expect(new Set(t.asked)).toEqual(new Set([...edited.neto!.matchAll(/id = "(\w+)"\ntitle.*\n.*\n.*\n.*\ngate = /g)].map(match => match[1])));
  });

  it.each([["registro por aprovação", undefined], ["marca na etapa pai", false], ["só as decisões", true]] as const)(
    `${tree}: não repete uma aprovação que continua igual (%s)`, async (_, marker) => {
      const t = await setup(workflows);
      const first = await t.run();
      const second = (await t.resume(first)).runId;
      if (marker !== undefined) for (const runId of [first, second]) await t.legacy(runId, marker);
      // Muda o que não faz parte da aprovação.
      await t.edit({
        neto: agent("fazer", "", "fazer melhor") + agent("decidir", GATE).replace('title = "decidir"', 'title = "Decisão"') + agent("extra"),
      });
      delete t.scripts.deploy;
      for (const runId of [first, second]) {
        expect((await t.resume(runId)).status).toBe("completed");
        expect(t.asked).toEqual([]);
      }
    });

  it.each([["marca na etapa pai", false], ["só as decisões", true]] as const)(
    `${tree}: sem o registro por aprovação, a acrescentada também é pedida (%s)`, async (_, marker) => {
      const t = await setup(workflows);
      const first = await t.run();
      const second = (await t.resume(first)).runId;
      for (const runId of [first, second]) await t.legacy(runId, marker);
      await t.edit(changes["acrescentada depois da existente"]!);
      for (const runId of [first, second]) await expect(t.resume(runId)).rejects.toThrow(/› publicar"/);
    });
}

it.each(["for_each", "for_each aninhado"] as const)(
  "%s: uma sessão antiga precisa da decisão de cada item, inclusive dos reaproveitados", async tree => {
    const t = await setup(trees[tree]);
    // O segundo item falha depois de aprovado o primeiro, que a retomada reaproveita.
    let runs = 0;
    t.scripts.fazer = () => ++runs === 2 ? { status: "failed", output: "", error: "x" } : { output: "ok" };
    const first = await t.run({}, "pending");
    expect(t.asked).toEqual(["decidir"]);
    const second = (await t.resume(first)).runId;
    expect(t.asked).toEqual(["decidir"]);
    for (const runId of [first, second]) await t.legacy(runId, false);
    expect((await t.resume(second)).stageStatuses.deploy).toBe("failed");
    expect(t.asked).toEqual([]);
    await t.change(first, record => { record.decisions = []; });
    await expect(t.resume(second)).rejects.toThrow(/aprovação obrigatória/);
  });

it("trata a aprovação da etapa pai separada das do sub-workflow", async () => {
  const t = await setup({ ...base, p: call("aprovar", "filho") + agent("deploy") });
  const nestedOnly = await t.run();
  await t.edit({ p: call("aprovar", "filho", GATE) + agent("deploy") });
  await expect(t.resume(nestedOnly)).rejects.toThrow('"aprovar"');
  await t.legacy(nestedOnly, false);
  await expect(t.resume(nestedOnly)).rejects.toThrow('"aprovar"');

  // Com o próprio gate aprovado, o do filho ainda precisa ser pedido.
  await t.edit({ neto: agent("fazer") });
  const own = await t.run();
  expect((await t.resume(own)).stageStatuses.deploy).toBe("failed");
  expect(t.asked).toEqual([]);
  const ownLegacy = await t.run();
  await t.legacy(ownLegacy, false);
  expect((await t.resume(ownLegacy)).stageStatuses.deploy).toBe("failed");
  await t.edit({ neto: base.neto });
  for (const runId of [own, ownLegacy]) await expect(t.resume(runId)).rejects.toThrow('"aprovar › interno › decidir"');
});

it("pede a aprovação que era dispensável e passou a ser obrigatória", async () => {
  const t = await setup({ ...base, neto: agent("fazer") + agent("decidir", 'gate = "approval"') });
  const first = await t.run({ approvalHandler: undefined, autoApprove: true });
  await t.edit({ neto: base.neto });
  await expect(t.resume(first)).rejects.toThrow('"aprovar › interno › decidir"');
});

it("não repete a aprovação que o veredito dispensou ou cuja etapa opcional foi pulada", async () => {
  const t = await setup({
    neto: agent("fazer") + agent("decidir", 'gate_allow_skip = false\n[stages.on]\nok = "complete"\nduvida = "gate"'),
    p: call("aprovar", "neto") + call("talvez", "neto", 'optional = true\noptional_default = "skip"') + agent("deploy"),
  });
  t.scripts.decidir = { output: "VERDICT: ok" };
  const first = await t.run({ approvalHandler: undefined, autoApprove: true });
  delete t.scripts.deploy;
  expect((await t.resume(first)).status).toBe("completed");
  expect(t.asked).toEqual([]);
});

const opcional = 'optional = true\noptional_default = "skip"';
it.each<[string, Record<string, string>, Record<string, string>]>([
  ["a etapa pai deixou de ser opcional", { p: call("aprovar", "filho", opcional) + agent("deploy") }, { p: base.p }],
  ["a etapa aprovada deixou de ser opcional", { neto: agent("fazer") + agent("decidir", `${GATE}\n${opcional}`) }, { neto: base.neto }],
  ["uma etapa anterior deixou de encerrar o sub-workflow",
    { neto: agent("fazer", '[stages.on]\nok = "complete"\nduvida = "next"') + agent("decidir", GATE) }, { neto: base.neto }],
])("pede a aprovação que a sessão pôde dispensar, mas agora não pode: %s", async (_, before, after) => {
  // Sem gates = "skip", para que a etapa opcional interna também seja oferecida.
  const inherit = (flows: Record<string, string>) =>
    Object.fromEntries(Object.entries(flows).map(([id, body]) => [id, body.replaceAll('gates = "skip"\n', "")]));
  const t = await setup(inherit({ ...base, ...before }));
  t.scripts.fazer = { output: "VERDICT: ok" };
  const first = await t.run({ approvalHandler: undefined, autoApprove: true });
  const second = (await t.resume(first)).runId;
  expect(t.asked).toEqual([]);
  // Se ela chegou a ser pedida, a decisão continua valendo.
  t.scripts.fazer = { output: "VERDICT: duvida" };
  const approved = await t.run();
  expect(t.asked).toContain("decidir");
  await t.edit(inherit(after));
  for (const runId of [first, second]) await expect(t.resume(runId)).rejects.toThrow('"aprovar › interno › decidir"');
  expect((await t.resume(approved)).stageStatuses.deploy).toBe("failed");
  expect(t.asked).toEqual([]);
});

it("uma aprovação já dada continua valendo se a etapa passa a ser opcional", async () => {
  const t = await setup(base);
  const first = await t.run();
  await t.edit({ neto: agent("fazer") + agent("decidir", `${GATE}\n${opcional}`) });
  expect((await t.resume(first)).stageStatuses.deploy).toBe("failed");
  expect(t.asked).toEqual([]);
});

it("pede de novo a aprovação de um comando cujos argumentos ou hooks mudaram", async () => {
  const comando = (args: string, hook: string) => `[[stages]]
id = "decidir"
title = "decidir"
kind = "script"
command = ["node", "-e", "0"]
args = ["${args}"]
${GATE}
[[stages.after]]
name = "conferir"
command = ["node", "-e", "0"]
args = ["${hook}"]
`;
  const t = await setup({ ...base, neto: comando("teste", "a") });
  const first = await t.run();
  expect(t.asked).toEqual(["decidir"]);
  expect((await t.resume(first)).stageStatuses.deploy).toBe("failed");
  expect(t.asked).toEqual([]);
  for (const neto of [comando("producao", "a"), comando("teste", "b")]) {
    await t.edit({ neto });
    await expect(t.resume(first)).rejects.toThrow('"aprovar › interno › decidir"');
  }
});

it("etapas da raiz continuam valendo pela marcação, sem comparar o conteúdo", async () => {
  const t = await setup({ p: agent("plano", GATE) + agent("deploy") });
  const first = await t.run();
  await t.edit({ p: agent("plano", GATE, "outro texto") + agent("deploy") });
  await t.resume(first);
  expect(t.asked).toEqual([]);
  await t.edit({ p: agent("plano", GATE) + agent("revisao", GATE) + agent("deploy") });
  await expect(t.resume(first)).rejects.toThrow('"revisao"');
});
