import { jsxs as _jsxs, jsx as _jsx } from "react/jsx-runtime";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Box } from "ink";
import { Text } from "./Text.js";
import { sanitizeTerminalDiffText } from "../../sandbox/git-worktree-sandbox.js";
import wrapAnsi from "wrap-ansi";
import { eraseLast, useModalInput, usePasteGuard, useTerminalSize } from "../input.js";
const MAX_COMMAND_LINES = 4;
export const ShellAuthPrompt = ({ request, modalInput, paused = false, onResolve, }) => {
    const [length, setLength] = useState(0);
    const draftRef = useRef("");
    const onResolveRef = useRef(onResolve);
    onResolveRef.current = onResolve;
    const inputKindRef = useRef(request.inputKind);
    inputKindRef.current = request.inputKind;
    useLayoutEffect(() => {
        setLength(0);
        draftRef.current = "";
        return () => { draftRef.current = ""; };
    }, [request.id]);
    const { columns } = useTerminalSize();
    const width = Math.max(24, (columns || 80) - 8);
    const promptLines = useMemo(() => wrapAnsi(sanitizeTerminalDiffText(request.prompt).replaceAll("\t", "    ") || "Informe a credencial solicitada.", width, { hard: true, trim: false }).split("\n").slice(0, 3), [request.prompt, width]);
    // Quem digita a credencial autoriza o comando inteiro; um corte precisa ficar visível.
    const commandLines = useMemo(() => {
        const all = wrapAnsi(`Comando: ${sanitizeTerminalDiffText(request.command || request.program).replaceAll("\t", "    ")}`, width, { hard: true, trim: false }).split("\n");
        const hidden = all.length - MAX_COMMAND_LINES;
        return hidden > 0 ? [...all.slice(0, MAX_COMMAND_LINES), `… comando cortado: mais ${hidden} ${hidden === 1 ? "linha" : "linhas"}`] : all;
    }, [request.command, request.program, width]);
    const isPaste = usePasteGuard();
    const handleInput = useCallback((input, key) => {
        if ((key.ctrl && input.toLowerCase() === "c") || key.escape) {
            draftRef.current = "";
            setLength(0);
            onResolveRef.current({ action: "cancel" });
            return;
        }
        if (inputKindRef.current === "confirm") {
            if (key.ctrl || key.meta || isPaste(input, key))
                return;
            const lower = input.toLowerCase();
            if (lower === "s" || lower === "y") {
                onResolveRef.current({ action: "accept", value: "yes" });
                return;
            }
            if (lower === "n" || lower === "q") {
                onResolveRef.current({ action: "cancel" });
                return;
            }
            return;
        }
        if (key.return) {
            const value = draftRef.current;
            draftRef.current = "";
            setLength(0);
            if (!value)
                return;
            onResolveRef.current({ action: "accept", value });
            return;
        }
        if (key.backspace || key.delete) {
            const next = eraseLast(draftRef.current);
            draftRef.current = next;
            setLength(Array.from(next).length);
            return;
        }
        if (!key.ctrl && !key.meta && input) {
            const clean = input.replace(/[\x00-\x1f\x7f]/g, "");
            if (!clean)
                return;
            const next = draftRef.current + clean;
            draftRef.current = next;
            setLength(Array.from(next).length);
        }
    }, [isPaste]);
    useModalInput(handleInput, modalInput);
    const renderedValue = "•".repeat(Math.min(width, length));
    return (_jsx(Box, { flexDirection: "column", marginTop: 1, children: _jsxs(Box, { flexDirection: "column", borderStyle: "round", borderColor: "red", paddingX: 2, paddingY: 0, children: [_jsxs(Box, { justifyContent: "space-between", gap: 2, children: [_jsxs(Text, { bold: true, color: "red", wrap: "truncate", children: ["AUTENTICA\u00C7\u00C3O DE SHELL (", request.program, ") \u00B7 ", request.stageTitle] }), _jsx(Box, { flexShrink: 0, children: _jsx(Text, { dimColor: true, children: request.inputKind === "secret" ? "entrada oculta" : request.inputKind }) })] }), _jsxs(Box, { flexDirection: "column", marginTop: 1, children: [commandLines.map((line, idx) => (_jsx(Text, { dimColor: true, wrap: "truncate", children: line || " " }, `auth-command-${idx}`))), promptLines.map((line, idx) => (_jsx(Text, { color: "white", bold: idx === 0, wrap: "truncate", children: line || " " }, `auth-line-${idx}`)))] }), paused ? (_jsx(Box, { marginTop: 1, children: _jsx(Text, { color: "yellow", children: "Aguardando voc\u00EA concluir a mensagem acima. N\u00E3o digite a resposta ainda." }) })) : request.inputKind === "confirm" ? (_jsx(Box, { marginTop: 1, children: _jsx(Text, { color: "cyan", children: "[s] Confirmar (yes) \u00B7 [n] Recusar \u00B7 [Esc] Cancelar" }) })) : (_jsxs(Box, { flexDirection: "column", marginTop: 1, children: [_jsxs(Text, { color: "cyan", children: ["\u25B8 ", request.inputKind === "secret" ? "Digite a senha (não será exibida nem salva):" : "Digite sua resposta:"] }), _jsxs(Text, { wrap: "truncate-start", children: ["\u276F ", renderedValue, "\u258C"] }), _jsx(Text, { dimColor: true, children: "Enter envia \u00B7 Esc/Ctrl+C cancela \u00B7 nunca registrado em hist\u00F3rico ou logs" })] }))] }) }));
};
//# sourceMappingURL=ShellAuthPrompt.js.map