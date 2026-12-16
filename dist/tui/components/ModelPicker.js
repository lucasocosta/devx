import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useCallback, useEffect, useRef, useState } from "react";
import { Box, Text, useInput } from "ink";
import { useVisibleRows } from "../input.js";
export const ModelPicker = ({ models, currentModel, loading = false, onSelect, onCancel, }) => {
    const entries = [
        {
            id: undefined,
            label: "auto",
            meta: "Usa modelo do agente / workflow / padrão Copilot",
        },
        ...models.map((m) => ({
            id: m.id,
            label: m.id,
            meta: [
                m.name !== m.id ? m.name : "",
                m.vendor ? `[${m.vendor}]` : "",
                m.supportsReasoningEffort ? "· raciocínio" : "",
            ]
                .filter(Boolean)
                .join(" "),
        })),
    ];
    const [focusedId, setFocusedId] = useState(currentModel);
    const cursor = Math.max(0, entries.findIndex((entry) => entry.id === focusedId));
    const cursorRef = useRef(cursor);
    cursorRef.current = cursor;
    const entriesRef = useRef(entries);
    entriesRef.current = entries;
    const onSelectRef = useRef(onSelect);
    onSelectRef.current = onSelect;
    const onCancelRef = useRef(onCancel);
    onCancelRef.current = onCancel;
    useEffect(() => { setFocusedId(currentModel); }, [currentModel]);
    const handleInput = useCallback((input, key) => {
        if (key.escape || (key.ctrl && input === "p")) {
            onCancelRef.current();
            return;
        }
        if (key.upArrow) {
            const next = (cursorRef.current - 1 + entriesRef.current.length) % entriesRef.current.length;
            cursorRef.current = next;
            setFocusedId(entriesRef.current[next]?.id);
            return;
        }
        if (key.downArrow) {
            const next = (cursorRef.current + 1) % entriesRef.current.length;
            cursorRef.current = next;
            setFocusedId(entriesRef.current[next]?.id);
            return;
        }
        if (key.return) {
            const chosen = entriesRef.current[cursorRef.current];
            onSelectRef.current(chosen?.id, true);
            return;
        }
        if (input === " ") {
            const chosen = entriesRef.current[cursorRef.current];
            onSelectRef.current(chosen?.id, false);
        }
    }, []);
    useInput(handleInput);
    const maxVisible = useVisibleRows(10, 15);
    const start = Math.max(0, Math.min(cursor - Math.floor(maxVisible / 2), entries.length - maxVisible));
    const visible = entries.slice(start, start + maxVisible);
    return (_jsxs(Box, { flexDirection: "column", borderStyle: "round", borderColor: "magenta", paddingX: 2, paddingY: 1, marginTop: 1, children: [_jsxs(Box, { justifyContent: "space-between", gap: 2, children: [_jsx(Text, { bold: true, color: "magenta", children: "Selecionar Modelo" }), _jsx(Text, { dimColor: true, children: loading ? "carregando catálogo..." : `${models.length} modelos disponíveis` })] }), _jsx(Box, { flexDirection: "column", marginY: 1, children: visible.map((entry, idx) => {
                    const absoluteIdx = start + idx;
                    const isFocused = absoluteIdx === cursor;
                    const isCurrent = entry.id === currentModel;
                    return (_jsxs(Box, { justifyContent: "space-between", gap: 2, children: [_jsxs(Text, { children: [_jsx(Text, { color: isFocused ? "magenta" : "gray", bold: isFocused, children: isFocused ? "❯ " : "  " }), _jsx(Text, { bold: isFocused || isCurrent, color: isFocused ? "white" : isCurrent ? "cyan" : "gray", children: entry.label.padEnd(24) }), " ", _jsx(Text, { dimColor: !isFocused, children: entry.meta })] }), isCurrent ? _jsx(Text, { color: "green", children: "\u2605 ativo" }) : null] }, entry.id === undefined ? "auto" : `model-${entry.id}`));
                }) }), _jsx(Box, { justifyContent: "space-between", gap: 2, children: _jsxs(Box, { gap: 2, children: [_jsxs(Text, { children: [_jsx(Text, { bold: true, color: "magenta", children: "[\u2191/\u2193]" }), " ", _jsx(Text, { dimColor: true, children: "Navegar" })] }), _jsxs(Text, { children: [_jsx(Text, { bold: true, color: "green", children: "[Enter]" }), " ", _jsx(Text, { dimColor: true, children: "Aplicar e salvar padr\u00E3o" })] }), _jsxs(Text, { children: [_jsx(Text, { bold: true, color: "cyan", children: "[Espa\u00E7o]" }), " ", _jsx(Text, { dimColor: true, children: "S\u00F3 esta execu\u00E7\u00E3o" })] }), _jsxs(Text, { children: [_jsx(Text, { bold: true, color: "gray", children: "[Esc]" }), " ", _jsx(Text, { dimColor: true, children: "Cancelar" })] })] }) })] }));
};
//# sourceMappingURL=ModelPicker.js.map