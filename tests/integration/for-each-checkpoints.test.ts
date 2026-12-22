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
