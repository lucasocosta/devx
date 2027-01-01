import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useTerminalSize } from "../input.js";
import { Box } from "ink";
import stringWidth from "string-width";
import { Text } from "./Text.js";
export const InteractiveComposer = ({ mode, value, interactiveLoop = false, lastSentNote, hasArtifacts = false, activeTab = "feed", showDetails = false, mouseEnabled = true, autopilotEnabled = false, hasHistory = false, hasMcpManager = false, uiUrl = null, canOpenUi = false, uiPendingCount = 0, uiAttentionBlink = false, uiLinkRef, canResume = false, resumeAdjustment, historySession = null, }) => {
    const isTyping = value.length > 0;
    const { columns } = useTerminalSize();
    const pilot = `[Ctrl+Y] Piloto:${autopilotEnabled ? "on" : "off"}`;
    const mouse = `[Ctrl+T] Mouse:${mouseEnabled ? "on" : "off"}`;
    const totalCols = columns || 80;
    const uiPort = uiUrl ? /:(\d+)$/.exec(uiUrl)?.[1] : undefined;
    const hasPending = uiPendingCount > 0;
    const showUiBadge = Boolean(uiUrl || canOpenUi || hasPending);
    const uiWideText = hasPending
        ? uiPort
            ? `🔔 ${uiPendingCount} aguardando · Web :${uiPort} [Ctrl+U]`
            : `🔔 ${uiPendingCount} aguardando na Web [Ctrl+U]`
        : uiUrl
            ? `Web UI: servindo em :${uiPort ?? "?"} [Ctrl+U]`
            : "[Ctrl+U] Web UI";
    const uiCompactText = hasPending
        ? uiPort
            ? `🔔${uiPendingCount} Web :${uiPort} [Ctrl+U]`
            : `🔔${uiPendingCount} [Ctrl+U]`
        : uiPort
            ? `Web :${uiPort} [Ctrl+U]`
            : "[Ctrl+U] Web";
    const uiLabel = totalCols >= 110 && stringWidth(uiWideText) + 52 <= totalCols ? uiWideText : uiCompactText;
    const compact = totalCols < (mode === "running" ? (showUiBadge ? (hasPending ? 158 : 148) : 125) : (showUiBadge ? (hasPending ? 195 : 185) : 165));
    if (mode === "finished") {
        if (!interactiveLoop) {
            return null;
        }
        return (_jsxs(Box, { flexDirection: "column", flexShrink: 0, marginTop: 1, width: "100%", children: [_jsxs(Box, { flexDirection: "column", borderStyle: "round", borderColor: isTyping ? "cyan" : "green", paddingX: 1, width: "100%", children: [_jsxs(Box, { justifyContent: "space-between", gap: 2, width: "100%", children: [_jsx(Box, { flexShrink: 1, children: _jsx(Text, { bold: true, color: isTyping ? "cyan" : historySession ? "yellow" : "green", wrap: "truncate-end", children: resumeAdjustment ? `Retomar: ${resumeAdjustment}` : historySession
                                            ? `▸ Histórico (${historySession.runId}) — digite nova tarefa ou inspecione`
                                            : "▸ Execução encerrada — nova tarefa" }) }), _jsx(Box, { flexShrink: 0, children: _jsx(Text, { dimColor: true, children: resumeAdjustment ? "↑↓ etapa · Enter confirma · Esc cancela"
                                            : canResume && !isTyping ? "[Ctrl+R] Retomar · [Ctrl+A] Ajustar"
                                                : "Enter inicia · [Ctrl+N] início · [Esc] sair" }) })] }), _jsxs(Box, { width: "100%", children: [_jsx(Text, { bold: true, color: isTyping ? "cyan" : historySession ? "yellow" : "green", children: "❯ " }), isTyping ? (_jsxs(Text, { color: "white", wrap: "truncate-start", children: [value.replace(/\s+/g, " "), _jsx(Text, { color: "cyan", children: "\u258C" })] })) : (_jsx(Text, { dimColor: true, wrap: "truncate-end", children: resumeAdjustment ? "Orientação adicional para a etapa (opcional)..."
                                        : historySession?.resumableFromStage
                                            ? `Retomar em "${historySession.resumableFromStage}" com novas tentativas ou digitar nova tarefa...`
                                            : "Digite uma nova tarefa direto aqui, ou [Ctrl+N] / [Esc]..." }))] })] }), _jsxs(Box, { justifyContent: "space-between", gap: 2, width: "100%", children: [_jsx(Box, { flexShrink: 1, children: _jsx(Text, { dimColor: true, wrap: "truncate-end", children: compact
                                    ? `${pilot}  ${mouse}  [Ctrl+N] Início  [Esc] Sair`
                                    : `[Enter] ${isTyping ? "Rodar" : "Abrir"} · [Ctrl+O] Agente${historySession?.resumableFromStage ? " · [Ctrl+R] Retomar" : ""}${hasHistory ? " · [Ctrl+L] Histórico" : ""}${hasMcpManager ? " · [Ctrl+K] MCPs" : ""} · [Ctrl+N] Início · [Esc] Sair${hasArtifacts ? " · [Tab]" : ""} · ${pilot} · ${mouse}` }) }), showUiBadge ? (_jsx(Box, { ref: uiLinkRef, flexShrink: 0, children: _jsx(Text, { color: hasPending ? "yellow" : "cyan", bold: hasPending, inverse: hasPending && uiAttentionBlink, underline: !hasPending && Boolean(uiUrl), wrap: "truncate-end", children: uiLabel }) })) : null] })] }));
    }
    return (_jsxs(Box, { flexDirection: "column", flexShrink: 0, marginTop: 1, width: "100%", children: [_jsxs(Box, { flexDirection: "column", borderStyle: "round", borderColor: isTyping ? "cyan" : "gray", paddingX: 1, width: "100%", children: [_jsxs(Box, { justifyContent: "space-between", gap: 2, width: "100%", children: [_jsx(Box, { flexShrink: 1, children: _jsx(Text, { bold: true, color: isTyping ? "cyan" : "white", dimColor: !isTyping, wrap: "truncate-end", children: "\u25B8 Comunica\u00E7\u00E3o / Ajustes ao vivo" }) }), _jsx(Box, { flexShrink: 0, children: _jsx(Text, { dimColor: true, children: isTyping
                                        ? "Enter envia ao vivo ou enfileira · Esc limpa"
                                        : lastSentNote
                                            ? (() => {
                                                const noteText = typeof lastSentNote === "string" ? lastSentNote : lastSentNote.text;
                                                const delivery = typeof lastSentNote === "string" ? undefined : lastSentNote.delivery;
                                                const prefix = delivery === "immediate"
                                                    ? "Enviado ao vivo"
                                                    : delivery === "queued"
                                                        ? "Enfileirado"
                                                        : "Último envio";
                                                const compact = noteText.replace(/\s+/g, " ");
                                                return `${prefix}: "${compact.slice(0, 30)}${compact.length > 30 ? "..." : ""}"`;
                                            })()
                                            : "Enter envia ao vivo (ou enfileira)" }) })] }), _jsxs(Box, { width: "100%", children: [_jsx(Text, { bold: true, color: isTyping ? "cyan" : "gray", children: "❯ " }), isTyping ? (_jsxs(Text, { color: "white", wrap: "truncate-start", children: [value.replace(/\s+/g, " "), _jsx(Text, { color: "cyan", children: "\u258C" })] })) : (_jsx(Text, { dimColor: true, wrap: "truncate-end", children: "Escreva um ajuste ou orienta\u00E7\u00E3o durante a execu\u00E7\u00E3o..." }))] })] }), _jsxs(Box, { justifyContent: "space-between", gap: 2, width: "100%", children: [_jsx(Box, { flexShrink: 1, children: _jsx(Text, { dimColor: true, wrap: "truncate-end", children: compact
                                ? `${pilot}  ${mouse}  [Ctrl+O] Agente  [Ctrl+C] Sair`
                                : `[Enter] ${isTyping ? "Enviar" : "Abrir"} · [Ctrl+O] Agente · [Ctrl+D] ${showDetails ? "Ocultar" : "Detalhes"} · [Ctrl+C] Sair${hasArtifacts ? " · [Tab]" : ""} · ${pilot} · ${mouse}` }) }), showUiBadge ? (_jsx(Box, { ref: uiLinkRef, flexShrink: 0, children: _jsx(Text, { color: hasPending ? "yellow" : "cyan", bold: hasPending, inverse: hasPending && uiAttentionBlink, underline: !hasPending && Boolean(uiUrl), wrap: "truncate-end", children: uiLabel }) })) : null] })] }));
};
/** Rascunho que segura o teclado enquanto um pedido aguarda resposta. */
export const HeldDraft = ({ value }) => {
    const { columns } = useTerminalSize();
    return (_jsxs(Box, { justifyContent: "space-between", gap: 2, width: "100%", children: [_jsx(Box, { flexShrink: 1, children: _jsxs(Text, { color: "cyan", bold: true, wrap: "truncate-start", children: ["\u276F ", value.replace(/\s+/g, " "), "\u258C"] }) }), _jsx(Box, { flexShrink: 0, children: _jsxs(Text, { color: "yellow", children: [(columns || 80) < 72 ? "" : "Conclua a mensagem: ", "Enter envia \u00B7 Esc descarta"] }) })] }));
};
//# sourceMappingURL=InteractiveComposer.js.map