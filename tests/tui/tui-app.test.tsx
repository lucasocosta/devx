import { AgentModal } from "../../src/tui/components/AgentModal.js";
import { createStageRunRecord } from "../../src/tui/feed-model.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import React from "react";
import stringWidth from "string-width";
import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import { MockAgentRuntime, createHarness, type WorkflowRunState } from "../../src/index.js";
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

describe("Ink + React TUI interactive harness tests", () => {
  it("renders horizontal stepper, scrollable approval gate, inline revise -> approve, and completion", async () => {
    const longPlan = Array.from(
      { length: 22 },
      (_, idx) => `Line ${idx + 1}: plan detail item`,
    ).join("\n");

    const runtime = new MockAgentRuntime({
      scripts: {
        "plan#1": {
          output: `## Initial Plan\n${longPlan}\nBOTTOM_SENTINEL_LINE`,
        },
        "plan#2": {
          output: "Revised plan including Vitest edge-case tests.",
        },
        implement: {
          output: "Implemented feature cleanly.",
        },
        test: {
          output: "All Vitest checks passed.",
        },
        review: {
          output: "Review passed.",
        },
      },
    });

    const harness = createHarness({
      workingDirectory: process.cwd(),
      runtime,
    });

    let completedState: WorkflowRunState | undefined;

    const app = render(
      <HarnessApp
        engine={harness.engine}
        runOptions={{
          task: "Add export feature to dashboard",
          workingDirectory: process.cwd(),
          workflowId: "feature",
        }}
        runtimeName={harness.runtime.name}
        sandboxKind={harness.sandbox.kind}
        onComplete={(state) => {
          completedState = state;
        }}
      />,
    );

    try {
      // 1. Wait for Plan approval gate to appear
      const planGateFrame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("APROVAÇÃO · Analisar e Planejar (tentativa 1)"),
      );
      expect(planGateFrame).toContain("Entrega de Funcionalidade");
      expect(planGateFrame).toContain("repo-analysis");
      expect(planGateFrame).toContain("implementation-planning");
      expect(planGateFrame).toContain("linhas 1-14 / 24");

      // 1b. Scroll down inside approval gate using Down Arrow / PageDown to inspect bottom lines
      app.stdin.write("\x1b[6~"); // PageDown
      app.stdin.write("\x1b[6~"); // PageDown
      const scrolledFrame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("BOTTOM_SENTINEL_LINE"),
      );
      expect(scrolledFrame).toContain("BOTTOM_SENTINEL_LINE");

      // 2. Developer presses 'r' to open inline revision feedback
      app.stdin.write("r");
      await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("Feedback de revisão · Analisar e Planejar"),
      );
      app.stdin.write("Add edge-case tests");
      await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("Add edge-case tests"),
      );
      app.stdin.write("\r");

      // 3. Plan re-runs (tentativa 2) and asks for approval again
      await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("APROVAÇÃO · Analisar e Planejar (tentativa 2)"),
      );

      // 4. Developer presses 'a' to approve plan
      app.stdin.write("a");

      // 5. Wait for final Code Review approval gate
      const reviewGateFrame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("APROVAÇÃO · Revisão de Código"),
      );
      expect(reviewGateFrame).toContain("Sob demanda:");

      // 6. Developer presses 'a' to approve final review
      app.stdin.write("a");

      // 7. Wait for workflow completion frame
      const doneFrame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("CONCLUÍDO"),
      );
      expect(doneFrame).toContain("Finalizado com status: concluído");
      expect(completedState?.status).toBe("completed");
      expect(completedState?.artifacts["plan"]).toContain("Revised plan");
    } finally {
      app.unmount();
    }
  });

  it("opens straight into interactive composer with adaptive route preview and stage chain", async () => {
    const runtime = new MockAgentRuntime({
      scripts: {
        implement: { output: "Fixed README typo cleanly." },
        test: { output: "All tests pass." },
        review: { output: "Approved." },
      },
    });

    const harness = createHarness({
      workingDirectory: process.cwd(),
      runtime,
    });

    await Promise.all([
      harness.workflowRegistry.discover(),
      harness.agentRegistry.discover(),
      harness.skillRegistry.discover(),
    ]);

    let completedState: WorkflowRunState | undefined;

    const app = render(
      <HarnessApp
        engine={harness.engine}
        runOptions={{
          workingDirectory: process.cwd(),
        }}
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
          })),
        }))}
        availableAgentsCount={harness.agentRegistry.listAvailableIds().length}
        availableSkillsCount={harness.skillRegistry.listAvailableIds().length}
        interactiveLoop={true}
        onComplete={(state) => {
          completedState = state;
        }}
      />,
    );

    try {
      const composeFrame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("O que vamos construir ou corrigir agora?"),
      );
      expect(composeFrame).toContain("0 carregados em memória");

      // Wait one tick for Ink's mount useEffect(useInput) to attach to stdin.
      await new Promise((r) => setTimeout(r, 25));

      // Type task directly inside TUI and verify live adaptive route + stage chain preview
      app.stdin.write("Fix typo in README");
      const previewFrame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("Fix typo in README") && f.includes("quick-fix") && f.includes("(simples)"),
      );
      expect(previewFrame).toContain("Rota detectada:");
      expect(previewFrame).toContain("Revisão Final");

      // Press Enter to launch workflow inside TUI
      app.stdin.write("\r");

      // Approve quick-fix review gate
      await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("APROVAÇÃO · Revisão Final"),
      );
      app.stdin.write("a");

      const doneFrame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("Execução encerrada — nova tarefa"),
      );
      expect(doneFrame).toContain("CONCLUÍDO");
      expect(completedState?.workflowId).toBe("quick-fix");

      // Switch to Artifacts tab via Tab to verify completed stage outputs are inspectable
      app.stdin.write("\t");
      const artifactsFrame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("Artefatos (3)") && f.includes("Fixed README typo cleanly."),
      );
      expect(artifactsFrame).toContain("All tests pass.");
    } finally {
      app.unmount();
    }
  });

  it("supports direct live communication/adjustments via the always-visible bottom composer while running", async () => {
    const runtime = new MockAgentRuntime({
      defaultDelayMs: 140,
      scripts: {
        implement: { output: "Implemented with custom delimiter." },
        test: { output: "All tests pass." },
        review: { output: "Review OK." },
      },
    });

    const harness = createHarness({
      workingDirectory: process.cwd(),
      runtime,
    });

    const interventions: string[] = [];
    harness.engine.subscribe((ev) => {
      if (ev.type === "human.intervention") {
        interventions.push(ev.message);
      }
    });

    const app = render(
      <HarnessApp
        engine={harness.engine}
        runOptions={{
          task: "Fix typo in docs",
          workingDirectory: process.cwd(),
          workflowId: "quick-fix",
          autoApprove: true,
        }}
        runtimeName={harness.runtime.name}
        sandboxKind={harness.sandbox.kind}
      />,
    );

    try {
      await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("Comunicação / Ajustes ao vivo"),
      );

      await new Promise((r) => setTimeout(r, 25));

      // Type adjustment directly in bottom composer (no [i] toggle needed) and submit with Enter
      app.stdin.write("Use semicolon delimiter");
      await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("Use semicolon delimiter"),
      );
      app.stdin.write("\r");

      const injectedFrame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("você") && f.includes("Use semicolon delimiter"),
      );
      expect(injectedFrame).toMatch(/ao vivo|enfileirado/);
      expect(interventions).toContain("Use semicolon delimiter");

      // Toggle Ctrl+D to expand stage/resource details drawer
      app.stdin.write("\x04");
      const expandedFrame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("Agentes carregados:") && f.includes("Skills carregadas:"),
      );
      expect(expandedFrame).toContain("ocultar");

      await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("CONCLUÍDO"),
      );
    } finally {
      app.unmount();
    }
  });

  it("opens interactive model picker via Ctrl+P, persists selection, and runs stages with the chosen model", async () => {
    const runtime = new MockAgentRuntime({
      scripts: {
        implement: { output: "Correção aplicada." },
        test: { output: "Testes ok." },
        review: { output: "Aprovado." },
      },
    });

    const harness = createHarness({
      workingDirectory: process.cwd(),
      runtime,
    });

    await Promise.all([
      harness.workflowRegistry.discover(),
      harness.agentRegistry.discover(),
      harness.skillRegistry.discover(),
    ]);

    const savedModels: Array<string | null> = [];
    const models = await runtime.listModels();

    const app = render(
      <HarnessApp
        engine={harness.engine}
        runOptions={{
          workingDirectory: process.cwd(),
          autoApprove: true,
        }}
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
          })),
        }))}
        availableModels={models}
        onSaveDefaultModel={(m) => {
          savedModels.push(m);
        }}
        interactiveLoop={true}
      />,
    );

    try {
      await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("[Ctrl+P] escolher modelo"),
      );

      await new Promise((r) => setTimeout(r, 25));

      // Open model picker via Ctrl+P (\x10)
      app.stdin.write("\x10");
      await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("Selecionar Modelo") && f.includes("claude-sonnet-4.5"),
      );

      await new Promise((r) => setTimeout(r, 25));

      // Move down from "auto" to first model ("claude-sonnet-4.5") and press Enter
      app.stdin.write("\x1b[B");
      await new Promise((r) => setTimeout(r, 20));
      app.stdin.write("\r");

      const updatedCompose = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("claude-sonnet-4.5") && f.includes("salvo em ~/.devx/config.toml"),
      );
      expect(updatedCompose).toContain("claude-sonnet-4.5");
      expect(savedModels).toEqual(["claude-sonnet-4.5"]);

      await new Promise((r) => setTimeout(r, 25));

      // Launch a quick task and confirm every stage ran with the selected model
      app.stdin.write("Fix typo in README");
      await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("Fix typo in README"),
      );
      app.stdin.write("\r");

      await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("CONCLUÍDO"),
      );

      expect(runtime.calls.length).toBeGreaterThan(0);
      expect(runtime.calls.every((c) => c.model === "claude-sonnet-4.5")).toBe(true);
    } finally {
      app.unmount();
    }
  });
});

it("mantém os modelos por agente e limita a seleção temporária a uma execução", async () => {
  const runtime = new MockAgentRuntime();
  const { engine } = createHarness({ workingDirectory: process.cwd(), runtime });
  const app = render(<HarnessApp engine={engine} runtimeName="mock" sandboxKind="local"
    availableModels={[{ id: "base", name: "Base" }, { id: "temporario", name: "Temporário" }]}
    interactiveLoop runOptions={{
      workingDirectory: process.cwd(), workflowId: "quick-fix", autoApprove: true,
      defaultModel: "base", agentModelOverrides: { developer: "dev" },
    }} />);
  try {
    await waitForFrame(app.lastFrame, (f) => f.includes("escolher modelo"));
    await new Promise<void>((resolve) => setImmediate(resolve));
    app.stdin.write("\x10");
    await waitForFrame(app.lastFrame, (f) => f.includes("Selecionar Modelo"));
    await new Promise<void>((resolve) => setImmediate(resolve));
    app.stdin.write("\x1b[B");
    app.stdin.write(" ");
    await waitForFrame(app.lastFrame, (f) => f.includes("somente esta execução"));
    await new Promise<void>((resolve) => setImmediate(resolve));
    app.stdin.write("teste");
    app.stdin.write("\r");
    await waitForFrame(app.lastFrame, (f) => f.includes("Execução encerrada"));
    expect(runtime.calls.map((c) => c.model)).toEqual(["temporario", "temporario", "temporario"]);
    app.stdin.write("q");
    app.stdin.write("uero corrigir 🧑🏽‍💻");
    app.stdin.write("\x7f");
    const frame = await waitForFrame(app.lastFrame, (f) => f.includes("quero corrigir ▌"));
    expect(frame).not.toContain("🧑");
    app.stdin.write("\r");
    await waitForFrame(app.lastFrame, (f) => runtime.calls.length === 6 && f.includes("Execução encerrada"));
    expect(runtime.calls.slice(3).map((c) => c.model)).toEqual(["dev", "base", "base"]);
  } finally {
    app.unmount();
  }
});

it("ignora Ctrl+A na aprovação, adapta a altura e libera o runtime ao desmontar", async () => {
  const runtime = Object.assign(new MockAgentRuntime({ scripts: {
    plan: { output: Array.from({ length: 24 }, (_, i) => String(i)).join("\n") },
  } }), { stop: vi.fn(async () => {}) });
  const { engine } = createHarness({ workingDirectory: process.cwd(), runtime });
  const app = render(<HarnessApp engine={engine} runtimeName="mock" sandboxKind="local"
    runOptions={{ workingDirectory: process.cwd(), task: "teste", workflowId: "feature" }} />);
  try {
    await waitForFrame(app.lastFrame, (f) => f.includes("APROVAÇÃO ·"));
    app.stdin.write("\x01");
    Object.defineProperty(app.stdout, "rows", { value: 18 });
    app.stdout.emit("resize");
    await waitForFrame(app.lastFrame, (f) => f.includes("linhas 1-4 / 24"));
    expect(runtime.calls).toHaveLength(1);
  } finally {
    app.unmount();
  }
  await vi.waitFor(() => expect(runtime.stop).toHaveBeenCalledOnce());
  expect(runtime.calls).toHaveLength(1);
});

it("atualiza o catálogo pelo ID, trata erro síncrono ao salvar e respeita a complexidade forçada", async () => {
  const { engine } = createHarness({ workingDirectory: process.cwd(), mock: true });
  const catalog = Promise.withResolvers<Array<{ id: string; name: string }>>();
  const save = vi.fn(() => { throw new Error("disco"); });
  const app = render(<HarnessApp engine={engine} runtimeName="mock" sandboxKind="local"
    runOptions={{ workingDirectory: process.cwd(), defaultModel: "novo", complexityOverride: "complex" }}
    availableWorkflows={[
      { id: "um", name: "Primeiro", complexities: ["complex"], stageCount: 1 },
      { id: "dois", name: "Segundo", complexities: ["complex"], stageCount: 1, priority: 2 },
    ]}
    availableModels={[{ id: "antigo", name: "Antigo" }]}
    loadModels={() => catalog.promise} onSaveDefaultModel={save} />);
  try {
    await waitForFrame(app.lastFrame, (f) => f.includes("Segundo") && f.includes("complexa"));
    await new Promise<void>((resolve) => setImmediate(resolve));
    app.stdin.write("\x10");
    await waitForFrame(app.lastFrame, (f) => f.includes("Antigo"));
    catalog.resolve([{ id: "novo", name: "Novo" }]);
    await waitForFrame(app.lastFrame, (f) => f.includes("❯ novo"));
    app.stdin.write("\r");
    await waitForFrame(app.lastFrame, (f) => f.includes("falha ao salvar"));
    expect(save).toHaveBeenCalledWith("novo");
  } finally {
    app.unmount();
  }
});

it("volta imediatamente ao conteúdo anterior após rolar além do fim", async () => {
  const runtime = new MockAgentRuntime({ scripts: {
    implement: { output: Array.from({ length: 30 }, (_, i) => String(i)).join("\n") },
    test: { output: "teste" }, review: { output: "revisão" },
  } });
  const { engine } = createHarness({ workingDirectory: process.cwd(), runtime });
  const app = render(<HarnessApp engine={engine} runtimeName="mock" sandboxKind="local" interactiveLoop
    runOptions={{ workingDirectory: process.cwd(), task: "teste", workflowId: "quick-fix", autoApprove: true }} />);
  try {
    await waitForFrame(app.lastFrame, (f) => f.includes("Execução encerrada"));
    app.stdin.write("\t");
    await waitForFrame(app.lastFrame, (f) => f.includes("linhas 1-12 / 38"));
    for (let i = 0; i < 8; i++) app.stdin.write("\x1b[6~");
    await waitForFrame(app.lastFrame, (f) => f.includes("linhas 27-38 / 38"));
    app.stdin.write("\x1b[A");
    await waitForFrame(app.lastFrame, (f) => f.includes("linhas 26-37 / 38"));
  } finally {
    app.unmount();
  }
});

it("volta ao modo automático ao remover o modelo global", async () => {
  const { engine } = createHarness({ workingDirectory: process.cwd(), mock: true });
  const save = vi.fn(async () => ({ defaultModel: undefined }));
  const app = render(<HarnessApp engine={engine} runtimeName="mock" sandboxKind="local"
    runOptions={{ workingDirectory: process.cwd(), defaultModel: "global" }}
    availableModels={[{ id: "global", name: "Global" }]} onSaveDefaultModel={save} />);
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    app.stdin.write("\x10");
    await waitForFrame(app.lastFrame, (f) => f.includes("Selecionar Modelo"));
    await new Promise<void>((resolve) => setImmediate(resolve));
    app.stdin.write("\x1b[A");
    app.stdin.write("\r");
    await waitForFrame(app.lastFrame, (f) => f.includes("Modelo: auto") && f.includes("salvo em ~/.devx/config.toml"));
    expect(save).toHaveBeenCalledWith(null);
  } finally {
    app.unmount();
  }
});

it("seleciona effort sem auto duplicado e avança com Enter em duas aprovações a 80x24", async () => {
  const runtime = new MockAgentRuntime({ scripts: { plan: { output: "界".repeat(900) + " FIM" } } });
  const { engine } = createHarness({ workingDirectory: process.cwd(), runtime });
  const saving = Promise.withResolvers<void>();
  const save = vi.fn(() => saving.promise);
  const subscribe = vi.spyOn(engine, "subscribe");
  const app = render(<HarnessApp engine={engine} runtimeName="mock" sandboxKind="local" interactiveLoop fullScreen
    runOptions={{ workingDirectory: process.cwd(), workflowId: "feature" }}
    availableModels={[{ id: "auto", name: "Auto" }, { id: "luna", name: "Luna",
      supportedReasoningEfforts: ["low", "high"], defaultReasoningEffort: "low" }]}
    onSaveDefaultModel={save} />);
  const wait = (text: string) => waitForFrame(app.lastFrame, (f) => f.includes(text));
  try {
    await vi.waitFor(() => expect(app.stdin.listenerCount("readable")).toBeGreaterThan(0));
    await wait("escolher modelo");
    Object.defineProperties(app.stdout, { rows: { value: 24 }, columns: { value: 80 } });
    app.stdout.emit("resize");
    app.stdin.write("界".repeat(200) + "FINAL");
    checkViewport(await wait("FINAL"), 80, 24);
    expect(app.lastFrame()).toContain("[Esc] Sair");
    app.stdin.write("\x10");
    checkViewport(await wait("Selecionar Modelo"), 80, 24);
    expect(app.lastFrame()).toContain("[Esc] Cancelar");
    app.stdin.write("\x1b");
    app.stdin.write("[<0;1");
    app.stdin.write("2;5M");
    app.stdin.write("\x1b[B");
    app.stdin.write("\x1b[D");
    await wait("Esforço: high");
    app.stdin.write("\r");
    await wait("luna (high)");
    expect(save).toHaveBeenCalledWith("luna", "high");
    app.stdin.write("teste");
    app.stdin.write("\r");
    const gate = await wait("[a/Enter] Aprovar");
    checkViewport(gate, 80, 24);
    expect(gate).toContain("0,015 AI credits");
    saving.resolve();
    app.stdin.write("\x19");
    expect(await wait("Piloto:on")).toContain("[a/Enter] Aprovar");
    app.stdin.write("r");
    checkViewport(await wait("Enter envia · Esc cancela"), 80, 24);
    app.stdin.write("\x19");
    expect(await wait("Piloto:off")).toContain("Enter envia · Esc cancela");
    app.stdin.write("\x1b[");
    app.stdin.write("<0;8;");
    app.stdin.write("12Mtexto");
    expect(await wait("texto▌")).not.toContain("<0;8;");
    app.stdin.write("\x1b");
    await wait("[a/Enter] Aprovar");
    expect(gate).not.toContain("FIM");
    for (let i = 0; i < 4; i++) app.stdin.write("\x1b[6~");
    await wait("FIM");
    app.stdin.write("\r");
    await wait("APROVAÇÃO · Revisão de Código");
    app.stdin.write("\r");
    await wait("Execução encerrada");
    expect(runtime.calls.every((call) => call.reasoningEffort === "high")).toBe(true);
    expect(subscribe).toHaveBeenCalledOnce();
    app.stdin.write("\x0e");
    await wait("escolher modelo");
  } finally {
    app.unmount();
  }
});

it("ignora effort sem suporte e permite recomeçar depois de uma falha", async () => {
  const runtime = new MockAgentRuntime({ scripts: {
    implement: { status: "failed", error: "Tempo limite de 123 ms excedido" },
  } });
  const { engine } = createHarness({ workingDirectory: process.cwd(), runtime });
  const app = render(<HarnessApp engine={engine} runtimeName="mock" sandboxKind="local" interactiveLoop
    runOptions={{ workingDirectory: process.cwd(), workflowId: "quick-fix", defaultReasoningEffort: "high" }}
    availableModels={[{ id: "simples", name: "Simples", supportsReasoningEffort: false }]} />);
  const wait = (text: string) => waitForFrame(app.lastFrame, (f) => f.includes(text));
  try {
    await vi.waitFor(() => expect(app.stdin.listenerCount("readable")).toBeGreaterThan(0));
    await wait("escolher modelo");
    app.stdin.write("\x10");
    await wait("Selecionar Modelo");
    app.stdin.write("\x1b[B");
    app.stdin.write("\x1b[C");
    expect(await wait("❯ simples")).toContain("n/a (não suportado)");
    app.stdin.write(" ");
    await wait("somente esta execução");
    app.stdin.write("teste");
    app.stdin.write("\r");
    expect(await wait("Execução encerrada")).toContain("Erro: Tempo limite de 123 ms");
    expect(runtime.calls.every((call) => !call.reasoningEffort)).toBe(true);
    app.stdin.write("\x0e");
    await wait("escolher modelo");
    app.stdin.write("\x10");
    await wait("Selecionar Modelo");
    app.stdin.write("\x1b");
    await wait("escolher modelo");
  } finally {
    app.unmount();
  }
});

it("renderiza em fullScreen ocupando a viewport e exibe AI credits gastos na sessão no cabeçalho e detalhes", async () => {
  const runtime = new MockAgentRuntime({
    scripts: {
      implement: { output: "Ajustado.", aiCredits: 0.02, inputTokens: 1000, outputTokens: 200 },
      test: { output: "Testes ok.", aiCredits: 0.015, inputTokens: 800, outputTokens: 150 },
      review: { output: "Aprovado.", aiCredits: 0.01, inputTokens: 600, outputTokens: 100 },
    },
  });
  const { engine } = createHarness({ workingDirectory: process.cwd(), runtime });
  const app = render(
    <HarnessApp
      engine={engine}
      runtimeName="copilot-sdk-2.0"
      sandboxKind="local"
      fullScreen={true}
      interactiveLoop={true}
      runOptions={{
        workingDirectory: process.cwd(),
        task: "Verificar se está tudo ok",
        workflowId: "quick-fix",
        autoApprove: true,
      }}
    />,
  );
  try {
    await vi.waitFor(() => expect(app.stdout.listenerCount("resize")).toBeGreaterThan(0));
    Object.defineProperties(app.stdout, { rows: { value: 36, configurable: true }, columns: { value: 110, configurable: true } });
    app.stdout.emit("resize");

    const doneFrame = await waitForFrame(
      app.lastFrame,
      (f) => f.includes("CONCLUÍDO") && f.includes("0,045 AI credits") && f.split("\n").length === 35,
    );
    expect(doneFrame).toContain("⚡ 0,045 AI credits");
    expect(doneFrame.split("\n").length).toBe(35);
    // Clean grouped feed keeps collapsed stages concise instead of flooding with raw tool lines
    expect(doneFrame).toContain("1-8 / 8");

    // Expand details drawer via Ctrl+D to verify detailed session usage breakdown
    app.stdin.write("\x04");
    const detailsFrame = await waitForFrame(
      app.lastFrame,
      (f) => f.includes("Consumo da sessão:") && f.includes("3 chamadas"),
    );
    expect(detailsFrame).toContain("0,045 AI credits");
    for (const [columns, rows] of [[160, 45], [80, 24]] as const) {
      Object.defineProperties(app.stdout, { rows: { value: rows }, columns: { value: columns } });
      app.stdout.emit("resize");
      const frame = await waitForFrame(app.lastFrame, (f) => f.split("\n").length === rows - 1);
      checkViewport(frame, columns, rows);
      expect(frame).toContain("3 chamadas");
      expect(frame).toContain("saída 450");
      expect(frame).toContain("[Esc] Sair");
    }
    app.stdin.write("\t");
    const artifacts = await waitForFrame(app.lastFrame, (f) => f.includes("linhas 1-"));
    checkViewport(artifacts, 80, 24);
    expect(artifacts).toContain("[Esc] Sair");
    app.stdin.write("segunda tarefa");
    app.stdin.write("\r");
    const second = await waitForFrame(app.lastFrame, (f) => f.includes("CONCLUÍDO") && f.includes("0,090 AI credits"));
    checkViewport(second, 80, 24);
    expect(second).toContain("⚡ 0,090 AI credits");
    expect(second).toContain("6 chamadas");
  } finally {
    app.unmount();
  }
});

it("mantém o fim da transmissão, os detalhes e o rodapé após reduzir para 80×24", async () => {
  const release = Promise.withResolvers<void>();
  const runtime = new MockAgentRuntime({ scripts: {
    implement: async (request) => {
      request.emit({ type: "agent.delta", stageId: request.stageId, agentId: request.agent.id,
        timestamp: new Date().toISOString(), content: "saída longa 界\n".repeat(100) + "FIM" });
      await release.promise;
      return { output: "pronto" };
    },
  } });
  const { engine } = createHarness({ workingDirectory: process.cwd(), runtime });
  const app = render(<HarnessApp engine={engine} runtimeName="mock" sandboxKind="local" interactiveLoop fullScreen
    runOptions={{ workingDirectory: process.cwd(), task: "teste", workflowId: "quick-fix", autoApprove: true }} />);
  try {
    await waitForFrame(app.lastFrame, (f) => f.includes("FIM"));
    app.stdin.write("\x04");
    for (const [columns, rows] of [[160, 45], [80, 24]] as const) {
      Object.defineProperties(app.stdout, { rows: { value: rows, configurable: true }, columns: { value: columns, configurable: true } });
      app.stdout.emit("resize");
      const frame = await waitForFrame(app.lastFrame, (f) => f.split("\n").length === rows - 1);
      checkViewport(frame, columns, rows);
      expect(frame).toContain("FIM▌");
      expect(frame).toContain("Consumo da sessão");
      expect(frame).toContain("[Ctrl+C] Sair");
    }
  } finally {
    release.resolve();
    app.unmount();
  }
});

it("agrupa chamadas de tools por agente (accordion inline) e abre a modal do agente com janela de contexto por teclado e clique", async () => {
  const runtime = new MockAgentRuntime({
    scripts: {
      implement: {
        tools: [
          {
            name: "view",
            args: { path: `${process.cwd()}/src/tui/App.tsx`, view_range: [1, 80] },
            durationMs: 18,
            resultSummary: "80 linhas lidas",
          },
          {
            name: "edit",
            args: {
              path: `${process.cwd()}/src/tui/App.tsx`,
              old_str: "const a = 1;",
              new_str: "const a = 2;\nconst b = 3;",
            },
            durationMs: 42,
            fileEdits: [{ kind: "edit", path: `${process.cwd()}/src/tui/App.tsx` }],
            detailedOutput: "@@ -1,1 +1,2 @@\n-const a = 1;\n+const a = 2;\n+const b = 3;",
          },
          {
            name: "bash",
            displayCommand: "npm test",
            durationMs: 1200,
            detailedOutput: "✓ 75 testes passaram",
          },
        ],
        contextWindow: {
          currentTokens: 48_200,
          tokenLimit: 200_000,
          systemTokens: 4_100,
          toolDefinitionsTokens: 12_800,
          conversationTokens: 31_300,
          messagesLength: 14,
        },
        aiCredits: 0.024,
        inputTokens: 48_200,
        outputTokens: 2_400,
        output: "## Resumo\nImplementação concluída com sucesso.",
      },
      test: {
        tools: [
          { name: "bash", displayCommand: "npx vitest run", durationMs: 850, resultSummary: "ok" },
        ],
        contextWindow: {
          currentTokens: 18_000,
          tokenLimit: 200_000,
          messagesLength: 6,
        },
        output: "Todos os testes passaram.",
      },
      review: {
        tools: [],
        output: "Revisão aprovada.",
      },
    },
  });

  const { engine } = createHarness({ workingDirectory: process.cwd(), runtime });
  const app = render(
    <HarnessApp
      engine={engine}
      runtimeName="copilot-sdk-2.0"
      sandboxKind="local"
      fullScreen={true}
      interactiveLoop={true}
      runOptions={{
        workingDirectory: process.cwd(),
        task: "Refatorar feed da TUI",
        workflowId: "quick-fix",
        autoApprove: true,
      }}
    />,
  );
  const wait = (pred: (f: string) => boolean) => waitForFrame(app.lastFrame, pred);

  try {
    await vi.waitFor(() => expect(app.stdout.listenerCount("resize")).toBeGreaterThan(0));
    Object.defineProperties(app.stdout, {
      rows: { value: 30, configurable: true },
      columns: { value: 110, configurable: true },
    });
    app.stdout.emit("resize");

    // 1. Default collapsed view: clean summary per agent, no raw JSON tool spam
    const collapsed = await wait((f) => f.includes("CONCLUÍDO") && f.includes("[24% ctx]"));
    checkViewport(collapsed, 110, 30);
    expect(collapsed).toContain("Aplicar Correção · developer");
    expect(collapsed).toContain("3 ações (1 leitura, 1 edição, 1 cmd)");
    expect(collapsed).not.toContain("old_str");
    expect(collapsed).not.toContain("view_range");

    // 2. Click on first stage row (row 11 in full-screen) to expand inline accordion
    //    Ensure SGR mouse bytes never leak into composer input.
    app.stdin.write("\x1b[<0;20;11M\x1b[<0;20;11m");
    const expanded = await wait(
      (f) => f.includes("leu") && f.includes("src/tui/App.tsx (L1-80)") && f.includes("editou") && f.includes("npm test"),
    );
    checkViewport(expanded, 110, 30);
    expect(expanded).not.toContain("[<0;");

    // 3. Click on the expanded "editou" tool row (row 13 = row 11 stage + row 12 view + row 13 edit)
    app.stdin.write("\x1b[<0;20;13M");
    const toolPreview = await wait((f) => f.includes("arquivos: src/tui/App.tsx (edit)") && f.includes("[Ctrl+O] abrir saída completa"));
    checkViewport(toolPreview, 110, 30);

    // 4. Click on stage in the top StagePipeline stepper (row 5, col 10 -> "Aplicar Correção") to open Agent Modal
    app.stdin.write("\x1b[<0;10;5M");
    const modalOverview = await wait(
      (f) => f.includes("Agente · Aplicar Correção (developer)") && f.includes("Janela de Contexto") && f.includes("48,2k / 200,0k tokens"),
    );
    checkViewport(modalOverview, 110, 30);
    expect(modalOverview).toContain("24%");
    expect(modalOverview).toContain("Sistema 4,1k");
    expect(modalOverview).toContain("Tools 12,8k");
    expect(modalOverview).toContain("Conversa/resultados 31,3k");
    expect(modalOverview).toContain("src/tui/App.tsx (edit)");

    // 5. Resize to 80x24 while modal is open — must stay strictly inside viewport
    Object.defineProperties(app.stdout, { rows: { value: 24, configurable: true }, columns: { value: 80, configurable: true } });
    app.stdout.emit("resize");
    const compactModal = await wait((f) => f.split("\n").length === 23 && f.includes("Janela de Contexto"));
    checkViewport(compactModal, 80, 24);

    // Restore 110x30 and switch to Ações tab via keyboard ('2') and expand a tool
    Object.defineProperties(app.stdout, { rows: { value: 30, configurable: true }, columns: { value: 110, configurable: true } });
    app.stdout.emit("resize");
    await wait((f) => f.split("\n").length === 29);

    app.stdin.write("2");
    const actionsTab = await wait((f) => f.includes("Ações (3)") && f.includes("npm test"));
    checkViewport(actionsTab, 110, 30);

    // Move to second tool (edit) and expand with Enter to inspect full diff
    app.stdin.write("\x1b[B");
    app.stdin.write("\r");
    const expandedModalTool = await wait((f) => f.includes("+const b = 3;"));
    checkViewport(expandedModalTool, 110, 30);

    // Switch to Saída tab via mouse click on tab bar (topRow=4 -> tabBar is row 6, x=42)
    app.stdin.write("\x1b[<0;42;6M");
    const outputTab = await wait((f) => f.includes("Implementação concluída com sucesso."));
    checkViewport(outputTab, 110, 30);

    // Close modal with Esc, scroll up with mouse wheel, toggle mouse with Ctrl+T, and reopen via Ctrl+O
    app.stdin.write("\x1b");
    await wait((f) => f.includes("Verificar Correção · tester") && f.includes("Mouse:on"));
    app.stdin.write("\x1b[<64;20;15M");
    await wait((f) => f.includes("Aplicar Correção · developer") && f.includes("1-13 / 16"));
    app.stdin.write("\x14");
    await wait((f) => f.includes("Mouse:off"));
    app.stdin.write("\x0f");
    const reopenedViaShortcut = await wait((f) => f.includes("Agente · Aplicar Correção (developer)") && f.includes("Ações (3)"));
    checkViewport(reopenedViaShortcut, 110, 30);
  } finally {
    app.unmount();
  }
});

it.each([true, false])("acerta badge, abas e linha após detalhes e rolagem (fullScreen=%s)", async (fullScreen) => {
  const { engine } = createHarness({ workingDirectory: process.cwd(), runtime: new MockAgentRuntime({ scripts: { implement: { output: "## resultado" } } }) });
  const subscribe = vi.spyOn(engine, "subscribe");
  const catalog = Promise.withResolvers<Array<{id: string; name: string; maxContextWindowTokens: number}>>();
  const app = render(<HarnessApp engine={engine} runtimeName="mock" sandboxKind="local" interactiveLoop
    fullScreen={fullScreen} loadModels={() => catalog.promise}
    runOptions={{ workingDirectory: process.cwd(), task: "teste", workflowId: "quick-fix", autoApprove: true }} />);
  const wait = (text: string) => waitForFrame(app.lastFrame, (f) => f.includes(text));
  const click = (frame: string, label: string) => {
    const lines = frame.split("\n");
    const index = lines.findIndex((line) => line.includes(label));
    expect(index, frame).toBeGreaterThanOrEqual(0);
    const line = lines[index]!;
    const x = stringWidth(line.slice(0, line.indexOf(label))) + 1;
    app.stdin.write(`\x1b[<0;${x};${index + 1}M`);
  };
  try {
    await wait("CONCLUÍDO");
    Object.defineProperties(app.stdout, { rows: { value: 36, configurable: true }, columns: { value: 115, configurable: true } });
    app.stdout.emit("resize");
    if (!fullScreen) app.stdin.write("\x14");
    await wait("Mouse:on");
    const emit = subscribe.mock.calls[0]![0];
    const common = { stageId: "implement", agentId: "developer", timestamp: new Date().toISOString() };
    const usage = { ...common, type: "usage.recorded", usageId: "u", sourceSessionId: "main",
      model: "custom", inputTokens: 2500, outputTokens: 0, reasoningTokens: 0, cacheReadTokens: 0,
      aiCredits: 0.1, aiCreditsStatus: "complete" } as const;
    emit(usage);
    emit(usage);
    emit({ ...usage, sourceSessionId: "child", agentId: "child", inputTokens: 9000, model: "child" });
    emit({ ...common, type: "context.updated", agentId: "child", currentTokens: 9900, tokenLimit: 10000 });
    for (const id of ["one", "two"]) emit({ ...common, type: "subagent.started", agentName: "worker", displayName: id, toolCallId: id });
    emit({ ...common, type: "subagent.completed", agentName: "worker", toolCallId: "two", success: false });
    catalog.resolve([{ id: "custom", name: "Custom", maxContextWindowTokens: 10000 }]);
    const estimated = await wait("[~25% ctx]");
    expect(estimated).toContain("0,245 AI credits");
    click(estimated, "[Ctrl+D] detalhes");
    const details = await wait("Consumo da sessão:");
    click(details, "[~25% ctx]");
    const overview = await wait("Janela de Contexto");
    expect(overview).toContain("3 chamadas");
    expect(overview).toContain("one (running), two (error)");
    click(overview, "[3] Saída");
    await wait("##");
    app.stdin.write("\x1b");
    const feed = await wait("Consumo da sessão:");
    click(feed, "Aplicar Correção · developer");
    await wait("Nenhuma chamada de ferramenta");
    Object.defineProperties(app.stdout, { rows: { value: 24 }, columns: { value: 80 } });
    app.stdout.emit("resize");
    const compact = await waitForFrame(app.lastFrame, (f) => f.split("\n").length === 23 && f.includes("[~25% ctx]"));
    checkViewport(compact, 80, 24);
    expect(compact).toContain("pausado");
    click(compact, "[~25% ctx]");
    checkViewport(await wait("Janela de Contexto"), 80, 24);
  } finally {
    app.unmount();
  }
});

it("mantém o erro, o feed e a ação selecionada ao navegar em terminal pequeno", async () => {
  const runtime = new MockAgentRuntime({ scripts: {
    implement: {
      status: "failed", error: "erro visível", output: "falhou",
      tools: [
        { name: "bash", displayCommand: "primeiro", detailedOutput: "detalhe\n".repeat(55) + "fim da saída" },
        { name: "bash", displayCommand: "seguinte" },
      ],
      contextWindow: { currentTokens: 20, tokenLimit: 100 },
    },
  } });
  const { engine } = createHarness({ workingDirectory: process.cwd(), runtime });
  const app = render(<HarnessApp engine={engine} runtimeName="mock" sandboxKind="local" interactiveLoop fullScreen
    runOptions={{ workingDirectory: process.cwd(), task: "teste", workflowId: "quick-fix", autoApprove: true }} />);
  try {
    await waitForFrame(app.lastFrame, (f) => f.includes("Execução encerrada"));
    Object.defineProperties(app.stdout, { rows: { value: 24, configurable: true }, columns: { value: 80, configurable: true } });
    app.stdout.emit("resize");
    app.stdin.write("\x04");
    app.stdin.write("\x1b[A");
    const feed = await waitForFrame(app.lastFrame, (f) => f.includes("[20% ctx]") && f.includes("Consumo da sessão:"));
    checkViewport(feed, 80, 24);
    expect(feed).toContain("Erro: erro visível");
    const row = feed.split("\n").findIndex((line) => line.includes("[20% ctx]"));
    app.stdin.write(`\x1b[<0;10;${row + 1}M`);
    await waitForFrame(app.lastFrame, (f) => f.includes("▾"));
    app.stdin.write("\x0f");
    await waitForFrame(app.lastFrame, (f) => f.includes("Janela de Contexto"));
    app.stdin.write("2");
    await waitForFrame(app.lastFrame, (f) => f.includes("primeiro"));
    app.stdin.write("\r");
    await waitForFrame(app.lastFrame, (f) => f.includes("detalhe"));
    app.stdin.write("\x1b[B");
    const actions = await waitForFrame(app.lastFrame, (f) => f.includes("seguinte") && f.includes("fim da saída"));
    checkViewport(actions, 80, 24);
    Object.defineProperties(app.stdout, { rows: { value: 18 }, columns: { value: 60 } });
    app.stdout.emit("resize");
    checkViewport(await waitForFrame(app.lastFrame, (f) => f.split("\n").length === 17 && f.includes("seguinte")), 60, 18);
  } finally {
    app.unmount();
  }
});

it("mostra artefatos a 80x24 e só usa os parâmetros de retomada na primeira execução", async () => {
  const workingDirectory = await mkdtemp(path.join(os.tmpdir(), "devx-ui-"));
  const runtime = new MockAgentRuntime();
  const { engine } = createHarness({ workingDirectory, runtime });
  const run = vi.spyOn(engine, "run");
  const app = render(<HarnessApp engine={engine} runtimeName="mock" sandboxKind="local" interactiveLoop fullScreen
    availableWorkflows={[{ id: "sdd", name: "SDD", complexities: ["standard"], stageCount: 6 }]}
    runOptions={{ workingDirectory, workflowId: "sdd", fromStage: "review", initialArtifacts: {
      spec: { content: "## Objetivo\nPreload visível\n## Requisitos\n## Critérios de Aceite" },
      implementation: { content: "Pronto" }, test_report: { content: "OK" },
    } }} />);
  const wait = (text: string) => waitForFrame(app.lastFrame, (frame) => frame.includes(text));
  try {
    await vi.waitFor(() => expect(app.stdout.listenerCount("resize")).toBeGreaterThan(0));
    Object.defineProperties(app.stdout, { rows: { value: 24 }, columns: { value: 80 } });
    app.stdout.emit("resize");
    const compose = await waitForFrame(app.lastFrame, (frame) => frame.includes("Iniciar em: review") && frame.split("\n").length === 23);
    checkViewport(compose, 80, 24);
    expect(compose).toContain("Artefatos pré-carregados");
    expect(compose).toContain("[Esc] Sair");
    app.stdin.write("retomar");
    app.stdin.write("\r");
    const gate = await wait("review.md");
    checkViewport(gate, 80, 24);
    expect(gate).toContain("[a/Enter] Aprovar");
    await writeFile(path.join(workingDirectory, ".devx/specs/retomar/review.md"), "Revisão editada");
    app.stdin.write("\r");
    await wait("CONCLUÍDO");
    app.stdin.write("\t");
    const artifacts = await wait("Preload visível");
    checkViewport(artifacts, 80, 24);
    expect(artifacts).not.toMatch(/tentativa #0|Etapa pulada/);
    app.stdin.write("\x1b[6~");
    app.stdin.write("\x1b[6~");
    await wait("Revisão editada");
    app.stdin.write("outra");
    app.stdin.write("\r");
    checkViewport(await wait("spec.md"), 80, 24);
    expect(run.mock.calls[1]?.[0].initialArtifacts).toBeUndefined();
    expect(run.mock.calls[1]?.[0].fromStage).toBeUndefined();
    expect(runtime.calls.map((c) => c.stageId)).toEqual(["review", "spec"]);
    app.stdin.write("q");
    await wait("ABORTADO");
  } finally {
    app.unmount();
    await rm(workingDirectory, { recursive: true, force: true });
  }
});

it("abre o accordion e a modal de script a 80x24 sem publicar stdout na aba Artefatos", async () => {
  const workingDirectory = await mkdtemp(path.join(os.tmpdir(), "devx-script-ui-"));
  try {
    await writeFile(path.join(workingDirectory, "local.toml"), `
id = "local"
name = "Local"
description = "Local"
[routing]
complexities = ["simple"]
[[stages]]
id = "check"
kind = "script"
title = "Verificar"
command = ["node", "check.mjs"]
`);
    const { engine } = createHarness({ workingDirectory, mock: true, workflowDirs: [workingDirectory] });
    const app = render(<HarnessApp engine={engine} runtimeName="mock" sandboxKind="local" interactiveLoop fullScreen
      runOptions={{ workingDirectory, task: "teste", workflowId: "local", initialArtifacts: { seed: { content: "SEED_APPROVED" } }, autoApprove: true }} />);
    const wait = (text: string) => waitForFrame(app.lastFrame, f => f.includes(text) && f.split("\n").length === 23);
    try {
      await vi.waitFor(() => expect(app.stdout.listenerCount("resize")).toBeGreaterThan(0));
      Object.defineProperties(app.stdout, { rows: { value: 24 }, columns: { value: 80 } });
      app.stdout.emit("resize");
      const frame = await wait("[script]");
      checkViewport(frame, 80, 24);
      const row = frame.split("\n").findIndex(line => line.includes("[script]")) + 1;
      app.stdin.write(`\x1b[<0;10;${row}M`);
      const expanded = await wait("node check.mjs");
      checkViewport(expanded, 80, 24);
      const badge = expanded.split("\n").find(line => line.includes("[script]"))!;
      const column = stringWidth(badge.split("[script]")[0]!) + 2;
      app.stdin.write(`\x1b[<0;${column};${row}M`);
      const modal = await wait("Script · Verificar");
      checkViewport(modal, 80, 24);
      expect(modal).toContain("sem chamada LLM");
      expect(modal).not.toContain("Janela de Contexto");
      app.stdin.write("\x1b");
      await wait("[script]");
      app.stdin.write("\t");
      const artifacts = await wait("SEED_APPROVED");
      checkViewport(artifacts, 80, 24);
      expect(artifacts).not.toContain("[mock-script]");
    } finally { app.unmount(); }
  } finally { await rm(workingDirectory, { recursive: true, force: true }); }
});

it("quebra a lista de tools customizadas na modal de agente a 80x24", async () => {
  const record = createStageRunRecord({
    stageId: "work", stageTitle: "Executar", agentId: "worker", attempt: 1, gate: "none",
    requiredSkills: [], optionalSkills: [], customTools: ["lookup", "a".repeat(96), "outra"],
  });
  const app = render(<AgentModal stageRun={record} maxContentLines={16} onClose={() => {}} />);
  try {
    await vi.waitFor(() => expect(app.stdout.listenerCount("resize")).toBeGreaterThan(0));
    Object.defineProperties(app.stdout, { rows: { value: 24 }, columns: { value: 80 } });
    app.stdout.emit("resize");
    const frame = await waitForFrame(app.lastFrame, f => f.includes("Tools customizadas") && f.includes("outra") && stringWidth(f.split("\n")[1]!) === 80);
    expect(frame.split("\n").length).toBeLessThanOrEqual(24);
    expect(frame.split("\n").filter(line => stringWidth(line) > 80)).toEqual([]);
    expect(frame).toContain("Skills exigidas: nenhuma");
  } finally { app.unmount(); }
});

it("mantém a ordem fixa dos workflows e move apenas o destaque com Tab e Shift+Tab", async () => {
  const harness = createHarness({ workingDirectory: process.cwd(), mock: true });
  await Promise.all([
    harness.workflowRegistry.discover(),
    harness.agentRegistry.discover(),
    harness.skillRegistry.discover(),
  ]);
  const workflows = harness.workflowRegistry.list().map((w) => ({
    id: w.id,
    name: w.name,
    complexities: w.routing?.complexities ?? [],
    stageCount: w.stages.length,
    stages: w.stages.map((s) => ({ id: s.id, title: s.title, gate: s.gate })),
  }));
  const app = render(
    <HarnessApp
      engine={harness.engine}
      runOptions={{ workingDirectory: process.cwd() }}
      runtimeName="mock"
      sandboxKind="local"
      availableWorkflows={workflows}
      availableAgentsCount={harness.agentRegistry.listAvailableIds().length}
      availableSkillsCount={harness.skillRegistry.listAvailableIds().length}
      interactiveLoop={true}
    />,
  );
  const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
  const workflowLine = (frame: string) =>
    stripAnsi(frame).split("\n").find((line) => line.includes("Workflow:")) ?? "";
  try {
    Object.defineProperty(app.stdout, "columns", { value: 120, configurable: true });
    app.stdout.emit("resize");
    const initial = await waitForFrame(
      () => app.lastFrame(),
      (f) => workflowLine(f).includes("workflow-author"),
    );
    expect(workflowLine(initial)).toContain("Workflow:  auto  architecture feature quick-fix sdd verify-and-test workflow-author");

    await new Promise((r) => setTimeout(r, 25));

    // Tab move o destaque para o segundo item sem reordenar a lista
    app.stdin.write("\t");
    const afterFirstTab = await waitForFrame(
      () => app.lastFrame(),
      (f) => stripAnsi(f).includes("Workflow selecionado: architecture"),
    );
    expect(workflowLine(afterFirstTab)).toContain("Workflow: auto  architecture  feature quick-fix sdd verify-and-test workflow-author");

    // Novo Tab avança para feature mantendo auto e architecture na frente
    app.stdin.write("\t");
    const afterSecondTab = await waitForFrame(
      () => app.lastFrame(),
      (f) => stripAnsi(f).includes("Workflow selecionado: feature"),
    );
    expect(workflowLine(afterSecondTab)).toContain("Workflow: auto architecture  feature  quick-fix sdd verify-and-test workflow-author");

    // Shift+Tab volta para architecture mantendo a mesma ordem
    app.stdin.write("\x1b[Z");
    const afterShiftTab = await waitForFrame(
      () => app.lastFrame(),
      (f) => stripAnsi(f).includes("Workflow selecionado: architecture"),
    );
    expect(workflowLine(afterShiftTab)).toContain("Workflow: auto  architecture  feature quick-fix sdd verify-and-test workflow-author");

    Object.defineProperties(app.stdout, { rows: { value: 24 }, columns: { value: 80 } });
    app.stdout.emit("resize");
    app.stdin.write("\x1b[Z");
    await waitForFrame(app.lastFrame, f => workflowLine(f).includes(" auto "));
    app.stdin.write("\x1b[Z");
    const compacto = await waitForFrame(app.lastFrame, f => workflowLine(f).includes(" workflow-author "));
    expect(workflowLine(compacto)).toContain("[Tab] trocar");
    expect(stringWidth(workflowLine(compacto))).toBeLessThanOrEqual(80);
  } finally {
    app.unmount();
  }
});

it("mantém só a raiz no stepper e abre as duas modais após gate interno a 80x24", async () => {
  const workingDirectory = await mkdtemp(path.join(os.tmpdir(), "devx-composed-ui-"));
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  try {
    await writeFile(path.join(workingDirectory, "parent.toml"), `
id = "parent"
name = "Pai"
description = "Pai"
[[stages]]
id = "qa"
title = "Validar"
kind = "workflow"
workflow = "child"
`);
    await writeFile(path.join(workingDirectory, "child.toml"), `
id = "child"
name = "Filho"
description = "Filho"
[[stages]]
id = "qa"
title = "Testar"
agent = "tester"
prompt_template = "Teste"
gate = "approval"
[[stages]]
id = "end"
title = "Finalizar"
agent = "tester"
prompt_template = "Fim"
`);
    const runtime = new MockAgentRuntime({ scripts: { end: async () => {
      await pending;
      return { output: "OK" };
    } } });
    const { engine } = createHarness({ workingDirectory, runtime, workflowDirs: [workingDirectory] });
    const app = render(<HarnessApp engine={engine} runtimeName="mock" sandboxKind="local" interactiveLoop fullScreen
      runOptions={{ workingDirectory, task: "teste", workflowId: "parent" }} />);
    const wait = (text: string) => waitForFrame(app.lastFrame, f => f.includes(text) && f.split("\n").length === 23);
    const clickBadge = (frame: string, label: string) => {
      const lines = frame.split("\n");
      const row = lines.findIndex(line => line.includes(label));
      expect(row, frame).toBeGreaterThanOrEqual(0);
      const column = stringWidth(lines[row]!.split("[")[0]!) + 2;
      app.stdin.write(`\x1b[<0;${column};${row + 1}M`);
    };
    try {
      await vi.waitFor(() => expect(app.stdout.listenerCount("resize")).toBeGreaterThan(0));
      Object.defineProperties(app.stdout, { rows: { value: 24 }, columns: { value: 80 } });
      app.stdout.emit("resize");
      const gate = await wait("APROVAÇÃO · Validar › Testar");
      checkViewport(gate, 80, 24);
      app.stdin.write("a");
      const running = await wait("Validar › Finalizar");
      expect(running).not.toContain("? Validar");
      expect(running).toContain("[workflow]");
      expect(running).not.toContain(" → ");
      checkViewport(running, 80, 24);
      clickBadge(running, "[workflow]");
      checkViewport(await wait("Workflow · Validar (child)"), 80, 24);
      app.stdin.write("\x1b");
      clickBadge(await wait("[workflow]"), "Validar › Testar · tester");
      checkViewport(await wait("Agente · Validar › Testar (tester)"), 80, 24);
      app.stdin.write("\x1b");
      finish();
      checkViewport(await wait("CONCLUÍDO"), 80, 24);
    } finally { finish(); app.unmount(); }
  } finally { await rm(workingDirectory, { recursive: true, force: true }); }
});

it("mantém a contagem e o clique nos detalhes a 80×24 e limpa o contexto entre execuções", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "devx-ctx-tui-"));
  const file = path.join(dir, "AGENTS.md");
  await writeFile(file, "Convenções");
  const { engine } = createHarness({ workingDirectory: dir, mock: true });
  const app = render(<HarnessApp engine={engine} runtimeName="mock" sandboxKind="local" interactiveLoop fullScreen
    runOptions={{ workingDirectory: dir, task: "primeiro", workflowId: "quick-fix", autoApprove: true }} />);
  try {
    Object.defineProperties(app.stdout, { rows: { value: 24 }, columns: { value: 80 } });
    app.stdout.emit("resize");
    const frame = await waitForFrame(app.lastFrame, f => f.includes("CONCLUÍDO") && f.includes("1 ctx ·"));
    checkViewport(frame, 80, 24);
    const lines = frame.split("\n");
    const row = lines.findIndex(line => line.includes("[Ctrl+D] detalhes"));
    expect(lines[row]).toContain("1 ctx ·");
    const col = stringWidth(lines[row]!.split("[Ctrl+D]")[0]!) + 1;
    app.stdin.write(`\x1b[<0;${col};${row + 1}M`);
    checkViewport(await waitForFrame(app.lastFrame, f => f.includes("[Ctrl+D] ocultar")), 80, 24);
    await rm(file);
    app.stdin.write("corrigir bug simples");
    app.stdin.write("\r");
    await waitForFrame(app.lastFrame, f => f.includes("CONCLUÍDO") && !f.includes("1 ctx ·"), 5000);
  } finally {
    app.unmount();
    await rm(dir, { recursive: true, force: true });
  }
});

it("mostra as duas lentes a 80×24 e oculta deltas concorrentes", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "devx-par-feed-"));
  const release = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();
  let started = 0;
  const branch = async (req: Parameters<MockAgentRuntime["executeStage"]>[0]) => {
    if (++started === 2) ready.resolve();
    await ready.promise;
    req.emit({ type: "agent.delta", stageId: req.stageId, agentId: req.agent.id,
      timestamp: new Date().toISOString(), content: "NAO_MISTURAR" });
    await release.promise;
    return { output: "parecer" };
  };
  await writeFile(path.join(dir, "lentes.toml"), `
id = "lentes"
name = "Pareceres"
description = "Revisão"
[[stages]]
id = "grupo"
title = "Grupo"
kind = "parallel"
${["cega", "cobertura"].map(id => `
[[stages.branches]]
id = "${id}"
title = "Lente ${id}"
agent = "reviewer"
prompt_template = "Revise"
[[stages.branches.outputs]]
key = "${id}"
`).join("")}`);
  const runtime = new MockAgentRuntime({ scripts: { cega: branch, cobertura: branch } });
  const { engine } = createHarness({ workingDirectory: dir, workflowDirs: [dir], homeDir: dir, runtime });
  const done = Promise.withResolvers<void>();
  const app = render(<HarnessApp engine={engine} runtimeName="mock" sandboxKind="local" fullScreen
    onComplete={() => done.resolve()} runOptions={{ workingDirectory: dir, task: "teste", workflowId: "lentes" }} />);
  try {
    Object.defineProperties(app.stdout, { rows: { value: 24 }, columns: { value: 80 } });
    app.stdout.emit("resize");
    const frame = await waitForFrame(app.lastFrame, f => f.includes("Lente cega") && f.includes("Lente cobertura"));
    checkViewport(frame, 80, 24);
    expect(frame).not.toContain("NAO_MISTURAR");
    expect(frame).toContain("[parallel]");
    release.resolve();
    await done.promise;
  } finally {
    release.resolve();
    app.unmount();
    await rm(dir, { recursive: true, force: true });
  }
});

it("exibe todas as etapas de workflows longos em múltiplas linhas e permite rolar em 80×24", async () => {
  const { engine } = createHarness({ workingDirectory: process.cwd(), mock: true });
  const longStages = [
    { id: "s1", title: "Entender e desenhar", gate: "none" as const },
    { id: "s2", title: "Conferir se o desenho permite construir", gate: "none" as const, optional: true },
    { id: "s3", title: "Aprovar o desenho após a checagem do construtor", gate: "approval" as const },
    { id: "s4", title: "Planejar entregas testáveis", gate: "approval" as const },
    { id: "s5", title: "Registrar baseline do repositório", gate: "none" as const },
    { id: "s6", title: "Implementar por TDD e registrar evidências", gate: "none" as const },
    { id: "s7", title: "Verificar implementação independentemente", gate: "none" as const },
    { id: "s8", title: "Coletar diff verificável pós-testes", gate: "none" as const },
    { id: "s9", title: "Revisar diff, impacto e aderência", gate: "none" as const },
    { id: "s10", title: "Preparar entrega preservando a branch", gate: "approval" as const },
  ];
  const app = render(
    <HarnessApp
      engine={engine}
      runtimeName="mock"
      sandboxKind="local"
      fullScreen={true}
      interactiveLoop={true}
      runOptions={{ workingDirectory: process.cwd(), workflowId: "superpowers-devx" }}
      availableWorkflows={[
        {
          id: "superpowers-devx",
          name: "Superpowers DevX",
          complexities: [],
          stageCount: longStages.length,
          stages: longStages,
        },
        {
          id: "curto",
          name: "Curto",
          complexities: ["simple"],
          stageCount: 1,
          stages: [{ id: "only", title: "Etapa única", gate: "none" }],
        },
      ]}
    />,
  );
  try {
    Object.defineProperties(app.stdout, {
      rows: { value: 40, configurable: true },
      columns: { value: 150, configurable: true },
    });
    app.stdout.emit("resize");

    const wide = await waitForFrame(
      app.lastFrame,
      (f) => f.includes("1. Entender e desenhar") && f.includes("10. Preparar entrega preservando a branch"),
    );
    checkViewport(wide, 150, 40);
    expect(wide).toContain("6. Implementar por TDD e registrar evidências");
    expect(wide).not.toContain("[↑/↓] rolar");

    // Em terminal pequeno (80x24), mantém o viewport intacto e rola até a etapa 10 com ↓/PageDown
    Object.defineProperties(app.stdout, {
      rows: { value: 24, configurable: true },
      columns: { value: 80, configurable: true },
    });
    app.stdout.emit("resize");

    const compactTop = await waitForFrame(
      app.lastFrame,
      (f) => f.includes("1. Entender e desenhar") && f.includes("[↑/↓] rolar"),
    );
    checkViewport(compactTop, 80, 24);

    await new Promise((r) => setTimeout(r, 25));
    // Uma linha visível por página, sem saltar etapas intermediárias.
    for (const stage of longStages.slice(1)) {
      app.stdin.write("\x1b[6~");
      await waitForFrame(app.lastFrame, f => f.includes(stage.title));
    }
    const compactBottom = await waitForFrame(
      app.lastFrame,
      (f) => f.includes("10. Preparar entrega preservando a branch"),
    );
    checkViewport(compactBottom, 80, 24);
  } finally {
    app.unmount();
  }
});

function renderLongCompose(fullScreen = true, overrides = false) {
  const { engine } = createHarness({ workingDirectory: process.cwd(), mock: true });
  const stages = Array.from({ length: 10 }, (_, i) => ({
    id: `s${i + 1}`, title: `Fase ${i + 1} de desenvolvimento e verificação`, gate: "approval" as const,
    optional: i === 1,
  }));
  return render(<HarnessApp engine={engine} runtimeName="mock" sandboxKind="local" interactiveLoop
    fullScreen={fullScreen}
    runOptions={{ workingDirectory: process.cwd(), workflowId: "longo",
      agentModelOverrides: overrides ? { developer: "modelo" } : undefined }}
    availableWorkflows={[
      { id: "longo", name: "Longo", complexities: [], stageCount: stages.length, stages },
      { id: "curto", name: "Curto", complexities: [], stageCount: 1,
        stages: [{ id: "only", title: "Etapa única", gate: "none" }] },
    ]} />);
}

function resizeCompose(app: ReturnType<typeof renderLongCompose>, columns: number, rows: number) {
  Object.defineProperties(app.stdout, {
    rows: { value: rows, configurable: true },
    columns: { value: columns, configurable: true },
  });
  app.stdout.emit("resize");
}

it.each([44, 46])("preserva etapa e aviso em linhas distintas a %i×24", async columns => {
  const app = renderLongCompose();
  try {
    resizeCompose(app, columns, 24);
    const top = await waitForFrame(app.lastFrame, f => f.includes("Mostrando etapa 1 de 10"));
    checkViewport(top, columns, 24);
    expect(top).toMatch(/1\. Fase 1 .*\n.*Mostrando etapa 1/);
    app.stdin.write("\x1b[B");
    checkViewport(await waitForFrame(app.lastFrame, f => f.includes("verificação [aprovação]")), columns, 24);
  } finally { app.unmount(); }
});

it("compacta margens fora de tela cheia e preserva o indicador com overrides", async () => {
  for (const fullScreen of [false, true]) {
    const app = renderLongCompose(fullScreen, fullScreen);
    try {
      resizeCompose(app, 80, 24);
      const top = await waitForFrame(app.lastFrame, f => f.includes(fullScreen ? "[↑/↓] 1–1/10" : "[↑/↓] rolar"));
      checkViewport(top, 80, 24);
      expect(top).toContain("1. Fase 1");
      expect(top).toContain("[Esc] Sair");
      if (fullScreen) expect(top).toContain("developer=modelo");
    } finally { app.unmount(); }
  }
});

it("rola pela página visível, roda e setas, limita no resize e reinicia com Tab", async () => {
  const app = renderLongCompose();
  const wait = (label: string) => waitForFrame(app.lastFrame, f => f.includes(label));
  try {
    resizeCompose(app, 80, 24);
    await wait("Mostrando etapa 1 de 10");
    app.stdin.write("\x1b[6~");
    await wait("Mostrando etapa 2 de 10");
    app.stdin.write("\x1b[<65;5;17M");
    await wait("Mostrando etapa 3 de 10");
    app.stdin.write("\x1b[<64;5;17M");
    await wait("Mostrando etapa 2 de 10");
    for (let i = 3; i <= 10; i++) {
      app.stdin.write("\x1b[B");
      await wait(`Mostrando etapa ${i} de 10`);
    }
    resizeCompose(app, 80, 28);
    checkViewport(await wait("Mostrando etapas 6–10"), 80, 28);
    app.stdin.write("\x1b[A");
    await wait("Mostrando etapas 5–9");
    app.stdin.write("\x1b[5~");
    await wait("Mostrando etapas 1–5");
    app.stdin.write("\x1b[6~");
    await wait("Mostrando etapas 6–10");
    app.stdin.write("\t");
    await wait("Etapa única");
    app.stdin.write("\x1b[Z");
    await wait("Mostrando etapas 1–5");
  } finally { app.unmount(); }
});

it("abre a etapa correta pelo stepper e pela primeira linha deslocada dos detalhes", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "devx-details-"));
  try {
    const definitions = Array.from({ length: 10 }, (_, i) => `
[[stages]]
id = "s${i + 1}"
title = "Entrega número ${i + 1}"
agent = "developer"
prompt_template = "Implementar"
`).join("");
    await writeFile(path.join(dir, "longo.toml"), `id = "longo"
name = "Longo"
description = "Workflow de teste"
${definitions}`);
    const { engine } = createHarness({ workingDirectory: dir, runtime: new MockAgentRuntime(), workflowDirs: [dir] });
    const app = render(<HarnessApp engine={engine} runtimeName="mock" sandboxKind="local" interactiveLoop fullScreen
      runOptions={{ workingDirectory: dir, task: "teste", workflowId: "longo", autoApprove: true }} />);
    const wait = (text: string) => waitForFrame(app.lastFrame, f => f.includes(text));
    try {
      resizeCompose(app, 80, 24);
      const stepper = (await wait("CONCLUÍDO")).split("\n")[4]!;
      expect(stepper).toContain("… ");
      expect(stepper).toContain("Entrega número 10");
      app.stdin.write(`\x1b[<0;${stringWidth(stepper.split("Entrega número 10")[0]!) + 1};5M`);
      await wait("Agente · Entrega número 10");
      app.stdin.write("\x1b");
      await wait("[Ctrl+D] detalhes");
      app.stdin.write("\x04");
      const drawer = await wait("[Ctrl+D] ocultar");
      checkViewport(drawer, 80, 24);
      const first = drawer.split("\n")[6]!.match(/Entrega número (\d+)/);
      expect(Number(first?.[1])).toBeGreaterThan(1);
      app.stdin.write("\x1b[<0;8;7M");
      await wait(`Agente · ${first![0]} (developer)`);
    } finally { app.unmount(); }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it("mantém a tarefa e a rolagem quando nem os cartões compactos cabem", async () => {
  const app = renderLongCompose();
  try {
    resizeCompose(app, 44, 12);
    const frame = await waitForFrame(app.lastFrame, f => f.includes("[Tab] longo"));
    checkViewport(frame, 44, 12);
    expect(frame).toContain("1. Fase 1");
    expect(frame).toContain("Mostrando");
    app.stdin.write("\x1b[B");
    await waitForFrame(app.lastFrame, f => !f.includes("1. Fase 1") && f.includes("verificação"));
  } finally { app.unmount(); }
});

it("mantém a leitura pausada e volta a seguir o final com mouse, PgDn ou End", async () => {
  const { engine } = createHarness({ workingDirectory: process.cwd(), runtime: new MockAgentRuntime() });
  const subscribe = vi.spyOn(engine, "subscribe");
  const app = render(<HarnessApp engine={engine} runtimeName="mock" sandboxKind="local" interactiveLoop fullScreen
    runOptions={{ workingDirectory: process.cwd(), task: "teste", workflowId: "quick-fix", autoApprove: true }} />);
  const wait = (text: string) => waitForFrame(app.lastFrame, frame => frame.includes(text));
  try {
    await wait("CONCLUÍDO");
    Object.defineProperties(app.stdout, { rows: { value: 24 }, columns: { value: 80 } });
    app.stdout.emit("resize");
    const emit = subscribe.mock.calls[0]![0];
    const append = (n: number) => emit({ type: "runtime.warning", timestamp: new Date().toISOString(), message: `Linha-${n}!` });
    app.stdin.write("\x1b[A");
    for (let i = 1; i <= 18; i++) append(i);
    await wait("Linha-18!");
    app.stdin.write("\x1b[<64;5;12M");
    const paused = await wait("pausado");
    append(19);
    const updated = await wait("↓ 4");
    expect(updated.match(/Linha-\d+!/g)).toEqual(paused.match(/Linha-\d+!/g));
    app.stdin.write("\x1b[<65;5;12M");
    app.stdin.write("\x1b[<65;5;12M");
    await wait("Linha-19!");
    append(20);
    expect(await wait("Linha-20!")).not.toContain("pausado");
    for (const key of ["\x1b[6~", "\x1b[F"]) {
      app.stdin.write("\x1b[5~");
      await wait("pausado");
      app.stdin.write(key);
      expect(await wait("Linha-20!")).not.toContain("pausado");
    }
  } finally {
    app.unmount();
  }
});
