import React from "react";
import { Box, Text } from "ink";
import type { GateMode, StageStatus } from "../../core/types.js";

export interface StageSummaryItem {
  id: string;
  title: string;
  agent: string;
  gate: GateMode;
  status: StageStatus;
}

export interface StagePipelineProps {
  stages: StageSummaryItem[];
  loadedAgents: string[];
  loadedSkills: string[];
}

function statusBadge(status: StageStatus): { icon: string; color: string } {
  switch (status) {
    case "completed":
      return { icon: "✓", color: "green" };
    case "running":
      return { icon: "●", color: "cyan" };
    case "awaiting_approval":
      return { icon: "?", color: "yellow" };
    case "failed":
      return { icon: "✗", color: "red" };
    case "skipped":
      return { icon: "–", color: "gray" };
    default:
      return { icon: "○", color: "gray" };
  }
}

export const StagePipeline: React.FC<StagePipelineProps> = ({
  stages,
  loadedAgents,
  loadedSkills,
}) => {
  return (
    <Box flexDirection="column" borderStyle="single" borderColor="gray" paddingX={1} marginTop={1}>
      <Text bold>Workflow Stages</Text>
      <Box flexDirection="column" marginTop={0}>
        {stages.map((stage) => {
          const badge = statusBadge(stage.status);
          return (
            <Text key={stage.id}>
              <Text color={badge.color}>{badge.icon}</Text>{" "}
              <Text bold={stage.status === "running" || stage.status === "awaiting_approval"}>
                {stage.title}
              </Text>{" "}
              <Text dimColor>
                (agent: {stage.agent}
                {stage.gate === "approval" ? ", HITL gate" : ""})
              </Text>
            </Text>
          );
        })}
      </Box>
      <Box marginTop={1} flexDirection="column">
        <Text dimColor>
          Loaded on demand — Agents:{" "}
          <Text color="green">{loadedAgents.length > 0 ? loadedAgents.join(", ") : "(none yet)"}</Text>{" "}
          | Skills:{" "}
          <Text color="yellow">{loadedSkills.length > 0 ? loadedSkills.join(", ") : "(none yet)"}</Text>
        </Text>
      </Box>
    </Box>
  );
};
