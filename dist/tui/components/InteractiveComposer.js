import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { Box, Text } from "ink";
export const InteractiveComposer = ({ mode, value, interactiveLoop = false, lastSentNote, hasArtifacts = false, activeTab = "feed", showDetails = false, mouseEnabled = true, hasHistory = false, historySession = null, }) => {
    const isTyping = value.length > 0;
    if (mode === "finished") {
        if (!interactiveLoop) {
            return null;
        }
        return (_jsxs(Box, { flexDirection: "column", flexShrink: 0, marginTop: 1, width: "100%", children: [_jsxs(Box, { flexDirection: "column", borderStyle: "round", borderColor: isTyping ? "cyan" : "green", paddingX: 1, width: "100%", children: [_jsxs(Box, { justifyContent: "space-between", gap: 2, width: "100%", children: [_jsx(Box, { flexShrink: 1, children: _jsx(Text, { bold: true, color: isTyping ? "cyan" : historySession ? "yellow" : "green", wrap: "truncate-end", children: historySession
                                            ? `▸ Histórico (${historySession.runId}) — digite nova tarefa ou inspecione`
                                            : "▸ Execução encerrada — nova tarefa" }) }), _jsx(Box, { flexShrink: 0, children: _jsx(Text, { dimColor: true, children: historySession?.resumableFromStage
                                            ? `[Ctrl+R] retomar (${historySession.resumableFromStage}) · [Ctrl+L] lista`
                                            : "Enter inicia · [Ctrl+N] início · [Esc] sair" }) })] }), _jsxs(Box, { width: "100%", children: [_jsx(Text, { bold: true, color: isTyping ? "cyan" : historySession ? "yellow" : "green", children: "❯ " }), isTyping ? (_jsxs(Text, { color: "white", wrap: "truncate-start", children: [value.replace(/\s+/g, " "), _jsx(Text, { color: "cyan", children: "\u258C" })] })) : (_jsx(Text, { dimColor: true, wrap: "truncate-end", children: historySession?.resumableFromStage
                                        ? `Pressione [Ctrl+R] para retomar em "${historySession.resumableFromStage}", ou digite nova tarefa...`
                                        : "Digite uma nova tarefa direto aqui, ou [Ctrl+N] / [Esc]..." }))] })] }), _jsxs(Text, { dimColor: true, wrap: "truncate-end", children: ["[Enter] ", isTyping ? "Rodar" : "Abrir", " \u00B7 [Ctrl+O] Agente", historySession?.resumableFromStage ? " · [Ctrl+R] Retomar" : "", hasHistory ? " · [Ctrl+L] Histórico" : "", " \u00B7 [Ctrl+N] In\u00EDcio \u00B7 [Esc] Sair", hasArtifacts ? ` · [Tab] ${activeTab === "feed" ? "Artefatos" : "Atividade"}` : "", ` · [Ctrl+T] Mouse:${mouseEnabled ? "on" : "off"}`] })] }));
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
                                            : "Enter envia ao vivo (ou enfileira)" }) })] }), _jsxs(Box, { width: "100%", children: [_jsx(Text, { bold: true, color: isTyping ? "cyan" : "gray", children: "❯ " }), isTyping ? (_jsxs(Text, { color: "white", wrap: "truncate-start", children: [value.replace(/\s+/g, " "), _jsx(Text, { color: "cyan", children: "\u258C" })] })) : (_jsx(Text, { dimColor: true, wrap: "truncate-end", children: "Escreva um ajuste ou orienta\u00E7\u00E3o durante a execu\u00E7\u00E3o..." }))] })] }), _jsxs(Text, { dimColor: true, wrap: "truncate-end", children: ["[Enter] ", isTyping ? "Enviar" : "Abrir", " \u00B7 [Ctrl+O] Agente \u00B7 [Ctrl+D] ", showDetails ? "Ocultar" : "Detalhes", " \u00B7 [Ctrl+C] Sair", hasArtifacts ? " · [Tab]" : "", ` · [Ctrl+T] Mouse:${mouseEnabled ? "on" : "off"}`] })] }));
};
//# sourceMappingURL=InteractiveComposer.js.map