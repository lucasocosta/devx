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
          complexities: w.routing.complexities,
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
      expect(injectedFrame).toContain("injetado");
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
          complexities: w.routing.complexities,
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
        (f) => f.includes("claude-sonnet-4.5") && f.includes("salvo em .devx/config.toml"),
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

it("restaura o modelo global após remover o padrão local", async () => {
  const { engine } = createHarness({ workingDirectory: process.cwd(), mock: true });
  const save = vi.fn(async () => ({ defaultModel: "global" }));
  const app = render(<HarnessApp engine={engine} runtimeName="mock" sandboxKind="local"
    runOptions={{ workingDirectory: process.cwd(), defaultModel: "local" }}
    availableModels={[{ id: "local", name: "Local" }]} onSaveDefaultModel={save} />);
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    app.stdin.write("\x10");
    await waitForFrame(app.lastFrame, (f) => f.includes("Selecionar Modelo"));
    await new Promise<void>((resolve) => setImmediate(resolve));
    app.stdin.write("\x1b[A");
    app.stdin.write("\r");
    await waitForFrame(app.lastFrame, (f) => f.includes("Modelo: global"));
    expect(save).toHaveBeenCalledWith(null);
  } finally {
    app.unmount();
  }
});

it("seleciona effort sem auto duplicado e avança com Enter em duas aprovações a 80x24", async () => {
  const runtime = new MockAgentRuntime({ scripts: { plan: { output: "界".repeat(900) + " FIM" } } });
  const { engine } = createHarness({ workingDirectory: process.cwd(), runtime });
  const save = vi.fn(async () => {});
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
    app.stdin.write("r");
    checkViewport(await wait("Enter envia · Esc cancela"), 80, 24);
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
    // In 36-row full-screen mode, ActivityFeed expands beyond the old 12-row cap
    expect(doneFrame).toContain("1-16 / 16");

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
