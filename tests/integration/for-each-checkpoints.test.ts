import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  MockAgentRuntime,
  MockScriptExecutor,
  SessionStore,
  WorkflowStore,
  buildResumePlan,
  createHarness,
  type StageRunRequest,
  type WorkflowRunState,
} from "../../src/index.js";

const tempDirs: string[] = [];
afterEach(async () => {
  while (tempDirs.length) await rm(tempDirs.pop()!, { recursive: true, force: true });
});

const ITEM = `id = "item"
name = "Item"
description = "Executa um item"
[[stages]]
id = "fazer"
title = "Fazer"
agent = "developer"
max_attempts = 1
prompt_template = "Item={{artifacts.item_id}} FB={{feedback}}"
[[stages.outputs]]
key = "res"
`;
const EFEITO = `id = "item"
name = "Efeito"
description = "Script silencioso"
[[stages]]
id = "fazer"
title = "Efeito"
kind = "script"
command = ["efeito"]
max_attempts = 1
[[stages.inputs]]
key = "item_id"
`;
const SAIDA = `[[stages.outputs]]
key = "rel"
from = "res"
`;
const HOOK = `[[stages.after]]
name = "valida"
command = ["valida"]
`;
const lote = (tentativas: number, extra = SAIDA) => `[[stages]]
id = "lote"
title = "Lote"
kind = "workflow"
workflow = "item"
for_each = "itens"
max_attempts = ${tentativas}
${extra}`;
const fluxo = (id: string, etapas: string, deps = `item = "../pkg-item"`) =>
  `id = "${id}"\nname = "${id}"\ndescription = "d"\n[dependencies]\n${deps}\n${etapas}`;
const pai = (id: string, tentativas: number, extra = "") => `[[stages]]
id = "${id}"
title = "${id}"
kind = "workflow"
workflow = "meio"
max_attempts = ${tentativas}
[[stages.inputs]]
key = "itens"
[[stages.outputs]]
key = "rel"
${extra}`;

/** `fazer` recebe o ID do item e quantas vezes ele já rodou; `undefined` faz o item falhar. */
async function setup(flows: Record<string, string>, fazer?: (id: string, n: number, req: StageRunRequest) => string | undefined,
  scripts: ConstructorParameters<typeof MockScriptExecutor>[0] = {}) {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), "devx-lote-home-"));
  const cwd = await mkdtemp(path.join(os.tmpdir(), "devx-lote-proj-"));
  tempDirs.push(homeDir, cwd);
  for (const [id, toml] of Object.entries(flows)) {
    const dir = path.join(homeDir, `pkg-${id}`);
    await mkdir(dir);
    await writeFile(path.join(dir, "workflow.toml"), toml);
  }
  const store = new WorkflowStore({ homeDir });
  for (const id of Object.keys(flows)) await store.add(path.join(homeDir, `pkg-${id}`));
  const executados: string[] = [];
  const prompts: string[] = [];
  const vezes = new Map<string, number>();
  const runtime = new MockAgentRuntime({ scripts: { fazer: req => {
    const id = /Item=(\S+)/.exec(req.prompt)![1]!;
    const n = (vezes.get(id) ?? 0) + 1;
    vezes.set(id, n);
    executados.push(id);
    prompts.push(req.prompt);
    const output = fazer ? fazer(id, n, req) : `Feito ${id}`;
    return output === undefined ? { status: "failed", output: "", error: `quebrou ${id}` } : { output };
  } } });
  const sessionStore = new SessionStore({ homeDir });
  const { engine } = createHarness({ workingDirectory: cwd, homeDir, runtime, sessionStore,
    scriptExecutor: new MockScriptExecutor(scripts) });
  const run = (itens = '["a","b","c"]', opts: Partial<Parameters<typeof engine.run>[0]> = {}) => engine.run({
    task: "Rodar lote", workingDirectory: cwd, workflowId: "principal", autoApprove: true,
    initialArtifacts: { itens: { content: itens } }, ...opts });
  const resume = async (state: WorkflowRunState, opts: Partial<Parameters<typeof engine.run>[0]> = {}) =>
    engine.run({ ...await buildResumePlan((await sessionStore.get(state.runId))!, { homeDir }), autoApprove: true, ...opts });
  const limpar = () => { executados.length = 0; prompts.length = 0; };
  return { engine, sessionStore, executados, prompts, run, resume, limpar };
}
const progresso = (state: WorkflowRunState) =>
  state.stageResults.filter(r => r.stageId === "lote").map(r => r.forEachProgress?.reused);

it("reaproveita um lote aninhado na nova tentativa do pai e na retomada", async () => {
  const quebra = new Set(["item-1:1", "item-4:1"]);
  const t = await setup({
    item: ITEM,
    meio: fluxo("meio", lote(1)),
    principal: fluxo("principal", pai("entrega", 2), `meio = "../pkg-meio"`),
  }, (id, n) => quebra.has(`${id}:${n}`) ? undefined : `Feito ${id}`);
  const state = await t.run('["a","b","c","d"]');
  expect(state.status).toBe("failed");
  expect(t.executados).toEqual(["item-1", "item-1", "item-2", "item-3", "item-4"]);
  expect(Object.keys(state.forEachCheckpoints!)).toEqual(["entrega/meio/lote"]);

  t.limpar();
  const retomado = await t.resume(state);
  expect(retomado.status).toBe("completed");
  expect(t.executados).toEqual(["item-4"]);
  expect(retomado.artifacts.rel).toContain("Feito item-1");
  expect((await t.sessionStore.get(retomado.runId))?.forEachCheckpoints).toBeUndefined();

  // Na mesma execução, o retry do pai continua do item que falhou.
  const r = await setup({
    item: ITEM,
    meio: fluxo("meio", lote(1)),
    principal: fluxo("principal", pai("entrega", 2), `meio = "../pkg-meio"`),
  }, (id, n) => id === "item-3" && n === 1 ? undefined : `Feito ${id}`);
  expect((await r.run()).status).toBe("completed");
  expect(r.executados).toEqual(["item-1", "item-2", "item-3", "item-3"]);
});

it("não mistura o progresso de pais diferentes que chamam o mesmo lote", async () => {
  // "um" para no item-3 e salta para "dois", que chama o mesmo lote com as mesmas entradas.
  const t = await setup({
    item: ITEM,
    meio: fluxo("meio", lote(1)),
    principal: fluxo("principal", pai("um", 2).replace("max_attempts = 2", 'max_attempts = 2\non_fail = "dois"') +
      pai("dois", 1, `path = "{{artifacts_dir}}/dois.md"\n`), `meio = "../pkg-meio"`),
  }, (id, n) => id === "item-3" ? undefined : `Feito ${id} ${n}`);
  const state = await t.run();
  expect(state.status).toBe("failed");
  expect(t.executados).toEqual(["item-1", "item-2", "item-3", "item-1", "item-2", "item-3"]);
  const saida = (chave: string) => state.forEachCheckpoints![chave]!.completedItems.map(item => item.exports.res);
  expect(saida("um/meio/lote")).toEqual(["Feito item-1 1", "Feito item-2 1"]);
  expect(saida("dois/meio/lote")).toEqual(["Feito item-1 2", "Feito item-2 2"]);
});

it("aceita chaves de checkpoint gravadas por versões anteriores", async () => {
  const t = await setup({
    item: ITEM,
    meio: fluxo("meio", lote(1)),
    principal: fluxo("principal", pai("entrega", 1), `meio = "../pkg-meio"`),
  }, (id, n) => id === "item-3" && n === 1 ? undefined : `Feito ${id}`);
  const state = await t.run();
  const record = (await t.sessionStore.get(state.runId))!;
  const checkpoint = record.forEachCheckpoints!["entrega/meio/lote"]!;
  record.forEachCheckpoints = {
    "entrega#1/meio/lote": { ...checkpoint, completedItems: checkpoint.completedItems.slice(0, 1) },
    "entrega#2/meio/lote": checkpoint,
  };
  await t.sessionStore.save(record);
  t.limpar();
  const retomado = await t.resume(state);
  expect(retomado.status).toBe("completed");
  expect(t.executados).toEqual(["item-3"]);
  expect((await t.sessionStore.get(retomado.runId))?.forEachCheckpoints).toBeUndefined();
});

it("reaproveita itens concluídos com saída vazia quando a etapa não declara outputs", async () => {
  const efeitos: string[] = [];
  let falha = true;
  const t = await setup({ item: EFEITO, principal: fluxo("principal", lote(1, "")) }, undefined, {
    efeito: req => {
      const id = JSON.parse(req.stdin!).artifacts.item_id as string;
      efeitos.push(id);
      return { exitCode: falha && id === "item-3" ? 1 : 0, stdout: "" };
    },
  });
  const state = await t.run();
  expect(state.status).toBe("failed");
  efeitos.length = 0;
  falha = false;
  const retomado = await t.resume(state);
  expect(retomado.status).toBe("completed");
  expect(efeitos).toEqual(["item-3"]);
  expect(progresso(retomado)).toEqual([2]);
});

it("reaproveita os itens mesmo quando o histórico oculta segredos nas saídas, na tarefa e na lista", async () => {
  const token = `ghp_${"a1B2".repeat(8)}`;
  const itens = JSON.stringify([
    { id: "T1", title: `Trocar ${token}` },
    { id: "T2", nota: "https://ana:se\nnha@exemplo.dev/x" },
    { id: "T3" },
  ]);
  const t = await setup({ item: ITEM, principal: fluxo("principal", lote(1)) },
    (id, n) => id === "T3" && n < 3 ? undefined : `Feito ${id} com ${token}`);
  const state = await t.run(itens, { task: `Remover ${token} do código` });
  expect(state.status).toBe("failed");
  expect(JSON.stringify(await t.sessionStore.get(state.runId))).not.toContain(token);
  t.limpar();
  // A segunda retomada parte de um histórico que já passou duas vezes pela ocultação.
  const segunda = await t.resume(state);
  expect(segunda.status).toBe("failed");
  expect(t.executados).toEqual(["T3"]);
  t.limpar();
  const terceira = await t.resume(segunda);
  expect(terceira.status).toBe("completed");
  expect(t.executados).toEqual(["T3"]);
  expect(progresso(terceira)).toEqual([2]);
});
