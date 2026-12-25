import React from "react";
import { useTerminalSize } from "../input.js";
import { Box } from "ink";
import { Text } from "./Text.js";
import type { InterventionDelivery } from "../../core/types.js";

export interface SentNoteInfo {
  text: string;
  delivery?: InterventionDelivery;
}

export interface InteractiveComposerProps {
  mode: "running" | "finished";
  value: string;
  interactiveLoop?: boolean;
  lastSentNote?: SentNoteInfo | string | null;
  hasArtifacts?: boolean;
  activeTab?: "feed" | "artifacts";
  showDetails?: boolean;
  mouseEnabled?: boolean;
  autopilotEnabled?: boolean;
  hasHistory?: boolean;
  hasMcpManager?: boolean;
  canResume?: boolean;
  resumeAdjustment?: string | null;
  historySession?: {
    runId: string;
    resumableFromStage?: string;
  } | null;
}

export const InteractiveComposer: React.FC<InteractiveComposerProps> = ({
  mode,
  value,
  interactiveLoop = false,
  lastSentNote,
  hasArtifacts = false,
  activeTab = "feed",
  showDetails = false,
  mouseEnabled = true,
  autopilotEnabled = false,
  hasHistory = false,
  hasMcpManager = false,
  canResume = false,
  resumeAdjustment,
  historySession = null,
}) => {
  const isTyping = value.length > 0;
  const { columns } = useTerminalSize();
  const pilot = `[Ctrl+Y] Piloto:${autopilotEnabled ? "on" : "off"}`;
  const mouse = `[Ctrl+T] Mouse:${mouseEnabled ? "on" : "off"}`;
  const compact = (columns || 80) < (mode === "running" ? 125 : 165);

  if (mode === "finished") {
    if (!interactiveLoop) {
      return null;
    }
    return (
      <Box flexDirection="column" flexShrink={0} marginTop={1} width="100%">
        <Box
          flexDirection="column"
          borderStyle="round"
          borderColor={isTyping ? "cyan" : "green"}
          paddingX={1}
          width="100%"
        >
          <Box justifyContent="space-between" gap={2} width="100%">
            <Box flexShrink={1}>
              <Text bold color={isTyping ? "cyan" : historySession ? "yellow" : "green"} wrap="truncate-end">
                {resumeAdjustment ? `Retomar: ${resumeAdjustment}` : historySession
                  ? `▸ Histórico (${historySession.runId}) — digite nova tarefa ou inspecione`
                  : "▸ Execução encerrada — nova tarefa"}
              </Text>
            </Box>
            <Box flexShrink={0}>
              <Text dimColor>
                {resumeAdjustment ? "↑↓ etapa · Enter confirma · Esc cancela"
                  : canResume && !isTyping ? "[Ctrl+R] Retomar · [Ctrl+A] Ajustar"
                  : "Enter inicia · [Ctrl+N] início · [Esc] sair"}
              </Text>
            </Box>
          </Box>
          <Box width="100%">
            <Text bold color={isTyping ? "cyan" : historySession ? "yellow" : "green"}>
              {"❯ "}
            </Text>
            {isTyping ? (
              <Text color="white" wrap="truncate-start">
                {value.replace(/\s+/g, " ")}
                <Text color="cyan">▌</Text>
              </Text>
            ) : (
              <Text dimColor wrap="truncate-end">
                {resumeAdjustment ? "Orientação adicional para a etapa (opcional)..."
                  : historySession?.resumableFromStage
                  ? `Retomar em "${historySession.resumableFromStage}" com novas tentativas ou digitar nova tarefa...`
                  : "Digite uma nova tarefa direto aqui, ou [Ctrl+N] / [Esc]..."}
              </Text>
            )}
          </Box>
        </Box>
        <Text dimColor wrap="truncate-end">
          {compact
            ? `${pilot}  ${mouse}  [Ctrl+N] Início  [Esc] Sair`
            : `[Enter] ${isTyping ? "Rodar" : "Abrir"} · [Ctrl+O] Agente${historySession?.resumableFromStage ? " · [Ctrl+R] Retomar" : ""}${hasHistory ? " · [Ctrl+L] Histórico" : ""}${hasMcpManager ? " · [Ctrl+K] MCPs" : ""} · [Ctrl+N] Início · [Esc] Sair${hasArtifacts ? " · [Tab]" : ""} · ${pilot} · ${mouse}`}
        </Text>
      </Box>
    );
  }

  return (
    <Box flexDirection="column" flexShrink={0} marginTop={1} width="100%">
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor={isTyping ? "cyan" : "gray"}
        paddingX={1}
        width="100%"
      >
        <Box justifyContent="space-between" gap={2} width="100%">
          <Box flexShrink={1}>
            <Text bold color={isTyping ? "cyan" : "white"} dimColor={!isTyping} wrap="truncate-end">
              ▸ Comunicação / Ajustes ao vivo
            </Text>
          </Box>
          <Box flexShrink={0}>
            <Text dimColor>
              {isTyping
                ? "Enter envia ao vivo ou enfileira · Esc limpa"
                : lastSentNote
                  ? (() => {
                      const noteText = typeof lastSentNote === "string" ? lastSentNote : lastSentNote.text;
                      const delivery = typeof lastSentNote === "string" ? undefined : lastSentNote.delivery;
                      const prefix =
                        delivery === "immediate"
                          ? "Enviado ao vivo"
                          : delivery === "queued"
                            ? "Enfileirado"
                            : "Último envio";
                      const compact = noteText.replace(/\s+/g, " ");
                      return `${prefix}: "${compact.slice(0, 30)}${compact.length > 30 ? "..." : ""}"`;
                    })()
                  : "Enter envia ao vivo (ou enfileira)"}
            </Text>
          </Box>
        </Box>
        <Box width="100%">
          <Text bold color={isTyping ? "cyan" : "gray"}>
            {"❯ "}
          </Text>
          {isTyping ? (
            <Text color="white" wrap="truncate-start">
              {value.replace(/\s+/g, " ")}
              <Text color="cyan">▌</Text>
            </Text>
          ) : (
            <Text dimColor wrap="truncate-end">
              Escreva um ajuste ou orientação durante a execução...
            </Text>
          )}
        </Box>
      </Box>

      <Text dimColor wrap="truncate-end">
        {compact
          ? `${pilot}  ${mouse}  [Ctrl+O] Agente  [Ctrl+C] Sair`
          : `[Enter] ${isTyping ? "Enviar" : "Abrir"} · [Ctrl+O] Agente · [Ctrl+D] ${showDetails ? "Ocultar" : "Detalhes"} · [Ctrl+C] Sair${hasArtifacts ? " · [Tab]" : ""} · ${pilot} · ${mouse}`}
      </Text>
    </Box>
  );
};

/** Rascunho que segura o teclado enquanto um pedido aguarda resposta. */
export const HeldDraft: React.FC<{ value: string }> = ({ value }) => {
  const { columns } = useTerminalSize();
  return (
    <Box justifyContent="space-between" gap={2} width="100%">
      <Box flexShrink={1}>
        <Text color="cyan" bold wrap="truncate-start">❯ {value.replace(/\s+/g, " ")}▌</Text>
      </Box>
      <Box flexShrink={0}>
        <Text color="yellow">{(columns || 80) < 72 ? "" : "Conclua a mensagem: "}Enter envia · Esc descarta</Text>
      </Box>
    </Box>
  );
};
