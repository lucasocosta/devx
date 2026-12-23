import { jsxs as _jsxs, jsx as _jsx, Fragment as _Fragment } from "react/jsx-runtime";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Box } from "ink";
import { Text } from "./Text.js";
import { sanitizeTerminalDiffText } from "../../sandbox/git-worktree-sandbox.js";
import wrapAnsi from "wrap-ansi";
import { eraseLast, useModalInput, usePasteGuard, useTerminalSize } from "../input.js";
export const UserInputPrompt = ({ request, modalInput, onResolve, }) => {
    const choices = request.choices ?? [];
    const hasChoices = choices.length > 0;
    const allowFreeform = request.allowFreeform !== false;
    const optionCount = hasChoices ? choices.length + (allowFreeform ? 1 : 0) : 0;
    const [selectedIndex, setSelectedIndex] = useState(0);
    const [freeformMode, setFreeformMode] = useState(!hasChoices);
    const [offset, setOffset] = useState(0);
    const [draft, setDraft] = useState("");
    const selectedRef = useRef(0);
    selectedRef.current = selectedIndex;
    const freeformRef = useRef(!hasChoices);
    freeformRef.current = freeformMode;
    const draftRef = useRef("");
    draftRef.current = draft;
    const onResolveRef = useRef(onResolve);
    onResolveRef.current = onResolve;
    const choicesRef = useRef(choices);
    choicesRef.current = choices;
    const allowFreeformRef = useRef(allowFreeform);
    allowFreeformRef.current = allowFreeform;
    useLayoutEffect(() => {
        const startFreeform = (request.choices?.length ?? 0) === 0;
        setOffset(0);
        setSelectedIndex(0);
        setFreeformMode(startFreeform);
        setDraft("");
        selectedRef.current = 0;
        freeformRef.current = startFreeform;
        draftRef.current = "";
    }, [request.id]);
    const { columns, rows } = useTerminalSize();
    const width = Math.max(20, (columns || 80) - 8);
    const questionLines = useMemo(() => wrapAnsi(sanitizeTerminalDiffText(request.question).replaceAll("\t", "    "), width, { hard: true, trim: false }).split("\n"), [request.question, width]);
    const available = Math.max(4, (rows || 24) - 12);
    const questionRows = Math.min(questionLines.length, Math.max(1, available - (freeformMode ? 3 : Math.min(6, optionCount))));
    const maxOffset = questionLines.length - questionRows;
    const firstLine = Math.min(offset, maxOffset);
    const visibleOptions = Math.max(1, available - questionRows);
    const firstChoice = Math.max(0, selectedIndex - visibleOptions + 1);
    const isPaste = usePasteGuard();
    const handleInput = useCallback((input, key) => {
        if (key.ctrl && input.toLowerCase() === "c") {
            onResolveRef.current({ answer: "", wasFreeform: true, cancelled: true });
            return;
        }
        if (key.ctrl && input.toLowerCase() === "b") {
            onResolveRef.current({ answer: "", wasFreeform: false, deferred: true });
            return;
        }
        if (key.pageUp || key.pageDown) {
            setOffset(value => Math.max(0, Math.min(maxOffset, value + (key.pageDown ? questionRows : -questionRows))));
            return;
        }
        const currentChoices = choicesRef.current;
        const canType = allowFreeformRef.current;
        const totalOptions = currentChoices.length + (canType ? 1 : 0);
        if (freeformRef.current) {
            if (key.escape) {
                if (currentChoices.length > 0) {
                    freeformRef.current = false;
                    draftRef.current = "";
                    setFreeformMode(false);
                    setDraft("");
                }
                else {
                    onResolveRef.current({ answer: "", wasFreeform: true, cancelled: true });
                }
                return;
            }
            if (key.return) {
                const trimmed = draftRef.current.trim();
                if (!trimmed)
                    return;
                draftRef.current = "";
                setDraft("");
                onResolveRef.current({ answer: trimmed, wasFreeform: true });
                return;
            }
            if (key.backspace || key.delete) {
                const next = eraseLast(draftRef.current);
                draftRef.current = next;
                setDraft(next);
                return;
            }
            if (!key.ctrl && !key.meta && input) {
                const next = draftRef.current + input;
                draftRef.current = next;
                setDraft(next);
            }
            return;
        }
        if (!key.escape && (key.ctrl || key.meta))
            return;
        if (isPaste(input, key))
            return;
        if (key.upArrow) {
            selectedRef.current = (selectedRef.current + totalOptions - 1) % totalOptions;
            setSelectedIndex(selectedRef.current);
            return;
        }
        if (key.downArrow) {
            selectedRef.current = (selectedRef.current + 1) % totalOptions;
            setSelectedIndex(selectedRef.current);
            return;
        }
        if (key.escape || input.toLowerCase() === "q") {
            onResolveRef.current({ answer: "", wasFreeform: true, cancelled: true });
            return;
        }
        if (input.toLowerCase() === "b") {
            onResolveRef.current({ answer: "", wasFreeform: false, deferred: true });
            return;
        }
        if (/^[1-9]$/.test(input)) {
            const idx = Number(input) - 1;
            if (idx < currentChoices.length) {
                onResolveRef.current({ answer: currentChoices[idx], wasFreeform: false });
                return;
            }
            if (canType && idx === currentChoices.length) {
                freeformRef.current = true;
                setFreeformMode(true);
                return;
            }
        }
        if (key.return) {
            const idx = selectedRef.current;
            if (idx < currentChoices.length) {
                onResolveRef.current({ answer: currentChoices[idx], wasFreeform: false });
                return;
            }
            if (canType) {
                freeformRef.current = true;
                setFreeformMode(true);
            }
        }
    }, [isPaste, maxOffset, questionRows]);
    useModalInput(handleInput, modalInput);
    return (_jsx(Box, { flexDirection: "column", marginTop: 1, children: _jsxs(Box, { flexDirection: "column", borderStyle: "round", borderColor: "magenta", paddingX: 2, paddingY: 0, children: [_jsxs(Box, { justifyContent: "space-between", gap: 2, children: [_jsxs(Text, { bold: true, color: "magenta", wrap: "truncate", children: ["PERGUNTA DO AGENTE \u00B7 ", request.stageTitle, " (", request.agentId, ")"] }), _jsx(Box, { flexShrink: 0, children: _jsx(Text, { dimColor: true, children: maxOffset ? `PgUp/PgDn ${firstLine + 1}–${firstLine + questionRows}/${questionLines.length}` : "ask_user" }) })] }), _jsx(Box, { flexDirection: "column", marginY: 1, children: questionLines.slice(firstLine, firstLine + questionRows).map((line, idx) => (_jsx(Text, { color: "white", bold: idx === 0, wrap: "truncate", children: line || " " }, `q-line-${idx}`))) }), freeformMode ? (_jsxs(_Fragment, { children: [_jsx(Text, { color: "cyan", children: "\u25B8 Digite sua resposta:" }), _jsxs(Text, { wrap: "truncate-start", children: ["\u276F ", draft.replace(/[\r\n]/g, " "), "\u258C"] }), _jsx(Text, { dimColor: true, children: hasChoices ? "Enter envia · Ctrl+B adiar · Esc volta" : "Enter envia · Ctrl+B adiar · Esc cancela" })] })) : (_jsxs(Box, { flexDirection: "column", children: [choices.map((choice, idx) => {
                            if (idx < firstChoice || idx >= firstChoice + visibleOptions)
                                return null;
                            const selected = idx === selectedIndex;
                            return (_jsx(Text, { wrap: "truncate", children: _jsx(Text, { color: selected ? "black" : "cyan", backgroundColor: selected ? "magenta" : undefined, bold: selected, children: selected ? ` ❯ ${idx + 1}. ${choice} ` : `   ${idx + 1}. ${choice}` }) }, `choice-${idx}`));
                        }), allowFreeform && choices.length < firstChoice + visibleOptions ? (_jsx(Text, { wrap: "truncate", children: _jsx(Text, { color: selectedIndex === optionCount - 1 ? "black" : "yellow", backgroundColor: selectedIndex === optionCount - 1 ? "magenta" : undefined, bold: selectedIndex === optionCount - 1, children: selectedIndex === optionCount - 1
                                    ? ` ❯ ${choices.length + 1}. Outra resposta (digitar)... `
                                    : `   ${choices.length + 1}. Outra resposta (digitar)...` }) })) : null, _jsx(Box, { marginTop: 1, children: _jsxs(Text, { dimColor: true, children: ["[\u2191/\u2193] escolher \u00B7 [Enter/1-", Math.min(9, optionCount), "] ok \u00B7 [b] adiar \u00B7 [Esc] cancelar"] }) })] }))] }) }));
};
//# sourceMappingURL=UserInputPrompt.js.map