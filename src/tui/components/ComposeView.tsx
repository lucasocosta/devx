import { formatAttachmentBadge } from "../../core/attachments.js";
import { selectAutomaticWorkflow } from "../../core/workflow-registry.js";
import { complexityLabels } from "../../core/labels.js";
import React from "react";
import { Box, Text } from "ink";
import type { GateMode, RunAttachmentMetadata, TaskComplexity } from "../../core/types.js";

export interface TuiWorkflowStagePreview {
  id: string;
  title: string;
  gate: GateMode;
  optional?: boolean;
}

export interface TuiWorkflowSummary {
  id: string;
  name: string;
  complexities: TaskComplexity[];
  stageCount: number;
  keywords?: string[];
  priority?: number;
  stages?: TuiWorkflowStagePreview[];
}

export interface ComposeViewProps {
  taskDraft: string;
  workflowChoices: string[];
  columns?: number;
  selectedWorkflowChoice: string;
  selectedModel?: string;
  reasoningEffort?: string;
  modelStatusNote?: string | null;
  agentModelOverrides?: Record<string, string>;
  availableWorkflows: TuiWorkflowSummary[];
  detectedComplexity?: TaskComplexity;
  loadedCount?: number;
  availableAgentsCount: number;
  availableSkillsCount: number;
  initialArtifacts?: Record<string, string | { path?: string; content?: string }>;
  attachments?: RunAttachmentMetadata[];
  attachmentNote?: { text: string; isError?: boolean } | null;
  fromStage?: string;
  workingDirectory?: string;
  hasHistory?: boolean;
}

export const ComposeView: React.FC<ComposeViewProps> = ({
  taskDraft,
  workflowChoices,
  columns,
  selectedWorkflowChoice,
  selectedModel,
  reasoningEffort,
  modelStatusNote,
  agentModelOverrides = {},
  availableWorkflows,
  detectedComplexity,
  loadedCount = 0,
  availableAgentsCount,
  availableSkillsCount,
  initialArtifacts,
  attachments = [],
  attachmentNote,
  fromStage,
  workingDirectory,
  hasHistory = false,
}) => {
  const matchedWorkflow =
    selectedWorkflowChoice !== "auto"
      ? availableWorkflows.find((w) => w.id === selectedWorkflowChoice)
      : selectAutomaticWorkflow(
          availableWorkflows.map((w) => ({
            ...w,
            routing:
              w.complexities.length > 0
                ? { complexities: w.complexities, keywords: w.keywords, priority: w.priority }
                : undefined,
          })),
          taskDraft,
          detectedComplexity,
        ).selected;

  // Reserve bordas, margens, rótulo, destaque e atalho. Os IDs são ASCII.
  const largura = columns ? columns - 8 - "Workflow: ".length - "  [Tab] trocar".length - 2 : Infinity;
  let inicio = 0;
  const selecionado = workflowChoices.indexOf(selectedWorkflowChoice);
  let fim = workflowChoices.length;
  let tamanho = workflowChoices.join(" ").length;
  while (fim > selecionado + 1 && tamanho > largura) {
    if (fim === workflowChoices.length) tamanho += 2; // Reticências e espaço.
    tamanho -= workflowChoices[--fim]!.length + 1;
  }
  while (inicio < selecionado && tamanho > largura) {
    if (inicio === 0) tamanho += 2;
    tamanho -= workflowChoices[inicio++]!.length + 1;
  }

  const gateCount =
    matchedWorkflow?.stages?.filter((s) => s.gate === "approval").length ?? 0;
  const optionalCount =
    matchedWorkflow?.stages?.filter((s) => s.optional).length ?? 0;

  return (
    <Box flexDirection="column" marginTop={1}>
      {/* Task Input Card */}
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor="cyan"
        paddingX={2}
        paddingY={0}
      >
        <Text bold color="cyan">
          O que vamos construir ou corrigir agora?
        </Text>
        <Box marginY={1}>
          <Box flexShrink={0}><Text bold color="cyan">{"❯ "}</Text></Box>
          <Text bold={!!taskDraft} dimColor={!taskDraft} wrap="truncate-start">
            {taskDraft ? taskDraft.replace(/\s+/g, " ") : "Descreva a tarefa em linguagem natural..."}
            <Text color="cyan">▌</Text>
          </Text>
        </Box>
        <Box justifyContent="space-between" gap={2}>
          <Text wrap="truncate-end">
            Workflow:{" "}
            {inicio > 0 ? <Text dimColor>… </Text> : null}
            {workflowChoices.slice(inicio, fim).map((id, idx) => (
              <React.Fragment key={id}>
                {idx > 0 ? <Text> </Text> : null}
                {id === selectedWorkflowChoice ? (
                  <Text bold color="black" backgroundColor="cyan">{` ${id} `}</Text>
                ) : (
                  <Text dimColor>{id}</Text>
                )}
              </React.Fragment>
            ))}
            {fim < workflowChoices.length ? <Text dimColor> …</Text> : null}
          </Text>
          <Box flexShrink={0}><Text dimColor>[Tab] trocar</Text></Box>
        </Box>

        <Box justifyContent="space-between" gap={2}>
          <Text wrap="truncate-end">
            Modelo: <Text bold color={selectedModel ? "magenta" : "white"}>
              {selectedModel ?? "auto (padrão do agente/Copilot)"}{reasoningEffort ? ` (${reasoningEffort})` : ""}
            </Text>
            {modelStatusNote ? <Text color="green"> · {modelStatusNote}</Text> : null}
          </Text>
          <Box flexShrink={0}><Text dimColor>[Ctrl+P] escolher modelo</Text></Box>
        </Box>

        <Box justifyContent="space-between" gap={2}>
          <Text wrap="truncate-end">
            {attachments.length > 0 ? (
              <>
                <Text color="cyan" bold>{formatAttachmentBadge(attachments.length)}</Text>
                <Text dimColor>: {attachments.map((a) => a.displayName).join(", ")}</Text>
              </>
            ) : (
              <Text dimColor>Anexos: nenhum (use /attach caminho[:inicio-fim])</Text>
            )}
            {attachmentNote ? (
              <Text color={attachmentNote.isError ? "red" : "green"}> · {attachmentNote.text}</Text>
            ) : null}
          </Text>
          {attachments.length > 0 ? (
            <Box flexShrink={0}><Text dimColor>/detach</Text></Box>
          ) : null}
        </Box>
      </Box>

      {/* Adaptive Routing & Lazy Pool Preview */}
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor="gray"
        paddingX={2}
        paddingY={0}
        marginTop={1}
      >
        {matchedWorkflow ? (
          <>
            <Box justifyContent="space-between" gap={2}>
              <Text wrap="truncate-end">
                <Text bold color="white">
                  {selectedWorkflowChoice === "auto"
                    ? detectedComplexity
                      ? "Rota detectada:"
                      : "Roteamento adaptativo:"
                    : "Workflow selecionado:"}
                </Text>
                <Text bold color="yellow">
                  {" "}{matchedWorkflow.id}{" "}
                </Text>
                <Text color="magenta">
                  ({matchedWorkflow.complexities.length === 0
                    ? "manual"
                    : detectedComplexity
                      ? complexityLabels[detectedComplexity]
                      : matchedWorkflow.complexities.map((c) => complexityLabels[c]).join("/")})
                </Text>
              </Text>
              <Text dimColor wrap="truncate-end">
                {matchedWorkflow.stageCount} etapas
                {matchedWorkflow.stages ? ` · ${gateCount} aprovações` : ""}
                {optionalCount > 0 ? ` · ${optionalCount} ${optionalCount === 1 ? "opcional" : "opcionais"}` : ""}
              </Text>
            </Box>

            {matchedWorkflow.stages && matchedWorkflow.stages.length > 0 ? (
              <Box marginTop={1}>
                <Text wrap="truncate-end">
                  {matchedWorkflow.stages.map((st, idx) => (
                    <React.Fragment key={st.id}>
                      <Text>
                        <Text color={st.optional ? "cyan" : st.gate === "approval" ? "yellow" : "white"}>
                          {idx + 1}. {st.title}
                        </Text>
                        {st.optional && st.gate === "approval" ? (
                          <Text dimColor> [opcional · aprovação]</Text>
                        ) : st.optional ? (
                          <Text dimColor> [opcional]</Text>
                        ) : st.gate === "approval" ? (
                          <Text dimColor> [aprovação]</Text>
                        ) : null}
                      </Text>
                      {idx < matchedWorkflow.stages!.length - 1 ? (
                        <Text dimColor> → </Text>
                      ) : null}
                    </React.Fragment>
                  ))}
                </Text>
              </Box>
            ) : (
              <Box marginTop={1}>
                <Text dimColor wrap="truncate-end">{matchedWorkflow.name}</Text>
              </Box>
            )}
          </>
        ) : (
          <Text dimColor>{availableWorkflows.length ? "Selecione um workflow manualmente." : "Nenhum workflow TOML encontrado."}</Text>
        )}

        <Box marginTop={initialArtifacts || fromStage ? 0 : 1} justifyContent="space-between" gap={2}>
          <Text dimColor wrap="truncate-end">
            Catálogo sob demanda: <Text color="white">{availableAgentsCount} agentes</Text> ·{" "}
            <Text color="white">{availableSkillsCount} skills</Text> descobertos
          </Text>
          <Box flexShrink={0}><Text color="green">{loadedCount} carregados em memória</Text></Box>
        </Box>

        {Object.keys(agentModelOverrides).length > 0 ? (
          <Box marginTop={0}>
            <Text dimColor wrap="truncate-end">
              Modelos por papel (.devx/config.toml):{" "}
              <Text color="magenta">
                {Object.entries(agentModelOverrides)
                  .map(([agentId, modelId]) => `${agentId}=${modelId}`)
                  .join(" · ")}
              </Text>
            </Text>
          </Box>
        ) : null}

        {(initialArtifacts && Object.keys(initialArtifacts).length > 0) || fromStage ? (
          <Box marginTop={0}>
            <Text dimColor wrap="truncate-end">
              {fromStage ? <Text color="yellow">Iniciar em: {fromStage} · </Text> : null}
              {initialArtifacts && Object.keys(initialArtifacts).length > 0 ? (
                <Text color="cyan">Artefatos pré-carregados: {Object.keys(initialArtifacts).join(", ")}</Text>
              ) : null}
            </Text>
          </Box>
        ) : null}
      </Box>

      {/* Footer Keybindings */}
      <Box marginTop={1} justifyContent="space-between" gap={2} paddingX={1}>
        <Box gap={2} flexShrink={0}>
          <Text>
            <Text bold color="cyan">[Enter]</Text> <Text dimColor>Iniciar workflow</Text>
          </Text>
          <Text>
            <Text bold color="cyan">[Tab]</Text> <Text dimColor>Workflow</Text>
          </Text>
          <Text>
            <Text bold color="magenta">[Ctrl+P]</Text> <Text dimColor>Modelo</Text>
          </Text>
          {hasHistory ? (
            <Text>
              <Text bold color="cyan">[Ctrl+L]</Text> <Text dimColor>Histórico</Text>
            </Text>
          ) : null}
          <Text>
            <Text bold color="cyan">[Esc]</Text> <Text dimColor>Sair</Text>
          </Text>
        </Box>
        {workingDirectory ? <Text dimColor wrap="truncate-start">{workingDirectory}</Text> : null}
      </Box>
    </Box>
  );
};
