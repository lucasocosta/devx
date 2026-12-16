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
      <Box flexDirection="column" marginTop={1} width="100%">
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
                {value}
                <Text color="cyan">▌</Text>
              </Text>
            ) : (
              <Text dimColor wrap="truncate-end">
                Digite uma nova tarefa direto aqui, ou [Ctrl+N] / [Esc]...
              </Text>
            )}
          </Box>
        </Box>
        <Box justifyContent="space-between" gap={2} paddingX={1} width="100%">
          <Box gap={2} flexShrink={1}>
            <Text>
              <Text bold color="green">[Enter]</Text> <Text dimColor>Rodar nova tarefa</Text>
            </Text>
            <Text>
              <Text bold color="cyan">[Ctrl+N]</Text> <Text dimColor>Tela inicial</Text>
            </Text>
            {hasArtifacts ? (
              <Text>
                <Text bold color="cyan">[Tab]</Text>{" "}
                <Text dimColor>{activeTab === "feed" ? "Ver artefatos" : "Ver atividade"}</Text>
              </Text>
            ) : null}
            <Text>
              <Text bold color="cyan">[Esc]</Text> <Text dimColor>Sair</Text>
            </Text>
          </Box>
          <Box flexShrink={0}>
            <Text dimColor>[↑/↓] rolar</Text>
          </Box>
        </Box>
      </Box>
    );
  }

  return (
    <Box flexDirection="column" marginTop={1} width="100%">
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
                  ? `Último envio: "${lastSentNote.slice(0, 30)}${lastSentNote.length > 30 ? "..." : ""}"`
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
              {value}
              <Text color="cyan">▌</Text>
            </Text>
          ) : (
            <Text dimColor wrap="truncate-end">
              Escreva um ajuste ou orientação durante a execução...
            </Text>
          )}
        </Box>
      </Box>

      <Box justifyContent="space-between" gap={2} paddingX={1} width="100%">
        <Box gap={2} flexShrink={1}>
          <Text>
            <Text bold color="cyan">[Enter]</Text> <Text dimColor>Enviar ajuste</Text>
          </Text>
          <Text>
            <Text bold color="cyan">[↑/↓]</Text> <Text dimColor>Rolar</Text>
          </Text>
          <Text>
            <Text bold color="cyan">[Ctrl+D]</Text>{" "}
            <Text dimColor>{showDetails ? "Ocultar detalhes" : "Detalhes"}</Text>
          </Text>
          {hasArtifacts ? (
            <Text>
              <Text bold color="cyan">[Tab]</Text>{" "}
              <Text dimColor>{activeTab === "feed" ? "Artefatos" : "Atividade"}</Text>
            </Text>
          ) : null}
        </Box>
        <Box flexShrink={0}>
          <Text dimColor>[Ctrl+C] sair</Text>
        </Box>
      </Box>
    </Box>
  );
};
