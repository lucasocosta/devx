import React from "react";
import stringWidth from "string-width";
import { render } from "ink-testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkflowEngine, WorkflowRunOptions } from "../../src/index.js";
import { HarnessApp } from "../../src/tui/App.js";
import { waitFor } from "./wait.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// O relógio da TUI é controlado: o tempo só passa com `wait`, sem depender da carga da máquina.
let now = 0;
const wait = (ms: number) => { now += ms; };
/** Maior que o intervalo em que a TUI ignora teclas após a digitação. */
const QUIET_MS = 401;

type Handlers = Required<Pick<WorkflowRunOptions, "approvalHandler" | "permissionHandler" | "userInputHandler" |
  "elicitationHandler" | "shellAuthHandler" | "worktreeFinalizeHandler" | "mcpLoginHandler">> & Pick<WorkflowRunOptions, "signal">;

const scope = { workflowId: "w", stageId: "s", stageTitle: "Etapa", agentId: "dev", attempt: 1 };

/** Cada pedido, a tecla que decidiria e a resposta esperada depois de liberar os atalhos. */
const prompts: Record<string, { open: (h: Handlers) => Promise<unknown>; key: string; expected: unknown }> = {
  "gate de aprovação": {
    open: (h) => h.approvalHandler({ ...scope, kind: "stage_output", summary: "resumo", output: "saída", loadedSkills: [] } as never),
    key: "a", expected: { action: "approve" },
  },
  "permissão": {
    open: (h) => h.permissionHandler({ ...scope, id: "p1", category: "shell", source: "sdk", target: "npm test",
      summary: "npm test", sessionRuleLabel: "npm" } as never),
    key: "a", expected: { action: "approve_once" },
  },
  "finalização da worktree": {
    open: (h) => h.worktreeFinalizeHandler({ runId: "r", branch: "devx/x", worktreePath: "/w", workspaceRoot: "/r",
      diffSummary: { filesChanged: 1, insertions: 1, deletions: 0, statText: Array.from({ length: 30 }, (_, i) => `a${i}.ts`).join("\n") } } as never),
    key: "a", expected: { action: "apply" },
  },
  "pergunta com opções": {
    open: (h) => h.userInputHandler({ ...scope, id: "u1", question: "Qual?", choices: ["um", "dois"], allowFreeform: false } as never),
    key: "2", expected: { answer: "dois", wasFreeform: false },
  },
  "confirmação de shell": {
    open: (h) => h.shellAuthHandler({ ...scope, id: "c1", requestId: "c1", program: "ssh", prompt: "Continuar?", inputKind: "confirm",
      command: "ssh host", cwd: "/" } as never),
    key: "s", expected: { action: "accept", value: "yes" },
  },
  "senha de shell": {
    open: (h) => h.shellAuthHandler({ ...scope, id: "a1", requestId: "a1", program: "sudo", prompt: "Senha:", inputKind: "secret",
      command: "sudo ls", cwd: "/" } as never),
    key: "x\r", expected: { action: "accept", value: "x" },
  },
  "login MCP": {
    open: (h) => h.mcpLoginHandler("atlassian", "https://auth.example.org", new AbortController().signal),
    key: "\r", expected: true,
  },
};

let cleanup: (() => void) | undefined;
beforeEach(() => {
  now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
});
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  vi.restoreAllMocks();
});

async function start() {
  let handlers: Handlers | undefined;
  const intervene = vi.fn(async () => "queued" as const);
  const interrupted = vi.fn();
  const engine = {
    subscribe: () => () => {},
    intervene,
    run: (options: WorkflowRunOptions) => {
      handlers = options as Handlers;
      return new Promise(() => {});
    },
  } as unknown as WorkflowEngine;
  const app = render(<HarnessApp engine={engine} runtimeName="mock" sandboxKind="local" fullScreen onInterrupt={interrupted}
    runOptions={{ task: "teste", workflowId: "quick-fix", workingDirectory: process.cwd() }} />);
  cleanup = () => app.unmount();
  Object.defineProperties(app.stdout, { rows: { value: 24, configurable: true }, columns: { value: 80, configurable: true } });
  app.stdout.emit("resize");
  await waitFor(() => expect(handlers).toBeDefined());
  await waitFor(() => expect(app.lastFrame()).toContain("Comunicação"));
  const type = async (...chunks: string[]) => {
    for (const chunk of chunks) {
      app.stdin.write(chunk);
      await sleep(2);
    }
  };
  /** Envia a tecla; Enter vai em bloco separado, como em um terminal. */
  const press = (keys: string) => type(...Array.from(keys));
  const open = async (name: keyof typeof prompts) => {
    const decided = vi.fn();
    void prompts[name]!.open(handlers!).then(decided);
    await sleep(5);
    return decided;
  };
  return { app, type, press, open, intervene, interrupted, handlers: handlers! };
}

const frameFits = (frame: string) => {
  const lines = frame.split("\n");
  expect(lines).toHaveLength(23);
  expect(lines.filter((line) => stringWidth(line) > 80)).toEqual([]);
};

describe("digitação de orientações não decide pedidos", () => {
  it.each(Object.keys(prompts))("mantém o rascunho no compositor quando abre: %s", async (name) => {
    const { app, type, press, open, intervene } = await start();
    await type("Priorize ");
    const decided = await open(name);
    // Restante da frase, em teclas isoladas e em blocos colados, com todas as letras de atalho.
    await type("a", "s", "1", "q", "d", "s", "n", " testes unitários", "k", "2");
    const held = app.lastFrame()!;
    frameFits(held);
    expect(held).toContain("e as1qdsn testes unitáriosk2▌");
    expect(held).toContain("Enter envia · Esc descarta");
    expect(decided).not.toHaveBeenCalled();

    // Apagar tudo não libera os atalhos no meio da edição.
    for (let i = 0; i < 40; i++) app.stdin.write("\x7f");
    await type("a", "1", "s");
    expect(decided).not.toHaveBeenCalled();
    expect(app.lastFrame()).toContain("❯ a1s▌");

    // Enter envia só a orientação. O Enter repetido e o resto da rajada são descartados.
    await type("\r", "\r", "a", "1");
    expect(intervene.mock.calls).toEqual([["a1s"]]);
    expect(decided).not.toHaveBeenCalled();
    expect(app.lastFrame()).not.toContain("Esc descarta");
    frameFits(app.lastFrame()!);

    wait(QUIET_MS);
    await press(prompts[name]!.key);
    await waitFor(() => expect(decided).toHaveBeenCalledWith(prompts[name]!.expected));
  });

  it.each([72, 50, 40])("mantém o rascunho à vista em %i colunas", async (columns) => {
    const { app, type, open } = await start();
    Object.defineProperty(app.stdout, "columns", { value: columns, configurable: true });
    app.stdout.emit("resize");
    await type("use a pasta nova");
    await open("gate de aprovação");
    const line = app.lastFrame()!.split("\n").find((text) => text.includes("Enter envia · Esc descarta"))!;
    expect(line).toMatch(/nova▌/);
    expect(stringWidth(line)).toBeLessThanOrEqual(columns);
  });

  it("Esc descarta o rascunho sem abortar a permissão e libera os atalhos", async () => {
    const { app, type, open, intervene } = await start();
    await type("aprove");
    const decided = await open("permissão");
    await type("\x1b");
    await waitFor(() => expect(app.lastFrame()).not.toContain("Esc descarta"));
    expect(decided).not.toHaveBeenCalled();
    wait(QUIET_MS);
    await type("a");
    await waitFor(() => expect(decided).toHaveBeenCalledWith({ action: "approve_once" }));
    expect(intervene).not.toHaveBeenCalled();
  });

  it("não revela nem envia ao agente o que é digitado como senha depois de concluir a mensagem", async () => {
    const { app, type, press, open, intervene } = await start();
    await type("nota");
    const decided = await open("senha de shell");
    expect(app.lastFrame()).toContain("Não digite a resposta ainda");
    expect(app.lastFrame()).not.toContain("Digite a senha");
    await type("\r");
    wait(QUIET_MS);
    await press("Segredo1");
    expect(app.lastFrame()).toContain("••••••••");
    expect(app.lastFrame()).not.toContain("Segredo1");
    await type("\r");
    await waitFor(() => expect(decided).toHaveBeenCalledWith({ action: "accept", value: "Segredo1" }));
    expect(intervene.mock.calls).toEqual([["nota"]]);
  });

  it.each([
    ["apagar a última letra", ["x", "\x7f"]],
    ["enviar uma orientação", ["ok", "\r"]],
    ["mover a seleção do feed", ["\x1b[A"]],
    ["Esc ainda em espera", ["\x1b"]],
  ])("ignora teclas por um instante após %s", async (_label, before) => {
    const { type, open } = await start();
    await type(...before);
    const decided = await open("permissão");
    await type("a");
    // Cobre o atraso com que o Esc isolado chega ao tratador.
    await sleep(60);
    wait(300);
    await type("\r", "q");
    wait(300);
    await type("q");
    expect(decided).not.toHaveBeenCalled();
    wait(QUIET_MS);
    await type("a");
    await waitFor(() => expect(decided).toHaveBeenCalledWith({ action: "approve_once" }));
  });

  it("responde na hora quando não há rascunho nem digitação recente", async () => {
    const { type, open } = await start();
    const decided = await open("gate de aprovação");
    await type("a");
    await waitFor(() => expect(decided).toHaveBeenCalledWith({ action: "approve" }));
  });

  it.each(["gate de aprovação", "permissão", "finalização da worktree", "pergunta com opções", "confirmação de shell"])(
    "texto colado em blocos não aciona atalhos: %s", async (name) => {
      const { type, open } = await start();
      const decided = await open(name);
      await type("cole isto", "a", "s", "1", "\r", "q", "fim do texto\r");
      expect(decided).not.toHaveBeenCalled();
      wait(151);
      await type(prompts[name]!.key);
      await waitFor(() => expect(decided).toHaveBeenCalledWith(prompts[name]!.expected));
    });

  it.each([false, true])("cliques sobre os botões não decidem o pedido (rascunho aberto: %s)", async (draft) => {
    for (const name of Object.keys(prompts)) {
      const { app, type, open } = await start();
      if (draft) await type("nota");
      const decided = await open(name);
      const rows = app.lastFrame()!.split("\n").length;
      for (let y = 1; y <= rows; y++) {
        // Pacote inteiro e pacote dividido entre leituras.
        await type(`\x1b[<0;8;${y}M\x1b[<0;8;${y}m`, `\x1b[<0;30`, `;${y}M`);
      }
      expect(decided, name).not.toHaveBeenCalled();
      if (draft) expect(app.lastFrame(), name).toContain("❯ nota▌");
      cleanup?.();
    }
  });

  it("aplica a mesma regra ao segundo pedido e solta o teclado quando o pedido some", async () => {
    const { app, type, open } = await start();
    await type("nota");
    const first = await open("permissão");
    // Ctrl+Y continua disponível: aprova pelo piloto sem tocar no rascunho.
    await type("\x19");
    await waitFor(() => expect(first).toHaveBeenCalledWith({ action: "approve_autopilot" }));
    expect(app.lastFrame()).toContain("nota▌");
    const second = await open("pergunta com opções");
    await type("1");
    expect(second).not.toHaveBeenCalled();
    expect(app.lastFrame()).toContain("❯ nota1▌");
  });
});

it("o fim do login de um ramo não fecha o pedido de login de outro", async () => {
  const { app, press, handlers } = await start();
  const first = new AbortController();
  const answers = vi.fn();
  void handlers.mcpLoginHandler("jira", "https://jira.example.org", first.signal).then(answers);
  await waitFor(() => expect(app.lastFrame()).toContain("https://jira.example.org"));
  await press("\r");
  await waitFor(() => expect(answers).toHaveBeenCalledWith(true));
  void handlers.mcpLoginHandler("wiki", "https://wiki.example.org", new AbortController().signal).then(answers);
  await waitFor(() => expect(app.lastFrame()).toContain("https://wiki.example.org"));
  first.abort();
  await sleep(20);
  expect(app.lastFrame()).toContain("https://wiki.example.org");
  wait(QUIET_MS);
  await press("\r");
  await waitFor(() => expect(answers).toHaveBeenCalledTimes(2));
  expect(answers).toHaveBeenLastCalledWith(true);
});

describe("outro pedido durante a espera do login no navegador", () => {
  async function waiting() {
    const session = await start();
    const done = new AbortController();
    const login = vi.fn();
    void session.handlers.mcpLoginHandler("jira", "https://jira.example.org", done.signal).then(login);
    await vi.waitFor(() => expect(session.app.lastFrame()).toContain("Abrir navegador"));
    await session.press("\r");
    await vi.waitFor(() => expect(session.app.lastFrame()).toContain("Conclua o login"));
    expect(login).toHaveBeenCalledWith(true);
    return { ...session, done };
  }
  const others = Object.keys(prompts).filter((name) => name !== "login MCP");

  it.each(others)("mostra, responde e volta à espera: %s", async (name) => {
    const { app, press, open, handlers, done } = await waiting();
    wait(1001);
    const decided = await open(name);
    await vi.waitFor(() => expect(app.lastFrame()).not.toContain("Conclua o login"));
    if (name !== "finalização da worktree") expect(app.lastFrame()).toContain("Login MCP · jira no navegador");
    frameFits(app.lastFrame()!);
    await press(prompts[name]!.key);
    await vi.waitFor(() => expect(decided).toHaveBeenCalledWith(prompts[name]!.expected));
    await vi.waitFor(() => expect(app.lastFrame()).toContain("Conclua o login"));
    // Um Esc repetido ao responder não cancela a execução; um intencional, sim.
    await press("\x1b");
    await sleep(60);
    expect(handlers.signal!.aborted).toBe(false);
    wait(QUIET_MS);
    done.abort();
    await vi.waitFor(() => expect(app.lastFrame()).toContain("Comunicação"));
  });

  it("Esc na tela de espera continua cancelando a execução", async () => {
    const { type, handlers } = await waiting();
    await type("\x1b");
    await vi.waitFor(() => expect(handlers.signal!.aborted).toBe(true));
  });

  it.each(others)("teclas em andamento não decidem o pedido que aparece: %s", async (name) => {
    const { type, press, open } = await waiting();
    // Enter repetido ao abrir o navegador e texto digitado na tela de espera.
    const decided = await open(name);
    await type("\r", "\r");
    expect(decided).not.toHaveBeenCalled();
    wait(QUIET_MS);
    await press(prompts[name]!.key);
    await vi.waitFor(() => expect(decided).toHaveBeenCalledWith(prompts[name]!.expected));
    await type("n", "o", "t", "a");
    const second = await open(name);
    await type("a", "1", "s", "\r");
    expect(second).not.toHaveBeenCalled();
  });

  it("um login novo não toma o lugar do pedido que já está na tela", async () => {
    const { app, press, open, handlers, done } = await waiting();
    wait(1001);
    const decided = await open("permissão");
    const wiki = vi.fn();
    void handlers.mcpLoginHandler("wiki", "https://wiki.example.org", new AbortController().signal).then(wiki);
    await sleep(20);
    expect(app.lastFrame()).not.toContain("https://wiki.example.org");
    await press("a");
    await vi.waitFor(() => expect(decided).toHaveBeenCalledWith({ action: "approve_once" }));
    expect(wiki).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(app.lastFrame()).toContain("https://wiki.example.org"));
    await press("\r");
    await vi.waitFor(() => expect(wiki).toHaveBeenCalledWith(true));
    // O fim de um login mantém a espera do outro.
    done.abort();
    await sleep(20);
    expect(app.lastFrame()).toContain("https://wiki.example.org");
  });
});

describe("Ctrl+C com pedido aberto", () => {
  it.each([false, true])("encerra a TUI e aborta a execução em um gate (rascunho aberto: %s)", async (draft) => {
    const { type, open, handlers } = await start();
    if (draft) await type("nota");
    const decided = await open("gate de aprovação");
    await type("\x03");
    await waitFor(() => expect(handlers.signal!.aborted).toBe(true));
    expect(decided).toHaveBeenCalledWith({ action: "abort" });
  });

  it.each([false, true])("encerra a TUI durante um formulário, como nas outras telas (rascunho aberto: %s)", async (draft) => {
    const { app, type, interrupted, handlers } = await start();
    if (draft) await type("nota");
    const decided = vi.fn();
    void handlers.elicitationHandler({ ...scope, id: "f1", requestId: "f1", message: "Preencha",
      requestedSchema: { type: "object", properties: { nome: { type: "string" } } } } as never).then(decided);
    await waitFor(() => expect(app.lastFrame()).toContain("FORMULÁRIO DO AGENTE"));
    await type("\x03");
    // Sem ouvinte de teclado, o Ink foi desmontado e o processo pode terminar.
    await waitFor(() => expect(app.stdin.listenerCount("readable")).toBe(0));
    expect(handlers.signal!.aborted).toBe(true);
    expect(interrupted).toHaveBeenCalledOnce();
    expect(decided).toHaveBeenCalledWith({ action: "cancel" });
  });

  it("encerra a TUI durante o login MCP, como nas outras telas", async () => {
    const { app, type, interrupted, handlers } = await start();
    void handlers.mcpLoginHandler("jira", "https://jira.example.org", new AbortController().signal);
    await waitFor(() => expect(app.lastFrame()).toContain("https://jira.example.org"));
    await type("\x03");
    await waitFor(() => expect(app.stdin.listenerCount("readable")).toBe(0));
    expect(handlers.signal!.aborted).toBe(true);
    expect(interrupted).toHaveBeenCalledOnce();
  });

  it("aborta a permissão mesmo com rascunho", async () => {
    const { type, open } = await start();
    await type("nota");
    const decided = await open("permissão");
    await type("\x03");
    await waitFor(() => expect(decided).toHaveBeenCalledWith({ action: "abort" }));
  });

  it("vários Ctrl+C lidos de uma vez valem por um", async () => {
    const { app, type, interrupted, handlers } = await start();
    await type("\x03\x03\x03");
    await waitFor(() => expect(app.stdin.listenerCount("readable")).toBe(0));
    expect(handlers.signal!.aborted).toBe(true);
    expect(interrupted).toHaveBeenCalledOnce();
  });
});
