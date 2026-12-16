import { jsxs as _jsxs, jsx as _jsx } from "react/jsx-runtime";
import { useCallback, useEffect, useRef, useState } from "react";
import { Box, Text, useInput } from "ink";
import { eraseLast } from "../input.js";
export const ApprovalPrompt = ({ request, onResolve, maxPreviewLines = 14, initialFeedbackMode = false, initialFeedbackText = "", }) => {
    const [feedbackMode, setFeedbackMode] = useState(initialFeedbackMode);
    const [feedbackText, setFeedbackText] = useState(initialFeedbackText);
    const [scrollOffset, setScrollOffset] = useState(0);
    const allLines = request.output ? request.output.split("\n") : ["(saída vazia)"];
    const maxScroll = Math.max(0, allLines.length - maxPreviewLines);
    useEffect(() => { setScrollOffset((offset) => Math.min(offset, maxScroll)); }, [maxScroll]);
    const feedbackModeRef = useRef(initialFeedbackMode);
    feedbackModeRef.current = feedbackMode;
    const feedbackTextRef = useRef(initialFeedbackText);
    feedbackTextRef.current = feedbackText;
    const maxScrollRef = useRef(maxScroll);
    maxScrollRef.current = maxScroll;
    const onResolveRef = useRef(onResolve);
    onResolveRef.current = onResolve;
    useEffect(() => {
        setScrollOffset(0);
        setFeedbackMode(initialFeedbackMode);
        setFeedbackText(initialFeedbackText);
        feedbackModeRef.current = initialFeedbackMode;
        feedbackTextRef.current = initialFeedbackText;
    }, [request.stageId, request.attempt, initialFeedbackMode, initialFeedbackText]);
    const handleInput = useCallback((input, key) => {
        // Allow scrolling the artifact at any time (even while composing feedback)
        if (key.upArrow) {
            setScrollOffset((prev) => Math.max(0, prev - 1));
            return;
        }
        if (key.downArrow) {
            setScrollOffset((prev) => Math.min(maxScrollRef.current, prev + 1));
            return;
        }
        if (key.pageUp) {
            setScrollOffset((prev) => Math.max(0, prev - 6));
            return;
        }
        if (key.pageDown) {
            setScrollOffset((prev) => Math.min(maxScrollRef.current, prev + 6));
            return;
        }
        if (feedbackModeRef.current) {
            if (key.escape) {
                feedbackModeRef.current = false;
                feedbackTextRef.current = "";
                setFeedbackMode(false);
                setFeedbackText("");
                return;
            }
            if (key.return) {
                const trimmed = feedbackTextRef.current.trim();
                feedbackModeRef.current = false;
                feedbackTextRef.current = "";
                setFeedbackMode(false);
                setFeedbackText("");
                onResolveRef.current({
                    action: "revise",
                    feedback: trimmed || "Por favor, revise esta etapa.",
                });
                return;
            }
            if (key.backspace || key.delete) {
                feedbackTextRef.current = eraseLast(feedbackTextRef.current);
                setFeedbackText(feedbackTextRef.current);
                return;
            }
            if (!key.ctrl && !key.meta && input) {
                feedbackTextRef.current += input;
                setFeedbackText(feedbackTextRef.current);
            }
            return;
        }
        if (key.ctrl || key.meta)
            return;
        const lower = input.toLowerCase();
        if (lower === "a") {
            onResolveRef.current({ action: "approve" });
        }
        else if (lower === "r") {
            feedbackModeRef.current = true;
            setFeedbackMode(true);
        }
        else if (lower === "s") {
            onResolveRef.current({ action: "skip" });
        }
        else if (lower === "q") {
            onResolveRef.current({ action: "abort", feedback: "Abortado pelo usuário na TUI" });
        }
    }, []);
    useInput(handleInput);
    const clampedScroll = Math.min(scrollOffset, maxScroll);
    const visibleLines = allLines.slice(clampedScroll, clampedScroll + maxPreviewLines);
    const startLine = clampedScroll + 1;
    const endLine = Math.min(allLines.length, clampedScroll + visibleLines.length);
    return (_jsxs(Box, { flexDirection: "column", marginTop: 1, children: [_jsxs(Box, { flexDirection: "column", borderStyle: "round", borderColor: "yellow", paddingX: 2, paddingY: 0, children: [_jsxs(Box, { justifyContent: "space-between", gap: 2, children: [_jsxs(Text, { bold: true, color: "yellow", children: ["APROVA\u00C7\u00C3O \u00B7 ", request.stageTitle, " (tentativa ", request.attempt, ")"] }), _jsxs(Text, { color: "yellow", children: ["linhas ", startLine, "-", endLine, " / ", allLines.length, " \u25B2\u25BC"] })] }), _jsx(Text, { dimColor: true, children: request.summary }), _jsx(Box, { flexDirection: "column", marginY: 1, children: visibleLines.map((line, idx) => {
                            const isHeading = line.trimStart().startsWith("#");
                            return (_jsx(Text, { bold: isHeading, color: isHeading ? "cyan" : "white", children: line || " " }, `gate-line-${clampedScroll + idx}`));
                        }) }), _jsxs(Box, { borderStyle: "single", borderTop: true, borderBottom: false, borderLeft: false, borderRight: false, borderColor: "gray", justifyContent: "space-between", gap: 2, children: [_jsxs(Box, { gap: 2, children: [_jsx(Text, { bold: true, color: "black", backgroundColor: "green", children: " [a] Aprovar " }), feedbackMode ? (_jsx(Text, { bold: true, color: "black", backgroundColor: "cyan", children: " [r] Revisar " })) : (_jsx(Text, { bold: true, color: "cyan", children: "[r] Revisar com feedback" })), _jsx(Text, { dimColor: true, children: "[s] Pular" }), _jsx(Text, { color: "red", children: "[q] Abortar" })] }), _jsx(Text, { dimColor: true, children: "[\u2191/\u2193] rolar" })] })] }), feedbackMode ? (_jsxs(Box, { flexDirection: "column", borderStyle: "round", borderColor: "cyan", paddingX: 1, children: [_jsxs(Box, { justifyContent: "space-between", children: [_jsxs(Text, { bold: true, color: "cyan", children: ["\u25B8 Feedback de revis\u00E3o \u00B7 ", request.stageTitle] }), _jsx(Text, { dimColor: true, children: "Enter envia \u00B7 Esc cancela" })] }), _jsxs(Box, { children: [_jsx(Text, { bold: true, color: "cyan", children: "❯ " }), _jsx(Text, { color: "white", children: feedbackText }), _jsx(Text, { color: "cyan", children: "\u258C" })] })] })) : (_jsxs(Box, { justifyContent: "space-between", paddingX: 1, children: [_jsx(Text, { dimColor: true, children: "Pressione [r] para escrever ajustes, ou [a] para aprovar e continuar." }), _jsx(Text, { dimColor: true, children: "[\u2191/\u2193 / PgUp / PgDn] ler sa\u00EDda completa" })] }))] }));
};
//# sourceMappingURL=ApprovalPrompt.js.map