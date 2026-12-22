import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import React from "react";
import { render } from "ink-testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockAgentRuntime, createHarness, type WorkflowEngine, type WorkflowRunOptions } from "../../src/index.js";
import { HarnessApp } from "../../src/tui/App.js";
import { AgentModal } from "../../src/tui/components/AgentModal.js";
import { Text } from "../../src/tui/components/Text.js";
import { createStageRunRecord } from "../../src/tui/feed-model.js";

// OSC (título e área de transferência), CSI, C1, BEL e bidi: nada disso pode sair em um quadro.
const HOSTILE = "\x1b]0;titulo\x07\x1b]52;c;QUJD\x1b\\\x1b[2J\x1b[H\x1b[5m\x9b\x07\u202e";
const evil = (text: string) => `${HOSTILE}${text}`;
const CONTROLS = /\x1b\]|\x1b\[(?:2J|H|5m)|[\x07\x80-\x9f\u202a-\u202e\u2066-\u2069]/;

let projectDir: string;
let homeDir: string;
let unmount: (() => void) | undefined;

beforeEach(async () => {
  projectDir = await mkdtemp(path.join(os.tmpdir(), "devx-tui-ctl-"));
  homeDir = await mkdtemp(path.join(os.tmpdir(), "devx-tui-ctl-home-"));
});
afterEach(async () => {
  unmount?.();
  unmount = undefined;
  await rm(projectDir, { recursive: true, force: true });
  await rm(homeDir, { recursive: true, force: true });
});

function watch(app: ReturnType<typeof render>) {
  unmount = () => app.unmount();
  Object.defineProperties(app.stdout, { rows: { value: 40, configurable: true }, columns: { value: 110, configurable: true } });
  app.stdout.emit("resize");
  return {
    app,
    see: (text: string) => vi.waitFor(() => expect(app.lastFrame()).toContain(text), { timeout: 5000 }),
    clean: () => expect(app.frames.filter((frame) => CONTROLS.test(frame))).toEqual([]),
  };
}

describe("controles de terminal na TUI", () => {
  it("filtra feed, modal, artefatos, cabeçalho, transmissão e histórico sem alterar a sessão salva", async () => {
    let finish!: () => void;
    const barrier = new Promise<void>((resolve) => { finish = resolve; });
    const output = evil("Resumo com ação 🚀\n\tlinha dois");
    const runtime = new MockAgentRuntime({ scripts: {
      implement: async (request) => {
        request.emit({ type: "agent.delta", stageId: request.stageId, agentId: request.agent.id,
          timestamp: new Date().toISOString(), content: evil("transmissão") });
        await barrier;
        return {
          output,
          tools: [{ name: "bash", args: { command: evil("npm test") }, durationMs: 1, resultSummary: evil("resultado"),
            detailedOutput: evil("saída da ferramenta") }],
        };
      },
    } });
    const { engine, sessionStore } = createHarness({ workingDirectory: projectDir, homeDir, runtime });
    const { app, see, clean } = watch(render(
      <HarnessApp engine={engine} sessionStore={sessionStore} runtimeName="mock" sandboxKind="local" interactiveLoop fullScreen
        runOptions={{ task: evil("tarefa da issue"), workflowId: "quick-fix", workingDirectory: projectDir, autoApprove: true }} />));
    await see("transmissão▌");
    finish();
    await see("CONCLUÍDO");
    await see("Resumo com ação 🚀");
    expect(app.lastFrame()).toContain("Tarefa: tarefa da issue");
    app.stdin.write("\t");
    await see("linha dois");
    app.stdin.write("\t");
    await see("[Tab] Artefatos");
    app.stdin.write("\x1b[A");
    app.stdin.write("\x1b[A");
    app.stdin.write("\x1b[A");
    app.stdin.write("\x0f");
    await see("Agente ·");
    app.stdin.write("\x1b");
    app.stdin.write("\x0c");
    await see("Histórico");
    await see("tarefa da issue");
    clean();

    const [summary] = await sessionStore!.list();
    const saved = await sessionStore!.get(summary!.runId);
    expect(saved!.stageRuns.some((run) => run.output === output)).toBe(true);
  });

  it("filtra a modal do agente, os pedidos e a tela inicial", async () => {
    let handlers: Record<string, (request: unknown) => Promise<unknown>> | undefined;
    const engine = {
      subscribe: () => () => {},
      run: (options: WorkflowRunOptions) => { handlers = options as never; return new Promise(() => {}); },
    } as unknown as WorkflowEngine;
    const { app, see, clean } = watch(render(
      <HarnessApp engine={engine} runtimeName="mock" sandboxKind="local" fullScreen
        runOptions={{ task: "t", workflowId: "w", workingDirectory: projectDir }} />));
    await vi.waitFor(() => expect(handlers).toBeDefined());
    const scope = { workflowId: "w", stageId: "s", stageTitle: evil("Etapa"), agentId: evil("dev"), attempt: 1 };
    const wait = () => new Promise((r) => setTimeout(r, 5));

    const answered = vi.fn();
    void handlers!.userInputHandler!({ ...scope, id: "u", question: evil("Qual opção?"), choices: [evil("um")], allowFreeform: false }).then(answered);
    await see("Qual opção?");
    expect(app.lastFrame()).toContain("1. um");
    app.stdin.write("1");
    // A resposta devolvida ao agente é a opção original.
    await vi.waitFor(() => expect(answered).toHaveBeenCalledWith({ answer: evil("um"), wasFreeform: false }));

    void handlers!.permissionHandler!({ ...scope, id: "p", category: "shell", source: "sdk", target: "x", summary: evil("npm test"),
      details: [evil("detalhe")], sessionRuleLabel: evil("regra") });
    await see("detalhe");
    app.stdin.write("n");
    await wait();
    void handlers!.elicitationHandler!({ ...scope, id: "f", message: evil("Preencha"), requestedSchema: { type: "object",
      properties: { campo: { type: "string", title: evil("Campo"), enum: [evil("a")] } } } });
    await see("Preencha");
    app.stdin.write(" ");
    await see("< a >");
    app.stdin.write("\x1b");
    await vi.waitFor(() => expect(app.lastFrame()).not.toContain("Preencha"));
    void handlers!.shellAuthHandler!({ ...scope, id: "a", requestId: "a", program: evil("sudo"), prompt: evil("Senha:"),
      inputKind: "secret", command: evil("sudo ls"), cwd: "/" });
    await see("Comando: sudo ls");
    app.stdin.write("\x1b");
    await vi.waitFor(() => expect(app.lastFrame()).not.toContain("Comando: sudo ls"));
    void handlers!.approvalHandler!({ ...scope, kind: "stage_output", summary: evil("resumo"), output: evil("texto\tcom tab"),
      loadedSkills: [evil("skill")], verdict: { field: evil("VERDICT"), value: evil("ok"), target: evil("next") } });
    await see("Veredito: VERDICT=ok → next");
    clean();
  });

  it("quebra a saída com controles na modal do agente como se eles não existissem", async () => {
    // Sem espaços nem "m", que o wrap-ansi toma por fim de uma sequência de cor.
    const long = `${"abcdefghij".repeat(30)}FIN`;
    const modal = async (text: string) => {
      const record = { ...createStageRunRecord({ stageId: "s", stageTitle: "Etapa", agentId: "dev", attempt: 1, gate: "none",
        requiredSkills: [], optionalSkills: [] }), output: text,
        tools: [{ toolCallId: "t", toolName: "bash", status: "error" as const, startedAtMs: 0, error: text, detailedOutput: text }] };
      const frames: string[] = [];
      for (const [tab, toolId] of [["output", undefined], ["actions", "t"]] as const) {
        const app = render(<AgentModal stageRun={record} initialTab={tab} initialToolCallId={toolId} maxContentLines={40} onClose={() => {}} />);
        await vi.waitFor(() => expect(app.lastFrame()).toContain(tab === "output" ? "abcdefghij" : "erro:"));
        frames.push(app.lastFrame()!);
        app.unmount();
      }
      return frames;
    };
    const clean = await modal(long);
    for (const frame of clean) expect(frame.replace(/[\s│]/g, "")).toContain(long);
    expect(await modal(`\x1b[2K\x9b${long}`)).toEqual(clean);
  });

  it("filtra nomes de workflow na tela inicial", async () => {
    const engine = { subscribe: () => () => {} } as unknown as WorkflowEngine;
    const { see, clean } = watch(render(
      <HarnessApp engine={engine} runtimeName="mock" sandboxKind="local" fullScreen
        availableWorkflows={[{ id: "wf", name: evil("Fluxo"), complexities: [], stageCount: 1,
          stages: [{ id: "s", title: evil("Planejar"), gate: "none" }] }]}
        runOptions={{ workflowId: "wf", workingDirectory: projectDir }} />));
    await see("Planejar");
    clean();
  });
});

describe("componente Text", () => {
  it("mantém tabulação, quebras, acentos, emoji e filhos aninhados", () => {
    const app = render(
      <Text>a{evil("ção")}{["x", evil("y")]}<>{evil("frag")}</>{false}{1}<Text>{evil("👩‍💻")}</Text>{"\n"}z</Text>);
    unmount = () => app.unmount();
    expect(app.lastFrame()).toBe("açãoxyfrag1👩‍💻\nz");
  });

  it("é o único Text usado na TUI", async () => {
    const root = path.resolve("src/tui");
    const files = (await readdir(root, { recursive: true })).filter((file) => /\.tsx?$/.test(file));
    const direct: string[] = [];
    for (const file of files) {
      const source = await readFile(path.join(root, file), "utf8");
      if (/import \{[^}]*\bText\b[^}]*\} from "ink"/.test(source)) direct.push(file.replaceAll("\\", "/"));
    }
    expect(direct).toEqual(["components/Text.tsx"]);
  });
});
