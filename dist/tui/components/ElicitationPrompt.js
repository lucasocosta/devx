import { jsxs as _jsxs, jsx as _jsx } from "react/jsx-runtime";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Box } from "ink";
import { Text } from "./Text.js";
import { sanitizeTerminalDiffText } from "../../sandbox/git-worktree-sandbox.js";
import wrapAnsi from "wrap-ansi";
import { eraseLast, useModalInput, usePasteGuard, useTerminalSize } from "../input.js";
import { getArrayEnumOptions, getFieldEnumOptions, validateElicitationResponse, } from "../../core/elicitation.js";
function buildInitialDrafts(entries) {
    const drafts = {};
    for (const entry of entries) {
        const { key, field, enumOptions } = entry;
        if (field.type === "boolean") {
            drafts[key] = typeof field.default === "boolean" ? field.default : undefined;
        }
        else if (field.type === "number" || field.type === "integer") {
            drafts[key] = typeof field.default === "number" ? String(field.default) : "";
        }
        else if (field.type === "array") {
            drafts[key] = Array.isArray(field.default) ? [...field.default] : undefined;
        }
        else if (enumOptions && enumOptions.length > 0) {
            drafts[key] = enumOptions.find((o) => o.value === field.default)?.value;
        }
        else {
            drafts[key] = typeof field.default === "string" ? field.default : "";
        }
    }
    return drafts;
}
function convertDraftsToContent(entries, drafts) {
    const content = {};
    for (const entry of entries) {
        const raw = drafts[entry.key];
        if (entry.field.type === "boolean") {
            content[entry.key] = typeof raw === "boolean" ? raw : undefined;
        }
        else if (entry.field.type === "number" || entry.field.type === "integer") {
            const text = typeof raw === "string" ? raw.trim() : "";
            if (!text) {
                content[entry.key] = undefined;
            }
            else {
                const parsed = Number(text.replace(",", "."));
                if (!Number.isFinite(parsed)) {
                    return { ok: false, error: `Campo "${entry.label}" deve ser um número válido.` };
                }
                if (entry.field.type === "integer" && !Number.isInteger(parsed)) {
                    return { ok: false, error: `Campo "${entry.label}" deve ser um número inteiro.` };
                }
                content[entry.key] = parsed;
            }
        }
        else if (entry.field.type === "array") {
            // Desmarcar tudo em uma lista opcional que exige mínimo equivale a não responder.
            const omitted = Array.isArray(raw) && !raw.length && !entry.required && entry.field.minItems;
            content[entry.key] = Array.isArray(raw) && !omitted ? raw : undefined;
        }
        else {
            const text = typeof raw === "string" ? raw : "";
            content[entry.key] = text.trim() ? text : undefined;
        }
    }
    return { ok: true, content };
}
export const ElicitationPrompt = ({ request, modalInput, onResolve, }) => {
    const entries = useMemo(() => {
        const reqSet = new Set(request.requestedSchema.required ?? []);
        return Object.entries(request.requestedSchema.properties).map(([key, field]) => ({
            key,
            label: field.title || key,
            required: reqSet.has(key),
            field,
            enumOptions: getFieldEnumOptions(field),
            arrayOptions: getArrayEnumOptions(field),
        }));
    }, [request.requestedSchema]);
    const [focusIndex, setFocusIndex] = useState(0);
    const [drafts, setDrafts] = useState(() => buildInitialDrafts(entries));
    const [validationError, setValidationError] = useState(null);
    const [arrayCursor, setArrayCursor] = useState(0);
    const focusRef = useRef(0);
    focusRef.current = focusIndex;
    const draftsRef = useRef(drafts);
    draftsRef.current = drafts;
    const entriesRef = useRef(entries);
    entriesRef.current = entries;
    const onResolveRef = useRef(onResolve);
    onResolveRef.current = onResolve;
    const schemaRef = useRef(request.requestedSchema);
    schemaRef.current = request.requestedSchema;
    const arrayCursorRef = useRef(0);
    arrayCursorRef.current = arrayCursor;
    useLayoutEffect(() => {
        const initial = buildInitialDrafts(entries);
        setFocusIndex(0);
        focusRef.current = 0;
        setDrafts(initial);
        draftsRef.current = initial;
        setValidationError(null);
        setArrayCursor(0);
        arrayCursorRef.current = 0;
    }, [request.id, entries]);
    const submitForm = useCallback(() => {
        const converted = convertDraftsToContent(entriesRef.current, draftsRef.current);
        if (!converted.ok) {
            setValidationError(converted.error);
            return;
        }
        const validation = validateElicitationResponse(schemaRef.current, {
            action: "accept",
            content: converted.content,
        });
        if (!validation.ok) {
            setValidationError(validation.error);
            return;
        }
        setValidationError(null);
        onResolveRef.current({
            action: "accept",
            content: validation.action === "accept" ? validation.content : undefined,
        });
    }, []);
    const isPaste = usePasteGuard();
    const handleInput = useCallback((input, key) => {
        if (key.ctrl && input.toLowerCase() === "c") {
            onResolveRef.current({ action: "cancel" });
            return;
        }
        if (key.escape) {
            onResolveRef.current({ action: "cancel" });
            return;
        }
        if (key.ctrl && input.toLowerCase() === "s") {
            submitForm();
            return;
        }
        if (key.ctrl && input.toLowerCase() === "b") {
            onResolveRef.current({ action: "defer" });
            return;
        }
        const currentEntries = entriesRef.current;
        const total = currentEntries.length + 4;
        const moveFocus = (delta) => {
            const next = (focusRef.current + delta + total) % total;
            focusRef.current = next;
            setFocusIndex(next);
            setArrayCursor(0);
            arrayCursorRef.current = 0;
        };
        if (key.upArrow) {
            moveFocus(-1);
            return;
        }
        if (key.downArrow) {
            moveFocus(1);
            return;
        }
        if (key.tab) {
            moveFocus(key.shift ? -1 : 1);
            return;
        }
        const idx = focusRef.current;
        const focused = currentEntries[idx];
        const choice = !focused || focused.field.type === "boolean" || focused.enumOptions || focused.arrayOptions;
        if (choice && isPaste(input, key))
            return;
        // Action buttons
        if (idx >= currentEntries.length) {
            const actionIdx = idx - currentEntries.length; // 0=confirm, 1=defer, 2=decline, 3=cancel
            if (key.leftArrow) {
                moveFocus(-1);
                return;
            }
            if (key.rightArrow) {
                moveFocus(1);
                return;
            }
            if (!key.ctrl && !key.meta && input.toLowerCase() === "d") {
                onResolveRef.current({ action: "decline" });
                return;
            }
            if (!key.ctrl && !key.meta && input.toLowerCase() === "b") {
                onResolveRef.current({ action: "defer" });
                return;
            }
            if (key.return || input === " ") {
                if (actionIdx === 0)
                    submitForm();
                else if (actionIdx === 1)
                    onResolveRef.current({ action: "defer" });
                else if (actionIdx === 2)
                    onResolveRef.current({ action: "decline" });
                else
                    onResolveRef.current({ action: "cancel" });
            }
            return;
        }
        const entry = currentEntries[idx];
        const currentVal = draftsRef.current[entry.key];
        if (choice && (key.backspace || key.delete)) {
            const next = { ...draftsRef.current, [entry.key]: undefined };
            draftsRef.current = next;
            setDrafts(next);
            setValidationError(null);
            return;
        }
        if (entry.field.type === "boolean") {
            if (input === " " || key.leftArrow || key.rightArrow) {
                const value = currentVal === undefined ? !key.leftArrow : !currentVal;
                const next = { ...draftsRef.current, [entry.key]: value };
                draftsRef.current = next;
                setDrafts(next);
                setValidationError(null);
                return;
            }
            if (!key.ctrl && !key.meta && input.toLowerCase() === "d") {
                onResolveRef.current({ action: "decline" });
                return;
            }
            if (key.return) {
                moveFocus(1);
            }
            return;
        }
        if (entry.enumOptions && entry.enumOptions.length > 0) {
            const opts = entry.enumOptions;
            const curIdx = Math.max(0, opts.findIndex((o) => o.value === currentVal));
            if (key.leftArrow || key.rightArrow || input === " ") {
                // Espaço em um campo sem resposta escolhe a opção que está à mostra.
                const delta = key.leftArrow ? -1 : currentVal === undefined && input === " " ? 0 : 1;
                const nextOpt = opts[(curIdx + delta + opts.length) % opts.length];
                const next = { ...draftsRef.current, [entry.key]: nextOpt.value };
                draftsRef.current = next;
                setDrafts(next);
                setValidationError(null);
                return;
            }
            if (!key.ctrl && !key.meta && input.toLowerCase() === "d") {
                onResolveRef.current({ action: "decline" });
                return;
            }
            if (key.return) {
                moveFocus(1);
            }
            return;
        }
        if (entry.arrayOptions && entry.arrayOptions.length > 0) {
            const opts = entry.arrayOptions;
            if (key.leftArrow || key.rightArrow) {
                const delta = key.leftArrow ? -1 : 1;
                const nextCursor = (arrayCursorRef.current + delta + opts.length) % opts.length;
                arrayCursorRef.current = nextCursor;
                setArrayCursor(nextCursor);
                return;
            }
            if (input === " ") {
                const optVal = opts[arrayCursorRef.current]?.value;
                if (optVal) {
                    const selected = Array.isArray(currentVal) ? [...currentVal] : [];
                    const pos = selected.indexOf(optVal);
                    if (pos >= 0)
                        selected.splice(pos, 1);
                    else
                        selected.push(optVal);
                    const next = { ...draftsRef.current, [entry.key]: selected };
                    draftsRef.current = next;
                    setDrafts(next);
                    setValidationError(null);
                }
                return;
            }
            if (key.return) {
                moveFocus(1);
            }
            return;
        }
        // Text / number / integer input
        if (key.return) {
            moveFocus(1);
            return;
        }
        if (key.backspace || key.delete) {
            const curStr = typeof currentVal === "string" ? currentVal : "";
            const next = { ...draftsRef.current, [entry.key]: eraseLast(curStr) };
            draftsRef.current = next;
            setDrafts(next);
            setValidationError(null);
            return;
        }
        if (!key.ctrl && !key.meta && input) {
            const curStr = typeof currentVal === "string" ? currentVal : "";
            const next = { ...draftsRef.current, [entry.key]: curStr + input.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "") };
            draftsRef.current = next;
            setDrafts(next);
            setValidationError(null);
        }
    }, [isPaste, submitForm]);
    useModalInput(handleInput, modalInput);
    const { columns, rows } = useTerminalSize();
    const width = Math.max(24, (columns || 80) - 8);
    const messageLines = useMemo(() => wrapAnsi(sanitizeTerminalDiffText(request.message).replaceAll("\t", "    "), width, { hard: true, trim: false }).split("\n"), [request.message, width]);
    const available = Math.max(4, (rows || 24) - 11);
    const maxMsgRows = Math.min(messageLines.length, Math.max(1, Math.min(3, available - 3)));
    const maxVisibleFields = Math.max(1, available - maxMsgRows - (validationError ? 3 : 2));
    const focusedFieldIdx = Math.min(focusIndex, Math.max(0, entries.length - 1));
    const firstField = Math.max(0, focusedFieldIdx - maxVisibleFields + 1);
    const visibleEntries = entries.slice(firstField, firstField + maxVisibleFields);
    const confirmSelected = focusIndex === entries.length;
    const deferSelected = focusIndex === entries.length + 1;
    const declineSelected = focusIndex === entries.length + 2;
    const cancelSelected = focusIndex === entries.length + 3;
    return (_jsx(Box, { flexDirection: "column", marginTop: 1, children: _jsxs(Box, { flexDirection: "column", borderStyle: "round", borderColor: "magenta", paddingX: 2, paddingY: 0, children: [_jsxs(Box, { justifyContent: "space-between", gap: 2, children: [_jsxs(Text, { bold: true, color: "magenta", wrap: "truncate", children: ["FORMUL\u00C1RIO DO AGENTE \u00B7 ", request.stageTitle, " (", request.agentId, ")"] }), _jsx(Box, { flexShrink: 0, children: _jsx(Text, { dimColor: true, children: entries.length > maxVisibleFields
                                    ? `${firstField + 1}–${Math.min(entries.length, firstField + maxVisibleFields)}/${entries.length}`
                                    : "elicitation" }) })] }), _jsx(Box, { flexDirection: "column", marginY: 0, children: messageLines.slice(0, maxMsgRows).map((line, idx) => (_jsx(Text, { color: "white", bold: idx === 0, wrap: "truncate", children: line || " " }, `msg-${idx}`))) }), _jsx(Box, { flexDirection: "column", marginTop: 1, children: visibleEntries.map((entry, visIdx) => {
                        const actualIdx = firstField + visIdx;
                        const focused = focusIndex === actualIdx;
                        const val = drafts[entry.key];
                        const label = Array.from(entry.label).slice(0, 20).join("");
                        const reqMark = entry.required ? "*" : "";
                        let valueRender;
                        if (entry.field.type === "boolean") {
                            valueRender = val === undefined
                                ? focused ? "(sem resposta) Espaço/→ sim · ← não" : "(sem resposta)"
                                : val ? "[x Sim]" : "[  Não]";
                        }
                        else if (entry.enumOptions) {
                            const found = entry.enumOptions.find((o) => o.value === val);
                            valueRender = found
                                ? `< ${found.label} >`
                                : focused ? `(sem resposta) < ${entry.enumOptions[0]?.label ?? ""} > Espaço escolhe` : "(sem resposta)";
                        }
                        else if (entry.arrayOptions) {
                            const selected = Array.isArray(val) ? val : [];
                            valueRender = entry.arrayOptions
                                .slice(focused ? arrayCursor : 0)
                                .map((opt, oi) => {
                                const checked = selected.includes(opt.value) ? "✓" : " ";
                                const marker = focused && oi === 0 ? ">" : "";
                                return `${marker}[${checked}]${opt.label}`;
                            })
                                .join(" ");
                        }
                        else {
                            const str = typeof val === "string" ? val.replace(/[\r\n]/g, " ") : "";
                            valueRender = focused ? `${Array.from(str).slice(-20).join("")}▌` : (str || "(vazio)");
                        }
                        return (_jsxs(Text, { wrap: "truncate-end", children: [_jsx(Text, { color: focused ? "black" : "cyan", backgroundColor: focused ? "magenta" : undefined, bold: focused, children: focused ? ` ❯ ${label}${reqMark}: ` : `   ${label}${reqMark}: ` }), _jsxs(Text, { color: focused ? "white" : "gray", bold: focused, children: [" ", valueRender] })] }, entry.key));
                    }) }), validationError ? (_jsx(Box, { marginTop: 0, children: _jsxs(Text, { color: "red", wrap: "truncate-end", children: ["\u2717 ", validationError] }) })) : null, _jsxs(Box, { marginTop: 1, gap: 2, children: [_jsx(Text, { color: confirmSelected ? "black" : "green", backgroundColor: confirmSelected ? "green" : undefined, bold: confirmSelected, children: confirmSelected ? " [Confirmar] " : "[Confirmar]" }), _jsx(Text, { color: deferSelected ? "black" : "cyan", backgroundColor: deferSelected ? "cyan" : undefined, bold: deferSelected, children: deferSelected ? " [Adiar] " : "[Adiar]" }), _jsx(Text, { color: declineSelected ? "black" : "yellow", backgroundColor: declineSelected ? "yellow" : undefined, bold: declineSelected, children: declineSelected ? " [Recusar] " : "[Recusar]" }), _jsx(Text, { color: cancelSelected ? "black" : "red", backgroundColor: cancelSelected ? "red" : undefined, bold: cancelSelected, children: cancelSelected ? " [Cancelar] " : "[Cancelar]" })] }), _jsx(Box, { marginTop: 0, children: _jsx(Text, { dimColor: true, wrap: "truncate-end", children: "\u2191\u2193 navega \u00B7 Espa\u00E7o/\u2190\u2192 alterna \u00B7 Ctrl+S envia \u00B7 Ctrl+B adia \u00B7 Esc cancela" }) })] }) }));
};
//# sourceMappingURL=ElicitationPrompt.js.map