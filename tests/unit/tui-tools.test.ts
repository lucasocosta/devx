import stringWidth from "string-width";
import { describe, expect, it } from "vitest";
import { clickedLabel, createMouseInput, extractMouseEvents } from "../../src/tui/mouse.js";
import {
  buildToolPreviewLines,
  formatContextBadge,
  formatContextBreakdown,
  formatDurationMs,
  formatToolAction,
  relativizePath,
  renderContextBar,
  summarizeToolCounts,
} from "../../src/tui/tool-format.js";
import {
  buildFeedRows,
  computeStagePipelineHitRegions,
  computeStagePipelineWindow,
  createStageRunRecord,
  stageToolSummary,
  withToolHistory,
} from "../../src/tui/feed-model.js";
import {
  computeComposeStageViewport,
  packComposeStageLines,
} from "../../src/tui/components/ComposeView.js";

describe("SGR mouse event parser", () => {
  it("parses single, stripped-ESC, batched press+release, and wheel packets without leaking text", () => {
    const single = extractMouseEvents("[<0;15;11M");
    expect(single.remainder).toBe("");
    expect(single.events).toEqual([
      { kind: "left_press", x: 15, y: 11, shift: false, meta: false, ctrl: false },
    ]);

    const batched = extractMouseEvents("[<0;22;5M\x1b[<0;22;5m");
    expect(batched.remainder).toBe("");
    expect(batched.events).toHaveLength(2);
    expect(batched.events[0]?.kind).toBe("left_press");
    expect(batched.events[1]?.kind).toBe("release");

    const wheel = extractMouseEvents("\x1b[<64;40;14M\x1b[<65;40;14M");
    expect(wheel.remainder).toBe("");
    expect(wheel.events.map((e) => e.kind)).toEqual(["wheel_up", "wheel_down"]);

    const plain = extractMouseEvents("hello world");
    expect(plain.events).toEqual([]);
    expect(plain.remainder).toBe("hello world");
  });
});

describe("Human-readable tool formatting & context window helpers", () => {
  const cwd = "/home/lucas/projects/devx";

  it("formats view, edit, grep, glob, bash, and MCP tools clearly in PT-BR", () => {
    expect(
      formatToolAction(
        {
          toolName: "view",
          args: { path: `${cwd}/src/tui/App.tsx`, view_range: [10, 45] },
          status: "ok",
        },
        cwd,
      ),
    ).toMatchObject({ category: "read", verb: "leu", target: "src/tui/App.tsx (L10-45)" });

    expect(
      formatToolAction(
        {
          toolName: "edit",
          args: { path: `${cwd}/src/core/types.ts`, old_str: "a", new_str: "a\nb\nc" },
          status: "ok",
        },
        cwd,
      ),
    ).toMatchObject({ category: "edit", verb: "editou", target: "src/core/types.ts (+3/-1)" });

    expect(
      formatToolAction(
        {
          toolName: "grep",
          args: { pattern: "ActivityFeed", path: `${cwd}/src` },
          status: "ok",
        },
        cwd,
      ),
    ).toMatchObject({ category: "search", verb: "buscou", target: '"ActivityFeed" em src' });

    expect(
      formatToolAction(
        {
          toolName: "bash",
          displayCommand: "npm test",
          args: { command: "cd /home/lucas/projects/devx && npm test" },
          status: "running",
        },
        cwd,
      ),
    ).toMatchObject({ category: "command", verb: "comando", target: "npm test", liveText: "executando: npm test" });

    expect(
      formatToolAction(
        {
          toolName: "buscar_clientes",
          toolTitle: "Buscar clientes",
          mcpServer: "crm",
          args: { query: "acme" },
          status: "ok",
        },
        cwd,
      ),
    ).toMatchObject({ verb: "crm", target: "Buscar clientes · acme" });
  });

  it("summarizes tool counts by category with proper PT-BR singular/plural and errors", () => {
    expect(
      summarizeToolCounts([
        { toolName: "view", status: "ok" },
        { toolName: "view", status: "ok" },
        { toolName: "grep", status: "ok" },
        { toolName: "edit", status: "ok" },
        { toolName: "bash", status: "error", error: "exit 1" },
      ]),
    ).toBe("5 ações (2 leituras, 1 busca, 1 edição, 1 cmd) · 1 erro");
  });

  it("formats context badges, bars, breakdowns, paths, durations, and previews", () => {
    expect(relativizePath(`${cwd}/src/index.ts`, cwd)).toBe("src/index.ts");
    expect(formatDurationMs(42)).toBe("42ms");
    expect(formatDurationMs(3200)).toBe("3,2s");
    expect(formatDurationMs(75_000)).toBe("1m15s");

    expect(formatContextBadge({ currentTokens: 48_000, tokenLimit: 200_000 })).toEqual({
      text: "[24% ctx]",
      percent: 24,
      color: "green",
    });
    expect(formatContextBadge({ currentTokens: 130_000, tokenLimit: 200_000 })).toEqual({
      text: "[65% ctx]",
      percent: 65,
      color: "yellow",
    });
    expect(formatContextBadge({ currentTokens: 170_000, tokenLimit: 200_000, estimated: true })).toEqual({
      text: "[~85% ctx]",
      percent: 85,
      color: "red",
    });

    expect(renderContextBar(50, 10)).toBe("[█████░░░░░]");
    expect(
      formatContextBreakdown({
        currentTokens: 50_000,
        tokenLimit: 200_000,
        systemTokens: 5_000,
        toolDefinitionsTokens: 15_000,
        conversationTokens: 30_000,
      }),
    ).toBe("Sistema 5,0k (10%) · Tools 15,0k (30%) · Conversa/resultados 30,0k (60%)");

    const preview = buildToolPreviewLines(
      {
        toolName: "edit",
        status: "ok",
        fileEdits: [{ kind: "edit", path: `${cwd}/src/a.ts` }],
        detailedOutput: "+ line 1\n+ line 2",
      },
      cwd,
      3,
    );
    expect(preview).toEqual(["arquivos: src/a.ts (edit)", "+ line 1", "+ line 2"]);
  });

  it("computes accurate hit regions for StagePipeline stepper clicks", () => {
    const regions = computeStagePipelineHitRegions([
      { id: "plan", title: "Planejar", agent: "planner", gate: "approval", status: "completed", durationMs: 12_000 },
      { id: "implement", title: "Desenvolver", agent: "developer", gate: "none", status: "pending" },
    ]);
    expect(regions).toHaveLength(2);
    expect(regions[0]!.stageId).toBe("plan");
    expect(regions[0]!.startCol).toBe(2);
    expect(regions[1]!.stageId).toBe("implement");
    expect(regions[1]!.startCol).toBe(regions[0]!.endCol + 4); // " → " is 3 cols
  });
});

it("reassembles SGR at every boundary and consumes unhandled buttons", () => {
  const packet = "\x1b[<0;12;5M";
  for (let i = 1; i < packet.length; i++) {
    const keys: string[] = [];
    const clicks: number[] = [];
    const input = createMouseInput((value) => keys.push(value), (ev) => clicks.push(ev.x));
    input.handle(packet.slice(1, i), { escape: i === 1 } as import("ink").Key);
    input.handle(packet.slice(i) + "\x1b[<1;3;2Mok", {} as import("ink").Key);
    expect(keys).toEqual(["ok"]);
    expect(clicks).toEqual([12]);
    input.dispose();
  }
});

it("excludes padding, gaps and the clipped ellipsis from wide labels", () => {
  expect(clickedLabel(7, 4, ["界", "abc"])).toBe(-1);
  expect(clickedLabel(8, 4, ["界", "abc"])).toBe(1);
  const regions = computeStagePipelineHitRegions(["界", "Teste", "Outro"].map((title) => ({
    id: title, title, agent: "a", gate: "none", status: "pending",
  })), undefined, 1, 11);
  // Only whole neighboring labels fit. The remaining room is not clickable.
  expect(regions).toEqual([{ stageId: "界", startCol: 2, endCol: 5 }]);
});

it("isolates the same tool ID across retries and bounds retained payloads", () => {
  const stages = [1, 2].map((attempt) => {
    const stage = createStageRunRecord({ stageId: "a", stageTitle: "A", agentId: "dev", attempt,
      gate: "none", requiredSkills: [], optionalSkills: [] });
    stage.tools.push({ stageKey: stage.key, stageId: "a", agentId: "dev", toolCallId: "same",
      toolName: "view", status: "ok", startedAtMs: 0, detailedOutput: "payload" });
    return stage;
  });
  const rows = buildFeedRows({
    timeline: stages.map((stage) => ({ kind: "stage", id: stage.key, stageKey: stage.key })),
    stageRuns: Object.fromEntries(stages.map((stage) => [stage.key, stage])),
    expandedStages: new Map([["a#1", true], ["a#2", true]]), expandedTools: new Set(["tool:a#2:same"]),
  });
  expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
  expect(rows.filter((row) => row.kind === "tool").map((row) => row.expanded)).toEqual([false, true]);
  const tool = stages[0]!.tools[0]!;
  const limited = withToolHistory(stages[0]!, [{ ...tool, status: "running" }, tool, { ...tool, toolCallId: "last" }], 2);
  expect(stageToolSummary(limited)).toContain("+1 anteriores omitidas");
  expect(limited.tools.map((item) => item.toolCallId)).toEqual(["same", "last"]);
  expect(formatContextBadge({ currentTokens: NaN, tokenLimit: 100 })).toBeUndefined();
});

it("formats a hook with its phase, name and command on one line", () => {
  expect(formatToolAction({
    toolName: "hook", toolTitle: "before:  prepare\nreport",
    displayCommand: "node  check.mjs", status: "running",
  })).toEqual({
    category: "command", verb: "hook", target: "before: prepare report · node check.mjs",
    liveText: "executando hook: before: prepare report",
  });
});

describe("Collapsed stage accordion", () => {
  const stage = createStageRunRecord({
    stageId: "plan", stageTitle: "Plano Técnico", agentId: "architect", attempt: 1,
    gate: "approval", requiredSkills: [], optionalSkills: [],
  });
  const tool = {
    stageKey: stage.key, stageId: stage.stageId, agentId: stage.agentId,
    toolName: "view", args: { path: "copilot-instructions.md" }, startedAtMs: 0,
  };
  const failed = { ...tool, toolCallId: "t1", status: "error" as const, error: "Path does not exist" };
  const ok = { ...tool, toolCallId: "t2", status: "ok" as const };
  const live = { ...tool, toolCallId: "t3", status: "running" as const };
  const errorRow = {
    kind: "stage_summary", isError: true, text: "✗ leu copilot-instructions.md — Path does not exist",
  };

  function details(overrides: Partial<typeof stage>, expanded = false) {
    return buildFeedRows({
      timeline: [{ kind: "stage", id: "tl-1", stageKey: stage.key }],
      stageRuns: { [stage.key]: { ...stage, tools: [failed], ...overrides } },
      expandedStages: new Map([[stage.key, expanded]]),
      expandedTools: new Set(),
    }).slice(1);
  }

  it.each(["completed", "awaiting_approval", "skipped"] as const)(
    "keeps tool failures in the expanded history for %s stages",
    (status) => {
      const run = { status, outputSummary: "Plano técnico", lastCompletedToolId: failed.toolCallId };
      expect(details(run)).toMatchObject([{ kind: "stage_summary", text: "Plano técnico" }]);
      expect(details(run)[0]).not.toHaveProperty("isError", true);
      expect(details(run, true)[0]).toMatchObject({ kind: "tool", tool: failed });
      expect(details({ status })).toEqual([]);
    },
  );

  it("handles older sessions without event order", () => {
    expect(details({ status: "completed", tools: [failed, ok], outputSummary: "Plano" }))
      .toMatchObject([{ text: "Plano" }]);
    expect(details({ tools: [failed, ok] })).toEqual([]);
    expect(details({})).toMatchObject([errorRow]);
    expect(details({ outputSummary: "Plano" })).toMatchObject([{ text: "Plano" }]);
  });

  it("shows a new error over an earlier message until another message arrives", () => {
    const run = { outputSummary: "Plano", lastCompletedToolId: failed.toolCallId };
    expect(details(run)).toMatchObject([errorRow]);
    expect(details({ ...run, lastCompletedToolId: null })).toMatchObject([{ text: "Plano" }]);
  });

  it("prioritizes live tools and uses completion order for parallel calls", () => {
    for (const tools of [[live, failed], [failed, live]]) {
      expect(details({ tools, lastCompletedToolId: failed.toolCallId })).toMatchObject([{ kind: "live_tool" }]);
    }
    expect(details({ tools: [ok, failed], lastCompletedToolId: ok.toolCallId })).toEqual([]);
    expect(details({ tools: [failed, ok], lastCompletedToolId: failed.toolCallId })).toMatchObject([errorRow]);
  });

  it("prefers the stage error and falls back to a failed tool on failure", () => {
    const run = { status: "failed" as const, tools: [failed, ok], outputSummary: "Plano" };
    expect(details(run)).toMatchObject([errorRow]);
    expect(details({ ...run, error: "Timeout" })).toMatchObject([{ isError: true, text: "Erro: Timeout" }]);
  });
});

describe("long workflow stage packing and active-stage windowing", () => {
  const tenStages = [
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

  it("wraps all 10 stages across multiple lines without overflow on a typical terminal", () => {
    const lines = packComposeStageLines(tenStages, 142);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.flat().map((item) => item.index + 1)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

    const wide = computeComposeStageViewport({
      stages: tenStages,
      columns: 150,
      rows: 40,
      isFullScreen: true,
    });
    expect(wide.hasOverflow).toBe(false);
    expect(wide.visibleLines).toHaveLength(lines.length);
    expect(wide.firstVisibleStage).toBe(1);
    expect(wide.lastVisibleStage).toBe(10);
  });

  it("bounds height and supports clamped scrolling on compact 80x24 terminals", () => {
    const top = computeComposeStageViewport({
      stages: tenStages,
      columns: 80,
      rows: 24,
      stageScrollOffset: 0,
      isFullScreen: true,
    });
    expect(top.hasOverflow).toBe(true);
    expect(top.showInlineHint).toBe(true);
    expect(top.visibleLines).toHaveLength(1);
    expect(top.maxScrollOffset).toBeGreaterThan(0);

    const bottom = computeComposeStageViewport({
      stages: tenStages,
      columns: 80,
      rows: 24,
      stageScrollOffset: 999,
      isFullScreen: true,
    });
    expect(bottom.scrollOffset).toBe(bottom.maxScrollOffset);
    expect(bottom.lastVisibleStage).toBe(10);
  });

  it("windows the 1-line StagePipeline stepper around the running stage and keeps hit regions aligned", () => {
    const pipelineStages = tenStages.map((s, idx) => ({
      id: s.id,
      title: s.title,
      agent: "developer",
      gate: s.gate,
      status: (idx < 5 ? "completed" : idx === 5 ? "running" : "pending") as
        | "completed"
        | "running"
        | "pending",
      durationMs: idx < 5 ? 12_000 : undefined,
    }));

    const win = computeStagePipelineWindow(pipelineStages, undefined, 90);
    expect(win.focusIndex).toBe(5);
    expect(win.start).toBeLessThanOrEqual(5);
    expect(win.end).toBeGreaterThan(5);
    expect(win.hasLeftEllipsis).toBe(true);
    expect(win.hasRightEllipsis).toBe(true);

    const regions = computeStagePipelineHitRegions(pipelineStages, undefined, 1, 90);
    expect(regions.some((r) => r.stageId === "s6")).toBe(true);
    // Left ellipsis "… " occupies 2 columns after leftPadding (col 2..3), so first visible stage starts at col 4.
    expect(regions[0]!.startCol).toBe(4);
  });
});

it("reserva colunas para grafemas largos e exclui reticências da etapa em foco", () => {
  const stages = ["A", "界界界界界", "B"].map((title, i) => ({
    id: title, title, agent: "dev", gate: "none" as const,
    status: i === 1 ? "failed" as const : "completed" as const,
  }));
  expect(computeStagePipelineWindow(stages, undefined, 8)).toMatchObject({
    focusIndex: 1, start: 1, end: 2, clippedText: "界界",
  });
  expect(computeStagePipelineHitRegions(stages, undefined, 1, 8)).toEqual([
    { stageId: stages[1]!.id, startCol: 2, endCol: 7 },
  ]);
  expect(computeStagePipelineHitRegions(stages, undefined, 1, 1)).toEqual([]);
  const completed = stages.map(s => ({ ...s, status: "completed" as const }));
  expect(computeStagePipelineWindow(completed, undefined, 8)).toMatchObject({ focusIndex: 2, start: 2 });
  const pending = stages.map(s => ({ ...s, status: "pending" as const }));
  expect(computeStagePipelineWindow(pending, undefined, 8)).toMatchObject({
    focusIndex: 0, start: 0, end: 1, hasRightEllipsis: true,
  });
});

it("contabiliza continuações de títulos e preserva o badge de aprovação", () => {
  const stage = { id: "wide", title: "界".repeat(28) + " revisão final", optional: true, gate: "approval" as const };
  const stages = [stage, { ...stage, id: "next", title: "fim" }];
  const lines = packComposeStageLines(stages, 36);
  expect(lines.length).toBeGreaterThan(2);
  const text = lines.map(line => line.map(i => i.title + i.badge + (i.arrow ? " →" : "")).join(" "));
  expect(text.every(t => stringWidth(t) <= 36)).toBe(true);
  expect(text.join("").match(/界/g)).toHaveLength(28);
  expect(text.join(" ")).toContain("[opcional · aprovação]");
  const viewport = computeComposeStageViewport({ stages, rows: 24, columns: 44, stageScrollOffset: 1 });
  expect(viewport.firstVisibleStage).toBe(1);
  expect(viewport.maxScrollOffset).toBe(lines.length - 1);
  expect(computeComposeStageViewport({ stages }).hasOverflow).toBe(false);
});

it("agrupa só aprovações por regra por tentativa e preserva recusas e decisões manuais", () => {
  const record = { id: "p", timestamp: "", workflowId: "w", stageId: "a", attempt: 1,
    category: "read", source: "sdk", target: process.cwd(), decision: "approved_by_rule" } as const;
  const events = [record, { ...record, reason: "piloto automático" }, { ...record, attempt: 2 },
    { ...record, decision: "approved" }, { ...record, decision: "denied_by_rules" }] as const;
  const rows = (showDetails: boolean) => buildFeedRows({
    timeline: events.map((record, i) => ({ kind: "permission", id: String(i), record })),
    stageRuns: {}, expandedStages: new Map(), expandedTools: new Set(), workingDirectory: process.cwd(), showDetails,
  });
  expect(rows(false)).toMatchObject([
    { detail: "a · 2 automáticas" }, { detail: "a · 1 automática" },
    { entryKind: "decision" }, { entryKind: "error" },
  ]);
  expect(rows(true)).toHaveLength(5);
  expect(rows(true)[1]).toMatchObject({ detail: "Piloto automático · Leitura de arquivo: . → aprovada por regra" });
});

it("abre a etapa em execução e respeita a escolha manual ao concluir", () => {
  const stage = createStageRunRecord({ stageId: "a", stageTitle: "A", agentId: "dev", attempt: 1,
    gate: "none", requiredSkills: [], optionalSkills: [] });
  const render = (expandedStages = new Map<string, boolean>()) => buildFeedRows({
    timeline: [{ kind: "stage", id: "a", stageKey: stage.key }],
    stageRuns: { [stage.key]: stage }, expandedStages, expandedTools: new Set(),
  })[0];
  expect(render()).toMatchObject({ expanded: true });
  expect(render(new Map([[stage.key, false]]))).toMatchObject({ expanded: false });
  stage.status = "completed";
  expect(render()).toMatchObject({ expanded: false });
  expect(render(new Map([[stage.key, true]]))).toMatchObject({ expanded: true });
});
