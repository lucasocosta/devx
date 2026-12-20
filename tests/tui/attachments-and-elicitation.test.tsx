import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import React from "react";
import stringWidth from "string-width";
import { render } from "ink-testing-library";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createHarness,
  MockAgentRuntime,
  resolveRunAttachments,
  SessionStore,
  type ElicitationSchema,
  type WorkflowRunState,
} from "../../src/index.js";
import { HarnessApp } from "../../src/tui/App.js";

function checkViewport(frame: string, columns: number, rows: number) {
  const lines = frame.split("\n");
  expect(lines).toHaveLength(rows - 1);
  expect(lines.filter((line) => stringWidth(line) > columns)).toEqual([]);
}

async function waitForFrame(
  getFrame: () => string | undefined,
  predicate: (frame: string) => boolean,
  timeoutMs = 4000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const frame = getFrame() ?? "";
    if (predicate(frame)) return frame;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Tempo esgotado aguardando frame da TUI. Último frame:\n${getFrame() ?? "(vazio)"}`);
}

let tmpDir: string;
let tmpHome: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), "devx-p3-tui-"));
  tmpHome = await mkdtemp(path.join(os.tmpdir(), "devx-p3-tui-home-"));
  await mkdir(path.join(tmpDir, ".devx", "workflows"), { recursive: true });
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
  await rm(tmpHome, { recursive: true, force: true });
});

describe("Pacote 3 (TUI 80x24): ElicitationPrompt e Anexos (/attach + badge)", () => {
  it("renderiza ElicitationPrompt em 80x24, valida campo obrigatório, preenche campos tipados e envia com Ctrl+S", async () => {
    const schema: ElicitationSchema = {
      type: "object",
      properties: {
        nome: { type: "string", title: "Serviço" },
        ambiente: { type: "string", title: "Ambiente", enum: ["dev", "staging", "prod"] },
        confirmar: { type: "boolean", title: "Confirmar" },
        replicas: { type: "integer", title: "Réplicas", minimum: 1, maximum: 9 },
        regioes: { type: "array", items: { type: "string", enum: ["Sul", "Norte"] } },
      },
      required: ["nome", "ambiente", "confirmar", "replicas"],
    };

    await writeFile(
      path.join(tmpDir, ".devx", "workflows", "tui-el.toml"),
      `
id = "tui-el"
name = "Fluxo Formulário TUI"
description = "Testa ElicitationPrompt"

[[stages]]
id = "coletar"
title = "Coletar"
agent = "architect"
ask_user = true
ask_user_mode = "elicitation"
prompt_template = "{{task}}"
gate = "none"
`,
      "utf8",
    );

    const sessionStore = new SessionStore({ homeDir: tmpHome });
    const mockRuntime = new MockAgentRuntime({
      scripts: {
        coletar: {
          elicitation: [{ message: "Informe os dados do deploy", requestedSchema: schema }],
          output: "Deploy ok: {{elicitation_answers}}",
        },
      },
    });
    const { engine } = createHarness({
      workingDirectory: tmpDir,
      workflowDirs: [path.join(tmpDir, ".devx", "workflows")],
      homeDir: tmpHome,
      sessionStore,
      runtime: mockRuntime,
    });

    let completed: WorkflowRunState | undefined;
    const app = render(
      <HarnessApp
        engine={engine}
        sessionStore={sessionStore}
        runOptions={{
          task: "Deploy via TUI",
          workingDirectory: tmpDir,
          workflowId: "tui-el",
        }}
        runtimeName={mockRuntime.name}
        sandboxKind="local"
        interactiveLoop={false}
        fullScreen={true}
        onComplete={(state) => {
          completed = state;
        }}
      />,
    );
    Object.defineProperties(app.stdout, {
      rows: { value: 24, configurable: true },
      columns: { value: 80, configurable: true },
    });
    app.stdout.emit("resize");

    try {
      const formFrame = await waitForFrame(app.lastFrame, (f) => f.includes("FORMULÁRIO DO AGENTE"));
      checkViewport(formFrame, 80, 24);
      expect(formFrame).toContain("Serviço*:");

      // Tentar enviar vazio com Ctrl+S deve exibir erro inline sem fechar o formulário
      app.stdin.write("\x13"); // Ctrl+S
      const errFrame = await waitForFrame(app.lastFrame, (f) => f.includes("não preenchido"));
      checkViewport(errFrame, 80, 24);

      // Preencher campo 1 (Serviço): "api"
      app.stdin.write("api");
      // Avançar para campo 2 (Ambiente) e ciclar para "staging"
      app.stdin.write("\t");
      app.stdin.write("\x1b[C"); // Right arrow -> staging
      // Avançar para campo 3 (Confirmar) e alternar para Sim com Espaço
      app.stdin.write("\t");
      app.stdin.write(" ");
      // Avançar para campo 4 (Réplicas) e digitar "3"
      app.stdin.write("\t");
      app.stdin.write("3");
      app.stdin.write("\t");
      app.stdin.write("\x1b[C");
      app.stdin.write(" ");
      // Enviar com Ctrl+S
      app.stdin.write("\x13");

      await waitForFrame(app.lastFrame, (f) => f.includes("CONCLUÍDO"));
      expect(completed?.status).toBe("completed");
      expect(completed?.userInputs?.[0]).toMatchObject({
        mode: "elicitation",
        action: "accept",
        fields: {
          nome: "api",
          ambiente: "staging",
          confirmar: true,
          replicas: 3,
          regioes: ["Norte"],
        },
      });
    } finally {
      app.unmount();
      await new Promise((r) => setTimeout(r, 30));
    }
  });

  it("exibe badge de anexos e permite /attach no composer da TUI em 80x24", async () => {
    await writeFile(path.join(tmpDir, "a.ts"), "linha1\nlinha2\nlinha3\n", "utf8");
    await writeFile(path.join(tmpDir, "b.ts"), "export const x = 1;\n", "utf8");
    await writeFile(
      path.join(tmpDir, ".devx", "workflows", "tui-att.toml"),
      `
id = "tui-att"
name = "Fluxo Anexo TUI"
description = "Testa anexos na TUI"

[[stages]]
id = "analise"
title = "Análise"
agent = "architect"
prompt_template = "{{task}}"
gate = "none"
`,
      "utf8",
    );

    const initialAttachments = await resolveRunAttachments(["b.ts"], tmpDir);
    const sessionStore = new SessionStore({ homeDir: tmpHome });
    const mockRuntime = new MockAgentRuntime();
    const { engine } = createHarness({
      workingDirectory: tmpDir,
      workflowDirs: [path.join(tmpDir, ".devx", "workflows")],
      homeDir: tmpHome,
      sessionStore,
      runtime: mockRuntime,
    });

    let completed: WorkflowRunState | undefined;
    const app = render(
      <HarnessApp
        engine={engine}
        sessionStore={sessionStore}
        runOptions={{
          workingDirectory: tmpDir,
          workflowId: "tui-att",
          attachments: initialAttachments,
        }}
        runtimeName={mockRuntime.name}
        sandboxKind="local"
        availableWorkflows={[
          { id: "tui-att", name: "Fluxo Anexo TUI", complexities: ["simple"], stageCount: 1 },
        ]}
        interactiveLoop={false}
        fullScreen={true}
        onComplete={(state) => {
          completed = state;
        }}
      />,
    );
    Object.defineProperties(app.stdout, {
      rows: { value: 24, configurable: true },
      columns: { value: 80, configurable: true },
    });
    app.stdout.emit("resize");

    try {
      const composeFrame = await waitForFrame(app.lastFrame, (f) => f.includes("1 anexo"));
      checkViewport(composeFrame, 80, 24);
      expect(composeFrame).toContain("b.ts");

      app.stdin.write("/detach all");
      app.stdin.write("\r");
      checkViewport(await waitForFrame(app.lastFrame, f => f.includes("Anexos: nenhum")), 80, 24);
      app.stdin.write("/attach b.ts");
      app.stdin.write("\r");
      await waitForFrame(app.lastFrame, f => f.includes("1 anexo"));
      // Anexar via comando inline /attach a.ts:1-2
      app.stdin.write("/attach a.ts:1-2");
      app.stdin.write("\r");

      const twoAttFrame = await waitForFrame(app.lastFrame, (f) => f.includes("2 anexos"));
      checkViewport(twoAttFrame, 80, 24);
      expect(twoAttFrame).toContain("a.ts:1-2");

      // Iniciar tarefa
      app.stdin.write("Revisar anexos");
      app.stdin.write("\r");

      await waitForFrame(app.lastFrame, (f) => f.includes("CONCLUÍDO"));
      expect(completed?.status).toBe("completed");
      expect(mockRuntime.calls[0]?.attachments).toHaveLength(2);
      expect(mockRuntime.calls[0]?.attachments?.[1]).toMatchObject({
        kind: "selection",
        displayName: "a.ts:1-2",
        text: "linha1\nlinha2",
      });
    } finally {
      app.unmount();
      await new Promise((r) => setTimeout(r, 30));
    }
  });
});
