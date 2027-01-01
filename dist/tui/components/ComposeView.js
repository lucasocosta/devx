import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { formatAttachmentBadge } from "../../core/attachments.js";
import { selectAutomaticWorkflow } from "../../core/workflow-registry.js";
import { complexityLabels } from "../../core/labels.js";
import React from "react";
import { Box } from "ink";
import { Text } from "./Text.js";
import wrapAnsi from "wrap-ansi";
import stringWidth from "string-width";
import { frameHeight } from "../input.js";
function stageBadgeText(stage) {
    if (stage.optional && stage.gate === "approval")
        return " [opcional · aprovação]";
    if (stage.optional)
        return " [opcional]";
    if (stage.gate === "approval")
        return " [aprovação]";
    return "";
}
/** Keep whole stages together whenever possible. Each continuation is scrollable. */
export function packComposeStageLines(stages, innerWidth) {
    const width = Math.max(1, innerWidth);
    const lines = [];
    let used = 0;
    for (const [index, stage] of stages.entries()) {
        const title = `${index + 1}. ${stage.title.replace(/\s+/g, " ")}`;
        const badge = stageBadgeText(stage);
        const arrow = index < stages.length - 1;
        const size = stringWidth(title + badge);
        const reserve = arrow ? 2 : 0;
        const item = { stage, index, title, badge, arrow };
        if (used && used + 3 + size + reserve <= width) {
            lines.at(-1).push(item);
            used += 3 + size;
        }
        else if (size <= width) {
            lines.push([{ ...item, arrow: arrow && size + reserve <= width }]);
            used = size;
        }
        else {
            const wrap = (text) => wrapAnsi(text, width, { hard: true }).split("\n");
            for (const part of wrap(title)) {
                lines.push([{ ...item, title: part, badge: "", arrow: false }]);
            }
            const lastTitle = lines.at(-1)[0];
            if (stringWidth(lastTitle.title + badge) <= width) {
                lastTitle.badge = badge;
            }
            else {
                for (const part of wrap(badge.trim())) {
                    lines.push([{ ...item, title: "", badge: part, arrow: false }]);
                }
            }
            const last = lines.at(-1)[0];
            last.arrow = arrow && stringWidth(last.title + last.badge) + reserve <= width;
            used = 0;
        }
    }
    return lines;
}
export function computeComposeStageViewport(params) {
    const innerWidth = params.columns ? Math.max(1, params.columns - 8) : Infinity;
    const lines = packComposeStageLines(params.stages, innerWidth);
    // Fixed vertical chrome in Compose mode:
    // Header (2) + root paddingY when not fullScreen (2 or 0) +
    // ComposeView marginTop (1) + Task Input Card (9) +
    // Preview Card chrome (6 + catalogMargin + overridesRow + preloadRow) +
    // Footer (2).
    const fixedRows = 2 +
        (params.isFullScreen === false ? 2 : 0) +
        1 +
        9 +
        6 +
        (params.hasPreloadMarginZero ? 0 : 1) +
        (params.hasAgentModelOverrides ? 1 : 0) +
        (params.hasPreloadRow ? 1 : 0) +
        2;
    const height = params.rows ? frameHeight(params.rows) : Infinity;
    // Drop the top, input, preview, stage and footer margins together when
    // the normal layout cannot accommodate even one stage.
    const compact = height < fixedRows + 1;
    // Below the two-card minimum, keep only the header, task and workflow.
    const minimal = height < fixedRows - 6 + 1;
    const reservedRows = minimal
        ? 4 + (params.isFullScreen === false ? 2 : 0)
        : fixedRows - (compact ? 6 : 0);
    const maxStageRows = Math.max(1, height - reservedRows);
    const hasOverflow = lines.length > maxStageRows;
    const showInlineHint = hasOverflow && maxStageRows >= 2;
    const visibleRowCapacity = hasOverflow
        ? Math.max(1, maxStageRows - (showInlineHint ? 1 : 0))
        : lines.length;
    const maxScrollOffset = Math.max(0, lines.length - visibleRowCapacity);
    const scrollOffset = Math.max(0, Math.min(params.stageScrollOffset ?? 0, maxScrollOffset));
    const visibleLines = lines.slice(scrollOffset, scrollOffset + visibleRowCapacity);
    const firstVisibleStage = visibleLines[0]?.[0] ? visibleLines[0][0].index + 1 : 0;
    const lastLine = visibleLines[visibleLines.length - 1];
    const lastVisibleStage = lastLine?.[lastLine.length - 1]
        ? lastLine[lastLine.length - 1].index + 1
        : params.stages.length;
    return {
        compact,
        minimal,
        lines,
        visibleLines,
        scrollOffset,
        maxScrollOffset,
        hasOverflow,
        showInlineHint,
        firstVisibleStage,
        lastVisibleStage,
    };
}
export function resolveComposeMatchedWorkflow(availableWorkflows, selectedWorkflowChoice, taskDraft, detectedComplexity) {
    if (selectedWorkflowChoice !== "auto") {
        return availableWorkflows.find((w) => w.id === selectedWorkflowChoice);
    }
    return selectAutomaticWorkflow(availableWorkflows.map((w) => ({
        ...w,
        routing: w.complexities.length > 0
            ? { complexities: w.complexities, keywords: w.keywords, priority: w.priority }
            : undefined,
    })), taskDraft, detectedComplexity).selected;
}
export const ComposeView = ({ taskDraft, workflowChoices, columns, rows, isFullScreen, stageScrollOffset = 0, selectedWorkflowChoice, selectedModel, reasoningEffort, modelStatusNote, agentModelOverrides = {}, availableWorkflows, detectedComplexity, loadedCount = 0, availableAgentsCount, availableSkillsCount, availableMcpCount = 0, hasMcpManager = false, initialArtifacts, attachments = [], attachmentNote, fromStage, workingDirectory, hasHistory = false, autopilotEnabled = false, autopilotNote = null, uiUrl = null, canOpenUi = false, uiPendingCount = 0, uiAttentionBlink = false, uiLinkRef, }) => {
    const matchedWorkflow = resolveComposeMatchedWorkflow(availableWorkflows, selectedWorkflowChoice, taskDraft, detectedComplexity);
    // Reserve bordas, margens, rótulo, destaque e atalho. Os IDs são ASCII.
    const largura = columns ? columns - 8 - "Workflow: ".length - "  [Tab] trocar".length - 2 : Infinity;
    let inicio = 0;
    const selecionado = workflowChoices.indexOf(selectedWorkflowChoice);
    let fim = workflowChoices.length;
    let tamanho = workflowChoices.join(" ").length;
    while (fim > selecionado + 1 && tamanho > largura) {
        if (fim === workflowChoices.length)
            tamanho += 2; // Reticências e espaço.
        tamanho -= workflowChoices[--fim].length + 1;
    }
    while (inicio < selecionado && tamanho > largura) {
        if (inicio === 0)
            tamanho += 2;
        tamanho -= workflowChoices[inicio++].length + 1;
    }
    const gateCount = matchedWorkflow?.stages?.filter((s) => s.gate === "approval").length ?? 0;
    const optionalCount = matchedWorkflow?.stages?.filter((s) => s.optional).length ?? 0;
    const hasAgentModelOverrides = Object.keys(agentModelOverrides).length > 0;
    const hasPreloadMarginZero = Boolean(initialArtifacts || fromStage);
    const hasPreloadRow = Boolean((initialArtifacts && Object.keys(initialArtifacts).length > 0) || fromStage);
    const stageViewport = computeComposeStageViewport({
        stages: matchedWorkflow?.stages ?? [],
        columns,
        rows,
        stageScrollOffset,
        hasAgentModelOverrides,
        hasPreloadMarginZero,
        hasPreloadRow,
        isFullScreen,
    });
    const shortFooter = columns && columns < (hasHistory ? 98 : 82);
    const margin = stageViewport.compact ? 0 : 1;
    const totalStages = matchedWorkflow?.stages?.length ?? 0;
    const scrollArrow = stageViewport.scrollOffset > 0 && stageViewport.scrollOffset < stageViewport.maxScrollOffset
        ? "↑↓"
        : stageViewport.scrollOffset === 0
            ? "↓"
            : "↑";
    const stageRangeLabel = stageViewport.firstVisibleStage === stageViewport.lastVisibleStage
        ? `etapa ${stageViewport.firstVisibleStage} de ${totalStages}`
        : `etapas ${stageViewport.firstVisibleStage}–${stageViewport.lastVisibleStage} de ${totalStages}`;
    const compactHint = stageViewport.hasOverflow && !stageViewport.showInlineHint ? (_jsx(Box, { flexShrink: 0, children: _jsx(Text, { dimColor: true, wrap: "truncate-end", children: `[↑/↓] ${stageViewport.firstVisibleStage}–${stageViewport.lastVisibleStage}/${totalStages}` }) })) : null;
    const stageLines = (_jsxs(Box, { flexDirection: "column", marginTop: margin, flexShrink: 0, children: [stageViewport.visibleLines.map((line, lineIdx) => (_jsx(Text, { wrap: "truncate-end", children: line.map(({ stage, title, badge, arrow }, i) => (_jsxs(React.Fragment, { children: [_jsx(Text, { color: stage.optional ? "cyan" : stage.gate === "approval" ? "yellow" : "white", children: title }), _jsxs(Text, { dimColor: true, children: [badge, arrow ? (i === line.length - 1 ? " →" : " → ") : ""] })] }, stage.id))) }, stageViewport.scrollOffset + lineIdx))), stageViewport.showInlineHint ? (_jsxs(Text, { dimColor: true, wrap: "truncate-end", children: [scrollArrow, " Mostrando ", stageRangeLabel, " \u00B7 [\u2191/\u2193] rolar para ver todas"] })) : null] }));
    if (stageViewport.minimal) {
        return (_jsxs(Box, { flexDirection: "column", overflow: "hidden", children: [_jsxs(Text, { wrap: "truncate-start", children: ["\u276F ", taskDraft.replace(/\s+/g, " "), "\u258C"] }), _jsxs(Box, { justifyContent: "space-between", children: [_jsxs(Text, { wrap: "truncate-end", children: ["[Tab] ", matchedWorkflow?.id ?? selectedWorkflowChoice] }), compactHint] }), stageLines] }));
    }
    return (_jsxs(Box, { flexDirection: "column", marginTop: margin, children: [_jsxs(Box, { flexDirection: "column", borderStyle: "round", borderColor: "cyan", paddingX: 2, paddingY: 0, children: [_jsx(Text, { bold: true, color: "cyan", wrap: "truncate-end", children: "O que vamos construir ou corrigir agora?" }), _jsxs(Box, { marginY: margin, children: [_jsx(Box, { flexShrink: 0, children: _jsx(Text, { bold: true, color: "cyan", children: "❯ " }) }), _jsxs(Text, { bold: !!taskDraft, dimColor: !taskDraft, wrap: "truncate-start", children: [taskDraft ? taskDraft.replace(/\s+/g, " ") : "Descreva a tarefa em linguagem natural...", _jsx(Text, { color: "cyan", children: "\u258C" })] })] }), _jsxs(Box, { justifyContent: "space-between", gap: 2, children: [_jsxs(Text, { wrap: "truncate-end", children: ["Workflow:", " ", inicio > 0 ? _jsx(Text, { dimColor: true, children: "\u2026 " }) : null, workflowChoices.slice(inicio, fim).map((id, idx) => (_jsxs(React.Fragment, { children: [idx > 0 ? _jsx(Text, { children: " " }) : null, id === selectedWorkflowChoice ? (_jsx(Text, { bold: true, color: "black", backgroundColor: "cyan", children: ` ${id} ` })) : (_jsx(Text, { dimColor: true, children: id }))] }, id))), fim < workflowChoices.length ? _jsx(Text, { dimColor: true, children: " \u2026" }) : null] }), _jsx(Box, { flexShrink: 0, children: _jsx(Text, { dimColor: true, children: "[Tab] trocar" }) })] }), _jsxs(Box, { justifyContent: "space-between", gap: 2, children: [_jsxs(Text, { wrap: "truncate-end", children: ["Modelo: ", _jsxs(Text, { bold: true, color: selectedModel ? "magenta" : "white", children: [selectedModel ?? (shortFooter || modelStatusNote ? "auto" : "auto (padrão do agente/Copilot)"), reasoningEffort ? ` (${reasoningEffort})` : ""] }), !shortFooter && !modelStatusNote && autopilotNote ? (_jsxs(Text, { color: autopilotEnabled ? "yellow" : "cyan", children: [" \u00B7 ", autopilotNote] })) : null] }), modelStatusNote ? (_jsx(Box, { flexShrink: 0, children: _jsx(Text, { color: modelStatusNote.startsWith("falha") ? "red" : "green", children: modelStatusNote }) })) : null, !modelStatusNote || !shortFooter ? (_jsx(Box, { flexShrink: 0, children: _jsx(Text, { dimColor: true, children: "[Ctrl+P] escolher modelo" }) })) : null] }), _jsxs(Box, { justifyContent: "space-between", gap: 2, children: [_jsxs(Text, { wrap: "truncate-end", children: [attachments.length > 0 ? (_jsxs(_Fragment, { children: [_jsx(Text, { color: "cyan", bold: true, children: formatAttachmentBadge(attachments.length) }), _jsxs(Text, { dimColor: true, children: [": ", attachments.map((a) => a.displayName).join(", ")] })] })) : (_jsx(Text, { dimColor: true, children: "Anexos: nenhum (use /attach caminho[:inicio-fim])" })), attachmentNote ? (_jsxs(Text, { color: attachmentNote.isError ? "red" : "green", children: [" \u00B7 ", attachmentNote.text] })) : null] }), attachments.length > 0 ? (_jsx(Box, { flexShrink: 0, children: _jsx(Text, { dimColor: true, children: "/detach" }) })) : null] })] }), _jsxs(Box, { flexDirection: "column", borderStyle: "round", borderColor: "gray", paddingX: 2, paddingY: 0, marginTop: margin, children: [matchedWorkflow ? (_jsxs(_Fragment, { children: [_jsxs(Box, { justifyContent: "space-between", gap: 2, children: [_jsxs(Text, { wrap: "truncate-end", children: [_jsx(Text, { bold: true, color: "white", children: selectedWorkflowChoice === "auto"
                                                    ? detectedComplexity
                                                        ? "Rota detectada:"
                                                        : "Roteamento adaptativo:"
                                                    : "Workflow selecionado:" }), _jsxs(Text, { bold: true, color: "yellow", children: [" ", matchedWorkflow.id, " "] }), _jsxs(Text, { color: "magenta", children: ["(", matchedWorkflow.complexities.length === 0
                                                        ? "manual"
                                                        : detectedComplexity
                                                            ? complexityLabels[detectedComplexity]
                                                            : matchedWorkflow.complexities.map((c) => complexityLabels[c]).join("/"), ")"] })] }), _jsxs(Text, { dimColor: true, wrap: "truncate-end", children: [matchedWorkflow.stageCount, " etapas", matchedWorkflow.stages ? ` · ${gateCount} aprovações` : "", optionalCount > 0 ? ` · ${optionalCount} ${optionalCount === 1 ? "opcional" : "opcionais"}` : ""] }), compactHint] }), matchedWorkflow.stages && matchedWorkflow.stages.length > 0 ? (stageLines) : (_jsx(Box, { marginTop: margin, children: _jsx(Text, { dimColor: true, wrap: "truncate-end", children: matchedWorkflow.name }) }))] })) : (_jsx(Text, { dimColor: true, children: availableWorkflows.length ? "Selecione um workflow manualmente." : "Nenhum workflow TOML encontrado." })), _jsxs(Box, { marginTop: initialArtifacts || fromStage ? 0 : 1, justifyContent: "space-between", gap: 2, children: [_jsxs(Text, { dimColor: true, wrap: "truncate-end", children: ["Cat\u00E1logo sob demanda: ", _jsxs(Text, { color: "white", children: [availableAgentsCount, " agentes"] }), " \u00B7", " ", _jsxs(Text, { color: "white", children: [availableSkillsCount, " skills"] }), hasMcpManager || availableMcpCount > 0 ? (_jsxs(_Fragment, { children: [" · ", _jsxs(Text, { color: availableMcpCount > 0 ? "cyan" : "white", children: [availableMcpCount, " ", availableMcpCount === 1 ? "MCP" : "MCPs"] })] })) : null, " ", "descobertos"] }), _jsx(Box, { flexShrink: 0, children: _jsxs(Text, { color: "green", children: [loadedCount, " carregados em mem\u00F3ria"] }) })] }), Object.keys(agentModelOverrides).length > 0 ? (_jsx(Box, { marginTop: 0, children: _jsxs(Text, { dimColor: true, wrap: "truncate-end", children: ["Modelos por papel (~/.devx/config.toml):", " ", _jsx(Text, { color: "magenta", children: Object.entries(agentModelOverrides)
                                        .map(([agentId, modelId]) => `${agentId}=${modelId}`)
                                        .join(" · ") })] }) })) : null, (initialArtifacts && Object.keys(initialArtifacts).length > 0) || fromStage ? (_jsx(Box, { marginTop: 0, children: _jsxs(Text, { dimColor: true, wrap: "truncate-end", children: [fromStage ? _jsxs(Text, { color: "yellow", children: ["Iniciar em: ", fromStage, " \u00B7 "] }) : null, initialArtifacts && Object.keys(initialArtifacts).length > 0 ? (_jsxs(Text, { color: "cyan", children: ["Artefatos pr\u00E9-carregados: ", Object.keys(initialArtifacts).join(", ")] })) : null] }) })) : null] }), (() => {
                const uiPort = uiUrl ? /:(\d+)$/.exec(uiUrl)?.[1] : undefined;
                const showUiBadge = Boolean(uiUrl || canOpenUi || uiPendingCount > 0);
                const hasPending = uiPendingCount > 0;
                const uiWideLabel = hasPending
                    ? uiPort
                        ? `🔔 ${uiPendingCount} aguardando · Web :${uiPort} [Ctrl+U]`
                        : `🔔 ${uiPendingCount} aguardando na Web [Ctrl+U]`
                    : uiUrl
                        ? `Web UI: servindo em ${uiUrl} [Ctrl+U]`
                        : "[Ctrl+U] Abrir Web UI";
                const uiCompactLabel = hasPending
                    ? uiPort
                        ? `🔔${uiPendingCount} Web :${uiPort} [Ctrl+U]`
                        : `🔔${uiPendingCount} [Ctrl+U]`
                    : uiPort
                        ? `Web :${uiPort} [Ctrl+U]`
                        : "[Ctrl+U] Web";
                const uiMicroLabel = hasPending ? `🔔${uiPendingCount} [Ctrl+U]` : "[Ctrl+U] Web";
                const totalCols = columns || 80;
                // Calcula largura real das combinações de atalhos + badge descontando padding externo da TUI + paddingX (e gap se houver badge).
                const availableCols = Math.max(36, totalCols - (showUiBadge ? 6 : 4));
                const autopilotFull = autopilotEnabled ? "[Ctrl+Y] Piloto:on" : "[Ctrl+Y] Piloto:off";
                const fullItems = [
                    "[Enter] Iniciar",
                    "[Tab] Workflow",
                    "[Ctrl+P] Modelo",
                    ...(hasMcpManager ? ["[Ctrl+K] MCPs"] : []),
                    autopilotFull,
                    ...(hasHistory ? ["[Ctrl+L] Histórico"] : []),
                    "[Esc] Sair",
                ];
                const compactItems = [
                    "[Enter]",
                    "[Tab]",
                    "[Ctrl+P]",
                    ...(hasMcpManager ? ["[Ctrl+K]"] : []),
                    autopilotFull,
                    ...(hasHistory ? ["[Ctrl+L]"] : []),
                    "[Esc] Sair",
                ];
                const microItems = [
                    "[Enter]",
                    "[Tab]",
                    "[Ctrl+P]",
                    ...(hasMcpManager ? ["[Ctrl+K]"] : []),
                    "[Ctrl+Y]",
                    ...(hasHistory ? ["[Ctrl+L]"] : []),
                    "[Esc]",
                ];
                const measureRow = (items, gap) => items.reduce((acc, s) => acc + stringWidth(s), 0) + Math.max(0, items.length - 1) * gap;
                const fullGap = totalCols < 114 ? 1 : 2;
                const fullLeftW = measureRow(fullItems, fullGap);
                const compactLeftW = measureRow(compactItems, 1);
                const microLeftW = measureRow(microItems, 1);
                const wideBadgeW = showUiBadge ? stringWidth(uiWideLabel) : 0;
                const compactBadgeW = showUiBadge ? stringWidth(uiCompactLabel) : 0;
                const microBadgeW = showUiBadge ? stringWidth(uiMicroLabel) : 0;
                const canFitFullWithWide = !shortFooter && fullLeftW + wideBadgeW <= availableCols;
                const canFitFullWithCompact = !shortFooter && fullLeftW + compactBadgeW <= availableCols;
                const canFitCompactWithWide = compactLeftW + wideBadgeW <= availableCols;
                const canFitCompactWithCompact = compactLeftW + compactBadgeW <= availableCols;
                const compactFooter = !(canFitFullWithWide || canFitFullWithCompact);
                const microFooter = compactFooter && !canFitCompactWithCompact;
                const uiLabel = !showUiBadge
                    ? ""
                    : canFitFullWithWide
                        ? uiWideLabel
                        : canFitFullWithCompact
                            ? uiCompactLabel
                            : canFitCompactWithWide
                                ? uiWideLabel
                                : canFitCompactWithCompact
                                    ? uiCompactLabel
                                    : microLeftW + compactBadgeW <= availableCols
                                        ? uiCompactLabel
                                        : uiMicroLabel;
                const chosenLeftW = microFooter ? microLeftW : compactFooter ? compactLeftW : fullLeftW;
                const chosenBadgeW = showUiBadge ? stringWidth(uiLabel) : 0;
                const showCwd = Boolean(workingDirectory && !compactFooter && chosenLeftW + chosenBadgeW + 18 <= availableCols);
                return (_jsxs(Box, { marginTop: margin, justifyContent: "space-between", gap: 2, paddingX: 1, children: [_jsxs(Box, { gap: compactFooter || totalCols < 114 ? 1 : 2, flexShrink: 0, children: [_jsxs(Text, { wrap: "truncate-end", children: [_jsx(Text, { bold: true, color: "cyan", children: "[Enter]" }), compactFooter ? null : _jsx(Text, { dimColor: true, children: " Iniciar" })] }), _jsxs(Text, { wrap: "truncate-end", children: [_jsx(Text, { bold: true, color: "cyan", children: "[Tab]" }), compactFooter ? null : _jsx(Text, { dimColor: true, children: " Workflow" })] }), _jsxs(Text, { wrap: "truncate-end", children: [_jsx(Text, { bold: true, color: "magenta", children: "[Ctrl+P]" }), compactFooter ? null : _jsx(Text, { dimColor: true, children: " Modelo" })] }), hasMcpManager ? (_jsxs(Text, { wrap: "truncate-end", children: [_jsx(Text, { bold: true, color: "cyan", children: "[Ctrl+K]" }), compactFooter ? null : _jsx(Text, { dimColor: true, children: " MCPs" })] })) : null, _jsxs(Text, { wrap: "truncate-end", children: [_jsx(Text, { bold: true, color: autopilotEnabled ? "yellow" : "cyan", children: "[Ctrl+Y]" }), microFooter ? null : (_jsx(Text, { color: autopilotEnabled ? "yellow" : undefined, dimColor: !autopilotEnabled, children: autopilotEnabled ? " Piloto:on" : " Piloto:off" }))] }), hasHistory ? (_jsxs(Text, { wrap: "truncate-end", children: [_jsx(Text, { bold: true, color: "cyan", children: "[Ctrl+L]" }), compactFooter ? null : _jsx(Text, { dimColor: true, children: " Hist\u00F3rico" })] })) : null, _jsxs(Text, { wrap: "truncate-end", children: [_jsx(Text, { bold: true, color: "cyan", children: "[Esc]" }), microFooter ? null : _jsx(Text, { dimColor: true, children: " Sair" })] })] }), _jsxs(Box, { gap: 2, flexShrink: 1, children: [showUiBadge ? (_jsx(Box, { ref: uiLinkRef, flexShrink: 0, children: _jsx(Text, { color: hasPending ? "yellow" : "cyan", bold: hasPending, inverse: hasPending && uiAttentionBlink, underline: !hasPending && Boolean(uiUrl), wrap: "truncate-end", children: uiLabel }) })) : null, showCwd ? _jsx(Text, { dimColor: true, wrap: "truncate-start", children: workingDirectory }) : null] })] }));
            })()] }));
};
//# sourceMappingURL=ComposeView.js.map