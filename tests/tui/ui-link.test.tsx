import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import React from "react";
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
});
