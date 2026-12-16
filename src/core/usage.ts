import type { AiCreditsStatus, UsageMetrics } from "./types.js";

export interface UsageRecordInput {
  aiCredits?: number;
  aiCreditsStatus?: AiCreditsStatus;
  premiumCost?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  reasoningTokens?: number;
}

export function createEmptyUsageMetrics(): UsageMetrics {
  return {
    aiCredits: 0,
    aiCreditsReportedCalls: 0,
    aiCreditsStatus: "unavailable",
    premiumCost: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    reasoningTokens: 0,
    calls: 0,
  };
}

export function accumulateUsage(
  current: UsageMetrics,
  record: UsageRecordInput,
): UsageMetrics {
  const calls = current.calls + 1;
  const hasCredits =
    typeof record.aiCredits === "number" &&
    Number.isFinite(record.aiCredits) &&
    record.aiCredits >= 0 &&
    record.aiCreditsStatus !== "unavailable";

  const aiCredits = hasCredits ? current.aiCredits + record.aiCredits! : current.aiCredits;
  const aiCreditsReportedCalls = hasCredits
    ? current.aiCreditsReportedCalls + 1
    : current.aiCreditsReportedCalls;

  let aiCreditsStatus: AiCreditsStatus;
  if (aiCreditsReportedCalls === 0) {
    aiCreditsStatus = "unavailable";
  } else if (
    aiCreditsReportedCalls === calls &&
    record.aiCreditsStatus !== "partial" &&
    (current.calls === 0 || current.aiCreditsStatus === "complete")
  ) {
    aiCreditsStatus = "complete";
  } else {
    aiCreditsStatus = "partial";
  }

  const premiumCost =
    typeof record.premiumCost === "number" && Number.isFinite(record.premiumCost)
      ? current.premiumCost + record.premiumCost
      : current.premiumCost;

  return {
    aiCredits,
    aiCreditsReportedCalls,
    aiCreditsStatus,
    premiumCost,
    inputTokens: current.inputTokens + Math.max(0, Math.floor(record.inputTokens ?? 0)),
    outputTokens: current.outputTokens + Math.max(0, Math.floor(record.outputTokens ?? 0)),
    cacheReadTokens: current.cacheReadTokens + Math.max(0, Math.floor(record.cacheReadTokens ?? 0)),
    reasoningTokens: current.reasoningTokens + Math.max(0, Math.floor(record.reasoningTokens ?? 0)),
    calls,
  };
}

export function formatPtBrNumber(value: number, decimals: number): string {
  return value.toFixed(decimals).replace(".", ",");
}

export function formatAiCreditsNumber(credits: number): string {
  if (credits <= 0) return "0";
  if (credits < 0.01) return formatPtBrNumber(credits, 4);
  if (credits < 1) return formatPtBrNumber(credits, 3);
  return formatPtBrNumber(credits, 2);
}

export function formatCompactTokens(tokens: number): string {
  if (tokens < 1_000) return String(tokens);
  if (tokens < 1_000_000) return `${formatPtBrNumber(tokens / 1_000, 1)}k`;
  return `${formatPtBrNumber(tokens / 1_000_000, 2)}M`;
}

export function formatAiCreditsBadge(usage: UsageMetrics): string {
  if (usage.calls === 0) {
    return "0 AI credits";
  }
  if (usage.aiCreditsStatus === "complete" || usage.aiCreditsStatus === "partial") {
    const prefix = usage.aiCreditsStatus === "partial" ? "~" : "";
    return `${prefix}${formatAiCreditsNumber(usage.aiCredits)} AI credits`;
  }
  const totalTokens = usage.inputTokens + usage.outputTokens;
  if (usage.premiumCost > 0) {
    const reqPart = `${formatPtBrNumber(usage.premiumCost, 2)}x req`;
    return totalTokens > 0 ? `${reqPart} · ${formatCompactTokens(totalTokens)} tok` : reqPart;
  }
  if (totalTokens > 0) {
    return `${formatCompactTokens(totalTokens)} tok`;
  }
  return "0 AI credits";
}

export function formatUsageDetails(usage: UsageMetrics): string {
  const creditsLabel = formatAiCreditsBadge(usage);
  const totalTokens = usage.inputTokens + usage.outputTokens;
  const parts = [
    creditsLabel,
    `${usage.calls} ${usage.calls === 1 ? "chamada" : "chamadas"}`,
    `entrada ${formatCompactTokens(usage.inputTokens)}`,
    `saída ${formatCompactTokens(usage.outputTokens)}`,
  ];
  if (usage.cacheReadTokens > 0) {
    parts.push(`cache ${formatCompactTokens(usage.cacheReadTokens)}`);
  }
  if (usage.reasoningTokens > 0) {
    parts.push(`raciocínio ${formatCompactTokens(usage.reasoningTokens)}`);
  }
  if (usage.aiCreditsStatus === "unavailable" && totalTokens > 0 && usage.premiumCost === 0) {
    parts.push("AI credits não informados pelo provedor");
  }
  return parts.join(" · ");
}
