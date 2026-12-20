import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Box, Text } from "ink";
import wrapAnsi from "wrap-ansi";
import { eraseLast, useTerminalSize, useModalInput } from "../input.js";
export const ApprovalPrompt = ({ request, modalInput, modalMouse, onResolve, maxPreviewLines = 14, initialFeedbackMode = false, initialFeedbackText = "", }) => {
    const isOptionalStage = request.kind === "optional_stage";
    const isOptionalStageRef = useRef(isOptionalStage);
    isOptionalStageRef.current = isOptionalStage;
    const allowSkip = isOptionalStage || request.allowSkip !== false;
    const allowSkipRef = useRef(allowSkip);
    allowSkipRef.current = allowSkip;
    const [feedbackMode, setFeedbackMode] = useState(initialFeedbackMode);
    const [feedbackText, setFeedbackText] = useState(initialFeedbackText);
    const [scrollOffset, setScrollOffset] = useState(0);
    const { columns } = useTerminalSize();
    const width = Math.max(1, (columns || 80) - 8);
    const allLines = useMemo(() => {
        const paths = request.producedArtifacts?.map((a) => a.relativePath ?? a.path ?? a.key) ?? [];
        const fallback = request.kind === "optional_stage" ? "(sem detalhes adicionais)" : "(saída vazia)";
        const preview = [...paths.map((file) => `Salvo em: ${file}`), request.output || fallback].join("\n");
        return wrapAnsi(preview.replaceAll("\t", "    "), width, { hard: true, trim: false }).split("\n");
    }, [request.kind, request.output, request.producedArtifacts, width]);
    const maxScroll = Math.max(0, allLines.length - maxPreviewLines);
    useLayoutEffect(() => { setScrollOffset((offset) => Math.min(offset, maxScroll)); }, [maxScroll]);
    const feedbackModeRef = useRef(initialFeedbackMode);
    feedbackModeRef.current = feedbackMode;
    const feedbackTextRef = useRef(initialFeedbackText);
    feedbackTextRef.current = feedbackText;
    const maxScrollRef = useRef(maxScroll);
    maxScrollRef.current = maxScroll;
    const onResolveRef = useRef(onResolve);
    onResolveRef.current = onResolve;
    useLayoutEffect(() => {
        setScrollOffset(0);
        setFeedbackMode(initialFeedbackMode);
        setFeedbackText(initialFeedbackText);
        feedbackModeRef.current = initialFeedbackMode;
        feedbackTextRef.current = initialFeedbackText;
    }, [request.kind, request.workflowId, request.callPath, request.stageId, request.attempt, initialFeedbackMode, initialFeedbackText]);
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
                if (isOptionalStageRef.current) {
                    onResolveRef.current({
                        action: "approve",
                        ...(trimmed ? { feedback: trimmed } : {}),
                    });
                }
                else {
                    onResolveRef.current({
                        action: "revise",
                        feedback: trimmed || "Por favor, revise esta etapa.",
                    });
                }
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
        if (isOptionalStageRef.current) {
            if (key.return || lower === "e" || lower === "a") {
                onResolveRef.current({ action: "approve" });
            }
            else if (lower === "n" || lower === "r") {
                feedbackModeRef.current = true;
                setFeedbackMode(true);
            }
            else if (lower === "s") {
                onResolveRef.current({ action: "skip" });
            }
            else if (lower === "q") {
                onResolveRef.current({ action: "abort", feedback: "Abortado pelo usuário na etapa opcional" });
            }
            return;
        }
        if (key.return || lower === "a") {
            onResolveRef.current({ action: "approve" });
        }
        else if (lower === "r") {
            feedbackModeRef.current = true;
            setFeedbackMode(true);
        }
        else if (lower === "s" && allowSkipRef.current) {
            onResolveRef.current({ action: "skip" });
        }
        else if (lower === "q") {
            onResolveRef.current({ action: "abort", feedback: "Abortado pelo usuário na TUI" });
        }
    }, []);
    useModalInput(handleInput, modalInput);
    useLayoutEffect(() => {
        if (!modalMouse)
            return;
        modalMouse.current = ({ kind }) => {
            if (kind === "wheel_down" || kind === "wheel_up") {
                const delta = kind === "wheel_down" ? 3 : -3;
                setScrollOffset((prev) => Math.max(0, Math.min(maxScrollRef.current, prev + delta)));
            }
        };
        return () => { modalMouse.current = null; };
    }, [modalMouse]);
    const clampedScroll = Math.min(scrollOffset, maxScroll);
    const visibleLines = allLines.slice(clampedScroll, clampedScroll + maxPreviewLines);
    const startLine = clampedScroll + 1;
    const endLine = Math.min(allLines.length, clampedScroll + visibleLines.length);
    return (_jsx(Box, { flexDirection: "column", marginTop: 1, children: _jsxs(Box, { flexDirection: "column", borderStyle: "round", borderColor: isOptionalStage ? "cyan" : "yellow", paddingX: 2, paddingY: 0, children: [_jsxs(Box, { justifyContent: "space-between", gap: 2, children: [_jsx(Text, { bold: true, color: isOptionalStage ? "cyan" : "yellow", wrap: "truncate", children: isOptionalStage
                                ? `ETAPA OPCIONAL · ${request.stageTitle}`
                                : `APROVAÇÃO · ${request.stageTitle} (tentativa ${request.attempt})` }), _jsx(Box, { flexShrink: 0, children: _jsxs(Text, { color: isOptionalStage ? "cyan" : "yellow", children: ["linhas ", startLine, "-", endLine, " / ", allLines.length, " \u25B2\u25BC"] }) })] }), _jsx(Text, { dimColor: true, wrap: "truncate", children: request.summary.replace(/\s+/g, " ") }), request.verdict ? (_jsxs(Text, { color: "magenta", bold: true, wrap: "truncate", children: ["Veredito: ", request.verdict.field, "=", request.verdict.value, " \u2192 ", request.verdict.target] })) : null, _jsx(Box, { flexDirection: "column", marginY: 1, children: visibleLines.map((line, idx) => {
                        const isHeading = line.trimStart().startsWith("#");
                        return (_jsx(Text, { wrap: "truncate", bold: isHeading, color: isHeading ? "cyan" : "white", children: line || " " }, `gate-line-${clampedScroll + idx}`));
                    }) }), feedbackMode ? (_jsxs(_Fragment, { children: [_jsx(Text, { color: "cyan", wrap: "truncate", children: isOptionalStage
                                ? `▸ Orientação para executar · ${request.stageTitle}`
                                : `▸ Feedback de revisão · ${request.stageTitle}` }), _jsxs(Text, { wrap: "truncate-start", children: ["\u276F ", feedbackText.replace(/[\r\n]/g, " "), "\u258C"] }), _jsx(Text, { children: isOptionalStage ? "Enter executa · Esc cancela" : "Enter envia · Esc cancela" })] })) : isOptionalStage ? (_jsxs(_Fragment, { children: [_jsxs(Text, { children: [_jsx(Text, { bold: true, color: "black", backgroundColor: "cyan", children: " [e/Enter] Executar " }), _jsx(Text, { color: "yellow", children: " [n] Com orienta\u00E7\u00E3o " }), _jsx(Text, { children: "[s] Pular " }), _jsx(Text, { color: "red", children: "[q] Abortar" })] }), _jsx(Text, { dimColor: true, children: "[\u2191/\u2193 / PgUp / PgDn] ler detalhes da etapa" })] })) : (_jsxs(_Fragment, { children: [_jsxs(Text, { children: [_jsx(Text, { bold: true, color: "black", backgroundColor: "green", children: " [a/Enter] Aprovar " }), _jsx(Text, { color: "cyan", children: " [r] Revisar " }), allowSkip ? _jsx(Text, { children: "[s] Pular " }) : null, _jsx(Text, { color: "red", children: "[q] Abortar" })] }), _jsx(Text, { dimColor: true, children: allowSkip
                                ? "[↑/↓ / PgUp / PgDn] ler saída completa"
                                : "[↑/↓ / PgUp / PgDn] ler saída completa · aprovação obrigatória" })] }))] }) }));
};
//# sourceMappingURL=ApprovalPrompt.js.map