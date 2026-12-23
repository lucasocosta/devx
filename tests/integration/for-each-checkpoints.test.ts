import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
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
  type MockAgentRuntimeOptions,
  type StageRunRequest,
  type WorkflowRunState,
} from "../../src/index.js";
import { loadHistoryKey } from "../../src/core/history-key.js";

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
  const agentes: NonNullable<MockAgentRuntimeOptions["scripts"]> = { fazer: req => {
    const id = /Item=(\S+)/.exec(req.prompt)![1]!;
    const n = (vezes.get(id) ?? 0) + 1;
    vezes.set(id, n);
    executados.push(id);
    prompts.push(req.prompt);
    const output = fazer ? fazer(id, n, req) : `Feito ${id}`;
    return output === undefined ? { status: "failed", output: "", error: `quebrou ${id}` } : { output };
  } };
  const runtime = new MockAgentRuntime({ scripts: agentes });
  const sessionStore = new SessionStore({ homeDir });
  const abrir = () => createHarness({ workingDirectory: cwd, homeDir, runtime, sessionStore,
    scriptExecutor: new MockScriptExecutor(scripts) }).engine;
  const engine = abrir();
  const run = (itens = '["a","b","c"]', opts: Partial<Parameters<typeof engine.run>[0]> = {}) => engine.run({
    task: "Rodar lote", workingDirectory: cwd, workflowId: "principal", autoApprove: true,
    initialArtifacts: { itens: { content: itens } }, ...opts });
  // Em outro motor, como em um novo comando.
  const resume = async (state: WorkflowRunState, opts: Partial<Parameters<typeof engine.run>[0]> = {}) =>
    abrir().run({ ...await buildResumePlan((await sessionStore.get(state.runId))!, { homeDir }), autoApprove: true, ...opts });
  const limpar = () => { executados.length = 0; prompts.length = 0; };
  return { engine, sessionStore, scripts: agentes, executados, prompts, run, resume, limpar, cwd, homeDir };
}
const progresso = (state: WorkflowRunState) =>
  state.stageResults.filter(r => r.stageId === "lote").map(r => r.forEachProgress?.reused);

it("refaz os itens com o parecer quando o hook after reprova o lote completo", async () => {
  let hooks = 0;
  const t = await setup({ item: ITEM, principal: fluxo("principal", lote(2, SAIDA + HOOK)) }, undefined,
    { valida: () => ++hooks === 1 ? { exitCode: 1, stderr: "corrija RUIM" } : { exitCode: 0 } });
  const state = await t.run('["a","b"]');
  expect(state.status).toBe("completed");
  expect(t.executados).toEqual(["item-1", "item-2", "item-1", "item-2"]);
  expect(t.prompts.slice(2).every(p => p.includes("corrija RUIM"))).toBe(true);
  expect(progresso(state)).toEqual([0, 0]);
  expect(state.forEachCheckpoints ?? {}).toEqual({});
});

it("refaz os itens com o parecer quando o contrato de saída reprova o agregado", async () => {
  const t = await setup({ item: ITEM, principal: fluxo("principal",
    lote(2, `${SAIDA}required_sections = ["## Evidências"]\n`)) }, (id, n) => n === 1 ? `Feito ${id}` : `## Evidências\n${id}`);
  const state = await t.run('["a","b"]');
  expect(state.status).toBe("completed");
  expect(t.executados).toEqual(["item-1", "item-2", "item-1", "item-2"]);
  expect(t.prompts[3]).toContain("não contém as seções obrigatórias");
});

it("a retomada refaz o lote cujo hook reprovou todas as tentativas", async () => {
  let reprova = true;
  const t = await setup({ item: ITEM, principal: fluxo("principal", lote(1, SAIDA + HOOK)) }, undefined,
    { valida: () => ({ exitCode: reprova ? 1 : 0 }) });
  const state = await t.run('["a","b"]');
  expect(state.status).toBe("failed");
  t.limpar();
  reprova = false;
  expect((await t.resume(state)).status).toBe("completed");
  expect(t.executados).toEqual(["item-1", "item-2"]);
});

it("a retomada refaz com o parecer o lote rejeitado na última tentativa", async () => {
  const t = await setup({ item: ITEM, principal: fluxo("principal", lote(1, `gate = "approval"\n${SAIDA}`)) });
  const state = await t.run('["a","b"]', { autoApprove: false, approvalHandler: () => ({ action: "revise", feedback: "PARECER" }) });
  expect(state.status).toBe("failed");
  t.limpar();
  expect((await t.resume(state)).status).toBe("completed");
  expect(t.executados).toEqual(["item-1", "item-2"]);
  expect(t.prompts.every(prompt => prompt.includes("PARECER"))).toBe(true);
});

it("mantém o parecer do hook para os itens restantes se um item falhar ao refazer o lote", async () => {
  let hooks = 0;
  const t = await setup({ item: ITEM, principal: fluxo("principal", lote(3, SAIDA + HOOK)) },
    (id, n) => id === "item-2" && n === 2 ? undefined : `Feito ${id}`,
    { valida: () => ++hooks === 1 ? { exitCode: 1, stderr: "corrija RUIM" } : { exitCode: 0 } });
  const state = await t.run();
  expect(state.status).toBe("completed");
  expect(t.executados.slice(3)).toEqual(["item-1", "item-2", "item-2", "item-3"]);
  expect(t.prompts.slice(3).every(p => p.includes("corrija RUIM"))).toBe(true);
  expect(t.prompts[5]).toContain("quebrou item-2");
});

it("reaproveita os itens concluídos quando um item falha ou quando o hook não teve permissão para rodar", async () => {
  const t = await setup({ item: ITEM, principal: fluxo("principal", lote(2)) },
    (id, n) => id === "item-2" && n === 1 ? undefined : `Feito ${id}`);
  const state = await t.run();
  expect(state.status).toBe("completed");
  expect(t.executados).toEqual(["item-1", "item-2", "item-2", "item-3"]);
  expect(progresso(state)).toEqual([0, 1]);

  const h = await setup({ item: ITEM, principal: fluxo("principal", lote(1, SAIDA + HOOK)) });
  const negado = await h.run('["a","b"]', { permissions: { mode: "deny-all" } });
  expect(negado.status).toBe("failed");
  expect(negado.stageResults.at(-1)?.forEachProgress?.completed).toBe(2);
  h.limpar();
  const retomado = await h.resume(negado, { permissions: { mode: "approve-all" } });
  expect(retomado.status).toBe("completed");
  expect(h.executados).toEqual([]);
});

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

it("o parecer do pai refaz o lote aninhado, na mesma tentativa e após um salto para trás", async () => {
  let hooks = 0;
  const comHook = await setup({
    item: ITEM,
    meio: fluxo("meio", lote(1)),
    principal: fluxo("principal", pai("entrega", 2, HOOK), `meio = "../pkg-meio"`),
  }, undefined, { valida: () => ++hooks === 1 ? { exitCode: 1, stderr: "corrija RUIM" } : { exitCode: 0 } });
  expect((await comHook.run('["a","b"]')).status).toBe("completed");
  expect(comHook.executados).toEqual(["item-1", "item-2", "item-1", "item-2"]);
  expect(comHook.prompts[3]).toContain("corrija RUIM");

  // on_fail volta a uma etapa anterior ao lote: o progresso parcial dele deixa de valer.
  const salto = await setup({
    item: ITEM,
    meio: fluxo("meio", lote(1)),
    principal: fluxo("principal", `[[stages]]
id = "preparar"
title = "Preparar"
agent = "planner"
max_attempts = 2
prompt_template = "Prepare"
${pai("entrega", 2, "").replace('max_attempts = 2', 'max_attempts = 2\non_fail = "preparar"')}`, `meio = "../pkg-meio"`),
  }, (id, n) => id === "item-2" && n === 1 ? undefined : `Feito ${id}`);
  expect((await salto.run('["a","b"]')).status).toBe("completed");
  expect(salto.executados).toEqual(["item-1", "item-2", "item-1", "item-2"]);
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

it("reaproveita os itens na retomada de um projeto aberto por link simbólico", async () => {
  let falha = true;
  const t = await setup({ item: ITEM, principal: fluxo("principal", lote(1)) },
    id => falha && id === "item-3" ? undefined : `Feito ${id}`);
  const link = path.join(tempDirs[0]!, "link");
  await symlink(tempDirs[1]!, link, "junction");
  const state = await t.run(undefined, { workingDirectory: link });
  expect(state.status).toBe("failed");
  t.limpar();
  falha = false;
  const retomado = await t.resume(state);
  expect(retomado.status).toBe("completed");
  expect(t.executados).toEqual(["item-3"]);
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

const chave = (letra: string) => `sk-${letra.repeat(24)}`;
const segredos: Record<string, [string, string]> = {
  "um token": [chave("a"), chave("b")],
  "uma senha fraca em URL": ["https://ana:1234@exemplo.dev", "https://ana:4321@exemplo.dev"],
};
const comLista = (segredo: string) => JSON.stringify([{ id: "a", nota: segredo }, { id: "b" }]);
const quebraB = () => {
  let falhas = 0;
  return (id: string) => id === "b" && ++falhas === 1 ? undefined : `Feito ${id}`;
};

for (const [nome, [antes, depois]] of Object.entries(segredos)) {
  it.each([
    ["sem mudança", antes, ["b"]],
    ["com outro segredo", depois, ["a", "b"]],
  ])(`uma nova tentativa distingue listas que só diferem em ${nome} (%s)`, async (_, segunda, esperados) => {
    const plano = `[[stages]]\nid = "plano"\ntitle = "Plano"\nagent = "planner"\nprompt_template = "Planeje"\n[[stages.outputs]]\nkey = "itens"\n`;
    const t = await setup({
      item: ITEM,
      meio: fluxo("meio", plano + lote(1)),
      principal: fluxo("principal", pai("entrega", 2), `meio = "../pkg-meio"`),
    }, quebraB());
    let planos = 0;
    t.scripts.plano = () => ({ output: comLista(++planos === 1 ? antes : segunda) });
    expect((await t.run()).status).toBe("completed");
    expect(t.executados).toEqual(["a", "b", ...esperados]);
  });

  it.each(["lista", "entrada"])(`a retomada distingue ${nome} alterado no arquivo da %s, sem gravá-lo`, async origem => {
    const arquivo = (segredo: string) => origem === "lista" ? comLista(segredo) : `Use ${segredo}`;
    const executar = async (mudar: (t: Awaited<ReturnType<typeof setup>>, alvo: string) => Promise<unknown>) => {
      const t = await setup({ item: ITEM, principal: fluxo("principal", lote(1, `[[stages.inputs]]\nkey = "guia"\n${SAIDA}`)) }, quebraB());
      const alvo = path.join(t.cwd, "entrada.txt");
      await writeFile(alvo, arquivo(antes));
      const state = await t.run(undefined, { initialArtifacts: origem === "lista"
        ? { itens: { path: "entrada.txt" }, guia: { content: "guia" } }
        : { itens: { content: comLista("nada") }, guia: { path: "entrada.txt" } } });
      expect(state.status).toBe("failed");
      const texto = JSON.stringify(await t.sessionStore.get(state.runId));
      const simples = (valor: string) => createHash("sha256").update(valor).digest("hex");
      for (const valor of [antes, simples(antes), simples(arquivo(antes))]) expect(texto).not.toContain(valor);
      await mudar(t, alvo);
      t.limpar();
      expect((await t.resume(state)).status).toBe("completed");
      return t.executados;
    };
    expect(await executar(async () => {})).toEqual(["b"]);
    expect(await executar((_, alvo) => writeFile(alvo, arquivo(depois)))).toEqual(["a", "b"]);
    // Sem como provar que o segredo é o mesmo, o lote é refeito.
    expect(await executar(t => rm(path.join(t.homeDir, ".devx", "history.key")))).toEqual(["a", "b"]);
    expect(await executar(async t => {
      const record = (await t.sessionStore.get((await t.sessionStore.list({ workingDirectory: t.cwd }))[0]!.runId))!;
      delete record.forEachCheckpoints!.lote!.secretSources;
      await t.sessionStore.save(record);
    })).toEqual(["a", "b"]);
  });
}

it("guarda a chave do histórico fora das sessões, e só quando há segredos", async () => {
  const t = await setup({ item: ITEM, principal: fluxo("principal", lote(1)) }, quebraB());
  const file = path.join(t.homeDir, ".devx", "history.key");
  await t.run(comLista("nada"));
  await expect(stat(file)).rejects.toThrow(/ENOENT/);
  await t.run(comLista(chave("a")));
  const key = await readFile(file);
  expect(key).toHaveLength(32);
  if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
  expect(await readdir(path.join(t.homeDir, ".devx", "sessions"))).not.toContain("history.key");
  await t.run(comLista(chave("b")));
  expect(await readFile(file)).toEqual(key);
});

it("processos que criam a chave do histórico ao mesmo tempo ficam com a mesma", async () => {
  const { homeDir } = await setup({ item: ITEM, principal: fluxo("principal", lote(1)) });
  const keys = await Promise.all(Array.from({ length: 6 }, () => loadHistoryKey(homeDir)));
  const folder = path.join(homeDir, ".devx");
  for (const key of keys) expect(key).toEqual(await readFile(path.join(folder, "history.key")));
  expect((await readdir(folder)).filter(name => name.startsWith("history.key"))).toEqual(["history.key"]);

  await writeFile(path.join(folder, "history.key"), "corrompida");
  const renewed = await loadHistoryKey(homeDir);
  expect(renewed).toHaveLength(32);
  expect(await loadHistoryKey(homeDir)).toEqual(renewed);
});

it("sem histórico, uma nova tentativa com os mesmos segredos também reaproveita os itens", async () => {
  const t = await setup({ item: ITEM, principal: fluxo("principal", lote(2)) }, quebraB());
  expect((await t.run(comLista(chave("a")), { recordHistory: false })).status).toBe("completed");
  expect(t.executados).toEqual(["a", "b", "b"]);
  await expect(stat(path.join(t.homeDir, ".devx", "history.key"))).rejects.toThrow(/ENOENT/);
});

it("uma retomada sem histórico próprio também confere os segredos da sessão anterior", async () => {
  for (const [segunda, esperados] of [["a", ["b"]], ["b", ["a", "b"]]] as const) {
    const t = await setup({ item: ITEM, principal: fluxo("principal", lote(1)) }, quebraB());
    const alvo = path.join(t.cwd, "itens.json");
    await writeFile(alvo, comLista(chave("a")));
    const state = await t.run(undefined, { initialArtifacts: { itens: { path: "itens.json" } } });
    await writeFile(alvo, comLista(chave(segunda)));
    t.limpar();
    expect((await t.resume(state, { recordHistory: false })).status).toBe("completed");
    expect(t.executados).toEqual(esperados);
  }
});

const revisao = (extra: string) => `[[stages]]
id = "revisar"
title = "Revisar"
agent = "reviewer"
max_attempts = 3
prompt_template = "Revise"
${extra}
`;
it.each([
  ["a revisão no próprio gate", lote(3, `gate = "approval"\n${SAIDA}`), "ok"],
  ["a rejeição de outra etapa", lote(3) + revisao('gate = "approval"\non_reject = "lote"'), "ok"],
  ["o veredito de outra etapa", lote(3) + revisao('[stages.on]\nrefazer = "lote"\nok = "next"'), "PARECER\nVERDICT: refazer"],
  ["o on_fail de outra etapa", lote(3) + revisao('on_fail = "lote"'), undefined],
])("mantém %s para os itens restantes se um item falhar ao refazer o lote", async (_, etapas, resposta) => {
  const t = await setup({ item: ITEM, principal: fluxo("principal", etapas) },
    (id, n) => id === "item-2" && n === 2 ? undefined : `Feito ${id}`);
  let revisoes = 0;
  t.scripts.revisar = () => ++revisoes > 1 ? { output: "VERDICT: ok" }
    : resposta === undefined ? { status: "failed", output: "", error: "PARECER" } : { output: resposta };
  let gates = 0;
  const state = await t.run(undefined, { autoApprove: false,
    approvalHandler: () => ++gates === 1 ? { action: "revise", feedback: "PARECER" } : { action: "approve" } });
  expect(state.status).toBe("completed");
  expect(t.executados.slice(3)).toEqual(["item-1", "item-2", "item-2", "item-3"]);
  expect(t.prompts.slice(0, 3).some(p => p.includes("PARECER"))).toBe(false);
  expect(t.prompts.slice(3).map(p => p.includes("PARECER"))).toEqual([true, true, true, true]);
});

it("mantém o parecer do pai para os itens restantes de um lote aninhado", async () => {
  let hooks = 0;
  const t = await setup({
    item: ITEM,
    meio: fluxo("meio", lote(1)),
    principal: fluxo("principal", pai("entrega", 3, HOOK), `meio = "../pkg-meio"`),
  }, (id, n) => id === "item-2" && n === 2 ? undefined : `Feito ${id}`,
  { valida: () => ++hooks === 1 ? { exitCode: 1, stderr: "corrija RUIM" } : { exitCode: 0 } });
  expect((await t.run()).status).toBe("completed");
  expect(t.executados.slice(3)).toEqual(["item-1", "item-2", "item-2", "item-3"]);
  expect(t.prompts.slice(3).every(p => p.includes("corrija RUIM"))).toBe(true);
});

it("preserva os itens íntegros do checkpoint mesmo se o próximo item falhar", async () => {
  const quebrados = new Set(["item-3"]);
  const t = await setup({ item: ITEM, principal: fluxo("principal", lote(1)) },
    id => quebrados.has(id) ? undefined : `Feito ${id}`);
  const state = await t.run();
  // Só o segundo item não confere: histórico alterado ou gravado com outro cálculo de hash.
  const record = (await t.sessionStore.get(state.runId))!;
  record.forEachCheckpoints!.lote!.completedItems[1]!.exportsHash = "outro";
  await t.sessionStore.save(record);
  quebrados.add("item-2");
  t.limpar();
  const segunda = await t.resume(state);
  expect(segunda.status).toBe("failed");
  expect(t.executados).toEqual(["item-2"]);
  expect((await t.sessionStore.get(segunda.runId))?.forEachCheckpoints?.lote?.completedItems.map(item => item.id)).toEqual(["item-1"]);
  quebrados.clear();
  t.limpar();
  expect((await t.resume(segunda)).status).toBe("completed");
  expect(t.executados).toEqual(["item-2", "item-3"]);
});
