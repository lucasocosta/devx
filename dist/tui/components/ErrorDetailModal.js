import { jsxs as _jsxs, jsx as _jsx } from "react/jsx-runtime";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Box } from "ink";
import wrapAnsi from "wrap-ansi";
import { Text } from "./Text.js";
import { sanitizeTerminalDiffText } from "../../sandbox/git-worktree-sandbox.js";
import { useModalInput, useTerminalSize } from "../input.js";
function wrapClean(raw, width) {
    const safe = sanitizeTerminalDiffText(raw).replaceAll("\t", "    ");
    return wrapAnsi(safe, Math.max(1, width), { hard: true, trim: false }).split("\n");
}
export const ErrorDetailModal = ({ detail, maxContentLines, modalInput, modalMouse, onClose, }) => {
    const { columns } = useTerminalSize();
    const contentWidth = Math.max(1, (columns || 80) - 6);
    const [scroll, setScroll] = useState(0);
    const lines = useMemo(() => {
        const out = [];
        const pushWrapped = (raw, style = {}) => {
            for (const wrapped of wrapClean(raw, contentWidth)) {
                out.push({ text: wrapped, ...style });
            }
        };
        pushWrapped("Motivo:", { bold: true, color: detail.kind === "blocked" ? "yellow" : "red" });
        pushWrapped(detail.reason || "(sem detalhe adicional)");
        if (detail.actionRequired) {
            out.push({ text: "" });
            pushWrapped("Ação recomendada:", { bold: true, color: "cyan" });
            pushWrapped(detail.actionRequired);
        }
        if (detail.diagnosticPaths && detail.diagnosticPaths.length > 0) {
            out.push({ text: "" });
            pushWrapped("Diagnósticos / artefatos:", { bold: true, dimColor: true });
            for (const diag of detail.diagnosticPaths) {
                pushWrapped(`• ${diag}`, { dimColor: true });
            }
        }
        return out;
    }, [detail, contentWidth]);
    const viewportLines = Math.max(1, maxContentLines);
    const maxScroll = Math.max(0, lines.length - viewportLines);
    const maxScrollRef = useRef(maxScroll);
    maxScrollRef.current = maxScroll;
    const clampedScroll = Math.min(scroll, maxScroll);
    useLayoutEffect(() => {
        setScroll(prev => Math.min(prev, maxScroll));
    }, [maxScroll]);
    useLayoutEffect(() => {
        setScroll(0);
    }, [detail]);
    useModalInput((input, key) => {
        if (key.escape || key.return || (key.ctrl && input === "e") || input === "q") {
            onClose();
            return;
        }
        if (key.upArrow) {
            setScroll((prev) => Math.max(0, prev - 1));
            return;
        }
        if (key.downArrow) {
            setScroll((prev) => Math.min(maxScrollRef.current, prev + 1));
            return;
        }
        if (key.pageUp) {
            setScroll((prev) => Math.max(0, prev - Math.max(1, viewportLines - 2)));
            return;
        }
        if (key.pageDown) {
            setScroll((prev) => Math.min(maxScrollRef.current, prev + Math.max(1, viewportLines - 2)));
            return;
        }
    }, modalInput);
    useLayoutEffect(() => {
        modalMouse.current = (ev) => {
            if (ev.kind === "wheel_up") {
                setScroll((prev) => Math.max(0, prev - 3));
            }
            else if (ev.kind === "wheel_down") {
                setScroll((prev) => Math.min(maxScrollRef.current, prev + 3));
            }
            else if (ev.kind === "left_press") {
                onClose();
            }
        };
        return () => {
            modalMouse.current = null;
        };
    }, [modalMouse, onClose]);
    const visible = lines.slice(clampedScroll, clampedScroll + viewportLines);
    const borderColor = detail.kind === "blocked" ? "yellow" : "red";
    const scopeLabel = sanitizeTerminalDiffText(detail.callPath ?? detail.stageId ?? "").replace(/\s+/g, " ");
    const title = detail.kind === "blocked"
        ? `⊘ Bloqueado${scopeLabel ? ` · ${scopeLabel}` : ""}`
        : `✗ Erro${scopeLabel ? ` · ${scopeLabel}` : ""}`;
    const scrollHint = maxScroll > 0 ? ` (${clampedScroll + 1}-${Math.min(lines.length, clampedScroll + viewportLines)}/${lines.length})` : "";
    return (_jsxs(Box, { flexDirection: "column", borderStyle: "round", borderColor: borderColor, paddingX: 1, width: "100%", children: [_jsxs(Box, { justifyContent: "space-between", gap: 1, width: "100%", children: [_jsxs(Text, { bold: true, color: borderColor, wrap: "truncate-end", children: [title, scrollHint] }), _jsx(Text, { dimColor: true, wrap: "truncate-end", children: contentWidth >= 60 ? "[Esc] / [Ctrl+E] / clique fechar" : "[Esc]" })] }), _jsx(Box, { flexDirection: "column", marginTop: 1, width: "100%", children: visible.map((line, idx) => (_jsx(Text, { wrap: "truncate-end", color: line.color, bold: line.bold, dimColor: line.dimColor, children: line.text || " " }, idx))) }), maxScroll > 0 ? (_jsx(Box, { marginTop: 1, children: _jsx(Text, { dimColor: true, wrap: "truncate-end", children: "[\u2191\u2193 / PgUp / PgDn / Roda] Rolar mensagem completa" }) })) : null] }));
};
//# sourceMappingURL=ErrorDetailModal.js.map