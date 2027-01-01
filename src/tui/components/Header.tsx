import { sanitizeTerminalDiffText } from "../../sandbox/git-worktree-sandbox.js";
import { formatAttachmentBadge } from "../../core/attachments.js";
import { complexityLabels } from "../../core/labels.js";
import { formatAiCreditsBadgeWithBudget } from "../../core/usage.js";
import { getDevxVersion } from "../../core/version.js";
import React from "react";
import { useTerminalSize } from "../input.js";
import { Box } from "ink";
import { Text } from "./Text.js";
import type { RunBudget, TaskComplexity, UsageMetrics } from "../../core/types.js";

export interface HeaderProps {
  cliName?: string;
  appVersion?: string;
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
  autopilotEnabled?: boolean;
  /** Pulsa o badge de status quando há pedido humano pendente. */
  attentionBlink?: boolean;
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
    case "blocked":
      return { icon: "⊘", label: "BLOQUEADO", color: "yellow" };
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
  cliName = "devx",
  appVersion = getDevxVersion(),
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
  autopilotEnabled = false,
  attentionBlink = false,
}) => {
  const badge = statusDisplay(status);
  const showTimer = typeof elapsedSeconds === "number" && status !== "idle";
  const credits = usage ? formatAiCreditsBadgeWithBudget(usage, budget) : undefined;
  const { columns } = useTerminalSize();
  const creditsLabel = credits && credits.length > (columns || 80) - 47
    ? credits.replace(" AI credits", " cr.").replace(" chamadas", " cham.")
    : credits;
  const attachmentBadge = formatAttachmentBadge(attachmentsCount);
  const versionTag = appVersion && appVersion !== "?" ? `v${appVersion}` : undefined;
  const versionOnTopLine = Boolean(versionTag && (!worktreeBranch || (columns || 80) >= 115));

  return (
    <Box flexDirection="column" flexShrink={0} width="100%">
      <Box justifyContent="space-between" gap={2} width="100%" paddingRight={creditsLabel ? 1 : 0}>
        <Box flexShrink={100} minWidth={8}>
          <Text wrap="truncate-end">
            <Text bold color="cyan">
              ◆ {cliName}
            </Text>
            {versionOnTopLine ? <Text dimColor> {versionTag}</Text> : null}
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
        <Box flexShrink={1} gap={1}>
          {creditsLabel ? (
            <Text color="yellow" bold wrap="truncate-end">
              ⚡ {creditsLabel}
            </Text>
          ) : null}
          <Box flexShrink={0}>
            <Text bold color={badge.color} inverse={attentionBlink}>
              {badge.icon} {badge.label}
              {showTimer ? ` · ${formatDuration(elapsedSeconds)}` : ""}
            </Text>
          </Box>
        </Box>
      </Box>
      <Box width="100%" justifyContent="space-between" gap={1}>
        <Text dimColor wrap="truncate-end">
          Tarefa: {task.replace(/\s+/g, " ")}
        </Text>
        {attachmentBadge ? (
          <Box flexShrink={0}>
            <Text color="cyan" bold>{attachmentBadge}</Text>
          </Box>
        ) : null}
        {autopilotEnabled ? (
          <Box flexShrink={0}>
            <Text color="black" backgroundColor="yellow" bold>{" Piloto automático "}</Text>
          </Box>
        ) : null}
        {versionTag && !versionOnTopLine ? (
          <Box flexShrink={0}>
            <Text dimColor>{versionTag}</Text>
          </Box>
        ) : null}
      </Box>
    </Box>
  );
};
