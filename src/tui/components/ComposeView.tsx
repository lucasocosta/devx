import { scoreRoute } from "../../core/workflow-registry.js";
import { complexityLabels } from "../../core/labels.js";
import React from "react";
import { Box, Text } from "ink";
import type { GateMode, TaskComplexity } from "../../core/types.js";

export interface TuiWorkflowStagePreview {
  id: string;
  title: string;
  gate: GateMode;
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
  workingDirectory?: string;
}

export const ComposeView: React.FC<ComposeViewProps> = ({
  taskDraft,
  workflowChoices,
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
  workingDirectory,
}) => {
  const matchedWorkflow =
    selectedWorkflowChoice !== "auto"
      ? availableWorkflows.find((w) => w.id === selectedWorkflowChoice)
      : detectedComplexity
        ? [...availableWorkflows].sort((a, b) =>
            scoreRoute(taskDraft, detectedComplexity, b).score - scoreRoute(taskDraft, detectedComplexity, a).score,
          )[0]
        : availableWorkflows[0];

  const gateCount =
    matchedWorkflow?.stages?.filter((s) => s.gate === "approval").length ?? 0;

  return (
    <Box flexDirection="column" marginTop={1}>
      {/* Task Input Card */}
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor="cyan"
        paddingX={2}
        paddingY={1}
      >
        <Text bold color="cyan">
          O que vamos construir ou corrigir agora?
        </Text>
        <Box marginY={1}>
          <Text bold color="cyan">
            {"❯ "}
          </Text>
          {taskDraft ? (
            <>
              <Text bold color="white">
                {taskDraft}
              </Text>
              <Text color="cyan">▌</Text>
            </>
          ) : (
            <>
              <Text dimColor>Descreva a tarefa em linguagem natural...</Text>
              <Text color="cyan">▌</Text>
            </>
          )}
        </Box>
        <Box justifyContent="space-between" gap={2}>
          <Box gap={1} flexWrap="wrap">
            <Text dimColor>Workflow:</Text>
            {workflowChoices.map((id) =>
              id === selectedWorkflowChoice ? (
                <Text key={id} bold color="black" backgroundColor="cyan">
                  {` ${id} `}
                </Text>
              ) : (
                <Text key={id} dimColor>
                  {id}
                </Text>
              ),
            )}
          </Box>
          <Text dimColor>[Tab] trocar</Text>
        </Box>

        <Box justifyContent="space-between" gap={2} marginTop={0}>
          <Box gap={1}>
            <Text dimColor>Modelo:</Text>
            <Text bold color={selectedModel ? "magenta" : "white"}>
              {selectedModel ?? "auto (padrão do agente/Copilot)"}{reasoningEffort ? ` (${reasoningEffort})` : ""}
            </Text>
            {modelStatusNote ? <Text color="green">· {modelStatusNote}</Text> : null}
          </Box>
          <Text dimColor>[Ctrl+P] escolher modelo</Text>
        </Box>
      </Box>

      {/* Adaptive Routing & Lazy Pool Preview */}
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor="gray"
        paddingX={2}
        paddingY={1}
        marginTop={1}
      >
        {matchedWorkflow ? (
          <>
            <Box justifyContent="space-between" gap={2}>
              <Box gap={1}>
                <Text bold color="white">
                  {selectedWorkflowChoice === "auto"
                    ? detectedComplexity
                      ? "Rota detectada:"
                      : "Roteamento adaptativo:"
                    : "Workflow selecionado:"}
                </Text>
                <Text bold color="yellow">
                  {matchedWorkflow.id}
                </Text>
                <Text color="magenta">
                  ({detectedComplexity ? complexityLabels[detectedComplexity] : matchedWorkflow.complexities.map((c) => complexityLabels[c]).join("/")})
                </Text>
              </Box>
              <Text dimColor>
                {matchedWorkflow.stageCount} etapas
                {matchedWorkflow.stages ? ` · ${gateCount} aprovações` : ""}
              </Text>
            </Box>

            {matchedWorkflow.stages && matchedWorkflow.stages.length > 0 ? (
              <Box marginTop={1} gap={1} flexWrap="wrap">
                {matchedWorkflow.stages.map((st, idx) => (
                  <React.Fragment key={st.id}>
                    <Text>
                      <Text color={st.gate === "approval" ? "yellow" : "white"}>
                        {idx + 1}. {st.title}
                      </Text>
                      {st.gate === "approval" ? <Text dimColor> [aprovação]</Text> : null}
                    </Text>
                    {idx < matchedWorkflow.stages!.length - 1 ? (
                      <Text dimColor>→</Text>
                    ) : null}
                  </React.Fragment>
                ))}
              </Box>
            ) : (
              <Box marginTop={1}>
                <Text dimColor>{matchedWorkflow.name}</Text>
              </Box>
            )}
          </>
        ) : (
          <Text dimColor>Nenhum workflow TOML encontrado.</Text>
        )}

        <Box marginTop={1} justifyContent="space-between" gap={2}>
          <Text dimColor>
            Catálogo sob demanda: <Text color="white">{availableAgentsCount} agentes</Text> ·{" "}
            <Text color="white">{availableSkillsCount} skills</Text> descobertos
          </Text>
          <Text color="green">{loadedCount} carregados em memória</Text>
        </Box>

        {Object.keys(agentModelOverrides).length > 0 ? (
          <Box marginTop={0}>
            <Text dimColor>
              Modelos por papel (.devx/config.toml):{" "}
              <Text color="magenta">
                {Object.entries(agentModelOverrides)
                  .map(([agentId, modelId]) => `${agentId}=${modelId}`)
                  .join(" · ")}
              </Text>
            </Text>
          </Box>
        ) : null}
      </Box>

      {/* Footer Keybindings */}
      <Box marginTop={1} justifyContent="space-between" paddingX={1}>
        <Box gap={2}>
          <Text>
            <Text bold color="cyan">[Enter]</Text> <Text dimColor>Iniciar workflow</Text>
          </Text>
          <Text>
            <Text bold color="cyan">[Tab]</Text> <Text dimColor>Workflow</Text>
          </Text>
          <Text>
            <Text bold color="magenta">[Ctrl+P]</Text> <Text dimColor>Modelo</Text>
          </Text>
          <Text>
            <Text bold color="cyan">[Esc]</Text> <Text dimColor>Sair</Text>
          </Text>
        </Box>
        {workingDirectory ? <Text dimColor>{workingDirectory}</Text> : null}
      </Box>
    </Box>
  );
};
