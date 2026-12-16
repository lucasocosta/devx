import React from "react";
import { Box, Text } from "ink";

export interface InteractiveComposerProps {
  mode: "running" | "finished";
  value: string;
  interactiveLoop?: boolean;
  lastSentNote?: string | null;
  hasArtifacts?: boolean;
  activeTab?: "feed" | "artifacts";
  showDetails?: boolean;
}

export const InteractiveComposer: React.FC<InteractiveComposerProps> = ({
  mode,
  value,
  interactiveLoop = false,
  lastSentNote,
  hasArtifacts = false,
  activeTab = "feed",
  showDetails = false,
}) => {
  const isTyping = value.length > 0;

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
              <Text bold color={isTyping ? "cyan" : "green"} wrap="truncate-end">
                ▸ Execução encerrada — nova tarefa
              </Text>
            </Box>
            <Box flexShrink={0}>
              <Text dimColor>Enter inicia · [Ctrl+N] início · [Esc] sair</Text>
            </Box>
          </Box>
          <Box width="100%">
            <Text bold color={isTyping ? "cyan" : "green"}>
              {"❯ "}
            </Text>
            {isTyping ? (
              <Text color="white" wrap="truncate-start">
                {value.replace(/\s+/g, " ")}
                <Text color="cyan">▌</Text>
              </Text>
            ) : (
              <Text dimColor wrap="truncate-end">
                Digite uma nova tarefa direto aqui, ou [Ctrl+N] / [Esc]...
              </Text>
            )}
          </Box>
        </Box>
        <Text dimColor wrap="truncate-end">
          [Enter] Rodar · [Ctrl+N] Início · [Esc] Sair · [↑/↓] Rolar
          {hasArtifacts ? ` · [Tab] ${activeTab === "feed" ? "Artefatos" : "Atividade"}` : ""}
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
                ? "Enter orienta próxima etapa · Esc limpa"
                : lastSentNote
                  ? `Último envio: "${lastSentNote.replace(/\s+/g, " ").slice(0, 30)}${lastSentNote.length > 30 ? "..." : ""}"`
                  : "Enter orienta a próxima etapa"}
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
        [Enter] Enviar · [↑/↓] Rolar · [Ctrl+D] {showDetails ? "Ocultar" : "Detalhes"} · [Ctrl+C] Sair
        {hasArtifacts ? " · [Tab]" : ""}
      </Text>
    </Box>
  );
};
