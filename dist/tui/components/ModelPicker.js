import { jsxs as _jsxs, jsx as _jsx } from "react/jsx-runtime";
import { useRef, useState } from "react";
import { Box } from "ink";
import { Text } from "./Text.js";
import { useModalInput, useVisibleRows } from "../input.js";
import { ReasoningEffortSchema } from "../../core/schemas.js";
function levelsFor(model) {
    if (!model || model.supportsReasoningEffort === false)
        return [];
    const levels = model.supportedReasoningEfforts;
    return ReasoningEffortSchema.options.filter((level) => levels ? levels.includes(level) : model.supportsReasoningEffort);
}
export const ModelPicker = ({ models, currentModel, currentEffort, loading, modalInput, onSelect, onCancel, }) => {
    const entries = [undefined, ...models.filter((m) => m.id !== "auto")];
    const [focusedId, setFocusedId] = useState(currentModel);
    const [effort, setEffort] = useState(currentEffort);
    const cursor = Math.max(0, entries.findIndex((m) => m?.id === focusedId));
    const focused = entries[cursor];
    const levels = levelsFor(focused);
    const selected = effort && levels.includes(effort) ? effort : undefined;
    const position = useRef({ cursor, effort: selected });
    position.current = { cursor, effort: selected };
    useModalInput((input, key) => {
        if (key.escape || (key.ctrl && input === "p"))
            return onCancel();
        const pos = position.current;
        if (key.upArrow || key.downArrow) {
            pos.cursor = (pos.cursor + (key.upArrow ? -1 : 1) + entries.length) % entries.length;
            const next = entries[pos.cursor];
            pos.effort = next?.id === currentModel ? currentEffort : undefined;
            setFocusedId(next?.id);
            setEffort(pos.effort);
            return;
        }
        const model = entries[pos.cursor];
        const choices = [undefined, ...levelsFor(model)];
        if (key.leftArrow || key.rightArrow) {
            const index = Math.max(0, choices.indexOf(pos.effort));
            pos.effort = choices[(index + (key.leftArrow ? -1 : 1) + choices.length) % choices.length];
            setEffort(pos.effort);
        }
        else if (key.return || input === " ") {
            onSelect(model?.id, key.return, choices.includes(pos.effort) ? pos.effort : undefined);
        }
    }, modalInput);
    const maxVisible = useVisibleRows(10, 16);
    const start = Math.max(0, Math.min(cursor - Math.floor(maxVisible / 2), entries.length - maxVisible));
    return (_jsxs(Box, { flexDirection: "column", borderStyle: "round", borderColor: "magenta", paddingX: 1, marginTop: 1, children: [_jsxs(Text, { bold: true, color: "magenta", wrap: "truncate-end", children: ["Selecionar Modelo \u00B7 ", loading ? "carregando catálogo..." : `${entries.length - 1} modelos disponíveis`] }), _jsx(Box, { flexDirection: "column", marginY: 1, children: entries.slice(start, start + maxVisible).map((model, i) => {
                    const active = cursor === start + i;
                    const id = model?.id ?? "auto";
                    return (_jsxs(Text, { wrap: "truncate", color: active ? "magenta" : "white", bold: active, children: [active ? "❯ " : "  ", id.padEnd(24), " ", model ? model.name : "Padrão do agente / workflow / Copilot", model?.vendor ? ` [${model.vendor}]` : "", id === (currentModel ?? "auto") ? " ★ ativo" : ""] }, id));
                }) }), _jsxs(Text, { color: "cyan", wrap: "truncate", children: ["[\u2190/\u2192] Esfor\u00E7o: ", levels.length ? selected ?? "auto" : "n/a (não suportado)", levels.length ? ` · auto, ${levels.join(", ")}` : "", focused?.defaultReasoningEffort ? ` · padrão: ${focused.defaultReasoningEffort}` : ""] }), _jsx(Text, { children: "[\u2191/\u2193] Navegar  [Enter] Aplicar e salvar padr\u00E3o" }), _jsx(Text, { children: "[Espa\u00E7o] S\u00F3 esta execu\u00E7\u00E3o  [Esc] Cancelar" })] }));
};
//# sourceMappingURL=ModelPicker.js.map