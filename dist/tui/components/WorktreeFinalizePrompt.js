import { jsxs as _jsxs, jsx as _jsx, Fragment as _Fragment } from "react/jsx-runtime";
import { sanitizeTerminalDiffText } from "../../sandbox/git-worktree-sandbox.js";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Box, Text } from "ink";
import wrapAnsi from "wrap-ansi";
import { useModalInput, useTerminalSize } from "../input.js";
export const WorktreeFinalizePrompt = ({ request, modalInput, onResolve, maxPreviewLines = 10, }) => {
    const [confirmDiscard, setConfirmDiscard] = useState(false);
    const [scrollOffset, setScrollOffset] = useState(0);
    const confirmDiscardRef = useRef(confirmDiscard);
    confirmDiscardRef.current = confirmDiscard;
    const onResolveRef = useRef(onResolve);
    onResolveRef.current = onResolve;
    const { columns } = useTerminalSize();
    const width = Math.max(1, (columns || 80) - 8);
    const allLines = useMemo(() => {
        const raw = request.diffSummary.statText ||
            (request.diffSummary.filesChanged === 0
                ? "Nenhuma alteração acumulada nesta worktree."
                : `${request.diffSummary.filesChanged} arquivo(s) alterado(s)`);
        return wrapAnsi(sanitizeTerminalDiffText(raw).replaceAll("\t", "    "), width, { hard: true, trim: false }).split("\n");
    }, [request.diffSummary, width]);
    const maxScroll = Math.max(0, allLines.length - maxPreviewLines);
    const maxScrollRef = useRef(maxScroll);
    maxScrollRef.current = maxScroll;
    useLayoutEffect(() => {
        setScrollOffset(0);
        setConfirmDiscard(false);
        confirmDiscardRef.current = false;
    }, [request.runId, request.lastApplyError?.reason]);
    const handleInput = useCallback((input, key) => {
        if (key.upArrow) {
            setScrollOffset((prev) => Math.max(0, prev - 1));
            return;
        }
        if (key.downArrow) {
            setScrollOffset((prev) => Math.min(maxScrollRef.current, prev + 1));
            return;
        }
        if (key.pageUp) {
            setScrollOffset((prev) => Math.max(0, prev - 5));
            return;
        }
        if (key.pageDown) {
            setScrollOffset((prev) => Math.min(maxScrollRef.current, prev + 5));
            return;
        }
        if (key.ctrl || key.meta)
            return;
        const lower = input.toLowerCase();
        if (confirmDiscardRef.current) {
            if (lower === "s" || lower === "y") {
                confirmDiscardRef.current = false;
                setConfirmDiscard(false);
                onResolveRef.current({ action: "discard" });
            }
            else if (key.escape || lower === "n") {
                confirmDiscardRef.current = false;
                setConfirmDiscard(false);
            }
            return;
        }
        if (lower === "1" || lower === "a") {
            onResolveRef.current({ action: "apply" });
        }
        else if (key.return || lower === "2" || lower === "k" || key.escape) {
            onResolveRef.current({ action: "keep" });
        }
        else if (lower === "3" || lower === "d") {
            confirmDiscardRef.current = true;
            setConfirmDiscard(true);
        }
    }, []);
    useModalInput(handleInput, modalInput);
    const clampedScroll = Math.min(scrollOffset, maxScroll);
    const visibleLines = allLines.slice(clampedScroll, clampedScroll + maxPreviewLines);
    return (_jsx(Box, { flexDirection: "column", marginTop: 1, children: _jsxs(Box, { flexDirection: "column", borderStyle: "round", borderColor: request.lastApplyError ? "red" : "green", paddingX: 2, paddingY: 0, children: [_jsxs(Box, { justifyContent: "space-between", gap: 2, children: [_jsxs(Text, { bold: true, color: "green", wrap: "truncate", children: ["FINALIZAR WORKTREE \u00B7 ", sanitizeTerminalDiffText(request.branch)] }), _jsx(Box, { flexShrink: 0, children: _jsxs(Text, { color: "cyan", children: ["+", request.diffSummary.insertions, " -", request.diffSummary.deletions, " (", request.diffSummary.filesChanged, " arq)"] }) })] }), request.lastApplyError ? (_jsxs(Box, { flexDirection: "column", marginTop: 1, children: [_jsxs(Text, { bold: true, color: "red", wrap: "truncate", children: ["\u2717 N\u00E3o foi poss\u00EDvel aplicar: ", sanitizeTerminalDiffText(request.lastApplyError.reason ?? "conflito")] }), request.lastApplyError.conflicts?.length ? (_jsxs(Text, { color: "yellow", wrap: "truncate", children: ["Conflitos: ", sanitizeTerminalDiffText(request.lastApplyError.conflicts.join(", "))] })) : null] })) : null, _jsx(Box, { flexDirection: "column", marginY: 1, children: visibleLines.map((line, idx) => (_jsx(Text, { wrap: "truncate", children: line || " " }, `wt-line-${clampedScroll + idx}`))) }), confirmDiscard ? (_jsx(Text, { color: "red", bold: true, wrap: "truncate", children: "Confirmar descarte da worktree e da branch? [s] Sim \u00B7 [n/Esc] Cancelar" })) : (_jsxs(_Fragment, { children: [_jsxs(Text, { wrap: "truncate", children: [_jsx(Text, { bold: true, color: "black", backgroundColor: "green", children: " [1/a] Aplicar no repo " }), _jsx(Text, { color: "cyan", children: " [2/k/Enter] Manter branch " }), _jsx(Text, { color: "red", children: "[3/d] Descartar" })] }), _jsx(Text, { dimColor: true, wrap: "truncate", children: "Branch isolada preservada at\u00E9 sua escolha \u00B7 [\u2191/\u2193] rolar resumo" })] }))] }) }));
};
//# sourceMappingURL=WorktreeFinalizePrompt.js.map