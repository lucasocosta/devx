import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import React from "react";
import stringWidth from "string-width";
import { render } from "ink-testing-library";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MockAgentRuntime,
  SessionStore,
  createHarness,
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
  timeoutMs = 3000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const frame = getFrame() ?? "";
    if (predicate(frame)) return frame;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out waiting for TUI frame. Last frame:\n${getFrame() ?? "(empty)"}`);
}

let tmpDir: string;
let tmpHome: string;
let workflowsDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), "devx-tui-opt-"));
  tmpHome = await mkdtemp(path.join(os.tmpdir(), "devx-tui-opt-home-"));
  workflowsDir = path.join(tmpDir, "workflows");
  const wfDir = path.join(workflowsDir, "opt-ui");
  await mkdir(wfDir, { recursive: true });
  await writeFile(
    path.join(wfDir, "workflow.toml"),
    `
id = "opt-ui"
name = "Fluxo Opcional TUI"
description = "Workflow com etapas opcionais na TUI"
[routing]
complexities = ["standard"]

[[stages]]
id = "build"
title = "Construir"
agent = "developer"
gate = "none"
prompt_template = "Construir {{task}}"

[[stages]]
id = "security"
title = "Auditoria de Segurança"
description = "${"Verifica riscos na alteração. ".repeat(40)}"
agent = "reviewer"
optional = true
optional_default = "skip"
optional_message = "Rodar auditoria de segurança agora?"
gate = "approval"
prompt_template = "Auditar {{task}} {{feedback}}"

[[stages]]
id = "extra-docs"
title = "Documentação Extra"
agent = "planner"
optional = true
optional_default = "skip"
gate = "none"
prompt_template = "Documentar {{task}}"
`,
    "utf8",
  );
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
  await rm(tmpHome, { recursive: true, force: true });
});

describe("TUI optional stages pre-gate", () => {
  it("shows [opcional] in ComposeView, prompts pre-gate at 80x24, runs with guidance [n], and skips with [s]", async () => {
    const store = new SessionStore({ homeDir: tmpHome });
    const runtime = new MockAgentRuntime({
      defaultDelayMs: 0,
      scripts: {
        build: { output: "Código construído." },
        security: { output: "Auditoria concluída sem vulnerabilidades." },
      },
    });
    const harness = createHarness({
      workingDirectory: tmpDir,
      workflowDirs: [workflowsDir],
      homeDir: tmpHome,
      sessionStore: store,
      runtime,
    });
    await harness.workflowRegistry.discover();

    let completedState: WorkflowRunState | undefined;
    const app = render(
      <HarnessApp
        engine={harness.engine}
        sessionStore={store}
        runOptions={{ workingDirectory: tmpDir, workflowId: "opt-ui" }}
        runtimeName={harness.runtime.name}
        sandboxKind={harness.sandbox.kind}
        availableWorkflows={harness.workflowRegistry.list().map((w) => ({
          id: w.id,
          name: w.name,
          complexities: w.routing?.complexities ?? [],
          stageCount: w.stages.length,
          stages: w.stages.map((s) => ({
            id: s.id,
            title: s.title,
            gate: s.gate,
            optional: s.optional,
          })),
        }))}
        interactiveLoop={true}
        fullScreen={true}
        onComplete={(st) => {
          completedState = st;
        }}
      />,
    );
    Object.defineProperties(app.stdout, {
      rows: { value: 24, configurable: true },
      columns: { value: 80, configurable: true },
    });
    app.stdout.emit("resize");

    try {
      // 1. Compose view highlights optional stages
      const compose = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("[opcional · aprovação]") && f.includes("2 opcion"),
      );
      checkViewport(compose, 80, 24);

      // Start task
      await new Promise((r) => setTimeout(r, 20));
      app.stdin.write("criar API");
      app.stdin.write("\r");

      // 2. First optional stage pre-gate opens (security)
      const preGate1 = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("ETAPA OPCIONAL · Auditoria de Segurança") && f.includes("[e/Enter] Executar"),
      );
      checkViewport(preGate1, 80, 24);
      expect(preGate1).toContain("custo zero se pulada");

      app.stdin.write("\x1b[<65;15;10M");
      await waitForFrame(app.lastFrame, (f) => f.includes("linhas 4-"));
      // Press 'n' to execute with optional guidance
      app.stdin.write("n");
      await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("Orientação para executar · Auditoria de Segurança"),
      );
      app.stdin.write("Checar SQL injection");
      await waitForFrame(() => app.lastFrame(), (f) => f.includes("Checar SQL injection"));
      app.stdin.write("\r");

      // 3. Post-stage approval opens for security (gate = "approval")
      const postGate = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("APROVAÇÃO · Auditoria de Segurança (tentativa 1)"),
      );
      checkViewport(postGate, 80, 24);
      expect(postGate).toContain("linhas 1-");
      expect(postGate).not.toContain("Orientação para executar");
      app.stdin.write("a");

      // 4. Second optional stage pre-gate opens (extra-docs) -> press 's' to skip
      const preGate2 = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("ETAPA OPCIONAL · Documentação Extra"),
      );
      checkViewport(preGate2, 80, 24);
      app.stdin.write("s");

      // 5. Workflow completes
      const done = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("CONCLUÍDO") && f.includes("Execução encerrada"),
      );
      checkViewport(done, 80, 24);

      expect(completedState?.status).toBe("completed");
      expect(completedState?.stageStatuses.security).toBe("completed");
      expect(completedState?.stageStatuses["extra-docs"]).toBe("skipped");
      expect(runtime.calls.map((c) => c.stageId)).toEqual(["build", "security"]);
      expect(runtime.calls[1]!.prompt).toContain("Checar SQL injection");
    } finally {
      app.unmount();
    }
  });
});

it("aplica as flags só na primeira tarefa e permite cancelar a orientação na segunda", async () => {
  const runtime = new MockAgentRuntime({ defaultDelayMs: 0 });
  const harness = createHarness({ workingDirectory: tmpDir, workflowDirs: [workflowsDir], homeDir: tmpHome, runtime });
  const app = render(<HarnessApp engine={harness.engine} runtimeName="mock" sandboxKind="local"
    interactiveLoop={true} runOptions={{ workingDirectory: tmpDir, workflowId: "opt-ui",
      task: "primeira", skipOptionalStages: ["security"], includeOptionalStages: ["extra-docs"] }} />);
  try {
    await waitForFrame(app.lastFrame, (frame) => frame.includes("Execução encerrada"));
    expect(runtime.calls.map((call) => call.stageId)).toEqual(["build", "extra-docs"]);
    app.stdin.write("segunda");
    app.stdin.write("\r");
    await waitForFrame(app.lastFrame, (frame) => frame.includes("ETAPA OPCIONAL · Auditoria"));
    app.stdin.write("n");
    await waitForFrame(app.lastFrame, (frame) => frame.includes("Orientação para executar"));
    app.stdin.write("\x1b");
    await waitForFrame(app.lastFrame, (frame) => frame.includes("[e/Enter]"));
    app.stdin.write("s");
    await waitForFrame(app.lastFrame, (frame) => frame.includes("ETAPA OPCIONAL · Documentação"));
    app.stdin.write("q");
    await waitForFrame(app.lastFrame, (frame) => frame.includes("Execução encerrada"));
    expect(runtime.calls.map((call) => call.stageId)).toEqual(["build", "extra-docs", "build"]);
  } finally {
    app.unmount();
  }
});
