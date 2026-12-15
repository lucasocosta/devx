import React from "react";
import { Box, Text } from "ink";

export interface ActivityEntry {
  id: string;
  kind: "info" | "agent" | "tool" | "skill" | "decision" | "intervention" | "error";
  label: string;
  detail: string;
}

export interface ActivityFeedProps {
  entries: ActivityEntry[];
  streamingText: string;
  activeAgent?: string;
  maxVisible?: number;
}

function entryColor(kind: ActivityEntry["kind"]): string {
  switch (kind) {
    case "agent":
      return "white";
    case "tool":
      return "blue";
    case "skill":
      return "yellow";
    case "decision":
      return "magenta";
    case "intervention":
      return "cyan";
    case "error":
      return "red";
    default:
      return "gray";
  }
}

export const ActivityFeed: React.FC<ActivityFeedProps> = ({
  entries,
  streamingText,
  activeAgent,
  maxVisible = 12,
}) => {
  const visible = entries.slice(-maxVisible);

  return (
    <Box flexDirection="column" borderStyle="single" borderColor="gray" paddingX={1} marginTop={1}>
      <Text bold>Live Activity & Conversations</Text>
      {visible.length === 0 && !streamingText ? (
        <Text dimColor>Waiting for workflow events...</Text>
      ) : (
        visible.map((entry) => (
          <Text key={entry.id} color={entryColor(entry.kind)}>
            [{entry.label}] {entry.detail}
          </Text>
        ))
      )}
      {streamingText ? (
        <Box marginTop={1} flexDirection="column">
          <Text color="cyan" bold>
            {activeAgent ? `${activeAgent} (streaming):` : "Streaming:"}
          </Text>
          <Text>{streamingText.slice(-400)}</Text>
        </Box>
      ) : null}
    </Box>
  );
};
