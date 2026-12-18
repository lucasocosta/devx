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
import { buildFeedRows, createStageRunRecord, withToolHistory, stageToolSummary, computeStagePipelineHitRegions } from "../../src/tui/feed-model.js";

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
  expect(regions).toEqual([{ stageId: "界", startCol: 2, endCol: 5 }, { stageId: "Teste", startCol: 9, endCol: 11 }]);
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
    expandedStages: new Set(["a#1", "a#2"]), expandedTools: new Set(["tool:a#2:same"]),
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
      expandedStages: new Set(expanded ? [stage.key] : []),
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
