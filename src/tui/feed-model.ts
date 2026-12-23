import { permissionCategoryLabel, permissionDecisionLabel } from "../core/permissions.js";
import stringWidth from "string-width";
import type {
  ContextWindowUsage,
  GateMode,
  PermissionDecisionRecord,
  ProducedArtifactRef,
  StageExecutionKind,
  StageStatus,
  ToolFileEdit,
  UsageMetrics,
} from "../core/types.js";
import { createEmptyUsageMetrics } from "../core/usage.js";
import {
  buildToolPreviewLines,
  formatContextBadge,
  formatDurationMs,
  formatToolAction,
  relativizePath,
  summarizeToolCounts,
} from "./tool-format.js";
import type { StageSummaryItem } from "./components/StagePipeline.js";

export interface ToolCallRecord {
  toolCallId: string;
  stageKey: string;
  stageId: string;
  agentId: string;
  toolName: string;
  toolTitle?: string;
  args?: unknown;
  argsSummary?: string;
  displayCommand?: string;
  readOnly?: boolean;
  mcpServer?: string;
  status: "running" | "ok" | "error";
  startedAtMs: number;
  durationMs?: number;
  resultSummary?: string;
  detailedOutput?: string;
  fileEdits?: ToolFileEdit[];
  error?: string;
}

export interface SubagentRunRecord {
  toolCallId?: string;
  name: string;
  displayName: string;
  status: "running" | "ok" | "error";
}

export interface StageRunRecord {
  key: string;
  stageId: string;
  stageTitle: string;
  stageKind?: StageExecutionKind;
  agentId: string;
  attempt: number;
  gate: GateMode;
  model?: string;
  reasoningEffort?: string;
  status: StageStatus;
  startedAtMs: number;
  durationMs?: number;
  requiredSkills: string[];
  optionalSkills: string[];
  customTools?: string[];
  mcpServers?: string[];
  loadedSkills: Array<{ id: string; trigger: string; fromCache: boolean }>;
  invokedSkills: string[];
  subagents: SubagentRunRecord[];
  tools: ToolCallRecord[];
  omittedTools?: number;
  /** null after an agent message, undefined for older sessions without event order. */
  lastCompletedToolId?: string | null;
  outputSummary?: string;
  output?: string;
  producedArtifacts?: ProducedArtifactRef[];
  verdict?: string;
  verdictTarget?: string;
  error?: string;
  usage: UsageMetrics;
  compactions?: number;
  lastInputTokens?: number;
  contextWindow?: ContextWindowUsage;
}

export type FeedTimelineItem =
  /** `merged` conta decisões automáticas da mesma etapa que saíram da timeline pelo limite. */
  | { kind: "permission"; id: string; record: PermissionDecisionRecord; merged?: number }
  | { kind: "stage"; id: string; stageKey: string }
  | {
      kind: "event";
      id: string;
      entryKind: "info" | "decision" | "intervention" | "error";
      label: string;
      detail: string;
      meta?: string;
    };

const MAX_TIMELINE_ITEMS = 200;

const permissionStageKey = (record: PermissionDecisionRecord) =>
  record.callPath ?? `${record.stageId}#${record.attempt}`;

/**
 * Acrescenta um item e, acima do limite, descarta o mais antigo que possa sair.
 * A linha da etapa sempre fica, pois as ferramentas e o progresso dependem dela.
 * Permissões automáticas são somadas à primeira da etapa para manter a contagem.
 */
export function appendTimelineItem(timeline: FeedTimelineItem[], item: FeedTimelineItem): FeedTimelineItem[] {
  const next = [...timeline, item];
  if (next.length <= MAX_TIMELINE_ITEMS) return next;
  const firstAutomatic = new Map<string, number>();
  // O item recém-chegado nunca é o descartado.
  for (let index = 0; index < timeline.length; index++) {
    const current = next[index]!;
    if (current.kind === "stage") continue;
    if (current.kind === "permission" && current.record.decision === "approved_by_rule") {
      const key = permissionStageKey(current.record);
      const first = firstAutomatic.get(key);
      if (first === undefined) {
        firstAutomatic.set(key, index);
        continue;
      }
      const kept = next[first] as Extract<FeedTimelineItem, { kind: "permission" }>;
      next[first] = { ...kept, merged: (kept.merged ?? 0) + 1 + (current.merged ?? 0) };
    }
    next.splice(index, 1);
    break;
  }
  return next;
}

export type FeedRow =
  | {
      id: string;
      kind: "stage";
      stageKey: string;
      stage: StageRunRecord;
      expanded: boolean;
      selectable: true;
      summaryText: string;
      badgeText?: string;
      badgeColor?: "gray" | "green" | "yellow" | "red" | "blue" | "magenta";
      durationText: string;
    }
  | {
      id: string;
      kind: "stage_summary";
      stageKey: string;
      text: string;
      isError?: boolean;
      selectable: false;
    }
  | {
      id: string;
      kind: "live_tool";
      stageKey: string;
      text: string;
      selectable: false;
    }
  | {
      id: string;
      kind: "tool";
      stageKey: string;
      toolCallId: string;
      tool: ToolCallRecord;
      verb: string;
      target: string;
      durationText: string;
      expanded: boolean;
      selectable: true;
    }
  | {
      id: string;
      kind: "tool_detail";
      stageKey: string;
      toolCallId: string;
      text: string;
      isHint?: boolean;
      selectable: false;
    }
  | {
      id: string;
      kind: "event";
      entryKind: "info" | "decision" | "intervention" | "error";
      label: string;
      detail: string;
      meta?: string;
      selectable: false;
    };

export function createStageRunRecord(params: {
  key?: string;
  stageId: string;
  stageTitle: string;
  stageKind?: StageExecutionKind;
  agentId: string;
  attempt: number;
  gate: GateMode;
  model?: string;
  reasoningEffort?: string;
  requiredSkills: string[];
  optionalSkills: string[];
  customTools?: string[];
  mcpServers?: string[];
  startedAtMs?: number;
}): StageRunRecord {
  return {
    key: params.key ?? `${params.stageId}#${params.attempt}`,
    stageId: params.stageId,
    stageTitle: params.stageTitle,
    stageKind: params.stageKind ?? "agent",
    agentId: params.agentId,
    attempt: params.attempt,
    gate: params.gate,
    model: params.model,
    reasoningEffort: params.reasoningEffort,
    status: "running",
    startedAtMs: params.startedAtMs ?? Date.now(),
    requiredSkills: [...params.requiredSkills],
    optionalSkills: [...params.optionalSkills],
    ...(params.customTools && params.customTools.length > 0 ? { customTools: [...params.customTools] } : {}),
    ...(params.mcpServers && params.mcpServers.length > 0 ? { mcpServers: [...params.mcpServers] } : {}),
    loadedSkills: [],
    invokedSkills: [],
    subagents: [],
    tools: [],
    usage: createEmptyUsageMetrics(),
  };
}

function collapsedToolError(stage: StageRunRecord): ToolCallRecord | undefined {
  if (stage.status === "failed") return stage.tools.findLast((tool) => tool.status === "error");
  if (stage.status !== "running" || stage.lastCompletedToolId === null) return;

  // Tools keep their start order even when parallel calls finish out of order.
  if (stage.lastCompletedToolId !== undefined) {
    return stage.tools.find((tool) => tool.toolCallId === stage.lastCompletedToolId && tool.status === "error");
  }
  const last = stage.tools.at(-1);
  return !stage.outputSummary && last?.status === "error" ? last : undefined;
}

export function buildFeedRows(params: {
  timeline: FeedTimelineItem[];
  stageRuns: Record<string, StageRunRecord>;
  expandedStages: ReadonlyMap<string, boolean>;
  showDetails?: boolean;
  expandedTools: ReadonlySet<string>;
  workingDirectory?: string;
  nowMs?: number;
}): FeedRow[] {
  const { timeline, stageRuns, expandedStages, expandedTools, workingDirectory, nowMs } = params;
  const rows: FeedRow[] = [];

  const automatic = new Map<string, { count: number; row: Extract<FeedRow, { kind: "event" }> }>();

  for (const item of timeline) {
    if (item.kind === "permission") {
      const { record } = item;
      const key = permissionStageKey(record);
      if (!params.showDetails && record.decision === "approved_by_rule") {
        let group = automatic.get(key);
        if (!group) {
          const row = { id: item.id, kind: "event", entryKind: "info", label: "permissões",
            detail: "", selectable: false } as const;
          group = { count: 0, row };
          automatic.set(key, group);
          rows.push(row);
        }
        const count = group.count += 1 + (item.merged ?? 0);
        group.row.detail = `${stageRuns[key]?.stageTitle ?? record.stageId} · ${count} ${count === 1 ? "automática" : "automáticas"}`;
        continue;
      }
      const target = record.category === "read" || record.category === "write"
        ? relativizePath(record.target, workingDirectory) : record.target;
      const pilot = record.reason === "piloto automático" ? "Piloto automático · " : "";
      rows.push({
        id: item.id, kind: "event", selectable: false, label: "permissão",
        entryKind: record.decision.startsWith("approved") ? "decision" : "error",
        detail: `${pilot}${permissionCategoryLabel(record.category)}: ${target} → ${permissionDecisionLabel(record.decision)}`,
      });
      if (item.merged) {
        rows.push({
          id: `${item.id}:omitidas`, kind: "event", entryKind: "info", label: "permissões", selectable: false,
          detail: `${stageRuns[key]?.stageTitle ?? record.stageId} · +${item.merged} ${item.merged === 1 ? "automática omitida" : "automáticas omitidas"}`,
        });
      }
      continue;
    }
    if (item.kind === "event") {
      rows.push({
        id: item.id,
        kind: "event",
        entryKind: item.entryKind,
        label: item.label,
        detail: item.detail,
        meta: item.meta,
        selectable: false,
      });
      continue;
    }

    const stage = stageRuns[item.stageKey];
    if (!stage) continue;

    const expanded = expandedStages.get(stage.key) ?? (stage.status === "running");
    const badge = formatContextBadge(stage.contextWindow);
    const elapsedMs =
      typeof stage.durationMs === "number"
        ? stage.durationMs
        : stage.status === "running" && nowMs
          ? Math.max(0, nowMs - stage.startedAtMs)
          : undefined;
    const durationText = formatDurationMs(elapsedMs);
    const summaryText = stageToolSummary(stage);

    rows.push({
      id: `stage:${stage.key}`,
      kind: "stage",
      stageKey: stage.key,
      stage,
      expanded,
      selectable: true,
      summaryText,
      badgeText:
        stage.stageKind === "parallel" ? "[parallel]" : stage.stageKind === "script"
          ? "[script]"
          : stage.stageKind === "workflow"
            ? "[workflow]"
            : (badge?.text ?? "[info]"),
      badgeColor:
        stage.stageKind === "script"
          ? "blue"
          : stage.stageKind === "workflow"
            ? "magenta"
            : (badge?.color ?? "gray"),
      durationText,
    });

    if (expanded) {
      if (stage.tools.length === 0) {
        rows.push({
          id: `stage-empty:${stage.key}`,
          kind: "stage_summary",
          stageKey: stage.key,
          text:
            stage.stageKind === "parallel"
              ? stage.status === "running" ? "Executando revisões em paralelo..." : "Revisões finalizadas."
              : stage.stageKind === "workflow"
              ? stage.status === "running"
                ? "Executando etapas do sub-workflow..."
                : "Sub-workflow finalizado (veja as sub-etapas no feed)."
              : stage.status === "running"
                ? "Aguardando primeira ação do agente..."
                : "Nenhuma chamada de ferramenta nesta etapa.",
          selectable: false,
        });
      } else {
        for (const tool of stage.tools) {
          const formatted = formatToolAction(tool, workingDirectory);
          const id = `tool:${stage.key}:${tool.toolCallId}`;
          const toolExpanded = expandedTools.has(id);
          rows.push({
            id,
            kind: "tool",
            stageKey: stage.key,
            toolCallId: tool.toolCallId,
            tool,
            verb: formatted.verb,
            target: formatted.target,
            durationText: tool.status === "running" ? "..." : formatDurationMs(tool.durationMs),
            expanded: toolExpanded,
            selectable: true,
          });

          if (toolExpanded) {
            const previewLines = buildToolPreviewLines(tool, workingDirectory, 4);
            previewLines.forEach((line, idx) => {
              rows.push({
                id: `tool-detail:${id}:${idx}`,
                kind: "tool_detail",
                stageKey: stage.key,
                toolCallId: tool.toolCallId,
                text: line,
                selectable: false,
              });
            });
            rows.push({
              id: `tool-hint:${id}`,
              kind: "tool_detail",
              stageKey: stage.key,
              toolCallId: tool.toolCallId,
              text: "[Ctrl+O] abrir saída completa na modal do agente",
              isHint: true,
              selectable: false,
            });
          }
        }
      }

      if (stage.error) {
        rows.push({
          id: `stage-err:${stage.key}`,
          kind: "stage_summary",
          stageKey: stage.key,
          text: `Erro: ${stage.error.replace(/\s+/g, " ")}`,
          isError: true,
          selectable: false,
        });
      } else if (stage.outputSummary) {
        rows.push({
          id: `stage-out:${stage.key}`,
          kind: "stage_summary",
          stageKey: stage.key,
          text: `Saída: ${stage.outputSummary}`,
          selectable: false,
        });
      }
    } else {
      const runningTool = stage.status === "running" && stage.tools.findLast((t) => t.status === "running");
      const relevantFailedTool = collapsedToolError(stage);
      if (runningTool) {
        const formatted = formatToolAction(runningTool, workingDirectory);
        rows.push({
          id: `live-tool:${stage.key}`,
          kind: "live_tool",
          stageKey: stage.key,
          text: formatted.liveText,
          selectable: false,
        });
      } else if (stage.error) {
        rows.push({
          id: `stage-err:${stage.key}`,
          kind: "stage_summary",
          stageKey: stage.key,
          text: `Erro: ${stage.error.replace(/\s+/g, " ")}`,
          isError: true,
          selectable: false,
        });
      } else if (relevantFailedTool) {
        const formatted = formatToolAction(relevantFailedTool, workingDirectory);
        rows.push({
          id: `stage-tool-err:${stage.key}`,
          kind: "stage_summary",
          stageKey: stage.key,
          text: `✗ ${formatted.verb} ${formatted.target}${relevantFailedTool.error ? ` — ${relevantFailedTool.error}` : ""}`,
          isError: true,
          selectable: false,
        });
      } else if (stage.outputSummary) {
        rows.push({
          id: `stage-out:${stage.key}`,
          kind: "stage_summary",
          stageKey: stage.key,
          text: stage.outputSummary,
          selectable: false,
        });
      }
    }
  }

  return rows;
}

export interface StageHitRegion {
  stageId: string;
  /** 1-based inclusive start column */
  startCol: number;
  /** 1-based inclusive end column */
  endCol: number;
}

function formatCompactStageElapsed(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${mins}m${String(rem).padStart(2, "0")}s`;
}

export interface StagePipelineWindow {
  start: number;
  end: number;
  focusIndex: number;
  hasLeftEllipsis: boolean;
  hasRightEllipsis: boolean;
  /** Prefix of an oversized, single visible label, excluding its icon and space. */
  clippedText?: string;
}

export function stagePipelineWidth(columns: number): number {
  return Math.max(0, columns - 2);
}

export function activeStageIndex(stages: StageSummaryItem[]): number {
  const active = stages.findIndex(
    (s) => s.status === "running" || s.status === "awaiting_approval",
  );
  if (active >= 0) return active;
  const failed = stages.findIndex((s) => s.status === "failed");
  if (failed >= 0) return failed;
  for (let i = stages.length - 1; i >= 0; i--) {
    if (stages[i]!.status !== "pending") return i;
  }
  return 0;
}

export function stageElapsedText(stage: StageSummaryItem, nowMs?: number): string {
  const elapsedMs =
    typeof stage.durationMs === "number"
      ? stage.durationMs
      : stage.startedAtMs && nowMs
        ? Math.max(0, nowMs - stage.startedAtMs)
        : undefined;
  return typeof elapsedMs === "number" && stage.status !== "pending"
      ? ` (${formatCompactStageElapsed(elapsedMs)})`
      : "";
}

function stageStepperWidth(stage: StageSummaryItem, nowMs?: number): number {
  return 2 + stringWidth(stage.title + stageElapsedText(stage, nowMs));
}

/**
 * Computes the visible slice of stages in the 1-line StagePipeline stepper,
 * keeping the currently active stage in view when a workflow has many stages.
 */
export function computeStagePipelineWindow(
  stages: StageSummaryItem[],
  nowMs?: number,
  width = Infinity,
): StagePipelineWindow {
  if (stages.length === 0 || width <= 0) {
    return { start: 0, end: 0, focusIndex: 0, hasLeftEllipsis: false, hasRightEllipsis: false };
  }
  const focusIndex = activeStageIndex(stages);
  const widths = stages.map((stage) => stageStepperWidth(stage, nowMs));
  const sepWidth = stringWidth(" → ");
  const totalWidth =
    widths.reduce((sum, w) => sum + w, 0) + Math.max(0, stages.length - 1) * sepWidth;

  if (!Number.isFinite(width) || totalWidth <= width) {
    return {
      start: 0,
      end: stages.length,
      focusIndex,
      hasLeftEllipsis: false,
      hasRightEllipsis: false,
    };
  }

  const windowWidth = (start: number, end: number): number => {
    let total = 0;
    for (let i = start; i < end; i++) {
      total += widths[i]!;
      if (i > start) total += sepWidth;
    }
    if (start > 0) total += 2; // "… "
    if (end < stages.length) total += 2; // " …"
    return total;
  };

  let start = focusIndex;
  let end = focusIndex + 1;

  if (windowWidth(start, end) > width) {
    // Prioritize the active label over context markers. Clip once here so
    // clicks also exclude the ellipsis after a double-width grapheme.
    const remaining = width - widths[start]!;
    const hasLeftEllipsis = start > 0 && remaining >= 2;
    const hasRightEllipsis = end < stages.length && remaining >= (hasLeftEllipsis ? 4 : 2);
    const single = { start, end, focusIndex, hasLeftEllipsis, hasRightEllipsis };
    if (remaining >= 0) return single;
    const stage = stages[start]!;
    const text = stage.title + stageElapsedText(stage, nowMs);
    let clippedText = "";
    let space = width - 3; // icon, space and truncation mark
    for (const { segment } of new Intl.Segmenter().segment(text)) {
      space -= stringWidth(segment);
      if (space < 0) break;
      clippedText += segment;
    }
    return { ...single, clippedText };
  }

  // Prefer showing the immediate next stage if it fits alongside the active stage.
  if (end < stages.length && windowWidth(start, end + 1) <= width) {
    end++;
  }
  // Then pull in preceding context, followed by any remaining upcoming stages.
  while (start > 0 && windowWidth(start - 1, end) <= width) {
    start--;
  }
  while (end < stages.length && windowWidth(start, end + 1) <= width) {
    end++;
  }

  return {
    start,
    end,
    focusIndex,
    hasLeftEllipsis: start > 0,
    hasRightEllipsis: end < stages.length,
  };
}

/**
 * Computes exact 1-based terminal column ranges for each stage in the
 * 1-line StagePipeline stepper so mouse clicks open the exact clicked stage.
 */
export function computeStagePipelineHitRegions(
  stages: StageSummaryItem[],
  nowMs?: number,
  leftPadding = 1,
  width = Infinity,
): StageHitRegion[] {
  const win = computeStagePipelineWindow(stages, nowMs, width);
  const regions: StageHitRegion[] = [];
  let col = 1 + leftPadding + (win.hasLeftEllipsis ? 2 : 0); // 1-based column after root paddingX

  for (let idx = win.start; idx < win.end; idx++) {
    const stage = stages[idx]!;
    const itemWidth = win.clippedText === undefined
      ? stageStepperWidth(stage, nowMs)
      : Math.min(width - 1, 2 + stringWidth(win.clippedText));
    if (itemWidth <= 0) continue;
    regions.push({
      stageId: stage.id,
      startCol: col,
      endCol: col + itemWidth - 1,
    });
    col += itemWidth;
    if (idx < win.end - 1) {
      col += stringWidth(" → ");
    }
  }

  return regions;
}


// Each retained call can contain several kilobytes of output. Prefer evicting
// completed calls and make omissions visible instead of reporting a false total.
export function withToolHistory(stage: StageRunRecord, tools: ToolCallRecord[], limit = 200): StageRunRecord {
  if (tools.length <= limit) return { ...stage, tools };
  const oldestFinished = tools.findIndex((tool) => tool.status !== "running");
  return {
    ...stage,
    omittedTools: (stage.omittedTools ?? 0) + 1,
    tools: tools.toSpliced(Math.max(0, oldestFinished), 1),
  };
}

export function stageToolSummary(stage: StageRunRecord): string {
  const summary = summarizeToolCounts(stage.tools);
  return stage.omittedTools ? `+${stage.omittedTools} anteriores omitidas · ${summary}` : summary;
}
