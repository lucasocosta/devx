import { UserInputPrompt } from "../../src/tui/components/UserInputPrompt.js";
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

describe("TUI: ask_user interativo e gate obrigatório com veredito", () => {
  it("exibe UserInputPrompt para ask_user, respeita gate_allow_skip=false e mostra badge do veredito", async () => {
    const homeDir = await makeTempDir("devx-tui-p0-home-");
    const workingDirectory = await makeTempDir("devx-tui-p0-work-");

    const pkgDir = path.join(homeDir, "pkg-tui-p0");
    await mkdir(pkgDir, { recursive: true });
    await writeFile(
      path.join(pkgDir, "workflow.toml"),
      `
id = "tui-p0"
name = "Fluxo Interativo P0"
description = "Testa ask_user e gate com veredito na TUI"

[[stages]]
id = "clarify"
title = "Clarificar Requisitos"
agent = "architect"
ask_user = true
gate_allow_skip = false
prompt_template = "Clarifique {{task}}"

[stages.on]
ok = "next"
duvida = "gate"
`,
      "utf8",
    );

    const store = new WorkflowStore({ homeDir });
    await store.add(pkgDir);

    const runtime = new MockAgentRuntime({
      scripts: {
        clarify: {
          askUser: [
            {
              question: "Qual formato de saída prefere?",
              choices: ["JSON", "CSV"],
              allowFreeform: true,
            },
            { question: "Qual separador?", choices: ["Vírgula", "Espaço"], allowFreeform: false },
          ],
          output: "Formato escolhido: {{ask_user_answers}}\nVERDICT: duvida",
        },
      },
    });

    const harness = createHarness({ workingDirectory, homeDir, runtime });
    let completedState: Awaited<ReturnType<typeof harness.engine.run>> | undefined;

    const app = render(
      <HarnessApp
        engine={harness.engine}
        runOptions={{
          task: "Exportar relatório",
          workingDirectory,
          workflowId: "tui-p0",
        }}
        runtimeName="mock"
        sandboxKind="local"
        onComplete={(state) => {
          completedState = state;
        }}
      />,
    );

    try {
      // 1. Aparece o prompt interativo de ask_user com as 2 opções + texto livre
      const askFrame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("PERGUNTA DO AGENTE") && f.includes("Qual formato de saída prefere?") && f.includes("2. CSV"),
      );
      expect(askFrame).toContain("1. JSON");
      expect(askFrame).toContain("Outra resposta (digitar)...");

      // Seleciona opção 2 (CSV) pelo atalho numérico
      app.stdin.write("2");

      await waitForFrame(() => app.lastFrame(), frame => frame.includes("Qual separador?"));
      app.stdin.write("1");

      // 2. Abre o gate obrigatório (VERDICT: duvida -> gate) sem [s] Pular
      const gateFrame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("APROVAÇÃO") && f.includes("Veredito: VERDICT=duvida") && f.includes("Formato escolhido: CSV"),
      );
      expect(gateFrame).not.toContain("[s] Pular");
      expect(gateFrame).toContain("aprovação obrigatória");

      // Pressionar 's' NÃO deve pular o gate!
      app.stdin.write("s");
      await new Promise((r) => setTimeout(r, 80));
      expect(app.lastFrame()).toContain("APROVAÇÃO");
      expect(completedState).toBeUndefined();

      // Pressionar 'a' aprova e conclui o workflow
      app.stdin.write("a");
      await waitForFrame(() => app.lastFrame(), () => completedState !== undefined);

      expect(completedState?.status).toBe("completed");
      expect(completedState?.userInputs?.[0]?.answer).toBe("CSV");
      expect(completedState?.userInputs?.[1]?.answer).toBe("Vírgula");
      expect(completedState?.stageResults[0]?.verdict).toBe("duvida");
    } finally {
      app.unmount();
    }
  });
});

it("mantém a pergunta rolável, a seleção e a resposta livre acessíveis em 80×24", async () => {
  const answers: string[] = [];
  const app = render(<UserInputPrompt request={{
    id: "qa", workflowId: "wf", stageId: "ask", stageTitle: "Pergunta", agentId: "planner", attempt: 1,
    question: Array.from({ length: 18 }, (_, i) => `Linha-${i}`).join("\n"),
    choices: Array.from({ length: 12 }, (_, i) => `Item-${i}`), allowFreeform: true,
  }} onResolve={value => answers.push(value.cancelled ? "cancel" : value.answer)} />);
  try {
    Object.defineProperties(app.stdout, { columns: { value: 80 }, rows: { value: 24 } });
    app.stdout.emit("resize");
    await waitForFrame(() => app.lastFrame(), frame => frame.includes("PgUp/PgDn"));
    app.stdin.write("\x1b[6~");
    await waitForFrame(() => app.lastFrame(), frame => frame.includes("Linha-6"));
    app.stdin.write("\x1b[A");
    const frame = await waitForFrame(() => app.lastFrame(), frame => frame.includes("Outra resposta"));
    expect(frame.split("\n").length).toBeLessThan(22);
    app.stdin.write("\r");
    await waitForFrame(() => app.lastFrame(), frame => frame.includes("Digite sua resposta"));
    app.stdin.write("texto");
    app.stdin.write("\r");
    await waitForFrame(() => app.lastFrame(), () => answers.length === 1);
    expect(answers).toEqual(["texto"]);
    app.stdin.write("\x1b");
    await waitForFrame(() => app.lastFrame(), frame => frame.includes("Outra resposta"));
    app.stdin.write("\x1b");
    await waitForFrame(() => app.lastFrame(), () => answers.length === 2);
    expect(answers[1]).toBe("cancel");
  } finally {
    app.unmount();
  }
});
