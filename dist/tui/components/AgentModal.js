import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Box } from "ink";
import { Text } from "./Text.js";
import { sanitizeTerminalDiffText } from "../../sandbox/git-worktree-sandbox.js";
import wrapAnsi from "wrap-ansi";
import { statusLabels } from "../../core/labels.js";
import { formatAiCreditsBadge, formatCompactTokens, formatUsageDetails, } from "../../core/usage.js";
import { useModalInput, useTerminalSize } from "../input.js";
import { stageToolSummary } from "../feed-model.js";
import { clickedLabel } from "../mouse.js";
import { formatContextBadge, formatContextBreakdown, formatDurationMs, formatToolAction, relativizePath, renderContextBar, } from "../tool-format.js";
function tabLabels(count, columns = 80) {
    if (columns < 58)
        return ["[1] Geral", "[2] Ações", "[3] Saída"];
    return [" [1] Visão Geral ", ` [2] Ações (${count}) `, " [3] Saída "];
}
const TABS = ["overview", "actions", "output"];
function stageStatusBadge(status, spinnerFrame) {
    switch (status) {
        case "completed":
            return { icon: "✓", color: "green", label: statusLabels.completed ?? "concluído" };
        case "running":
            return { icon: spinnerFrame, color: "cyan", label: statusLabels.running ?? "executando" };
        case "awaiting_approval":
            return { icon: "?", color: "yellow", label: statusLabels.awaiting_approval ?? "aguardando aprovação" };
        case "blocked":
            return { icon: "⊘", color: "yellow", label: statusLabels.blocked ?? "bloqueado" };
        case "failed":
            return { icon: "✗", color: "red", label: statusLabels.failed ?? "falhou" };
        case "skipped":
            return { icon: "–", color: "gray", label: statusLabels.skipped ?? "pulado" };
        default:
            return { icon: "○", color: "gray", label: "pendente" };
    }
}
export const AgentModal = ({ stageRun, initialTab = "overview", initialToolCallId, workingDirectory, spinnerFrame = "⠋", nowMs, maxContentLines = 14, modalInput, modalMouse, topRow = 4, onClose, }) => {
    const { columns } = useTerminalSize();
    const [tab, setTab] = useState(initialTab);
    const [scrollOffset, setScrollOffset] = useState(0);
    const [selectedToolId, setSelectedToolId] = useState(initialToolCallId ?? stageRun.tools[0]?.toolCallId);
    const [expandedToolIds, setExpandedToolIds] = useState(() => (initialToolCallId ? new Set([initialToolCallId]) : new Set()));
    const labels = tabLabels(stageRun.tools.length, columns);
    const innerWidth = Math.max(24, (columns || 80) - 8);
    useLayoutEffect(() => {
        setTab(initialTab);
        setScrollOffset(0);
        setSelectedToolId(initialToolCallId ?? stageRun.tools[0]?.toolCallId);
        setExpandedToolIds(initialToolCallId ? new Set([initialToolCallId]) : new Set());
    }, [stageRun.key, initialTab, initialToolCallId]);
    const elapsedMs = typeof stageRun.durationMs === "number"
        ? stageRun.durationMs
        : stageRun.status === "running" && nowMs
            ? Math.max(0, nowMs - stageRun.startedAtMs)
            : undefined;
    const elapsedLabel = formatDurationMs(elapsedMs);
    const statusVis = stageStatusBadge(stageRun.status, spinnerFrame);
    const overviewLines = useMemo(() => {
        const lines = [];
        const isScript = stageRun.stageKind === "script";
        const isWorkflow = stageRun.stageKind === "workflow";
        if (isScript) {
            lines.push({ key: "script-h", text: "Execução Determinística (Script Local)", bold: true, color: "cyan" });
            lines.push({
                key: "script-info",
                text: `⚡ 0 AI credits · sem chamada LLM · tentativa #${stageRun.attempt} · gate: ${stageRun.gate === "approval" ? "aprovação humana" : "nenhum"}`,
                dimColor: true,
            });
        }
        else if (isWorkflow) {
            lines.push({ key: "wf-h", text: `Sub-workflow Composto (${stageRun.agentId})`, bold: true, color: "magenta" });
            lines.push({
                key: "wf-info",
                text: `Tentativa #${stageRun.attempt} · gate: ${stageRun.gate === "approval" ? "aprovação humana" : "nenhum"} · detalhes das sub-etapas no feed`,
                dimColor: true,
            });
        }
        else {
            const ctx = stageRun.contextWindow;
            const badge = formatContextBadge(ctx);
            lines.push({ key: "ctx-h", text: "Janela de Contexto (sessão isolada desta etapa)", bold: true, color: "cyan" });
            if (ctx && badge) {
                const barWidth = Math.max(12, Math.min(24, innerWidth - 46));
                const bar = renderContextBar(badge.percent, barWidth);
                const msgs = typeof ctx.messagesLength === "number" ? ` · ${ctx.messagesLength} msgs` : "";
                const compactions = typeof ctx.compactions === "number" ? ` · ${ctx.compactions} compact.` : "";
                const est = ctx.estimated ? " (estimado)" : "";
                lines.push({
                    key: "ctx-bar",
                    text: `${bar} ${badge.percent}% · ${formatCompactTokens(ctx.currentTokens)} / ${formatCompactTokens(ctx.tokenLimit)} tokens${msgs}${compactions}${est}`,
                    color: badge.color === "gray" ? "white" : badge.color,
                    bold: badge.percent >= 60,
                });
                const breakdown = formatContextBreakdown(ctx);
                if (breakdown) {
                    lines.push({ key: "ctx-brk", text: breakdown, dimColor: true });
                }
            }
            else {
                lines.push({
                    key: "ctx-na",
                    text: stageRun.status === "running"
                        ? "Aguardando telemetria de janela de contexto do provedor..."
                        : "Janela de contexto não reportada pelo provedor nesta execução.",
                    dimColor: true,
                });
            }
            lines.push({ key: "sp-1", text: " " });
            lines.push({ key: "usage-h", text: "Consumo desta etapa", bold: true, color: "yellow" });
            if (stageRun.usage.calls > 0) {
                const cachePct = stageRun.usage.inputTokens > 0 && stageRun.usage.cacheReadTokens > 0
                    ? ` (cache ${Math.round((stageRun.usage.cacheReadTokens / stageRun.usage.inputTokens) * 100)}%)`
                    : "";
                const detail = formatUsageDetails(stageRun.usage);
                for (const [idx, wrapped] of wrapAnsi(`${detail}${cachePct}`, innerWidth, { hard: true }).split("\n").entries()) {
                    lines.push({ key: `usage-${idx}`, text: wrapped, color: "white" });
                }
            }
            else {
                lines.push({
                    key: "usage-0",
                    text: `${formatAiCreditsBadge(stageRun.usage)} · aguardando primeira chamada LLM`,
                    dimColor: true,
                });
            }
            lines.push({ key: "sp-2", text: " " });
            lines.push({ key: "scope-h", text: "Escopo & Recursos sob demanda", bold: true, color: "green" });
            const reqSkills = stageRun.requiredSkills.length > 0 ? stageRun.requiredSkills.join(", ") : "nenhuma";
            const invokedExtras = stageRun.invokedSkills.filter((s) => !stageRun.requiredSkills.includes(s));
            const optUnused = stageRun.optionalSkills.filter((s) => !stageRun.invokedSkills.includes(s));
            const skillParts = [`Skills exigidas: ${reqSkills}`];
            if (invokedExtras.length > 0)
                skillParts.push(`invocadas: ${invokedExtras.join(", ")}`);
            if (optUnused.length > 0)
                skillParts.push(`opcionais: ${optUnused.join(", ")}`);
            for (const [idx, wrapped] of wrapAnsi(skillParts.join(" · "), innerWidth, { hard: true }).split("\n").entries()) {
                lines.push({ key: `skills-${idx}`, text: wrapped });
            }
            if (stageRun.customTools && stageRun.customTools.length > 0) {
                for (const [idx, wrapped] of wrapAnsi(`Tools customizadas: ${stageRun.customTools.join(", ")}`, innerWidth, { hard: true }).split("\n").entries()) {
                    lines.push({ key: `ctools-${idx}`, text: wrapped });
                }
            }
            if (stageRun.mcpServers && stageRun.mcpServers.length > 0) {
                for (const [idx, wrapped] of wrapAnsi(`Servidores MCP: ${stageRun.mcpServers.join(", ")}`, innerWidth, { hard: true }).split("\n").entries()) {
                    lines.push({ key: `mcps-${idx}`, text: wrapped });
                }
            }
            const subText = stageRun.subagents.length > 0
                ? stageRun.subagents.map((s) => `${s.displayName} (${s.status})`).join(", ")
                : "nenhum";
            const modelLabel = stageRun.model ?? "auto";
            const effortLabel = stageRun.reasoningEffort ? ` (${stageRun.reasoningEffort})` : "";
            const metadata = `Modelo: ${modelLabel}${effortLabel} · Tentativa: #${stageRun.attempt} · Gate: ${stageRun.gate === "approval" ? "aprovação humana" : "nenhum"} · Subagentes: ${subText}`;
            for (const [idx, text] of wrapAnsi(metadata, innerWidth, { hard: true }).split("\n").entries()) {
                lines.push({ key: `meta-${idx}`, text, dimColor: true });
            }
        }
        lines.push({ key: "sp-3", text: " " });
        lines.push({ key: "act-h", text: "Atividade & Arquivos", bold: true, color: "blue" });
        lines.push({
            key: "act-sum",
            text: `Resumo: ${stageToolSummary(stageRun)}`,
        });
        const editedFiles = new Map();
        for (const tool of stageRun.tools) {
            for (const edit of tool.fileEdits ?? []) {
                editedFiles.set(relativizePath(edit.path, workingDirectory), edit.kind);
            }
        }
        if (editedFiles.size > 0) {
            lines.push({
                key: "files-h",
                text: `Arquivos modificados (${editedFiles.size}):`,
                color: "white",
            });
            for (const [filePath, kind] of editedFiles) {
                lines.push({
                    key: `file-${filePath}`,
                    text: `  • ${filePath} (${kind})`,
                    dimColor: true,
                });
            }
        }
        if (stageRun.producedArtifacts && stageRun.producedArtifacts.length > 0) {
            lines.push({
                key: "arts-h",
                text: `Artefatos salvos (${stageRun.producedArtifacts.length}):`,
                color: "cyan",
            });
            for (const art of stageRun.producedArtifacts) {
                const loc = art.relativePath ?? art.path ?? "(em memória)";
                lines.push({
                    key: `art-${art.key}`,
                    text: `  • ${art.key} → ${loc}`,
                    dimColor: true,
                });
            }
        }
        if (stageRun.error) {
            lines.push({ key: "sp-err", text: " " });
            lines.push({ key: "err-line", text: `✗ Erro: ${stageRun.error.replace(/\s+/g, " ")}`, color: "red", bold: true });
        }
        return lines;
    }, [stageRun, innerWidth, workingDirectory]);
    const actionsLines = useMemo(() => {
        if (stageRun.tools.length === 0) {
            return [
                {
                    key: "no-tools",
                    text: stageRun.status === "running"
                        ? "Nenhuma chamada de ferramenta registrada ainda..."
                        : "Este agente não executou chamadas de ferramenta.",
                    dimColor: true,
                },
            ];
        }
        const lines = [];
        for (const tool of stageRun.tools) {
            const formatted = formatToolAction(tool, workingDirectory);
            const isSelected = tool.toolCallId === selectedToolId;
            const isExpanded = expandedToolIds.has(tool.toolCallId);
            const icon = tool.status === "running" ? spinnerFrame : tool.status === "error" ? "✗" : "✓";
            const dur = tool.status === "running" ? "..." : formatDurationMs(tool.durationMs);
            const durSuffix = dur ? `  (${dur})` : "";
            const prefix = `${isSelected ? "❯ " : "  "}${isExpanded ? "▾" : "▸"} ${icon} `;
            lines.push({
                key: `t-${tool.toolCallId}`,
                text: `${prefix}${formatted.verb.padEnd(10)} ${formatted.target.replace(/\s+/g, " ")}${durSuffix}`,
                color: tool.status === "error" ? "red" : tool.status === "running" ? "cyan" : isSelected ? "white" : "white",
                bold: isSelected,
                toolCallId: tool.toolCallId,
            });
            if (isExpanded) {
                if (tool.argsSummary || tool.args) {
                    const rawArgs = tool.args ? JSON.stringify(tool.args) : tool.argsSummary ?? "";
                    for (const [idx, wrapped] of wrapAnsi(`args: ${sanitizeTerminalDiffText(rawArgs)}`, Math.max(16, innerWidth - 6), { hard: true })
                        .split("\n")
                        .entries()) {
                        lines.push({
                            key: `t-${tool.toolCallId}-arg-${idx}`,
                            text: `      │ ${wrapped}`,
                            dimColor: true,
                        });
                    }
                }
                if (tool.fileEdits && tool.fileEdits.length > 0) {
                    const list = tool.fileEdits
                        .map((e) => `${relativizePath(e.path, workingDirectory)} (${e.kind})`)
                        .join(", ");
                    lines.push({
                        key: `t-${tool.toolCallId}-edits`,
                        text: `      │ arquivos: ${list}`,
                        color: "green",
                    });
                }
                if (tool.error) {
                    for (const [idx, wrapped] of wrapAnsi(`erro: ${sanitizeTerminalDiffText(tool.error).replaceAll("\t", "    ")}`, Math.max(16, innerWidth - 6), { hard: true })
                        .split("\n")
                        .entries()) {
                        lines.push({
                            key: `t-${tool.toolCallId}-err-${idx}`,
                            text: `      │ ${wrapped}`,
                            color: "red",
                        });
                    }
                }
                const body = tool.detailedOutput ?? tool.resultSummary;
                if (body) {
                    const wrappedBody = wrapAnsi(sanitizeTerminalDiffText(body).replaceAll("\t", "  "), Math.max(16, innerWidth - 6), { hard: true, trim: false }).split("\n");
                    wrappedBody.forEach((line, idx) => {
                        lines.push({
                            key: `t-${tool.toolCallId}-out-${idx}`,
                            text: `      │ ${line}`,
                            color: line.startsWith("+") ? "green" : line.startsWith("-") ? "red" : undefined,
                            dimColor: !line.startsWith("+") && !line.startsWith("-"),
                        });
                    });
                }
            }
        }
        return lines;
    }, [stageRun.tools, stageRun.status, selectedToolId, expandedToolIds, workingDirectory, spinnerFrame, innerWidth]);
    const outputLines = useMemo(() => {
        const text = stageRun.output?.trim() || stageRun.outputSummary?.trim();
        if (!text) {
            return [
                {
                    key: "no-output",
                    text: stageRun.status === "running"
                        ? "Agente em execução — saída final ainda não consolidada."
                        : "Nenhuma saída textual registrada para esta etapa.",
                    dimColor: true,
                },
            ];
        }
        return wrapAnsi(sanitizeTerminalDiffText(text).replaceAll("\t", "    "), innerWidth, {
            hard: true,
            trim: false,
        })
            .split("\n")
            .map((line, idx) => ({
            key: `out-${idx}`,
            text: line || " ",
            bold: line.trimStart().startsWith("#"),
            color: line.trimStart().startsWith("#") ? "cyan" : "white",
        }));
    }, [stageRun.output, stageRun.outputSummary, stageRun.status, innerWidth]);
    const activeLines = tab === "overview" ? overviewLines : tab === "actions" ? actionsLines : outputLines;
    const maxScroll = Math.max(0, activeLines.length - maxContentLines);
    const clampedScroll = Math.min(Math.max(0, scrollOffset), maxScroll);
    const visibleLines = activeLines.slice(clampedScroll, clampedScroll + maxContentLines);
    useLayoutEffect(() => {
        setScrollOffset((prev) => Math.min(prev, maxScroll));
    }, [maxScroll]);
    useLayoutEffect(() => {
        if (!stageRun.tools.some((tool) => tool.toolCallId === selectedToolId)) {
            setSelectedToolId(stageRun.tools[0]?.toolCallId);
        }
    }, [stageRun.tools, selectedToolId]);
    const selectedLine = tab === "actions" && selectedToolId
        ? actionsLines.findIndex((line) => line.toolCallId === selectedToolId) : -1;
    useLayoutEffect(() => {
        if (selectedLine < 0)
            return;
        setScrollOffset((prev) => Math.min(selectedLine, Math.max(prev, selectedLine - maxContentLines + 1)));
    }, [selectedLine, selectedToolId, maxContentLines, expandedToolIds]);
    const stateRef = useRef({
        tab,
        maxScroll,
        clampedScroll,
        selectedToolId,
        tools: stageRun.tools,
        visibleLines,
        columns,
        topRow,
    });
    stateRef.current = {
        tab,
        maxScroll,
        clampedScroll,
        selectedToolId,
        tools: stageRun.tools,
        visibleLines,
        columns,
        topRow,
    };
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;
    const toggleTool = useCallback((toolCallId) => {
        setSelectedToolId(toolCallId);
        setExpandedToolIds((prev) => {
            const next = new Set(prev);
            if (next.has(toolCallId))
                next.delete(toolCallId);
            else
                next.add(toolCallId);
            return next;
        });
    }, []);
    const switchTab = useCallback((nextTab) => {
        setTab(nextTab);
        setScrollOffset(0);
    }, []);
    const handleInput = useCallback((input, key) => {
        const cur = stateRef.current;
        if (key.escape || (key.ctrl && input === "o")) {
            onCloseRef.current();
            return;
        }
        if (key.tab || key.rightArrow) {
            const idx = TABS.indexOf(cur.tab);
            switchTab(TABS[(idx + 1) % TABS.length]);
            return;
        }
        if (key.leftArrow) {
            const idx = TABS.indexOf(cur.tab);
            switchTab(TABS[(idx - 1 + TABS.length) % TABS.length]);
            return;
        }
        if (!key.ctrl && !key.meta) {
            if (input === "1")
                return switchTab("overview");
            if (input === "2")
                return switchTab("actions");
            if (input === "3")
                return switchTab("output");
            if (input === "q")
                return onCloseRef.current();
        }
        if (cur.tab === "actions" && cur.tools.length > 0) {
            if (key.upArrow || key.downArrow) {
                const curIdx = Math.max(0, cur.tools.findIndex((t) => t.toolCallId === cur.selectedToolId));
                const nextIdx = Math.max(0, Math.min(cur.tools.length - 1, curIdx + (key.downArrow ? 1 : -1)));
                const nextId = cur.tools[nextIdx].toolCallId;
                setSelectedToolId(nextId);
                return;
            }
            if (key.return || input === " ") {
                const targetId = cur.selectedToolId ?? cur.tools[0].toolCallId;
                toggleTool(targetId);
                return;
            }
        }
        if (key.upArrow || key.pageUp) {
            const step = key.pageUp ? 6 : 1;
            setScrollOffset((prev) => Math.max(0, prev - step));
            return;
        }
        if (key.downArrow || key.pageDown) {
            const step = key.pageDown ? 6 : 1;
            setScrollOffset((prev) => Math.min(cur.maxScroll, prev + step));
            return;
        }
    }, [switchTab, toggleTool]);
    useModalInput(handleInput, modalInput);
    // Register mouse click + wheel handler while modal is open
    useLayoutEffect(() => {
        if (!modalMouse)
            return;
        const handler = (ev) => {
            const cur = stateRef.current;
            if (ev.kind === "wheel_up") {
                setScrollOffset((prev) => Math.max(0, prev - 3));
                return;
            }
            if (ev.kind === "wheel_down") {
                setScrollOffset((prev) => Math.min(cur.maxScroll, prev + 3));
                return;
            }
            if (ev.kind !== "left_press")
                return;
            // Layout inside modal box (1-based rows starting at cur.topRow):
            // topRow + 0: top border
            // topRow + 1: title bar (right side has "[Esc] fechar")
            // topRow + 2: tab bar (" Visão Geral "  " Ações (N) "  " Saída ")
            // topRow + 3: blank margin row
            // topRow + 4 .. topRow + 4 + maxContentLines - 1: content lines
            const relY = ev.y - cur.topRow;
            if (relY === 1 && clickedLabel(ev.x, (cur.columns || 80) - 14, ["[Esc] fechar"]) === 0) {
                onCloseRef.current();
                return;
            }
            if (relY === 2) {
                const target = TABS[clickedLabel(ev.x, 4, tabLabels(cur.tools.length, cur.columns))];
                if (target)
                    switchTab(target);
                return;
            }
            if (cur.tab === "actions" && relY >= 4 && relY < 4 + cur.visibleLines.length) {
                const clickedLine = cur.visibleLines[relY - 4];
                if (clickedLine?.toolCallId) {
                    toggleTool(clickedLine.toolCallId);
                }
            }
        };
        modalMouse.current = handler;
        return () => {
            modalMouse.current = null;
        };
    }, [modalMouse, switchTab, toggleTool]);
    const startLine = activeLines.length === 0 ? 0 : clampedScroll + 1;
    const endLine = Math.min(activeLines.length, clampedScroll + visibleLines.length);
    return (_jsx(Box, { flexDirection: "column", marginTop: 1, width: "100%", children: _jsxs(Box, { flexDirection: "column", borderStyle: "round", borderColor: "cyan", paddingX: 1, width: "100%", children: [_jsxs(Box, { justifyContent: "space-between", gap: 2, width: "100%", children: [_jsx(Box, { flexShrink: 1, children: _jsxs(Text, { wrap: "truncate-end", children: [_jsx(Text, { bold: true, color: "cyan", children: stageRun.stageKind === "script"
                                            ? `Script · ${stageRun.stageTitle}`
                                            : stageRun.stageKind === "workflow"
                                                ? `Workflow · ${stageRun.stageTitle} (${stageRun.agentId})`
                                                : `Agente · ${stageRun.stageTitle} (${stageRun.agentId})` }), stageRun.model ? (_jsxs(Text, { color: "magenta", children: [" ", "\u00B7 ", stageRun.model, stageRun.reasoningEffort ? ` (${stageRun.reasoningEffort})` : ""] })) : null, _jsxs(Text, { color: statusVis.color, children: [" ", "\u00B7 ", statusVis.icon, " ", statusVis.label] }), elapsedLabel ? _jsxs(Text, { dimColor: true, children: [" \u00B7 ", elapsedLabel] }) : null] }) }), _jsx(Box, { flexShrink: 0, children: _jsx(Text, { dimColor: true, children: "[Esc] fechar" }) })] }), _jsxs(Box, { justifyContent: "space-between", gap: 2, marginBottom: 1, width: "100%", children: [_jsxs(Box, { gap: 2, flexShrink: 0, children: [_jsx(Text, { bold: tab === "overview", color: tab === "overview" ? "black" : "white", backgroundColor: tab === "overview" ? "cyanBright" : undefined, dimColor: tab !== "overview", children: labels[0] }), _jsx(Text, { bold: tab === "actions", color: tab === "actions" ? "black" : "white", backgroundColor: tab === "actions" ? "cyanBright" : undefined, dimColor: tab !== "actions", children: labels[1] }), _jsx(Text, { bold: tab === "output", color: tab === "output" ? "black" : "white", backgroundColor: tab === "output" ? "cyanBright" : undefined, dimColor: tab !== "output", children: labels[2] })] }), _jsx(Box, { flexShrink: 1, children: _jsxs(Text, { dimColor: true, wrap: "truncate-end", children: ["linhas ", startLine, "-", endLine, " / ", activeLines.length, " \u25B2\u25BC"] }) })] }), _jsx(Box, { flexDirection: "column", height: maxContentLines, overflow: "hidden", width: "100%", children: visibleLines.map((line) => (_jsx(Text, { bold: line.bold, color: line.color, dimColor: line.dimColor, wrap: "truncate-end", children: line.text }, line.key))) }), _jsx(Box, { marginTop: 1, width: "100%", children: _jsxs(Text, { dimColor: true, wrap: "truncate-end", children: ["[\u2190/\u2192 / Tab / 1-3] Abas \u00B7 [\u2191/\u2193] ", tab === "actions" ? "Selecionar · [Enter] Detalhe" : "Rolar", " \u00B7 [Esc] Fechar"] }) })] }) }));
};
//# sourceMappingURL=AgentModal.js.map