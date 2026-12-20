import stringWidth from "string-width";
import { createEmptyUsageMetrics } from "../core/usage.js";
import { buildToolPreviewLines, formatContextBadge, formatDurationMs, formatToolAction, summarizeToolCounts, } from "./tool-format.js";
export function createStageRunRecord(params) {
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
function collapsedToolError(stage) {
    if (stage.status === "failed")
        return stage.tools.findLast((tool) => tool.status === "error");
    if (stage.status !== "running" || stage.lastCompletedToolId === null)
        return;
    // Tools keep their start order even when parallel calls finish out of order.
    if (stage.lastCompletedToolId !== undefined) {
        return stage.tools.find((tool) => tool.toolCallId === stage.lastCompletedToolId && tool.status === "error");
    }
    const last = stage.tools.at(-1);
    return !stage.outputSummary && last?.status === "error" ? last : undefined;
}
export function buildFeedRows(params) {
    const { timeline, stageRuns, expandedStages, expandedTools, workingDirectory, nowMs } = params;
    const rows = [];
    for (const item of timeline) {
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
        if (!stage)
            continue;
        const expanded = expandedStages.has(stage.key);
        const badge = formatContextBadge(stage.contextWindow);
        const elapsedMs = typeof stage.durationMs === "number"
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
            badgeText: stage.stageKind === "parallel" ? "[parallel]" : stage.stageKind === "script"
                ? "[script]"
                : stage.stageKind === "workflow"
                    ? "[workflow]"
                    : (badge?.text ?? "[info]"),
            badgeColor: stage.stageKind === "script"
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
                    text: stage.stageKind === "parallel"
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
            }
            else {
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
            }
            else if (stage.outputSummary) {
                rows.push({
                    id: `stage-out:${stage.key}`,
                    kind: "stage_summary",
                    stageKey: stage.key,
                    text: `Saída: ${stage.outputSummary}`,
                    selectable: false,
                });
            }
        }
        else {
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
            }
            else if (stage.error) {
                rows.push({
                    id: `stage-err:${stage.key}`,
                    kind: "stage_summary",
                    stageKey: stage.key,
                    text: `Erro: ${stage.error.replace(/\s+/g, " ")}`,
                    isError: true,
                    selectable: false,
                });
            }
            else if (relevantFailedTool) {
                const formatted = formatToolAction(relevantFailedTool, workingDirectory);
                rows.push({
                    id: `stage-tool-err:${stage.key}`,
                    kind: "stage_summary",
                    stageKey: stage.key,
                    text: `✗ ${formatted.verb} ${formatted.target}${relevantFailedTool.error ? ` — ${relevantFailedTool.error}` : ""}`,
                    isError: true,
                    selectable: false,
                });
            }
            else if (stage.outputSummary) {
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
function formatCompactStageElapsed(ms) {
    const secs = Math.max(0, Math.floor(ms / 1000));
    if (secs < 60)
        return `${secs}s`;
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return `${mins}m${String(rem).padStart(2, "0")}s`;
}
/**
 * Computes exact 1-based terminal column ranges for each stage in the
 * 1-line StagePipeline stepper so mouse clicks open the exact clicked stage.
 */
export function computeStagePipelineHitRegions(stages, nowMs, leftPadding = 1, width = Infinity) {
    const regions = [];
    let col = 1 + leftPadding; // 1-based column after root paddingX
    for (let idx = 0; idx < stages.length; idx++) {
        const stage = stages[idx];
        const elapsedMs = typeof stage.durationMs === "number"
            ? stage.durationMs
            : stage.startedAtMs && nowMs
                ? Math.max(0, nowMs - stage.startedAtMs)
                : undefined;
        const elapsedStr = typeof elapsedMs === "number" && stage.status !== "pending"
            ? ` (${formatCompactStageElapsed(elapsedMs)})`
            : "";
        // icon (1 col) + space (1 col) + title + elapsed
        const labelText = `✓ ${stage.title}${elapsedStr}`;
        const width = stringWidth(labelText);
        regions.push({
            stageId: stage.id,
            startCol: col,
            endCol: col + width - 1,
        });
        col += width;
        if (idx < stages.length - 1) {
            col += stringWidth(" → ");
        }
    }
    const last = leftPadding + width;
    if (col - 1 <= last)
        return regions;
    // The last visible column belongs to Ink's truncation ellipsis.
    return regions.filter((r) => r.startCol < last).map((r) => ({
        ...r, endCol: Math.min(r.endCol, last - 1),
    }));
}
// Each retained call can contain several kilobytes of output. Prefer evicting
// completed calls and make omissions visible instead of reporting a false total.
export function withToolHistory(stage, tools, limit = 200) {
    if (tools.length <= limit)
        return { ...stage, tools };
    const oldestFinished = tools.findIndex((tool) => tool.status !== "running");
    return {
        ...stage,
        omittedTools: (stage.omittedTools ?? 0) + 1,
        tools: tools.toSpliced(Math.max(0, oldestFinished), 1),
    };
}
export function stageToolSummary(stage) {
    const summary = summarizeToolCounts(stage.tools);
    return stage.omittedTools ? `+${stage.omittedTools} anteriores omitidas · ${summary}` : summary;
}
//# sourceMappingURL=feed-model.js.map