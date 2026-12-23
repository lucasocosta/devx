import React from "react";
import { Box } from "ink";
import { Text } from "./Text.js";
import type { FeedRow } from "../feed-model.js";
import type { StageStatus } from "../../core/types.js";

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
  paths?: string[];
}

export interface ActivityFeedProps {
  rows: FeedRow[];
  selectedRowId?: string;
  streamingText: string;
  activeAgent?: string;
  spinnerFrame?: string;
  artifacts?: StageArtifactItem[];
  activeTab?: "feed" | "artifacts";
  scrollOffset?: number;
  maxVisible?: number;
  streamRows?: number;
}

function eventVisual(kind: "info" | "decision" | "intervention" | "error"): { icon: string; color: string } {
  switch (kind) {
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

function stageIconVisual(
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

export function feedTabLabels(tab: "feed" | "artifacts", count: number) {
  return tab === "feed" ? [" Atividade ", `[Tab] Artefatos (${count})`] : ["[Tab] Atividade", ` Artefatos (${count}) `];
}

export const ActivityFeed: React.FC<ActivityFeedProps> = ({
  rows,
  selectedRowId,
  streamingText,
  activeAgent,
  spinnerFrame = "⠋",
  artifacts = [],
  activeTab = "feed",
  scrollOffset = 0,
  maxVisible = 12,
  streamRows = 2,
}) => {
  const labels = feedTabLabels(activeTab, artifacts.length);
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
        const pathSuffix = art.paths && art.paths.length > 0 ? ` · ${art.paths.join(", ")}` : "";
        allLines.push({
          key: `h-${art.stageId}-${art.attempt}`,
          text: `━━ ${art.stageTitle} (${art.agentId}${art.attempt ? `, tentativa #${art.attempt}` : ""})${pathSuffix} ━━`,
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
            <Text dimColor>{labels[0]}</Text>
            <Text bold color="black" backgroundColor="cyanBright">
              {labels[1]}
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

  // Feed mode: scrollOffset counts rows scrolled UP from the bottom (0 = pinned to latest)
  const totalRows = rows.length;
  const maxOffset = Math.max(0, totalRows - maxVisible);
  const clampedOffset = Math.min(Math.max(0, scrollOffset), maxOffset);
  const endIdx = totalRows - clampedOffset;
  const startIdx = Math.max(0, endIdx - maxVisible);
  const visible = rows.slice(startIdx, endIdx);

  return (
    <Box flexDirection="column" flexGrow={1} overflow="hidden" marginTop={1} paddingX={1} width="100%">
      {/* Always render header bar so row coordinates remain stable for mouse hit-testing */}
      <Box justifyContent="space-between" gap={2} marginBottom={1} width="100%">
        <Box gap={2} flexShrink={1}>
          {showTabs ? (
            <>
              <Text bold color="black" backgroundColor="cyanBright">
                {labels[0]}
              </Text>
              <Text dimColor>{labels[1]}</Text>
            </>
          ) : (
            <Text bold dimColor>
              Atividade por agente
            </Text>
          )}
        </Box>
        <Box flexShrink={0}>
          <Text dimColor>
            {totalRows > 0
              ? `${startIdx + 1}-${endIdx} / ${totalRows}${clampedOffset > 0 ? ` (pausado · ↓ ${clampedOffset} · End)` : " ▲▼"}`
              : "aguardando..."}
          </Text>
        </Box>
      </Box>

      {visible.length === 0 && !streamingText ? (
        <Text dimColor>Aguardando eventos do workflow...</Text>
      ) : (
        visible.map((row) => {
          const isSelected = Boolean(selectedRowId && row.id === selectedRowId);

          if (row.kind === "stage") {
            const vis = stageIconVisual(row.stage.status, spinnerFrame);
            const arrow = row.expanded ? "▾" : "▸";
            const attemptTag = row.stage.attempt > 1 ? ` #${row.stage.attempt}` : "";
            return (
              <Box key={row.id} justifyContent="space-between" gap={2} width="100%">
                <Box flexShrink={1}>
                  <Text wrap="truncate-end">
                    <Text color={isSelected ? "cyan" : "gray"} bold={isSelected}>
                      {isSelected ? "❯ " : "  "}
                    </Text>
                    <Text color={isSelected ? "cyan" : "gray"}>{`${arrow} `}</Text>
                    <Text color={vis.color} bold>
                      {`${vis.icon} `}
                    </Text>
                    <Text bold={isSelected || row.stage.status === "running"} color="white">
                      {row.stage.stageTitle}
                    </Text>
                    <Text color="cyan">{` · ${row.stage.agentId}${attemptTag}`}</Text>
                    <Text dimColor>{`  ${row.summaryText}`}</Text>
                  </Text>
                </Box>
                <Box flexShrink={0} gap={1}>
                  {row.badgeText ? (
                    <Text color={row.badgeColor} bold={row.badgeColor === "red" || row.badgeColor === "yellow"}>
                      {row.badgeText}
                    </Text>
                  ) : null}
                  {row.durationText ? (
                    <Text dimColor>{row.durationText.padStart(5)}</Text>
                  ) : null}
                </Box>
              </Box>
            );
          }

          if (row.kind === "live_tool") {
            return (
              <Box key={row.id} width="100%">
                <Text wrap="truncate-end">
                  <Text dimColor>{"      └ "}</Text>
                  <Text color="cyan">{`${spinnerFrame} ${row.text.replace(/\s+/g, " ")}`}</Text>
                </Text>
              </Box>
            );
          }

          if (row.kind === "stage_summary") {
            return (
              <Box key={row.id} width="100%">
                <Text wrap="truncate-end">
                  <Text dimColor>{"      └ "}</Text>
                  <Text color={row.isError ? "red" : undefined} dimColor={!row.isError}>
                    {row.text.replace(/\s+/g, " ")}
                  </Text>
                </Text>
              </Box>
            );
          }

          if (row.kind === "tool") {
            const statusIcon =
              row.tool.status === "running"
                ? spinnerFrame
                : row.tool.status === "error"
                  ? "✗"
                  : "✓";
            const statusColor =
              row.tool.status === "running"
                ? "cyan"
                : row.tool.status === "error"
                  ? "red"
                  : "green";
            return (
              <Box key={row.id} justifyContent="space-between" gap={2} width="100%">
                <Box flexShrink={1}>
                  <Text wrap="truncate-end">
                    <Text color={isSelected ? "cyan" : "gray"} bold={isSelected}>
                      {isSelected ? "    ❯ " : "      "}
                    </Text>
                    <Text color={statusColor} bold={row.tool.status === "error"}>
                      {`${statusIcon} `}
                    </Text>
                    <Text color={row.tool.status === "error" ? "red" : "blue"} bold={isSelected}>
                      {row.verb.padEnd(10)}
                    </Text>{" "}
                    <Text color={row.tool.status === "error" ? "red" : "white"} bold={isSelected}>
                      {row.target.replace(/\s+/g, " ")}
                    </Text>
                  </Text>
                </Box>
                {row.durationText ? (
                  <Box flexShrink={0}>
                    <Text dimColor>{row.durationText}</Text>
                  </Box>
                ) : null}
              </Box>
            );
          }

          if (row.kind === "tool_detail") {
            return (
              <Box key={row.id} width="100%">
                <Text wrap="truncate-end">
                  <Text dimColor>{"        │ "}</Text>
                  <Text color={row.isHint ? "cyan" : undefined} dimColor={!row.isHint}>
                    {row.text.replace(/\s+/g, " ")}
                  </Text>
                </Text>
              </Box>
            );
          }

          // Standalone important workflow events (approval, human intervention, completion, error)
          const vis = eventVisual(row.entryKind);
          const tag = row.label.slice(0, 12).padEnd(11);
          return (
            <Box key={row.id} justifyContent="space-between" gap={2} width="100%">
              <Box flexShrink={1}>
                <Text wrap="truncate-end">
                  <Text color={vis.color}>{`  ${vis.icon}  `}</Text>
                  <Text color={vis.color} bold>
                    {tag}
                  </Text>{" "}
                  <Text
                    color={
                      row.entryKind === "intervention"
                        ? "magenta"
                        : row.entryKind === "error"
                          ? "red"
                          : "white"
                    }
                  >
                    {row.detail.replace(/\s+/g, " ")}
                  </Text>
                </Text>
              </Box>
              {row.meta ? (
                <Box flexShrink={0}>
                  <Text dimColor wrap="truncate-end">
                    {row.meta.replace(/\s+/g, " ")}
                  </Text>
                </Box>
              ) : null}
            </Box>
          );
        })
      )}

      {streamingText && streamRows > 0 ? (
        <Box flexDirection="column" flexShrink={0} paddingLeft={2}>
          {streamRows > 1 && (
            <Text color="cyan" bold wrap="truncate-end">
              {activeAgent ? `▸ ${activeAgent} (ao vivo)` : "▸ Ao vivo"}
            </Text>
          )}
          <Text color="white" wrap="truncate-start">{`${streamingText.slice(-500).replace(/\s+/g, " ")}▌`}</Text>
        </Box>
      ) : null}
    </Box>
  );
};
