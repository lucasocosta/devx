import { complexityLabels } from "../../core/labels.js";
import React from "react";
import { Box, Text } from "ink";
import type { TaskComplexity } from "../../core/types.js";

export interface HeaderProps {
  workflowName: string;
  workflowId: string;
  complexity?: TaskComplexity;
  runtimeName: string;
  modelName?: string;
  reasoningEffort?: string;
  sandboxKind: string;
  status: string;
  task: string;
  elapsedSeconds?: number;
}

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function statusDisplay(status: string): { icon: string; label: string; color: string } {
  switch (status) {
    case "completed":
      return { icon: "✓", label: "CONCLUÍDO", color: "green" };
    case "failed":
      return { icon: "✗", label: "FALHOU", color: "red" };
    case "aborted":
      return { icon: "✗", label: "ABORTADO", color: "red" };
    case "awaiting_approval":
      return { icon: "?", label: "AGUARDANDO APROVAÇÃO", color: "yellow" };
    case "running":
      return { icon: "●", label: "EXECUTANDO", color: "cyan" };
    default:
      return { icon: "○", label: "PRONTO", color: "cyan" };
  }
}

export const Header: React.FC<HeaderProps> = ({
  workflowName,
  workflowId,
  complexity,
  runtimeName,
  modelName,
  reasoningEffort,
  sandboxKind,
  status,
  task,
  elapsedSeconds,
}) => {
  const badge = statusDisplay(status);
  const showTimer = typeof elapsedSeconds === "number" && status !== "idle";
  const displayTask = task.length > 96 ? `${task.slice(0, 93)}...` : task;

  return (
    <Box flexDirection="column">
      <Box justifyContent="space-between" gap={2}>
        <Box gap={1} flexWrap="wrap">
          <Text bold color="cyan">
            ◆ devx
          </Text>
          <Text dimColor>·</Text>
          <Text bold color="white">
            {workflowName}
          </Text>
          {complexity ? (
            <Text color="magenta">({complexityLabels[complexity]})</Text>
          ) : workflowId && workflowId !== "auto" ? (
            <Text dimColor>({workflowId})</Text>
          ) : null}
          <Text dimColor>·</Text>
          <Text color="blue">{runtimeName}</Text>
          {modelName ? (
            <>
              <Text dimColor>·</Text>
              <Text color="magenta">{modelName}{reasoningEffort ? ` (${reasoningEffort})` : ""}</Text>
            </>
          ) : null}
          <Text dimColor>/{sandboxKind}</Text>
        </Box>
        <Text bold color={badge.color}>
          {badge.icon} {badge.label}
          {showTimer ? ` · ${formatDuration(elapsedSeconds)}` : ""}
        </Text>
      </Box>
      <Box>
        <Text dimColor>Tarefa: {displayTask}</Text>
      </Box>
    </Box>
  );
};
