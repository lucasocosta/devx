import { sanitizeTerminalDiffText } from "../../sandbox/git-worktree-sandbox.js";
import { formatAttachmentBadge } from "../../core/attachments.js";
import { complexityLabels } from "../../core/labels.js";
import { formatAiCreditsBadgeWithBudget } from "../../core/usage.js";
import React from "react";
import { Box, Text } from "ink";
import type { RunBudget, TaskComplexity, UsageMetrics } from "../../core/types.js";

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
  usage?: UsageMetrics;
  budget?: RunBudget;
  attachmentsCount?: number;
  worktreeBranch?: string;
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
  usage,
  budget,
  attachmentsCount = 0,
  worktreeBranch,
}) => {
  const badge = statusDisplay(status);
  const showTimer = typeof elapsedSeconds === "number" && status !== "idle";
  const creditsLabel = usage ? formatAiCreditsBadgeWithBudget(usage, budget) : undefined;
  const attachmentBadge = formatAttachmentBadge(attachmentsCount);

  return (
    <Box flexDirection="column" flexShrink={0} width="100%">
      <Box justifyContent="space-between" gap={2} width="100%">
        <Box flexShrink={1}>
          <Text wrap="truncate-end">
            <Text bold color="cyan">
              ◆ devx
            </Text>
            <Text dimColor> · </Text>
            <Text bold color="white">
              {workflowName}
            </Text>
            {complexity ? (
              <Text color="magenta"> ({complexityLabels[complexity]})</Text>
            ) : workflowId && workflowId !== "auto" ? (
              <Text dimColor> ({workflowId})</Text>
            ) : null}
            <Text dimColor> · </Text>
            <Text color="blue">{runtimeName}</Text>
            {modelName ? (
              <>
                <Text dimColor> · </Text>
                <Text color="magenta">
                  {modelName}
                  {reasoningEffort ? ` (${reasoningEffort})` : ""}
                </Text>
              </>
            ) : null}
            {worktreeBranch ? (
              <>
                <Text dimColor> · </Text>
                <Text color="green" bold>
                  wt:{sanitizeTerminalDiffText(worktreeBranch)}
                </Text>
              </>
            ) : (
              <Text dimColor>/{sandboxKind}</Text>
            )}
          </Text>
        </Box>
        <Box flexShrink={0} gap={2}>
          {attachmentBadge ? (
            <Text color="cyan" bold>
              {attachmentBadge}
            </Text>
          ) : null}
          {creditsLabel ? (
            <Text color="yellow" bold>
              ⚡ {creditsLabel}
            </Text>
          ) : null}
          <Text bold color={badge.color}>
            {badge.icon} {badge.label}
            {showTimer ? ` · ${formatDuration(elapsedSeconds)}` : ""}
          </Text>
        </Box>
      </Box>
      <Box width="100%">
        <Text dimColor wrap="truncate-end">
          Tarefa: {task.replace(/\s+/g, " ")}
        </Text>
      </Box>
    </Box>
  );
};
