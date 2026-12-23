import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { Box } from "ink";
import { Text } from "./Text.js";
function eventVisual(kind) {
    switch (kind) {
        case "decision":
            return { icon: "✓", color: "green" };
        case "intervention":
            return { icon: "❯", color: "magenta" };
        case "error":
            return { icon: "✗", color: "red" };
        default:
            return { icon: "●", color: "gray" };
    }
}
function stageIconVisual(status, spinnerFrame) {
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
export function feedTabLabels(tab, count) {
    return tab === "feed" ? [" Atividade ", `[Tab] Artefatos (${count})`] : ["[Tab] Atividade", ` Artefatos (${count}) `];
}
export const ActivityFeed = ({ rows, selectedRowId, streamingText, activeAgent, spinnerFrame = "⠋", artifacts = [], activeTab = "feed", scrollOffset = 0, maxVisible = 12, streamRows = 2, }) => {
    const labels = feedTabLabels(activeTab, artifacts.length);
    const showTabs = artifacts.length > 0 || activeTab === "artifacts";
    if (activeTab === "artifacts") {
        const allLines = [];
        if (artifacts.length === 0) {
            allLines.push({
                key: "empty",
                text: "Nenhum artefato concluído ainda.",
                dim: true,
            });
        }
        else {
            for (const art of artifacts) {
                const pathSuffix = art.paths && art.paths.length > 0 ? ` · ${art.paths.join(", ")}` : "";
                allLines.push({
                    key: `h-${art.stageId}-${art.attempt}`,
                    text: `━━ ${art.stageTitle} (${art.agentId}${art.attempt ? `, tentativa #${art.attempt}` : ""})${pathSuffix} ━━`,
                    heading: true,
                });
                const lines = art.content.split("\n");
                lines.forEach((line, idx) => {
                    allLines.push({
                        key: `l-${art.stageId}-${art.attempt}-${idx}`,
                        text: line || " ",
                        heading: line.trimStart().startsWith("#"),
                    });
                });
                allLines.push({ key: `sp-${art.stageId}-${art.attempt}`, text: " " });
            }
        }
        const total = allLines.length;
        const maxOffset = Math.max(0, total - maxVisible);
        const clampedOffset = Math.min(Math.max(0, scrollOffset), maxOffset);
        const slice = allLines.slice(clampedOffset, clampedOffset + maxVisible);
        const startLine = total === 0 ? 0 : clampedOffset + 1;
        const endLine = Math.min(total, clampedOffset + slice.length);
        return (_jsxs(Box, { flexDirection: "column", flexGrow: 1, overflow: "hidden", marginTop: 1, paddingX: 1, width: "100%", children: [_jsxs(Box, { justifyContent: "space-between", gap: 2, marginBottom: 1, width: "100%", children: [_jsxs(Box, { gap: 2, flexShrink: 1, children: [_jsx(Text, { dimColor: true, children: labels[0] }), _jsx(Text, { bold: true, color: "black", backgroundColor: "cyanBright", children: labels[1] })] }), _jsx(Box, { flexShrink: 0, children: _jsxs(Text, { dimColor: true, children: ["linhas ", startLine, "-", endLine, " / ", total, " \u25B2\u25BC"] }) })] }), slice.map((item) => (_jsx(Text, { bold: item.heading, color: item.heading ? "cyan" : "white", dimColor: item.dim, wrap: "truncate-end", children: item.text.replaceAll("\t", "    ").replaceAll("\r", "") }, item.key)))] }));
    }
    // Feed mode: scrollOffset counts rows scrolled UP from the bottom (0 = pinned to latest)
    const totalRows = rows.length;
    const maxOffset = Math.max(0, totalRows - maxVisible);
    const clampedOffset = Math.min(Math.max(0, scrollOffset), maxOffset);
    const endIdx = totalRows - clampedOffset;
    const startIdx = Math.max(0, endIdx - maxVisible);
    const visible = rows.slice(startIdx, endIdx);
    return (_jsxs(Box, { flexDirection: "column", flexGrow: 1, overflow: "hidden", marginTop: 1, paddingX: 1, width: "100%", children: [_jsxs(Box, { justifyContent: "space-between", gap: 2, marginBottom: 1, width: "100%", children: [_jsx(Box, { gap: 2, flexShrink: 1, children: showTabs ? (_jsxs(_Fragment, { children: [_jsx(Text, { bold: true, color: "black", backgroundColor: "cyanBright", children: labels[0] }), _jsx(Text, { dimColor: true, children: labels[1] })] })) : (_jsx(Text, { bold: true, dimColor: true, children: "Atividade por agente" })) }), _jsx(Box, { flexShrink: 0, children: _jsx(Text, { dimColor: true, children: totalRows > 0
                                ? `${startIdx + 1}-${endIdx} / ${totalRows}${clampedOffset > 0 ? ` (pausado · ↓ ${clampedOffset} · End)` : " ▲▼"}`
                                : "aguardando..." }) })] }), visible.length === 0 && !streamingText ? (_jsx(Text, { dimColor: true, children: "Aguardando eventos do workflow..." })) : (visible.map((row) => {
                const isSelected = Boolean(selectedRowId && row.id === selectedRowId);
                if (row.kind === "stage") {
                    const vis = stageIconVisual(row.stage.status, spinnerFrame);
                    const arrow = row.expanded ? "▾" : "▸";
                    const attemptTag = row.stage.attempt > 1 ? ` #${row.stage.attempt}` : "";
                    return (_jsxs(Box, { justifyContent: "space-between", gap: 2, width: "100%", children: [_jsx(Box, { flexShrink: 1, children: _jsxs(Text, { wrap: "truncate-end", children: [_jsx(Text, { color: isSelected ? "cyan" : "gray", bold: isSelected, children: isSelected ? "❯ " : "  " }), _jsx(Text, { color: isSelected ? "cyan" : "gray", children: `${arrow} ` }), _jsx(Text, { color: vis.color, bold: true, children: `${vis.icon} ` }), _jsx(Text, { bold: isSelected || row.stage.status === "running", color: "white", children: row.stage.stageTitle }), _jsx(Text, { color: "cyan", children: ` · ${row.stage.agentId}${attemptTag}` }), _jsx(Text, { dimColor: true, children: `  ${row.summaryText}` })] }) }), _jsxs(Box, { flexShrink: 0, gap: 1, children: [row.badgeText ? (_jsx(Text, { color: row.badgeColor, bold: row.badgeColor === "red" || row.badgeColor === "yellow", children: row.badgeText })) : null, row.durationText ? (_jsx(Text, { dimColor: true, children: row.durationText.padStart(5) })) : null] })] }, row.id));
                }
                if (row.kind === "live_tool") {
                    return (_jsx(Box, { width: "100%", children: _jsxs(Text, { wrap: "truncate-end", children: [_jsx(Text, { dimColor: true, children: "      └ " }), _jsx(Text, { color: "cyan", children: `${spinnerFrame} ${row.text.replace(/\s+/g, " ")}` })] }) }, row.id));
                }
                if (row.kind === "stage_summary") {
                    return (_jsx(Box, { width: "100%", children: _jsxs(Text, { wrap: "truncate-end", children: [_jsx(Text, { dimColor: true, children: "      └ " }), _jsx(Text, { color: row.isError ? "red" : undefined, dimColor: !row.isError, children: row.text.replace(/\s+/g, " ") })] }) }, row.id));
                }
                if (row.kind === "tool") {
                    const statusIcon = row.tool.status === "running"
                        ? spinnerFrame
                        : row.tool.status === "error"
                            ? "✗"
                            : "✓";
                    const statusColor = row.tool.status === "running"
                        ? "cyan"
                        : row.tool.status === "error"
                            ? "red"
                            : "green";
                    return (_jsxs(Box, { justifyContent: "space-between", gap: 2, width: "100%", children: [_jsx(Box, { flexShrink: 1, children: _jsxs(Text, { wrap: "truncate-end", children: [_jsx(Text, { color: isSelected ? "cyan" : "gray", bold: isSelected, children: isSelected ? "    ❯ " : "      " }), _jsx(Text, { color: statusColor, bold: row.tool.status === "error", children: `${statusIcon} ` }), _jsx(Text, { color: row.tool.status === "error" ? "red" : "blue", bold: isSelected, children: row.verb.padEnd(10) }), " ", _jsx(Text, { color: row.tool.status === "error" ? "red" : "white", bold: isSelected, children: row.target.replace(/\s+/g, " ") })] }) }), row.durationText ? (_jsx(Box, { flexShrink: 0, children: _jsx(Text, { dimColor: true, children: row.durationText }) })) : null] }, row.id));
                }
                if (row.kind === "tool_detail") {
                    return (_jsx(Box, { width: "100%", children: _jsxs(Text, { wrap: "truncate-end", children: [_jsx(Text, { dimColor: true, children: "        │ " }), _jsx(Text, { color: row.isHint ? "cyan" : undefined, dimColor: !row.isHint, children: row.text.replace(/\s+/g, " ") })] }) }, row.id));
                }
                // Standalone important workflow events (approval, human intervention, completion, error)
                const vis = eventVisual(row.entryKind);
                const tag = row.label.slice(0, 12).padEnd(11);
                return (_jsxs(Box, { justifyContent: "space-between", gap: 2, width: "100%", children: [_jsx(Box, { flexShrink: 1, children: _jsxs(Text, { wrap: "truncate-end", children: [_jsx(Text, { color: vis.color, children: `  ${vis.icon}  ` }), _jsx(Text, { color: vis.color, bold: true, children: tag }), " ", _jsx(Text, { color: row.entryKind === "intervention"
                                            ? "magenta"
                                            : row.entryKind === "error"
                                                ? "red"
                                                : "white", children: row.detail.replace(/\s+/g, " ") })] }) }), row.meta ? (_jsx(Box, { flexShrink: 0, children: _jsx(Text, { dimColor: true, wrap: "truncate-end", children: row.meta.replace(/\s+/g, " ") }) })) : null] }, row.id));
            })), streamingText && streamRows > 0 ? (_jsxs(Box, { flexDirection: "column", flexShrink: 0, paddingLeft: 2, children: [streamRows > 1 && (_jsx(Text, { color: "cyan", bold: true, wrap: "truncate-end", children: activeAgent ? `▸ ${activeAgent} (ao vivo)` : "▸ Ao vivo" })), _jsx(Text, { color: "white", wrap: "truncate-start", children: `${streamingText.slice(-500).replace(/\s+/g, " ")}▌` })] })) : null] }));
};
//# sourceMappingURL=ActivityFeed.js.map