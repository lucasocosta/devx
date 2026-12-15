import React from "react";
import { Box, Text } from "ink";
import type { TaskComplexity } from "../../core/types.js";

export interface HeaderProps {
  workflowName: string;
  workflowId: string;
  complexity?: TaskComplexity;
  runtimeName: string;
  sandboxKind: string;
  status: string;
  task: string;
}

export const Header: React.FC<HeaderProps> = ({
  workflowName,
  workflowId,
  complexity,
  runtimeName,
  sandboxKind,
  status,
  task,
}) => {
  const statusColor =
    status === "completed"
      ? "green"
      : status === "failed" || status === "aborted"
        ? "red"
        : status === "awaiting_approval"
          ? "yellow"
          : "cyan";

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={1}>
      <Box justifyContent="space-between" gap={2}>
        <Box flexShrink={0}>
          <Text bold color="cyan">
            devx harness
          </Text>
        </Box>
        <Text>
          workflow: <Text bold>{workflowName}</Text> ({workflowId}) | complexity:{" "}
          <Text color="magenta">{complexity ?? "auto"}</Text> | runtime:{" "}
          <Text color="blue">{runtimeName}</Text> | sandbox: {sandboxKind}
        </Text>
      </Box>
      <Box justifyContent="space-between" marginTop={0}>
        <Text dimColor>Task: {task.length > 90 ? `${task.slice(0, 87)}...` : task}</Text>
        <Text bold color={statusColor}>
          [{status.toUpperCase()}]
        </Text>
      </Box>
    </Box>
  );
};
