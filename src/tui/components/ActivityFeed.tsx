import React from "react";
import { Box, Text } from "ink";

export interface ActivityEntry {
  id: string;
  kind: "info" | "agent" | "tool" | "skill" | "decision" | "intervention" | "error";
  label: string;
  detail: string;
  meta?: string;
}

export interface StageArtifactItem {
  stageId: string;
  stageTitle: string;
  agentId: string;
  attempt: number;
  content: string;
}

export interface ActivityFeedProps {
  entries: ActivityEntry[];
  streamingText: string;
  activeAgent?: string;
  artifacts?: StageArtifactItem[];
  activeTab?: "feed" | "artifacts";
  scrollOffset?: number;
  maxVisible?: number;
  streamRows?: number;
}

function entryVisual(kind: ActivityEntry["kind"]): { icon: string; color: string } {
  switch (kind) {
    case "agent":
      return { icon: "▸", color: "white" };
    case "tool":
      return { icon: "⚙", color: "blue" };
    case "skill":
      return { icon: "✦", color: "yellow" };
    case "decision":
      return { icon: "✓", color: "green" };
    case "intervention":
      return { icon: "❯", color: "magenta" };
    case "error":
      return { icon: "✗", color: "red" };
    default:
      return { icon: "●", color: "gray" };
  }
}

export const ActivityFeed: React.FC<ActivityFeedProps> = ({
  entries,
  streamingText,
  activeAgent,
  artifacts = [],
  activeTab = "feed",
  scrollOffset = 0,
  maxVisible = 12,
  streamRows = 2,
}) => {
  const showTabs = artifacts.length > 0 || activeTab === "artifacts";

  if (activeTab === "artifacts") {
    const allLines: Array<{ key: string; text: string; heading?: boolean; dim?: boolean }> = [];
    if (artifacts.length === 0) {
      allLines.push({
        key: "empty",
        text: "Nenhum artefato concluído ainda.",
        dim: true,
      });
    } else {
      for (const art of artifacts) {
        allLines.push({
          key: `h-${art.stageId}-${art.attempt}`,
          text: `━━ ${art.stageTitle} (${art.agentId}, tentativa #${art.attempt}) ━━`,
          heading: true,
        });
        const lines = art.content.split("\n");
        lines.forEach((line, idx) => {
          allLines.push({
            key: `l-${art.stageId}-${art.attempt}-${idx}`,
            text: line || " ",
            heading: line.trimStart().startsWith("#"),
          });
        });
        allLines.push({ key: `sp-${art.stageId}-${art.attempt}`, text: " " });
      }
    }

    const total = allLines.length;
    const maxOffset = Math.max(0, total - maxVisible);
    const clampedOffset = Math.min(Math.max(0, scrollOffset), maxOffset);
    const slice = allLines.slice(clampedOffset, clampedOffset + maxVisible);
    const startLine = total === 0 ? 0 : clampedOffset + 1;
    const endLine = Math.min(total, clampedOffset + slice.length);

    return (
      <Box flexDirection="column" flexGrow={1} overflow="hidden" marginTop={1} paddingX={1} width="100%">
        <Box justifyContent="space-between" gap={2} marginBottom={1} width="100%">
          <Box gap={2} flexShrink={1}>
            <Text dimColor>[Tab] Atividade</Text>
            <Text bold color="black" backgroundColor="cyanBright">
              {` Artefatos (${artifacts.length}) `}
            </Text>
          </Box>
          <Box flexShrink={0}>
            <Text dimColor>
              linhas {startLine}-{endLine} / {total} ▲▼
            </Text>
          </Box>
        </Box>

        {slice.map((item) => (
          <Text
            key={item.key}
            bold={item.heading}
            color={item.heading ? "cyan" : "white"}
            dimColor={item.dim}
            wrap="truncate-end"
          >
            {item.text.replaceAll("\t", "    ").replaceAll("\r", "")}
          </Text>
        ))}
      </Box>
    );
  }

  // Feed mode: scrollOffset counts lines scrolled UP from the bottom (0 = pinned to latest)
  const totalEntries = entries.length;
  const maxOffset = Math.max(0, totalEntries - maxVisible);
  const clampedOffset = Math.min(Math.max(0, scrollOffset), maxOffset);
  const endIdx = totalEntries - clampedOffset;
  const startIdx = Math.max(0, endIdx - maxVisible);
  const visible = entries.slice(startIdx, endIdx);

  return (
    <Box flexDirection="column" flexGrow={1} overflow="hidden" marginTop={1} paddingX={1} width="100%">
      {showTabs || totalEntries > maxVisible ? (
        <Box justifyContent="space-between" gap={2} marginBottom={1} width="100%">
          <Box gap={2} flexShrink={1}>
            {showTabs ? (
              <>
                <Text bold color="black" backgroundColor="cyanBright">
                  {" Atividade "}
                </Text>
                <Text dimColor>[Tab] Artefatos ({artifacts.length})</Text>
              </>
            ) : (
              <Text bold dimColor>
                Atividade ao vivo
              </Text>
            )}
          </Box>
          {totalEntries > 0 ? (
            <Box flexShrink={0}>
              <Text dimColor>
                {startIdx + 1}-{endIdx} / {totalEntries}
                {clampedOffset > 0 ? " (pausado ▲▼)" : " ▲▼"}
              </Text>
            </Box>
          ) : null}
        </Box>
      ) : null}

      {visible.length === 0 && !streamingText ? (
        <Text dimColor>Aguardando eventos do workflow...</Text>
      ) : (
        visible.map((entry) => {
          const vis = entryVisual(entry.kind);
          const tag = entry.label.slice(0, 12).padEnd(11);
          return (
            <Box key={entry.id} justifyContent="space-between" gap={2} width="100%">
              <Box flexShrink={1}>
                <Text wrap="truncate-end">
                  <Text color={vis.color}>{`${vis.icon}  `}</Text>
                  <Text color={vis.color} bold>
                    {tag}
                  </Text>{" "}
                  <Text color={entry.kind === "intervention" ? "magenta" : entry.kind === "error" ? "red" : "white"}>
                    {entry.detail.replace(/\s+/g, " ")}
                  </Text>
                </Text>
              </Box>
              {entry.meta ? (
                <Box flexShrink={1}>
                  <Text dimColor wrap="truncate-end">{entry.meta.replace(/\s+/g, " ")}</Text>
                </Box>
              ) : null}
            </Box>
          );
        })
      )}

      {streamingText && streamRows > 0 ? (
        <Box flexDirection="column" flexShrink={0} paddingLeft={2}>
          {streamRows > 1 && <Text color="cyan" bold wrap="truncate-end">
            {activeAgent ? `▸ ${activeAgent} (ao vivo)` : "▸ Ao vivo"}
          </Text>}
          <Text color="white" wrap="truncate-start">{`${streamingText.slice(-500).replace(/\s+/g, " ")}▌`}</Text>
        </Box>
      ) : null}
    </Box>
  );
};
