import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import React from "react";
import stringWidth from "string-width";
import { render } from "ink-testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GitWorktreeSandbox,
  MockAgentRuntime,
  SessionStore,
  createHarness,
  createEmptyUsageMetrics,
  buildResumePlan,
  type SessionRecord,
  type WorkflowRunState,
} from "../../src/index.js";
import { HarnessApp } from "../../src/tui/App.js";
import { waitForFrame, waitForKeyboard } from "./wait.js";

function checkViewport(frame: string, columns: number, rows: number) {
  const lines = frame.split("\n");
  expect(lines).toHaveLength(rows - 1);
  expect(lines.filter((line) => stringWidth(line) > columns)).toEqual([]);
}

let tmpHome: string;
let projectDir: string;

beforeEach(async () => {
  tmpHome = await mkdtemp(path.join(os.tmpdir(), "devx-tui-hist-home-"));
  projectDir = await mkdtemp(path.join(os.tmpdir(), "devx-tui-hist-proj-"));
});

afterEach(async () => {
  await rm(tmpHome, { recursive: true, force: true });
  await rm(projectDir, { recursive: true, force: true });
});

describe("TUI Session History modal, inspection, metrics, and resume", () => {
  it("opens history via Ctrl+L, switches to metrics tab, inspects a past session and opens AgentModal", async () => {
    const store = new SessionStore({ homeDir: tmpHome });
    const pastSession: SessionRecord = {
      version: 1,
      runId: "run-hist0001",
      projectContextSources: [{
        relativePath: "AGENTS.md", chars: 50, originalChars: 50, truncated: false, origin: "auto",
      }],
      workingDirectory: projectDir,
      task: "Refatorar camada de autenticação",
      workflowId: "feature",
      workflowName: "Entrega de Funcionalidade",
      complexity: "standard",
      runtimeName: "copilot-sdk",
      simulated: false,
      sandboxKind: "local",
      status: "completed",
      startedAt: "2026-12-18T14:00:00.000Z",
      finishedAt: "2026-12-18T14:02:00.000Z",
      durationMs: 120_000,
      usage: {
        aiCredits: 0.18,
        aiCreditsReportedCalls: 3,
        aiCreditsStatus: "complete",
        premiumCost: 0,
        inputTokens: 4200,
        outputTokens: 1100,
        cacheReadTokens: 800,
        reasoningTokens: 0,
        calls: 3,
      },
      modelsUsed: ["claude-sonnet-4.5"],
      usageByModel: {
        "claude-sonnet-4.5": {
          aiCredits: 0.18,
          aiCreditsReportedCalls: 3,
          aiCreditsStatus: "complete",
          premiumCost: 0,
          inputTokens: 4200,
          outputTokens: 1100,
          cacheReadTokens: 800,
          reasoningTokens: 0,
          calls: 3,
        },
      },
      stages: [
        { id: "plan", title: "Analisar e Planejar", agent: "planner", gate: "approval", status: "completed", durationMs: 30_000 },
        { id: "implement", title: "Implementar", agent: "developer", gate: "none", status: "completed", durationMs: 90_000 },
      ],
      stageRuns: [
        {
          key: "plan#1",
          stageId: "plan",
          stageTitle: "Analisar e Planejar",
          stageKind: "agent",
          agentId: "planner",
          attempt: 1,
          gate: "approval",
          model: "claude-sonnet-4.5",
          status: "completed",
          startedAt: "2026-12-18T14:00:00.000Z",
          startedAtMs: Date.parse("2026-12-18T14:00:00.000Z"),
          finishedAt: "2026-12-18T14:00:30.000Z",
          durationMs: 30_000,
          requiredSkills: ["repo-analysis"],
          optionalSkills: [],
          loadedSkills: [{ id: "repo-analysis", trigger: "stage-required", fromCache: false }],
          invokedSkills: [],
          subagents: [],
          tools: [
            {
              toolCallId: "tc-1",
              stageKey: "plan#1",
              stageId: "plan",
              agentId: "planner",
              toolName: "view",
              argsSummary: "src/auth.ts",
              status: "ok",
              startedAtMs: Date.parse("2026-12-18T14:00:05.000Z"),
              durationMs: 120,
              resultSummary: "Lido com sucesso",
            },
          ],
          toolCounts: { total: 1, ok: 1, error: 0 },
          outputSummary: "Plano detalhado de autenticação",
          output: "## Plano\nExtrair middleware JWT para src/auth/jwt.ts",
          usage: {
            aiCredits: 0.06,
            aiCreditsReportedCalls: 1,
            aiCreditsStatus: "complete",
            premiumCost: 0,
            inputTokens: 1400,
            outputTokens: 400,
            cacheReadTokens: 200,
            reasoningTokens: 0,
            calls: 1,
          },
        },
      ],
      timeline: [{ kind: "stage", id: "tl-1", stageKey: "plan#1" }],
      artifacts: { plan: "## Plano\nExtrair middleware JWT para src/auth/jwt.ts" },
      artifactRecords: {
        plan: {
          key: "plan",
          content: "## Plano\nExtrair middleware JWT para src/auth/jwt.ts",
          stageId: "plan",
          source: "stage-capture",
        },
      },
      loadedAgents: ["planner"],
      loadedSkills: ["repo-analysis"],
      interventions: [],
      decisions: [],
    };
    await store.save(pastSession);

    const runtime = new MockAgentRuntime({ defaultDelayMs: 0 });
    const harness = createHarness({
      workingDirectory: projectDir,
      homeDir: tmpHome,
      sessionStore: store,
      runtime,
    });

    const app = render(
      <HarnessApp
        engine={harness.engine}
        sessionStore={store}
        runOptions={{ workingDirectory: projectDir, autoApprove: true }}
        runtimeName={harness.runtime.name}
        sandboxKind={harness.sandbox.kind}
        interactiveLoop={true}
        fullScreen={true}
      />,
    );
    Object.defineProperties(app.stdout, {
      rows: { value: 24, configurable: true },
      columns: { value: 100, configurable: true },
    });
    app.stdout.emit("resize");

    try {
      // Compose view shows [Ctrl+L] Histórico hint
      const composeFrame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("[Ctrl+L]") && f.includes("Histórico"),
      );
      expect(composeFrame).toContain("Histórico");

      // Open history modal with Ctrl+L
      await waitForKeyboard(app);
      app.stdin.write("\x0c");
      const listFrame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("run-hist0001") && f.includes("0,180 AI credits"),
      );
      expect(listFrame).toContain("feature");

      // Switch to Metrics tab with Tab
      app.stdin.write("\t");
      const statsFrame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("Sessões: 1") && f.includes("claude-sonnet-4.5"),
      );
      expect(statsFrame).toContain("0,180 AI credits");

      // Switch back to Sessions tab and open the session with Enter
      app.stdin.write("\t");
      await waitForFrame(() => app.lastFrame(), (f) => f.includes("run-hist0001"));
      app.stdin.write("\r");

      const inspectedFrame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("Histórico (run-hist0001)") && f.includes("Analisar e Planejar"),
      );
      expect(inspectedFrame).toContain("0,180 AI credits");
      expect(inspectedFrame).toContain("1 ctx ·");
      expect(inspectedFrame).toContain("Refatorar camada de autenticação");

      // Open AgentModal via Ctrl+O on the historical stage
      app.stdin.write("\x0f");
      const modalFrame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("Analisar e Planejar") && f.includes("repo-analysis"),
      );
      expect(modalFrame).toContain("claude-sonnet-4.5");
      app.stdin.write("\x1b");
      await waitForFrame(() => app.lastFrame(), (f) => f.includes("Histórico (run-hist0001)"));
      app.stdin.write("\x0e");
      const composeAgain = await waitForFrame(() => app.lastFrame(), (f) => f.includes("orquestrador interativo"));
      expect(composeAgain).not.toContain("0,180 AI credits");
      app.stdin.write("\x0c");
      await waitForFrame(() => app.lastFrame(), (f) => f.includes("run-hist0001"));
      app.stdin.write("\x04");
      await new Promise((r) => setTimeout(r, 35));
      expect(app.lastFrame()).not.toContain("Confirmar exclusão");
      app.stdin.write("d");
      await waitForFrame(() => app.lastFrame(), (f) => f.includes("Confirmar exclusão"));
      app.stdin.write("\x1b");
      await waitForFrame(() => app.lastFrame(), (f) => f.includes("run-hist0001") && !f.includes("Confirmar exclusão"));
      app.stdin.write("d");
      await waitForFrame(() => app.lastFrame(), (f) => f.includes("Confirmar exclusão"));
      app.stdin.write("s");
      await waitForFrame(() => app.lastFrame(), (f) => f.includes("Nenhuma sessão salva"));
      expect(await store.list()).toHaveLength(0);
    } finally {
      app.unmount();
    }
  });

  it.each(["r", "Ctrl+R", "Ctrl+A", "worktree"])("retoma sessão interrompida com %s", async (key) => {
    const store = new SessionStore({ homeDir: tmpHome });
    const failedSession: SessionRecord = {
      version: 1,
      runId: "run-resm0002",
      workingDirectory: projectDir,
      task: "Corrigir validação de formulário",
      workflowId: "feature",
      workflowName: "Entrega de Funcionalidade",
      complexity: "standard",
      runtimeName: "mock",
      simulated: true,
      sandboxKind: "local",
      status: "failed",
      startedAt: "2026-12-18T15:00:00.000Z",
      finishedAt: "2026-12-18T15:00:10.000Z",
      durationMs: 10_000,
      usage: {
        aiCredits: 0.03,
        aiCreditsReportedCalls: 2,
        aiCreditsStatus: "complete",
        premiumCost: 0,
        inputTokens: 800,
        outputTokens: 300,
        cacheReadTokens: 0,
        reasoningTokens: 0,
        calls: 2,
      },
      modelsUsed: ["mock-model"],
      usageByModel: {},
      stages: [
        { id: "plan", title: "Analisar e Planejar", agent: "planner", gate: "approval", status: "completed" },
        { id: "implement", title: "Implementar", agent: "developer", gate: "none", status: "completed" },
        { id: "test", title: "Testar", agent: "tester", gate: "none", status: "failed" },
        { id: "review", title: "Revisar", agent: "reviewer", gate: "approval", status: "pending" },
      ],
      stageRuns: [],
      timeline: [],
      artifacts: {
        plan: "## Plano anterior",
        implementation: "Implementação anterior",
      },
      artifactRecords: {
        plan: { key: "plan", content: "## Plano anterior", stageId: "plan", source: "stage-capture" },
        implementation: {
          key: "implementation",
          content: "Implementação anterior",
          stageId: "implement",
          source: "stage-capture",
        },
      },
      loadedAgents: ["planner", "developer"],
      loadedSkills: [],
      interventions: [],
      decisions: [],
      error: "Teste falhou",
    };
    if (key === "worktree") {
      const git = promisify(execFile);
      await git("git", ["init"], { cwd: projectDir });
      await git("git", ["-c", "user.name=Teste", "-c", "user.email=teste@local", "-c", "commit.gpgsign=false",
        "commit", "--allow-empty", "-m", "base"], { cwd: projectDir });
      const sandbox = new GitWorktreeSandbox({ homeDir: tmpHome });
      failedSession.worktree = (await sandbox.prepare(projectDir)).worktree;
      failedSession.sandboxKind = "git-worktree";
    }
    await store.save(failedSession);
    await store.save({ ...failedSession, runId: "run-outro", workingDirectory: tmpHome,
      startedAt: "2026-12-18T16:00:00.000Z" });

    const executedStages: string[] = [];
    const runtime = new MockAgentRuntime({
      defaultDelayMs: 0,
      scripts: {
        test: { output: "Testes agora passam." },
        review: { output: "Revisão aprovada." },
      },
    });
    const executeStage = vi.spyOn(runtime, "executeStage");
    const harness = createHarness({
      workingDirectory: projectDir,
      homeDir: tmpHome,
      sessionStore: store,
      runtime,
    });
    harness.engine.subscribe((ev) => {
      if (ev.type === "stage.started" && !ev.parentStageKey) executedStages.push(ev.stageId);
    });

    let completedState: WorkflowRunState | undefined;
    const app = render(
      <HarnessApp
        engine={harness.engine}
        sessionStore={store}
        runOptions={{ workingDirectory: projectDir, autoApprove: key !== "worktree" }}
        runtimeName={harness.runtime.name}
        sandboxKind={harness.sandbox.kind}
        interactiveLoop={true}
        fullScreen={key === "Ctrl+A"}
        onComplete={(state) => {
          completedState = state;
        }}
      />,
    );

    if (key === "Ctrl+A") {
      Object.defineProperties(app.stdout, { rows: { value: 24, configurable: true }, columns: { value: 80, configurable: true } });
      app.stdout.emit("resize");
    }

    try {
      await waitForFrame(() => app.lastFrame(), (f) => f.includes("[Ctrl+L]"));
      await waitForKeyboard(app);
      // Open history modal
      app.stdin.write("\x0c");
      await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("run-resm0002") && f.includes('Retomável em "test"'),
      );

      if (key === "worktree") {
        app.stdin.write("r");
        await waitForFrame(() => app.lastFrame(), f => f.includes("APROVAÇÃO"));
        app.stdin.write("a");
        await waitForFrame(() => app.lastFrame(), f => f.includes("FINALIZAR WORKTREE"));
        await writeFile(path.join(projectDir, "local.txt"), "alteração local");
        app.stdin.write("a");
        await waitForFrame(() => app.lastFrame(), f => f.includes("Conflitos: local.txt"));
        app.stdin.write("k");
      } else if (key === "r") {
        app.stdin.write("a");
        await waitForFrame(() => app.lastFrame(), (f) => f.includes("run-outro"));
        app.stdin.write("\x14");
        await new Promise((r) => setTimeout(r, 30));
        app.stdin.write("\x1b[<65;12;8M");
        await waitForFrame(() => app.lastFrame(), (f) => f.includes("run-resm0002"));
        app.stdin.write("\x1b[<0;12;8M");
        await waitForFrame(() => app.lastFrame(), (f) => f.includes("run-outro"));
        app.stdin.write("r");
        await waitForFrame(() => app.lastFrame(), (f) => f.includes("Outro projeto"));
        expect(executedStages).toEqual([]);
        app.stdin.write("a");
        await waitForFrame(() => app.lastFrame(), (f) => f.includes("run-resm0002") && !f.includes("carregando"));
        app.stdin.write("r");
      } else {
        app.stdin.write("\r");
        await waitForFrame(() => app.lastFrame(), (f) => f.includes("[Ctrl+R]"));
        if (key === "Ctrl+A") {
          app.stdin.write("\x01");
          const adjustmentFrame = await waitForFrame(() => app.lastFrame(), f => f.includes("Retomar: test"));
          checkViewport(adjustmentFrame, 80, 24);
          app.stdin.write("Verifique os casos extremos");
          await waitForFrame(() => app.lastFrame(), f => f.includes("Verifique os casos extremos"));
          app.stdin.write("\r");
        } else app.stdin.write("\x12");
      }
      await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("CONCLUÍDO") && f.includes("Execução encerrada"),
      );

      if (key === "Ctrl+A") {
        expect(executeStage.mock.calls[0]?.[0].prompt).toContain("Verifique os casos extremos");
        checkViewport(app.lastFrame() ?? "", 80, 24);
      }
      expect(completedState?.status).toBe("completed");
      if (key === "worktree") {
        expect(completedState?.worktree?.worktreePath).toBe(failedSession.worktree?.worktreePath);
        expect(completedState?.worktree?.status).toBe("kept");
      }
      expect(completedState?.runId).toBe("run-resm0002");
      expect(completedState?.resumeCount).toBe(1);
      expect(executedStages).toEqual(["test", "review"]);
    } finally {
      app.unmount();
    }
  });

  it("stays strictly within 80x24 viewport when SessionHistoryModal is open in fullScreen mode", async () => {
    const store = new SessionStore({ homeDir: tmpHome });
    const runtime = new MockAgentRuntime({ defaultDelayMs: 0 });
    const harness = createHarness({
      workingDirectory: projectDir,
      homeDir: tmpHome,
      sessionStore: store,
      runtime,
    });

    const app = render(
      <HarnessApp
        engine={harness.engine}
        sessionStore={store}
        runOptions={{ workingDirectory: projectDir, autoApprove: true }}
        runtimeName={harness.runtime.name}
        sandboxKind={harness.sandbox.kind}
        interactiveLoop={true}
        fullScreen={true}
      />,
    );
    Object.defineProperties(app.stdout, {
      rows: { value: 24, configurable: true },
      columns: { value: 80, configurable: true },
    });
    app.stdout.emit("resize");

    try {
      await waitForFrame(() => app.lastFrame(), (f) => f.includes("[Ctrl+L]"));
      await waitForKeyboard(app);
      app.stdin.write("\x0c");
      const frame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("Histórico") && f.includes("Nenhuma sessão salva"),
      );
      checkViewport(frame, 80, 24);
      expect(frame).toContain("[Tab]");
      app.stdin.write("\t");
      const stats = await waitForFrame(() => app.lastFrame(), (f) => f.includes("Nenhuma sessão contabilizada"));
      checkViewport(stats, 80, 24);
      expect(stats).toContain("[m]");
      app.stdin.write("m");
      await waitForFrame(() => app.lastFrame(), (f) => f.includes("Ocultar"));
      app.stdin.write("\x0c");
      await waitForFrame(() => app.lastFrame(), (f) => f.includes("[Ctrl+L]"));
    } finally {
      app.unmount();
    }
  });
});

it("mantém o histórico fechado durante devx run e após o término sem laço interativo", async () => {
  const store = new SessionStore({ homeDir: tmpHome });
  const harness = createHarness({ workingDirectory: projectDir, homeDir: tmpHome, sessionStore: store,
    runtime: new MockAgentRuntime({ defaultDelayMs: 40 }) });
  const app = render(<HarnessApp engine={harness.engine} sessionStore={store}
    runtimeName={harness.runtime.name} sandboxKind={harness.sandbox.kind}
    runOptions={{ task: "Teste", workflowId: "quick-fix", workingDirectory: projectDir, autoApprove: true }}
    interactiveLoop={false} />);
  try {
    await waitForFrame(() => app.lastFrame(), (f) => f.includes("EXECUTANDO"));
    app.stdin.write("\x0c");
    const frame = await waitForFrame(() => app.lastFrame(), (f) => f.includes("CONCLUÍDO"));
    expect(frame).not.toContain("[Ctrl+L]");
    app.stdin.write("\x0c");
    await new Promise((r) => setTimeout(r, 50));
    expect(app.lastFrame()).not.toContain("Histórico");
    expect((await store.list())[0]?.status).toBe("completed");
  } finally {
    app.unmount();
  }
});

it("Ctrl+R retoma a execução recém-interrompida com novas tentativas sem abrir o histórico", async () => {
  let attempts = 0;
  const runtime = new MockAgentRuntime({ scripts: {
    implement: async () => ++attempts <= 2
      ? { status: "failed", output: "falhou", error: "serviço indisponível" }
      : { status: "passed", output: "corrigido" },
  } });
  const { engine, sessionStore } = createHarness({ workingDirectory: projectDir, homeDir: tmpHome, runtime });
  const completed: WorkflowRunState[] = [];
  const app = render(<HarnessApp engine={engine} sessionStore={sessionStore} interactiveLoop fullScreen
    runtimeName="mock" sandboxKind="local" onComplete={state => completed.push(state)}
    runOptions={{ task: "teste", workflowId: "quick-fix", workingDirectory: projectDir, autoApprove: true }} />);
  try {
    Object.defineProperties(app.stdout, { rows: { value: 24 }, columns: { value: 80 } });
    app.stdout.emit("resize");
    const stopped = await waitForFrame(app.lastFrame, f => f.includes("[Ctrl+R]") && f.includes("(2/2)"));
    checkViewport(stopped, 80, 24);
    expect(stopped).toContain("[Ctrl+A]");
    app.stdin.write("\x12");
    await waitForFrame(app.lastFrame, f => f.includes("CONCLUÍDO") && f.includes("Execução encerrada"));
    expect(completed[1]?.runId).toBe(completed[0]!.runId);
    expect(completed[1]?.resumeCount).toBe(1);
    expect(runtime.calls.filter(c => c.stageId === "implement").map(c => c.attempt)).toEqual([1, 2, 1]);
  } finally {
    app.unmount();
  }
});

it.each([
  [true, true, false], [true, false, true], [false, true, true], [false, false, false],
] as const)("banner clicável e modal após resize (tela cheia=%s, laço=%s, parecer=%s)", async (fullScreen, interactiveLoop, verdict) => {
  const store = new SessionStore({ homeDir: tmpHome });
  const longReason =
    "O commit base atual (a5efcf22) possui árvore vazia, mas a pasta já contém 2 item(ns) pré-existente(s). Executar em modo greenfield deixaria alterações e exclusões invisíveis à guarda de limites.";
  const actionText =
    'Faça commit dos arquivos pré-existentes (`git add <arquivos> && git commit -m "chore: baseline"`) e retome com `devx resume run-blk99999`.';
  const blockedSession: SessionRecord = {
    version: 1,
    runId: "run-blk99999",
    workingDirectory: projectDir,
    task: "Criar um novo endpoint para multiplicação agora",
    workflowId: "software-factory",
    workflowName: "Fábrica de Software",
    complexity: "standard",
    runtimeName: "mock",
    simulated: true,
    sandboxKind: "local",
    status: "blocked",
    startedAt: "2026-12-29T12:00:00.000Z",
    finishedAt: "2026-12-29T12:00:03.000Z",
    durationMs: 3000,
    usage: {
      aiCredits: 0,
      aiCreditsReportedCalls: 0,
      aiCreditsStatus: "complete",
      premiumCost: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      reasoningTokens: 0,
      calls: 0,
    },
    modelsUsed: [],
    usageByModel: {},
    stages: [
      { id: "capturar-baseline", title: "Capturar baseline", agent: "script", gate: "none", status: "blocked" },
      { id: "pedido", title: "Pedido", agent: "planner", gate: "approval", status: "pending" },
    ],
    stageRuns: verdict ? [{
      key: "capturar-baseline#1", stageId: "capturar-baseline", stageTitle: "Capturar baseline",
      agentId: "script", status: "blocked", gate: "none", attempt: 1, verdict: "bloquear",
      startedAt: "2026-12-29T12:00:00.000Z", startedAtMs: 0, requiredSkills: [], optionalSkills: [],
      loadedSkills: [], invokedSkills: [], tools: [], subagents: [], toolCounts: { total: 0, ok: 0, error: 0 },
      usage: createEmptyUsageMetrics(),
    }] : [],
    timeline: [],
    artifacts: {},
    artifactRecords: {},
    loadedAgents: [],
    loadedSkills: [],
    interventions: [],
    decisions: [],
    error: longReason,
    blocker: {
      stageId: "capturar-baseline",
      source: "verdict",
      reason: `\x1b[31m${longReason}\x1b[0m\x1b]52;c;OCULTO\x07`,
      actionRequired: actionText,
      diagnosticPaths: [".devx/specs/demo/baseline.md\x1b]52;c;OCULTO\x07"],
      createdAt: "2026-12-29T12:00:03.000Z",
    },
  };
  await store.save(blockedSession);

  const harness = createHarness({
    workingDirectory: projectDir,
    homeDir: tmpHome,
    sessionStore: store,
    runtime: new MockAgentRuntime({ defaultDelayMs: 0 }),
  });

  const app = render(
    <HarnessApp
      engine={harness.engine}
      sessionStore={store}
      runOptions={{ workingDirectory: projectDir, autoApprove: true }}
      runtimeName="mock"
      sandboxKind="local"
      interactiveLoop={interactiveLoop}
      fullScreen={fullScreen}
    />,
  );
  try {
    const resize = (rows: number, columns: number) => {
      Object.defineProperties(app.stdout, { rows: { value: rows, configurable: true }, columns: { value: columns, configurable: true } });
      app.stdout.emit("resize");
    };
    resize(30, 80);
    await waitForFrame(() => app.lastFrame(), (f) => f.includes("O que vamos construir"));
    if (!fullScreen) app.stdin.write("\x14");
    // Abre histórico (Ctrl+L) e seleciona a sessão bloqueada (Enter)
    app.stdin.write("\x0c");
    await waitForFrame(() => app.lastFrame(), (f) => f.includes("run-blk99999"));
    app.stdin.write("\r");
    const bannerFrame = await waitForFrame(() => app.lastFrame(), (f) => f.includes("Bloqueado:") && f.includes("[Ctrl+E]"));
    checkViewport(bannerFrame, 80, 30);
    expect(bannerFrame.includes("Último parecer")).toBe(verdict);

    // 1. Ctrl+E abre o modal completo com motivo inteiro, Ação recomendada e diagnóstico
    app.stdin.write("\x05");
    const modalFrame = await waitForFrame(
      () => app.lastFrame(),
      (f) => f.includes("Ação recomendada:") && f.includes("chore: baseline") && f.includes(".devx/specs/demo/baseline.md"),
    );
    expect(modalFrame).toContain("invisíveis à guarda de limites");
    expect(modalFrame).not.toContain("OCULTO");
    expect(bannerFrame).not.toContain("OCULTO");
    checkViewport(modalFrame, 80, 30);

    // Esc fecha o modal e volta ao banner
    app.stdin.write("\x1b");
    await waitForFrame(() => app.lastFrame(), (f) => f.includes("Bloqueado:") && !f.includes("Ação recomendada:"));

    // A posição vem do quadro produzido pelo Ink, sem reproduzir a conta da implementação.
    const click = (x: number, y: number) => app.stdin.write(`\x1b[<0;${x};${y}M\x1b[<0;${x};${y}m`);
    for (const [rows, columns, close] of [[32, 90, "\r"], [25, 64, "q"], [24, 80, "\x05"], [21, 52, "click"]] as const) {
      resize(rows, columns);
      const frame = await waitForFrame(app.lastFrame, f => f.includes("Bloqueado:") && f.split("\n").length === rows - 1);
      checkViewport(frame, columns, rows);
      const y = frame.split("\n").findIndex(line => line.includes("Bloqueado:")) + 1;
      click(15, y + 2);
      click(1, y);
      await new Promise(resolve => setTimeout(resolve, 40));
      expect(app.lastFrame()).toContain("Bloqueado:");
      click(15, y - 1);
      const opened = await waitForFrame(app.lastFrame, f => f.includes("Motivo:"));
      checkViewport(opened, columns, rows);
      if (close === "click") {
        app.stdin.write("\x1b[<65;10;9M".repeat(6));
        const bottom = await waitForFrame(app.lastFrame, f => f.includes("baseline.md"));
        checkViewport(bottom, columns, rows);
        app.stdin.write("\x1b[5~");
        await waitForFrame(app.lastFrame, f => !f.includes("baseline.md"));
        app.stdin.write("\x1b[6~");
        await waitForFrame(app.lastFrame, f => f.includes("baseline.md"));
        click(15, 7);
      } else app.stdin.write(close);
      await waitForFrame(app.lastFrame, f => f.includes("Bloqueado:") && !f.includes("Motivo:"));
    }
  } finally {
    app.unmount();
  }
});

it("devx resume pela CLI hidrata uso, etapas e linha do tempo antes de iniciar a TUI", async () => {
  const runtime = new MockAgentRuntime({ scripts: { implement: { status: "failed", error: "indisponível", output: "falhou" } } });
  const { engine, sessionStore } = createHarness({ workingDirectory: projectDir, homeDir: tmpHome, runtime });
  const state = await engine.run({ workingDirectory: projectDir, task: "teste", workflowId: "quick-fix", autoApprove: true });
  const session = (await sessionStore!.get(state.runId))!;
  session.timeline.push({ kind: "event", id: "ev-30", entryKind: "info", label: "origem", detail: "marcador anterior" });
  session.durationMs = 90000;
  await sessionStore!.save(session);
  const plan = await buildResumePlan(session);
  const app = render(<HarnessApp engine={engine} sessionStore={sessionStore} interactiveLoop fullScreen
    runtimeName="mock" sandboxKind="local" runOptions={{ ...plan, maxCalls: 10, autoApprove: true }} />);
  try {
    Object.defineProperties(app.stdout, { rows: { value: 48 }, columns: { value: 115 } });
    app.stdout.emit("resize");
    const frame = await waitForFrame(app.lastFrame, f => f.includes("[Ctrl+R]") && f.includes("FALHOU"));
    expect(frame).toContain("marcador anterior");
    expect(frame).toContain("4/10 chamadas");
    expect(frame).toContain("01:3");
    const saved = (await sessionStore!.get(state.runId))!;
    expect(saved.stageRuns.map(r => r.key)).toEqual(["implement#1", "implement#2", "implement#1@r1", "implement#2@r1"]);
    expect(saved.usage.calls).toBe(4);
  } finally { app.unmount(); }
});
