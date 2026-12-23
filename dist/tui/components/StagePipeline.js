import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import React from "react";
import wrapAnsi from "wrap-ansi";
import { Box, useStdout } from "ink";
import { Text } from "./Text.js";
import { budgetUsage, formatBudgetLimit, formatUsageDetails } from "../../core/usage.js";
import { activeStageIndex, computeStagePipelineWindow, stageElapsedText, stagePipelineWidth } from "../feed-model.js";
function stageBadge(status, spinnerFrame) {
    switch (status) {
        case "completed":
            return { icon: "✓", color: "green" };
        case "running":
            return { icon: spinnerFrame, color: "cyan" };
        case "awaiting_approval":
            return { icon: "?", color: "yellow" };
        case "blocked":
            return { icon: "⊘", color: "yellow" };
        case "failed":
            return { icon: "✗", color: "red" };
        case "skipped":
            return { icon: "–", color: "gray" };
        default:
            return { icon: "○", color: "gray" };
    }
}
function summarizeList(items, maxShown = 2) {
    if (items.length === 0)
        return "nenhum";
    if (items.length <= maxShown)
        return items.join(", ");
    return `${items.slice(0, maxShown).join(", ")}, +${items.length - maxShown}`;
}
export function pipelineDetails(count, limit, columns, usage, budget, focusIndex = 0) {
    const budgetText = formatBudgetLimit(budget);
    const usageText = usage
        ? `${budget?.previousUsage ? "Consumo acumulado" : "Consumo da sessão"}: ${budgetText ? `limite: ${budgetText} · ` : ""}${formatUsageDetails(budgetUsage(usage, budget))}`
        : undefined;
    const usageLines = usageText && limit > 0
        ? wrapAnsi(usageText, Math.max(1, columns - 3), { hard: true })
            .split("\n").slice(0, Math.min(2, limit))
        : [];
    const contextRows = limit - usageLines.length;
    const stageCount = Math.min(count, Math.max(0, contextRows - 2));
    const stageStart = stageCount > 0 && count > stageCount
        ? Math.max(0, Math.min(count - stageCount, focusIndex - Math.floor(stageCount / 2)))
        : 0;
    return {
        usageLines,
        contextRows,
        stageCount,
        stageStart,
        height: stageCount + Math.min(2, contextRows) + usageLines.length,
    };
}
export const StagePipeline = ({ stages, loadedAgents, loadedSkills, projectContextSources = [], totalAgentsCount, totalSkillsCount, spinnerFrame = "⠋", nowMs, showDetails = false, usage, budget, detailRows = stages.length + 4, }) => {
    const { stdout } = useStdout();
    const columns = stdout.columns || 80;
    const focusIndex = activeStageIndex(stages);
    const { usageLines, contextRows, stageCount, stageStart } = pipelineDetails(stages.length, detailRows, columns, showDetails ? usage : undefined, showDetails ? budget : undefined, focusIndex);
    const stepperWindow = computeStagePipelineWindow(stages, nowMs, stagePipelineWidth(columns));
    const visibleStepperStages = stages.slice(stepperWindow.start, stepperWindow.end);
    const agentRatio = typeof totalAgentsCount === "number" && totalAgentsCount > 0
        ? `${loadedAgents.length}/${totalAgentsCount}`
        : String(loadedAgents.length);
    const skillRatio = typeof totalSkillsCount === "number" && totalSkillsCount > 0
        ? `${loadedSkills.length}/${totalSkillsCount}`
        : String(loadedSkills.length);
    return (_jsxs(Box, { flexDirection: "column", flexShrink: 0, marginTop: 1, borderStyle: "single", borderTop: true, borderBottom: true, borderLeft: false, borderRight: false, borderColor: "gray", children: [_jsx(Text, { wrap: "truncate-end", children: stages.length === 0 ? (_jsx(Text, { dimColor: true, children: "Preparando etapas do workflow..." })) : (_jsxs(_Fragment, { children: [stepperWindow.hasLeftEllipsis ? _jsx(Text, { dimColor: true, children: "\u2026 " }) : null, visibleStepperStages.map((stage, idx) => {
                            const badge = stageBadge(stage.status, spinnerFrame);
                            const active = stage.status === "running" || stage.status === "awaiting_approval";
                            const clipped = stepperWindow.clippedText;
                            return (_jsxs(React.Fragment, { children: [_jsxs(Text, { children: [_jsxs(Text, { color: badge.color, bold: true, children: [badge.icon, " "] }), _jsx(Text, { bold: active, color: stage.status === "completed"
                                                    ? "green"
                                                    : stage.status === "awaiting_approval"
                                                        ? "yellow"
                                                        : stage.status === "failed"
                                                            ? "red"
                                                            : active
                                                                ? "white"
                                                                : "gray", children: clipped ?? stage.title }), _jsx(Text, { dimColor: true, children: clipped === undefined ? stageElapsedText(stage, nowMs) : "…" })] }), idx < visibleStepperStages.length - 1 ? _jsx(Text, { dimColor: true, children: " \u2192 " }) : null] }, stage.id));
                        }), stepperWindow.hasRightEllipsis ? _jsx(Text, { dimColor: true, children: " \u2026" }) : null] })) }), _jsxs(Box, { justifyContent: "space-between", gap: 2, width: "100%", children: [_jsx(Box, { flexShrink: 1, children: _jsxs(Text, { dimColor: true, wrap: "truncate-end", children: [projectContextSources.length > 0 ? (_jsxs(Text, { color: "cyan", children: [projectContextSources.length, " ctx \u00B7 "] })) : null, "Sob demanda: ", _jsxs(Text, { color: "green", children: [agentRatio, " agentes"] }), " (", summarizeList(loadedAgents, 2), ") \u00B7", " ", _jsxs(Text, { color: "yellow", children: [skillRatio, " skills"] }), " (", summarizeList(loadedSkills, 2), ")", projectContextSources.length > 0 ? (_jsxs(_Fragment, { children: [" · ", summarizeList(projectContextSources.map((s) => s.relativePath), 2)] })) : null] }) }), _jsx(Box, { flexShrink: 0, children: _jsxs(Text, { dimColor: true, children: ["[Ctrl+D] ", showDetails ? "ocultar" : "detalhes"] }) })] }), showDetails ? (_jsxs(Box, { flexDirection: "column", paddingLeft: 1, children: [stages.slice(stageStart, stageStart + stageCount).map((stage) => {
                        const badge = stageBadge(stage.status, spinnerFrame);
                        return (_jsxs(Text, { wrap: "truncate-end", children: [_jsx(Text, { color: badge.color, children: badge.icon }), " ", _jsx(Text, { bold: stage.status === "running" || stage.status === "awaiting_approval", children: stage.title }), " ", _jsxs(Text, { dimColor: true, children: ["(", stage.kind === "script"
                                            ? "script"
                                            : stage.kind === "workflow"
                                                ? `workflow: ${stage.agent}`
                                                : `agente: ${stage.agent}`, stage.kind !== "script" && stage.kind !== "workflow" && (stage.model || stage.reasoningEffort)
                                            ? `, modelo: ${stage.model ?? "auto"}`
                                            : "", stage.kind !== "script" && stage.kind !== "workflow" && stage.reasoningEffort
                                            ? ` (${stage.reasoningEffort})`
                                            : "", stage.attempt ? `, tentativa #${stage.attempt}` : "", stage.gate === "approval" ? ", aprovação humana" : "", ")"] })] }, `detail-${stage.id}`));
                    }), _jsxs(Box, { flexDirection: "column", children: [contextRows >= 2 && _jsxs(Text, { dimColor: true, wrap: "truncate-end", children: ["Agentes carregados:", " ", _jsx(Text, { color: "green", children: loadedAgents.length > 0 ? loadedAgents.join(", ") : "(nenhum ainda)" })] }), contextRows >= 1 && _jsxs(Text, { dimColor: true, wrap: "truncate-end", children: ["Skills carregadas:", " ", _jsx(Text, { color: "yellow", children: loadedSkills.length > 0 ? loadedSkills.join(", ") : "(nenhuma ainda)" })] }), usageLines.map((line, index) => (_jsx(Text, { color: "yellow", wrap: "truncate-end", children: line }, index)))] })] })) : null] }));
};
//# sourceMappingURL=StagePipeline.js.map