import React from "react";
import wrapAnsi from "wrap-ansi";
import { Box, useStdout } from "ink";
import { Text } from "./Text.js";
import { budgetUsage, formatBudgetLimit, formatUsageDetails } from "../../core/usage.js";
import { activeStageIndex, computeStagePipelineWindow, stageElapsedText, stagePipelineWidth } from "../feed-model.js";
import type {
  GateMode,
  ProjectContextSourceRef,
  RunBudget,
  StageExecutionKind,
  StageStatus,
  UsageMetrics,
} from "../../core/types.js";

export interface StageSummaryItem {
  id: string;
  kind?: StageExecutionKind;
  title: string;
  agent: string;
  model?: string;
  reasoningEffort?: string;
  gate: GateMode;
  status: StageStatus;
  attempt?: number;
  durationMs?: number;
  startedAtMs?: number;
}

export interface StagePipelineProps {
  stages: StageSummaryItem[];
  loadedAgents: string[];
  loadedSkills: string[];
  projectContextSources?: ProjectContextSourceRef[];
  totalAgentsCount?: number;
  totalSkillsCount?: number;
  spinnerFrame?: string;
  nowMs?: number;
  showDetails?: boolean;
  usage?: UsageMetrics;
  budget?: RunBudget;
  detailRows?: number;
}

function stageBadge(
  status: StageStatus,
  spinnerFrame: string,
): { icon: string; color: string } {
  switch (status) {
    case "completed":
      return { icon: "✓", color: "green" };
    case "running":
      return { icon: spinnerFrame, color: "cyan" };
    case "awaiting_approval":
      return { icon: "?", color: "yellow" };
    case "blocked":
      return { icon: "⊘", color: "yellow" };
    case "failed":
      return { icon: "✗", color: "red" };
    case "skipped":
      return { icon: "–", color: "gray" };
    default:
      return { icon: "○", color: "gray" };
  }
}

function summarizeList(items: string[], maxShown = 2): string {
  if (items.length === 0) return "nenhum";
  if (items.length <= maxShown) return items.join(", ");
  return `${items.slice(0, maxShown).join(", ")}, +${items.length - maxShown}`;
}

export function pipelineDetails(
  count: number,
  limit: number,
  columns: number,
  usage?: UsageMetrics,
  budget?: RunBudget,
  focusIndex = 0,
) {
  const budgetText = formatBudgetLimit(budget);
  const usageText = usage
    ? `${budget?.previousUsage ? "Consumo acumulado" : "Consumo da sessão"}: ${budgetText ? `limite: ${budgetText} · ` : ""}${formatUsageDetails(budgetUsage(usage, budget))}`
    : undefined;
  const usageLines = usageText && limit > 0
    ? wrapAnsi(usageText, Math.max(1, columns - 3), { hard: true })
        .split("\n").slice(0, Math.min(2, limit))
    : [];
  const contextRows = limit - usageLines.length;
  const stageCount = Math.min(count, Math.max(0, contextRows - 2));
  const stageStart =
    stageCount > 0 && count > stageCount
      ? Math.max(0, Math.min(count - stageCount, focusIndex - Math.floor(stageCount / 2)))
      : 0;
  return {
    usageLines,
    contextRows,
    stageCount,
    stageStart,
    height: stageCount + Math.min(2, contextRows) + usageLines.length,
  };
}

export const StagePipeline: React.FC<StagePipelineProps> = ({
  stages,
  loadedAgents,
  loadedSkills,
  projectContextSources = [],
  totalAgentsCount,
  totalSkillsCount,
  spinnerFrame = "⠋",
  nowMs,
  showDetails = false,
  usage,
  budget,
  detailRows = stages.length + 4,
}) => {
  const { stdout } = useStdout();
  const columns = stdout.columns || 80;
  const focusIndex = activeStageIndex(stages);
  const { usageLines, contextRows, stageCount, stageStart } = pipelineDetails(
    stages.length,
    detailRows,
    columns,
    showDetails ? usage : undefined,
    showDetails ? budget : undefined,
    focusIndex,
  );
  const stepperWindow = computeStagePipelineWindow(stages, nowMs, stagePipelineWidth(columns));
  const visibleStepperStages = stages.slice(stepperWindow.start, stepperWindow.end);
  const agentRatio =
    typeof totalAgentsCount === "number" && totalAgentsCount > 0
      ? `${loadedAgents.length}/${totalAgentsCount}`
      : String(loadedAgents.length);
  const skillRatio =
    typeof totalSkillsCount === "number" && totalSkillsCount > 0
      ? `${loadedSkills.length}/${totalSkillsCount}`
      : String(loadedSkills.length);

  return (
    <Box
      flexDirection="column"
      flexShrink={0}
      marginTop={1}
      borderStyle="single"
      borderTop={true}
      borderBottom={true}
      borderLeft={false}
      borderRight={false}
      borderColor="gray"
    >
      {/* 1-line horizontal stepper */}
      <Text wrap="truncate-end">
        {stages.length === 0 ? (
          <Text dimColor>Preparando etapas do workflow...</Text>
        ) : (
          <>
            {stepperWindow.hasLeftEllipsis ? <Text dimColor>… </Text> : null}
            {visibleStepperStages.map((stage, idx) => {
              const badge = stageBadge(stage.status, spinnerFrame);
              const active =
                stage.status === "running" || stage.status === "awaiting_approval";
              const clipped = stepperWindow.clippedText;

              return (
                <React.Fragment key={stage.id}>
                  <Text>
                    <Text color={badge.color} bold>
                      {badge.icon}{" "}
                    </Text>
                    <Text
                      bold={active}
                      color={
                        stage.status === "completed"
                          ? "green"
                          : stage.status === "awaiting_approval"
                            ? "yellow"
                            : stage.status === "failed"
                              ? "red"
                              : active
                                ? "white"
                                : "gray"
                      }
                    >
                      {clipped ?? stage.title}
                    </Text>
                    <Text dimColor>{clipped === undefined ? stageElapsedText(stage, nowMs) : "…"}</Text>
                  </Text>
                  {idx < visibleStepperStages.length - 1 ? <Text dimColor> → </Text> : null}
                </React.Fragment>
              );
            })}
            {stepperWindow.hasRightEllipsis ? <Text dimColor> …</Text> : null}
          </>
        )}
      </Text>

      {/* Compact on-demand context summary */}
      <Box justifyContent="space-between" gap={2} width="100%">
        <Box flexShrink={1}>
          <Text dimColor wrap="truncate-end">
            {projectContextSources.length > 0 ? (
              <Text color="cyan">{projectContextSources.length} ctx · </Text>
            ) : null}
            Sob demanda: <Text color="green">{agentRatio} agentes</Text> (
            {summarizeList(loadedAgents, 2)}) ·{" "}
            <Text color="yellow">{skillRatio} skills</Text> ({summarizeList(loadedSkills, 2)})
            {projectContextSources.length > 0 ? (
              <>
                {" · "}{summarizeList(projectContextSources.map((s) => s.relativePath), 2)}
              </>
            ) : null}
          </Text>
        </Box>
        <Box flexShrink={0}>
          <Text dimColor>[Ctrl+D] {showDetails ? "ocultar" : "detalhes"}</Text>
        </Box>
      </Box>

      {/* Optional expanded details drawer */}
      {showDetails ? (
        <Box flexDirection="column" paddingLeft={1}>
          {stages.slice(stageStart, stageStart + stageCount).map((stage) => {
            const badge = stageBadge(stage.status, spinnerFrame);
            return (
              <Text wrap="truncate-end" key={`detail-${stage.id}`}>
                <Text color={badge.color}>{badge.icon}</Text>{" "}
                <Text bold={stage.status === "running" || stage.status === "awaiting_approval"}>
                  {stage.title}
                </Text>{" "}
                <Text dimColor>
                  ({stage.kind === "script"
                    ? "script"
                    : stage.kind === "workflow"
                      ? `workflow: ${stage.agent}`
                      : `agente: ${stage.agent}`}
                  {stage.kind !== "script" && stage.kind !== "workflow" && (stage.model || stage.reasoningEffort)
                    ? `, modelo: ${stage.model ?? "auto"}`
                    : ""}
                  {stage.kind !== "script" && stage.kind !== "workflow" && stage.reasoningEffort
                    ? ` (${stage.reasoningEffort})`
                    : ""}
                  {stage.attempt ? `, tentativa #${stage.attempt}` : ""}
                  {stage.gate === "approval" ? ", aprovação humana" : ""})
                </Text>
              </Text>
            );
          })}
          <Box flexDirection="column">
            {contextRows >= 2 && <Text dimColor wrap="truncate-end">
              Agentes carregados:{" "}
              <Text color="green">
                {loadedAgents.length > 0 ? loadedAgents.join(", ") : "(nenhum ainda)"}
              </Text>
            </Text>}
            {contextRows >= 1 && <Text dimColor wrap="truncate-end">
              Skills carregadas:{" "}
              <Text color="yellow">
                {loadedSkills.length > 0 ? loadedSkills.join(", ") : "(nenhuma ainda)"}
              </Text>
            </Text>}
            {usageLines.map((line, index) => (
              <Text key={index} color="yellow" wrap="truncate-end">{line}</Text>
            ))}
          </Box>
        </Box>
      ) : null}
    </Box>
  );
};
