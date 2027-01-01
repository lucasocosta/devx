import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import React from "react";
import { Box } from "ink";
import stringWidth from "string-width";
import { render } from "ink-testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createHarness,
  LiveInboxReader,
  loadOrCreateUiToken,
  MockAgentRuntime,
  resolveLiveDir,
  submitInboxResponse,
  type WorkflowRunState,
} from "../../src/index.js";
import { HarnessApp } from "../../src/tui/App.js";
import { ComposeView } from "../../src/tui/components/ComposeView.js";
import {
  flashWindowsTaskbar,
  formatOscTaskbarState,
  formatOscWindowTitle,
  isTerminalBellEnabled,
  resolveTrustedWindowsPowerShellPath,
  startCliPromptAttention,
  TERMINAL_BELL,
  writeTerminalBell,
  writeTerminalTaskbarState,
  writeTerminalTitle,
} from "../../src/tui/attention.js";
import { waitFor, waitForFrame, waitForKeyboard } from "./wait.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "devx-tui-ui-link-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    await rm(d, { recursive: true, force: true }).catch(() => {});
  }
});

describe("TUI Web UI link (porta + clique + Ctrl+U) e destravamento via Inbox Web", () => {
  it("exibe porta autenticada real no ComposeView, abre por Ctrl+U e por clique do mouse", async () => {
    const projectDir = await makeTempDir();
    const harness = createHarness({
      workingDirectory: projectDir,
      mock: true,
    });
    await harness.workflowRegistry.discover();

    const onOpenUi = vi.fn(async () => "http://127.0.0.1:47321");

    const app = render(
      <HarnessApp
        engine={harness.engine}
        runOptions={{
          workingDirectory: projectDir,
        }}
        runtimeName={harness.runtime.name}
        sandboxKind={harness.sandbox.kind}
        availableWorkflows={harness.workflowRegistry.list().map((w) => ({
          id: w.id,
          name: w.name,
          complexities: w.routing?.complexities ?? [],
          stageCount: w.stages.length,
        }))}
        onOpenUi={onOpenUi}
        resolveUiUrl={async () => "http://127.0.0.1:47321"}
        fullScreen
        interactiveLoop
      />,
    );

    try {
      const frame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("47321") && f.includes("[Ctrl+U]"),
      );
      expect(frame).toContain("47321");
      expect(frame).toContain("[Ctrl+U]");

      // 1. Atalho Ctrl+U (\x15)
      await waitForKeyboard(app);
      app.stdin.write("\x15");
      await waitFor(() => {
        expect(onOpenUi).toHaveBeenCalledTimes(1);
      });

      // 2. Clique do mouse (SGR left_press) diretamente sobre o badge da Web UI
      const lines = (app.lastFrame() ?? "").split("\n");
      const badgeRowIdx = lines.findIndex((line) => line.includes("47321") && line.includes("[Ctrl+U]"));
      expect(badgeRowIdx).toBeGreaterThanOrEqual(0);
      const badgeColIdx = lines[badgeRowIdx]!.indexOf("47321");
      expect(badgeColIdx).toBeGreaterThanOrEqual(0);
      const sgrX = badgeColIdx + 1;
      const sgrY = badgeRowIdx + 1;
      app.stdin.write(`\x1b[<0;${sgrX};${sgrY}M\x1b[<0;${sgrX};${sgrY}m`);

      await waitFor(() => {
        expect(onOpenUi).toHaveBeenCalledTimes(2);
      });
    } finally {
      app.unmount();
    }
  });

  it("aprovar gate pela Web Inbox destrava o prompt da TUI sem abortar o workflow", async () => {
    const homeDir = await makeTempDir();
    const projectDir = await makeTempDir();
    const liveDir = resolveLiveDir(homeDir);
    const authToken = await loadOrCreateUiToken(homeDir);
    const runtime = new MockAgentRuntime({
      scripts: {
        plan: { output: "## Plano\nTudo pronto para aprovação pela Web." },
        implement: { output: "Implementação feita." },
        test: { output: "Testes passaram." },
        review: { output: "Revisão ok." },
      },
    });
    const harness = createHarness({
      workingDirectory: projectDir,
      homeDir,
      runtime,
    });

    let completedState: WorkflowRunState | undefined;

    const app = render(
      <HarnessApp
        engine={harness.engine}
        runOptions={{
          task: "Aprovar gate da TUI pela Web UI",
          workingDirectory: projectDir,
          workflowId: "feature",
          enableWebInbox: true,
        }}
        runtimeName={harness.runtime.name}
        sandboxKind={harness.sandbox.kind}
        uiServerUrl="http://127.0.0.1:47321"
        onOpenUi={() => {}}
        onComplete={(state) => {
          completedState = state;
        }}
      />,
    );

    try {
      // Aguarda gate abrir na TUI
      await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("APROVAÇÃO"),
      );

      // Localiza o pedido na Inbox e aprova simulando a Web UI
      const inboxReader = new LiveInboxReader({ liveDir, authToken });
      const gateReqId = await waitFor(async () => {
        const items = await inboxReader.listActive();
        const gate = items.find((i) => i.kind === "gate");
        expect(gate).toBeDefined();
        return gate!.requestId;
      });
      expect(gateReqId).toBeTruthy();

      const res = await submitInboxResponse({
        liveDir,
        authToken,
        requestId: gateReqId,
        body: { action: "approve" },
      });
      expect(res.status).toBe(202);

      // Aprova também o gate final de `review` do workflow `feature` via Web Inbox
      const reviewGateId = await waitFor(async () => {
        const items = await inboxReader.listActive();
        const gate = items.find((i) => i.kind === "gate" && i.stageId === "review");
        expect(gate).toBeDefined();
        return gate!.requestId;
      });
      const resReview = await submitInboxResponse({
        liveDir,
        authToken,
        requestId: reviewGateId,
        body: { action: "approve" },
      });
      expect(resReview.status).toBe(202);

      // O workflow conclui normalmente (sem ser abortado pelo fechamento do gate na TUI!)
      await waitFor(() => {
        expect(completedState).toBeDefined();
      });
      expect(completedState?.status).toBe("completed");
    } finally {
      app.unmount();
    }
  });

  it("sinaliza pendências externas no badge da Web UI (🔔) e protege BEL/OSC 0 por TTY e DEVX_NO_BELL", async () => {
    // 1. Sanitização e guardas de attention.ts (OSC 0, OSC 9;4, BEL, FlashWindowEx e CLI prompt)
    expect(formatOscWindowTitle("devx\x07\x1b[31m · repo\nmalicioso")).toBe("\x1b]0;devx · repo malicioso\x07");
    expect(formatOscTaskbarState("error")).toBe("\x1b]9;4;2;100\x07");
    expect(formatOscTaskbarState("paused")).toBe("\x1b]9;4;4;100\x07");
    expect(formatOscTaskbarState("clear")).toBe("\x1b]9;4;0;0\x07");
    expect(isTerminalBellEnabled({})).toBe(true);
    expect(isTerminalBellEnabled({ DEVX_NO_BELL: "1" })).toBe(false);
    expect(isTerminalBellEnabled({ CI: "true" })).toBe(false);

    const written: string[] = [];
    const fakeTty = { isTTY: true, write: (chunk: string) => { written.push(chunk); return true; } };
    const fakePipe = { isTTY: false, write: (chunk: string) => { written.push(chunk); return true; } };
    expect(writeTerminalBell(fakePipe, {})).toBe(false);
    expect(writeTerminalTitle("teste", fakePipe, {})).toBe(false);
    expect(writeTerminalTaskbarState("error", fakePipe, {})).toBe(false);
    expect(writeTerminalBell(fakeTty, { DEVX_NO_BELL: "1" })).toBe(false);
    expect(writeTerminalTaskbarState("error", fakeTty, { DEVX_NO_BELL: "1" })).toBe(false);
    expect(flashWindowsTaskbar(true, { stdout: fakePipe, env: {}, platform: "win32" })).toBe(false);
    expect(flashWindowsTaskbar(true, { stdout: fakeTty, env: { DEVX_NO_TASKBAR_FLASH: "1" }, platform: "win32" })).toBe(false);
    expect(flashWindowsTaskbar(true, { stdout: fakeTty, env: {}, platform: "linux" })).toBe(false);
    expect(resolveTrustedWindowsPowerShellPath({ SystemRoot: "D:\\WinOS" })).toBe(
      "D:\\WinOS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    );
    expect(resolveTrustedWindowsPowerShellPath({ SystemRoot: "malicioso;calc" })).toBe(
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    );

    // Mock de spawn no win32: usa caminho absoluto confiável, cancela ativação em voo ao desligar e limpa corretamente
    const spawnedCalls: Array<{ cmd: string; args: readonly string[]; cwd: unknown; killed: boolean; finish: () => void }> = [];
    const mockSpawn = (cmd: string, args: readonly string[], opts: { cwd?: unknown }) => {
      const listeners: Record<string, Array<() => void>> = {};
      const entry = {
        cmd,
        args,
        cwd: opts.cwd,
        killed: false,
        finish: () => { for (const fn of listeners.exit ?? []) fn(); },
      };
      spawnedCalls.push(entry);
      return {
        once(ev: string, fn: () => void) {
          (listeners[ev] ??= []).push(fn);
          return this as never;
        },
        kill() {
          entry.killed = true;
          return true;
        },
        unref() {
          return this as never;
        },
      };
    };
    expect(flashWindowsTaskbar(true, {
      stdout: fakeTty,
      env: { SystemRoot: "C:\\Windows" },
      platform: "win32",
      pid: 1234,
      spawnFn: mockSpawn,
    })).toBe(true);
    expect(spawnedCalls).toHaveLength(1);
    expect(spawnedCalls[0]!.cmd).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(spawnedCalls[0]!.cwd).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0");
    expect(spawnedCalls[0]!.args).toContain("-EncodedCommand");
    // Desligar enquanto o active=true ainda está em voo cancela o filho antigo e dispara FLASHW_STOP imediatamente
    expect(flashWindowsTaskbar(false, {
      stdout: fakeTty,
      env: { SystemRoot: "C:\\Windows" },
      platform: "win32",
      pid: 1234,
      spawnFn: mockSpawn,
    })).toBe(true);
    expect(spawnedCalls[0]!.killed).toBe(true);
    expect(spawnedCalls).toHaveLength(2);
    // Ciclo true -> false -> true: nova ativação enfileirada durante STOP não pode ser perdida pelo exit tardio do 1º filho
    expect(flashWindowsTaskbar(true, {
      stdout: fakeTty,
      env: { SystemRoot: "C:\\Windows" },
      platform: "win32",
      pid: 1234,
      spawnFn: mockSpawn,
    })).toBe(true);
    spawnedCalls[0]!.finish(); // exit tardio do filho cancelado
    expect(spawnedCalls).toHaveLength(2);
    spawnedCalls[1]!.finish(); // conclusão do STOP dispara o 3º spawn enfileirado (active=true)
    expect(spawnedCalls).toHaveLength(3);
    spawnedCalls[2]!.finish();

    expect(writeTerminalBell(fakeTty, {})).toBe(true);
    expect(writeTerminalTitle("🔴 Aguardando você · devx", fakeTty, {})).toBe(true);
    expect(writeTerminalTaskbarState("error", fakeTty, {})).toBe(true);
    expect(written).toEqual([TERMINAL_BELL, "\x1b]0;🔴 Aguardando você · devx\x07", "\x1b]9;4;2;100\x07"]);

    // Helper para CLI sem TUI (`startCliPromptAttention`): dispara BEL + OSC 0 + OSC 9;4 e limpa ao encerrar (sem spawn real em testes)
    const cliWrites: string[] = [];
    const cliTty = { isTTY: true, write: (chunk: string) => { cliWrites.push(chunk); return true; } };
    const stopCliAttn = startCliPromptAttention("Aguardando você", "devx", cliTty, { DEVX_NO_TASKBAR_FLASH: "1" });
    expect(cliWrites[0]).toBe(TERMINAL_BELL);
    expect(cliWrites).toContain("\x1b]9;4;2;100\x07");
    stopCliAttn();
    expect(cliWrites[cliWrites.length - 2]).toBe("\x1b]9;4;0;0\x07");
    expect(cliWrites[cliWrites.length - 1]).toBe("\x1b]0;devx\x07");

    // 2. ComposeView com Histórico + MCP + badge 🔔2 não estoura largura nem em 80x24 nem em 132x30
    for (const cols of [80, 132]) {
      const node = (
        <Box width={cols}>
          <ComposeView
            taskDraft=""
            workflowChoices={["auto", "feature"]}
            availableWorkflows={[
              { id: "feature", name: "Feature", complexities: ["standard"], stageCount: 4 },
            ]}
            columns={cols}
            rows={24}
            isFullScreen
            selectedWorkflowChoice="auto"
            selectedModel="gpt-5.4"
            workingDirectory="/tmp/meu-projeto"
            hasHistory
            hasMcpManager
            uiUrl="http://127.0.0.1:47321"
            canOpenUi
            uiPendingCount={2}
            uiAttentionBlink
          />
        </Box>
      );
      const composeApp = render(node);
      try {
        Object.defineProperties(composeApp.stdout, {
          rows: { value: 24, configurable: true },
          columns: { value: cols, configurable: true },
        });
        composeApp.rerender(node);
        const frame = composeApp.lastFrame() ?? "";
        expect(frame).toMatch(/🔔\s?2/);
        expect(frame).toContain("[Ctrl+U]");
        const overflowing = frame.split("\n").filter((line) => stringWidth(line) > cols);
        expect(overflowing).toEqual([]);
      } finally {
        composeApp.unmount();
      }
    }

    // 3. Na TUI real: transição 0 -> 2 dispara BEL (\x07) + título OSC 0 + badge 🔔 2, e stop limpa porta e restaura título
    const projectDir = await makeTempDir();
    const harness = createHarness({ workingDirectory: projectDir, mock: true });
    await harness.workflowRegistry.discover();
    const onOpenUi = vi.fn();
    let probeResult: { url?: string; pendingCount: number; pendingSignature?: string } | undefined = {
      url: "http://127.0.0.1:47321",
      pendingCount: 0,
    };

    const prevCi = process.env.CI;
    const prevNoBell = process.env.DEVX_NO_BELL;
    delete process.env.CI;
    delete process.env.DEVX_NO_BELL;

    const app = render(
      <HarnessApp
        engine={harness.engine}
        runOptions={{ workingDirectory: projectDir }}
        runtimeName={harness.runtime.name}
        sandboxKind={harness.sandbox.kind}
        availableWorkflows={harness.workflowRegistry.list().map((w) => ({
          id: w.id,
          name: w.name,
          complexities: w.routing?.complexities ?? [],
          stageCount: w.stages.length,
        }))}
        onOpenUi={onOpenUi}
        resolveUiStatus={async () => probeResult}
        fullScreen
        interactiveLoop
      />,
    );

    const rawWrites: string[] = [];
    const stdoutMock = app.stdout as unknown as { isTTY?: boolean; write: (chunk: string) => void };
    stdoutMock.isTTY = true;
    const origWrite = stdoutMock.write.bind(stdoutMock);
    stdoutMock.write = (chunk: string) => {
      rawWrites.push(String(chunk));
      origWrite(chunk);
    };

    const lastUiFrame = () => [...app.frames].reverse().find((f) => f.includes("╭")) ?? "";

    try {
      await waitForFrame(lastUiFrame, (f) => f.includes("47321"));

      // Surgem 2 pendências externas -> dispara exatamente 1 BEL, OSC 0 piscante nas duas fases (🔴 e ⏸) e badge 🔔 2
      probeResult = { url: "http://127.0.0.1:47321", pendingCount: 2, pendingSignature: "run-a,run-b" };
      const frame = await waitForFrame(
        lastUiFrame,
        (f) => /🔔\s?2/.test(f) && f.includes("47321") && f.includes("[Ctrl+U]"),
      );
      expect(frame).toMatch(/🔔\s?2/);
      await waitFor(
        () => {
          expect(rawWrites.filter((c) => c === TERMINAL_BELL)).toHaveLength(1);
          expect(rawWrites.some((c) => c.includes("\x1b]0;🔴 (2) Aguardando você"))).toBe(true);
          expect(rawWrites.some((c) => c.includes("\x1b]0;⏸ (2) Aguardando você"))).toBe(true);
          expect(rawWrites.some((c) => c === "\x1b]9;4;2;100\x07")).toBe(true);
          expect(rawWrites.some((c) => c === "\x1b]9;4;0;0\x07")).toBe(true);
        },
        2_500,
      );
      // Continua com exatamente 1 BEL (não dispara em loop durante o pisca)
      expect(rawWrites.filter((c) => c === TERMINAL_BELL)).toHaveLength(1);

      // Simula `devx ui stop` (daemon parado e sem pendências): limpa porta/badge, barra de tarefas e título
      probeResult = undefined;
      await waitFor(
        () => {
          const f = lastUiFrame();
          expect(f).not.toContain("47321");
          expect(f).not.toMatch(/🔔\s?2/);
          const lastOsc = [...rawWrites].reverse().find((c) => c.startsWith("\x1b]0;"));
          expect(lastOsc).toBeDefined();
          expect(lastOsc).not.toContain("Aguardando você");
          expect(lastOsc).toContain("devx ·");
          const lastTaskbar = [...rawWrites].reverse().find((c) => c.startsWith("\x1b]9;4;"));
          expect(lastTaskbar).toBe("\x1b]9;4;0;0\x07");
        },
        6_000,
      );
    } finally {
      app.unmount();
      if (prevCi !== undefined) process.env.CI = prevCi;
      if (prevNoBell !== undefined) process.env.DEVX_NO_BELL = prevNoBell;
    }
  }, 15_000);
});
