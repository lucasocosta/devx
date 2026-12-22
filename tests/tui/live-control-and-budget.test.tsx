import stringWidth from "string-width";
import React from "react";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { render } from "ink-testing-library";
import {
  MockAgentRuntime,
  WorkflowStore,
  createHarness,
} from "../../src/index.js";
import { HarnessApp } from "../../src/tui/App.js";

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

async function waitForFrame(
  getFrame: () => string | undefined,
  predicate: (frame: string) => boolean,
  timeoutMs = 5000,
): Promise<string> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const frame = getFrame() ?? "";
    if (predicate(frame)) return frame;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timeout aguardando frame da TUI. Último frame:\n${getFrame() ?? "(vazio)"}`);
}

describe("TUI: steering ao vivo vs enfileirado e exibição de orçamento", () => {
  it("exibe limite de orçamento no cabeçalho/detalhes e distingue envio ao vivo de enfileirado", async () => {
    const homeDir = await makeTempDir("devx-tui-p1-home-");
    const workDir = await makeTempDir("devx-tui-p1-work-");

    const pkgDir = path.join(homeDir, "pkg-tui-p1");
    await mkdir(pkgDir, { recursive: true });
    await writeFile(
      path.join(pkgDir, "workflow.toml"),
      `
id = "tui-p1"
name = "Fluxo Controle Vivo"
description = "Testa steering ao vivo e orçamento na TUI"

[[stages]]
id = "work"
title = "Executar"
agent = "developer"
prompt_template = "Execute {{task}}"
`,
      "utf8",
    );

    const store = new WorkflowStore({ homeDir });
    await store.add(pkgDir);

    let notifyWorkStarted!: () => void;
    const workStarted = new Promise<void>((resolve) => {
      notifyWorkStarted = resolve;
    });
    let allowWorkFinish!: () => void;
    const workBarrier = new Promise<void>((resolve) => {
      allowWorkFinish = resolve;
    });

    const runtime = new MockAgentRuntime({
      scripts: {
        work: async () => {
          notifyWorkStarted();
          await workBarrier;
          return { output: "Feito com steering: {{live_steering}}", aiCredits: 0.25 };
        },
      },
    });

    const { engine } = createHarness({
      workingDirectory: workDir,
      homeDir,
      workflowStore: store,
      sessionStore: null,
      runtime,
    });

    let completed = false;
    const app = render(
      <HarnessApp
        fullScreen
        engine={engine}
        runOptions={{
          task: "Validar controle ao vivo",
          workflowId: "tui-p1",
          workingDirectory: workDir,
          autoApprove: true,
          maxAiCredits: 1.5,
          maxCalls: 5,
        }}
        runtimeName={runtime.name}
        sandboxKind="local"
        onComplete={() => {
          completed = true;
        }}
      />,
    );

    try {
      await workStarted;
      Object.defineProperties(app.stdout, { rows: { value: 24 }, columns: { value: 80 } });
      app.stdout.emit("resize");

      // Cabeçalho deve exibir o limite de orçamento configurado
      const runningFrame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("1,50 AI credits") && f.includes("5 chamadas"),
      );
      expect(runningFrame).toContain("1,50 AI credits");
      expect(runningFrame).toContain("5 chamadas");

      // Digita orientação e envia com Enter enquanto o agente está rodando -> entrega ao vivo
      app.stdin.write("Priorize o parser");
      await new Promise((r) => setTimeout(r, 40));
      app.stdin.write("\r");

      const liveFrame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("Enviado ao vivo") && f.includes("ao vivo"),
      );
      expect(liveFrame).toContain("Enviado ao vivo");
      expect(liveFrame).toContain("Priorize o parser");

      // Simula fallback (steer retorna false) -> exibe "Enfileirado"
      runtime.steer = async () => false;
      app.stdin.write("Nota para depois");
      await new Promise((r) => setTimeout(r, 40));
      app.stdin.write("\r");

      const queuedFrame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("Enfileirado") && f.includes("enfileirado"),
      );
      expect(queuedFrame).toContain("Enfileirado");

      // Abre detalhes [Ctrl+D] para conferir o limite de orçamento também no drawer
      app.stdin.write("\x04");
      const detailsFrame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("Consumo da sessão:") && f.includes("limite:"),
      );
      expect(detailsFrame).toContain("limite: 1,50 AI credits · 5 chamadas");
      for (const frame of [liveFrame, queuedFrame, detailsFrame]) {
        expect(frame.split("\n")).toHaveLength(23);
        expect(frame.split("\n").every(line => stringWidth(line) <= 80)).toBe(true);
      }

      allowWorkFinish();
      await waitForFrame(
        () => app.lastFrame(),
        (f) => completed && f.includes("CONCLUÍDO"),
      );
    } finally {
      allowWorkFinish();
      app.unmount();
    }
  });
});

it.each(["Enter", "Esc"])("login MCP na TUI com piloto automático e %s", async (key) => {
  const homeDir = await makeTempDir("devx-login-home-");
  const workDir = await makeTempDir("devx-login-work-");
  const pkgDir = path.join(homeDir, "login");
  await mkdir(pkgDir);
  await writeFile(path.join(pkgDir, "workflow.toml"), `
id = "login"
name = "Login"
description = "Login MCP"
[[stages]]
id = "work"
title = "Executar"
agent = "developer"
prompt_template = "Execute {{task}}"
`);
  const workflowStore = new WorkflowStore({ homeDir });
  await workflowStore.add(pkgDir);
  const done = new AbortController();
  const answers: boolean[] = [];
  const runtime = new MockAgentRuntime({
    scripts: {
      work: async (request) => {
        const signal = AbortSignal.any([done.signal, request.signal!]);
        const answer = await request.onMcpLogin!("atlassian", "https://auth.example.org", signal);
        answers.push(answer);
        if (answer && !signal.aborted) await new Promise(resolve => signal.addEventListener("abort", resolve));
        return { output: "Feito" };
      },
    },
  });
  const { engine } = createHarness({ workingDirectory: workDir, homeDir, workflowStore, sessionStore: null, runtime });
  const app = render(
    <HarnessApp fullScreen engine={engine} runtimeName={runtime.name} sandboxKind="local"
      runOptions={{ task: "Teste", workflowId: "login", workingDirectory: workDir, autoApprove: true,
        permissions: { mode: "approve-all" } }}
      onComplete={() => {}} />,
  );
  try {
    const frame = await waitForFrame(app.lastFrame, f => f.includes("Abrir navegador"));
    expect(frame).toContain("https://auth.example.org");
    expect(answers).toEqual([]);
    app.stdin.write(key === "Enter" ? "\r" : "\x1b");
    if (key === "Enter") await waitForFrame(app.lastFrame, f => f.includes("Conclua o login"));
    if (key === "Enter") done.abort();
    await waitForFrame(app.lastFrame, f => !f.includes("Autenticação MCP") && answers.length > 0);
    expect(answers).toEqual([key === "Enter"]);
    const finished = await waitForFrame(app.lastFrame, f => !f.includes("EXECUTANDO"));
    expect(finished).toContain(key === "Enter" ? "CONCLUÍDO" : "ABORTADO");
  } finally {
    done.abort();
    app.unmount();
  }
});
