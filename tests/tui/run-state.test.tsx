import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import React from "react";
import { render } from "ink-testing-library";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MockAgentRuntime, createHarness, type HarnessEvent } from "../../src/index.js";
import { HarnessApp } from "../../src/tui/App.js";
import { appendTimelineItem, buildFeedRows, createStageRunRecord, type FeedTimelineItem } from "../../src/tui/feed-model.js";

async function waitForFrame(
  getFrame: () => string | undefined,
  predicate: (frame: string) => boolean,
  timeoutMs = 5000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const frame = getFrame() ?? "";
    if (predicate(frame)) return frame;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Tempo esgotado aguardando a TUI. Último frame:\n${getFrame() ?? "(vazio)"}`);
}

let projectDir: string;
let homeDir: string;

beforeEach(async () => {
  projectDir = await mkdtemp(path.join(os.tmpdir(), "devx-tui-estado-"));
  homeDir = await mkdtemp(path.join(os.tmpdir(), "devx-tui-estado-home-"));
});

afterEach(async () => {
  await rm(projectDir, { recursive: true, force: true });
  await rm(homeDir, { recursive: true, force: true });
});

const automatic = (index: number, stageId = "implement"): Extract<FeedTimelineItem, { kind: "permission" }> => ({
  kind: "permission",
  id: `p-${stageId}-${index}`,
  record: {
    id: `perm-${index}`,
    timestamp: new Date(0).toISOString(),
    workflowId: "quick-fix",
    stageId,
    attempt: 1,
    category: "read",
    source: "sdk",
    target: `arquivo-${index}.ts`,
    decision: "approved_by_rule",
  },
});

describe("limite da timeline", () => {
  it("mantém a etapa ativa no feed e a contagem de permissões automáticas após 205 decisões", async () => {
    let finish!: () => void;
    const barrier = new Promise<void>((resolve) => { finish = resolve; });
    const runtime = new MockAgentRuntime({ scripts: {
      implement: async (request) => {
        for (let i = 0; i < 205; i++) {
          request.emit({ type: "permission.resolved", timestamp: new Date().toISOString(), stageId: request.stageId,
            agentId: request.agent.id, record: automatic(i).record } as HarnessEvent);
        }
        await barrier;
        return { output: "pronto" };
      },
    } });
    const { engine } = createHarness({ workingDirectory: projectDir, homeDir, sessionStore: null, runtime });
    const app = render(<HarnessApp engine={engine} runtimeName="mock" sandboxKind="local"
      runOptions={{ task: "teste", workflowId: "quick-fix", workingDirectory: projectDir, autoApprove: true }} />);
    try {
      const running = await waitForFrame(app.lastFrame, (f) => /\d+ automáticas/.test(f));
      expect(running).toContain("205 automáticas");
      expect(running).toContain("Aguardando primeira ação do agente");
      app.stdin.write("\x0f");
      await waitForFrame(app.lastFrame, (f) => f.includes("Visão Geral"));
      app.stdin.write("\x1b");
      finish();
      const done = await waitForFrame(app.lastFrame, (f) => f.includes("CONCLUÍDO"));
      expect(done).toContain("205 automáticas");
    } finally {
      finish();
      app.unmount();
    }
  });

  it("soma por etapa, descarta primeiro os eventos antigos e informa o que foi omitido nos detalhes", () => {
    let timeline: FeedTimelineItem[] = [];
    const add = (item: FeedTimelineItem) => { timeline = appendTimelineItem(timeline, item); };
    add({ kind: "event", id: "antigo", entryKind: "info", label: "aviso", detail: "antigo" });
    add({ kind: "stage", id: "s1", stageKey: "implement#1" });
    for (let i = 0; i < 150; i++) add(automatic(i));
    add({ kind: "stage", id: "s2", stageKey: "test#1" });
    for (let i = 0; i < 150; i++) add(automatic(i, "test"));
    const denied = automatic(999, "test");
    add({ ...denied, record: { ...denied.record, decision: "denied" } } as FeedTimelineItem);

    expect(timeline).toHaveLength(200);
    expect(timeline.filter((item) => item.kind === "stage").map((item) => item.id)).toEqual(["s1", "s2"]);
    expect(timeline.some((item) => item.id === "antigo")).toBe(false);

    const run = (stageId: string) => createStageRunRecord({ stageId, stageTitle: stageId, agentId: "dev", attempt: 1,
      gate: "none", requiredSkills: [], optionalSkills: [] });
    const rows = (showDetails: boolean) => buildFeedRows({ timeline, showDetails,
      stageRuns: { "implement#1": run("implement"), "test#1": run("test") },
      expandedStages: new Map(), expandedTools: new Set() })
      .flatMap((row) => row.kind === "event" ? [row.detail] : []);
    expect(rows(false).slice(0, 2)).toEqual(["implement · 150 automáticas", "test · 150 automáticas"]);
    expect(rows(false)[2]).toContain("arquivo-999.ts");
    expect(rows(true)).toContain("implement · +103 automáticas omitidas");
  });

  it("não altera timelines curtas nem mistura as contagens", () => {
    const timeline = [automatic(1), automatic(2)].reduce<FeedTimelineItem[]>(appendTimelineItem, []);
    expect(timeline).toEqual([automatic(1), automatic(2)]);
  });
});

describe("orçamento por execução no cabeçalho", () => {
  it("compara o teto com a execução atual, não com o total das tarefas da TUI", async () => {
    const runtime = new MockAgentRuntime({ scripts: {
      implement: { output: "ok", aiCredits: 0.9 },
      test: { output: "ok", aiCredits: 0 },
      review: { output: "ok", aiCredits: 0 },
    } });
    const { engine } = createHarness({ workingDirectory: projectDir, homeDir, sessionStore: null, runtime });
    let runs = 0;
    const app = render(<HarnessApp engine={engine} runtimeName="mock" sandboxKind="local" interactiveLoop
      onComplete={() => { runs++; }}
      runOptions={{ task: "primeira", workflowId: "quick-fix", workingDirectory: projectDir, autoApprove: true, maxAiCredits: 1 }} />);
    try {
      await waitForFrame(app.lastFrame, (f) => runs === 1 && f.includes("CONCLUÍDO") && f.includes("0,90"));
      app.stdin.write("segunda");
      await waitForFrame(app.lastFrame, (f) => f.includes("segunda"));
      app.stdin.write("\r");
      const second = await waitForFrame(app.lastFrame, (f) => runs === 2 && f.includes("CONCLUÍDO") && /\d,\d+\/1,00/.test(f));
      expect(second).toContain("0,900/1,00 AI credits");
      app.stdin.write("\x04");
      const details = await waitForFrame(app.lastFrame, (f) => f.includes("Consumo da sessão:"));
      expect(details).not.toMatch(/1,80/);
    } finally {
      app.unmount();
    }
  });

  it("soma o uso anterior uma única vez após Ctrl+R", async () => {
    let calls = 0;
    const runtime = new MockAgentRuntime({ scripts: {
      implement: async () => ++calls <= 2
        ? { status: "failed", output: "falhou", error: "indisponível", aiCredits: 0.25 }
        : { output: "ok", aiCredits: 0.1 },
      test: { output: "ok", aiCredits: 0 },
      review: { output: "ok", aiCredits: 0 },
    } });
    const { engine, sessionStore } = createHarness({ workingDirectory: projectDir, homeDir, runtime });
    const app = render(<HarnessApp engine={engine} sessionStore={sessionStore} runtimeName="mock" sandboxKind="local" interactiveLoop
      runOptions={{ task: "teste", workflowId: "quick-fix", workingDirectory: projectDir, autoApprove: true, maxAiCredits: 1 }} />);
    try {
      const failed = await waitForFrame(app.lastFrame, (f) => f.includes("[Ctrl+R]") && f.includes("(2/2)"));
      expect(failed).toContain("0,500/1,00 AI credits");
      app.stdin.write("\x12");
      const resumed = await waitForFrame(app.lastFrame, (f) => f.includes("CONCLUÍDO"));
      expect(resumed).toContain("0,600/1,00 AI credits");
    } finally {
      app.unmount();
    }
  });
});
