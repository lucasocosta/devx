import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { Box, Text } from "ink";
function entryVisual(kind) {
    switch (kind) {
        case "agent":
            return { icon: "▸", color: "white" };
        case "tool":
            return { icon: "⚙", color: "blue" };
        case "skill":
            return { icon: "✦", color: "yellow" };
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
export const ActivityFeed = ({ entries, streamingText, activeAgent, artifacts = [], activeTab = "feed", scrollOffset = 0, maxVisible = 12, }) => {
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
                allLines.push({
                    key: `h-${art.stageId}-${art.attempt}`,
                    text: `━━ ${art.stageTitle} (${art.agentId}, tentativa #${art.attempt}) ━━`,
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
        return (_jsxs(Box, { flexDirection: "column", flexGrow: 1, overflow: "hidden", marginTop: 1, paddingX: 1, width: "100%", children: [_jsxs(Box, { justifyContent: "space-between", gap: 2, marginBottom: 1, width: "100%", children: [_jsxs(Box, { gap: 2, flexShrink: 1, children: [_jsx(Text, { dimColor: true, children: "[Tab] Atividade" }), _jsx(Text, { bold: true, color: "black", backgroundColor: "cyanBright", children: ` Artefatos (${artifacts.length}) ` })] }), _jsx(Box, { flexShrink: 0, children: _jsxs(Text, { dimColor: true, children: ["linhas ", startLine, "-", endLine, " / ", total, " \u25B2\u25BC"] }) })] }), slice.map((item) => (_jsx(Text, { bold: item.heading, color: item.heading ? "cyan" : "white", dimColor: item.dim, wrap: "truncate-end", children: item.text }, item.key)))] }));
    }
    // Feed mode: scrollOffset counts lines scrolled UP from the bottom (0 = pinned to latest)
    const totalEntries = entries.length;
    const maxOffset = Math.max(0, totalEntries - maxVisible);
    const clampedOffset = Math.min(Math.max(0, scrollOffset), maxOffset);
    const endIdx = totalEntries - clampedOffset;
    const startIdx = Math.max(0, endIdx - maxVisible);
    const visible = entries.slice(startIdx, endIdx);
    return (_jsxs(Box, { flexDirection: "column", flexGrow: 1, overflow: "hidden", marginTop: 1, paddingX: 1, width: "100%", children: [showTabs || totalEntries > maxVisible ? (_jsxs(Box, { justifyContent: "space-between", gap: 2, marginBottom: 1, width: "100%", children: [_jsx(Box, { gap: 2, flexShrink: 1, children: showTabs ? (_jsxs(_Fragment, { children: [_jsx(Text, { bold: true, color: "black", backgroundColor: "cyanBright", children: " Atividade " }), _jsxs(Text, { dimColor: true, children: ["[Tab] Artefatos (", artifacts.length, ")"] })] })) : (_jsx(Text, { bold: true, dimColor: true, children: "Atividade ao vivo" })) }), totalEntries > 0 ? (_jsx(Box, { flexShrink: 0, children: _jsxs(Text, { dimColor: true, children: [startIdx + 1, "-", endIdx, " / ", totalEntries, clampedOffset > 0 ? " (pausado ▲▼)" : " ▲▼"] }) })) : null] })) : null, visible.length === 0 && !streamingText ? (_jsx(Text, { dimColor: true, children: "Aguardando eventos do workflow..." })) : (visible.map((entry) => {
                const vis = entryVisual(entry.kind);
                const tag = entry.label.slice(0, 12).padEnd(11);
                return (_jsxs(Box, { justifyContent: "space-between", gap: 2, width: "100%", children: [_jsx(Box, { flexShrink: 1, children: _jsxs(Text, { wrap: "truncate-end", children: [_jsx(Text, { color: vis.color, children: `${vis.icon}  ` }), _jsx(Text, { color: vis.color, bold: true, children: tag }), " ", _jsx(Text, { color: entry.kind === "intervention" ? "magenta" : entry.kind === "error" ? "red" : "white", children: entry.detail })] }) }), entry.meta ? (_jsx(Box, { flexShrink: 0, children: _jsx(Text, { dimColor: true, children: entry.meta }) })) : null] }, entry.id));
            })), streamingText ? (_jsxs(Box, { flexDirection: "column", marginTop: 1, paddingLeft: 2, borderStyle: "single", borderLeft: true, borderRight: false, borderTop: false, borderBottom: false, borderColor: "cyan", children: [_jsx(Text, { color: "cyan", bold: true, children: activeAgent ? `▸ ${activeAgent} (ao vivo)` : "▸ Ao vivo" }), _jsx(Text, { color: "white", children: `${streamingText.slice(-500)}▌` })] })) : null] }));
};
//# sourceMappingURL=ActivityFeed.js.map