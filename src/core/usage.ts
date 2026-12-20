import type { AiCreditsStatus, RunBudget, UsageMetrics } from "./types.js";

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

function isNonNegativeFinite(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function sum(current: number, value?: number): number {
  return Math.min(Number.MAX_VALUE, (isNonNegativeFinite(current) ? current : 0) + (isNonNegativeFinite(value) ? value : 0));
}

export function accumulateUsage(
  current: UsageMetrics,
  record: UsageRecordInput,
): UsageMetrics {
  const calls = current.calls + 1;
  const hasCredits =
    isNonNegativeFinite(record.aiCredits) &&
    record.aiCreditsStatus !== "unavailable";

  const aiCredits = hasCredits ? sum(current.aiCredits, record.aiCredits) : current.aiCredits;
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

  return {
    aiCredits,
    aiCreditsReportedCalls,
    aiCreditsStatus,
    premiumCost: sum(current.premiumCost, record.premiumCost),
    inputTokens: sum(current.inputTokens, Math.floor(record.inputTokens ?? 0)),
    outputTokens: sum(current.outputTokens, Math.floor(record.outputTokens ?? 0)),
    cacheReadTokens: sum(current.cacheReadTokens, Math.floor(record.cacheReadTokens ?? 0)),
    reasoningTokens: sum(current.reasoningTokens, Math.floor(record.reasoningTokens ?? 0)),
    calls,
  };
}

export function mergeUsageMetrics(a: UsageMetrics, b: UsageMetrics): UsageMetrics {
  const calls = sum(a.calls, b.calls);
  if (calls === 0) return createEmptyUsageMetrics();
  if (a.calls === 0) return { ...b };
  if (b.calls === 0) return { ...a };

  const aiCredits = sum(a.aiCredits, b.aiCredits);
  const aiCreditsReportedCalls = sum(a.aiCreditsReportedCalls, b.aiCreditsReportedCalls);
  let aiCreditsStatus: AiCreditsStatus;
  if (aiCreditsReportedCalls === 0) {
    aiCreditsStatus = "unavailable";
  } else if (
    aiCreditsReportedCalls === calls &&
    a.aiCreditsStatus === "complete" &&
    b.aiCreditsStatus === "complete"
  ) {
    aiCreditsStatus = "complete";
  } else {
    aiCreditsStatus = "partial";
  }

  return {
    aiCredits,
    aiCreditsReportedCalls,
    aiCreditsStatus,
    premiumCost: sum(a.premiumCost, b.premiumCost),
    inputTokens: sum(a.inputTokens, b.inputTokens),
    outputTokens: sum(a.outputTokens, b.outputTokens),
    cacheReadTokens: sum(a.cacheReadTokens, b.cacheReadTokens),
    reasoningTokens: sum(a.reasoningTokens, b.reasoningTokens),
    calls,
  };
}

export function formatPtBrNumber(value: number, decimals: number): string {
  if (!isNonNegativeFinite(value)) return "0";
  if (value >= 1e9) return value.toExponential(2).replace(".", ",");
  return value.toFixed(decimals).replace(".", ",");
}

export function formatAiCreditsNumber(credits: number): string {
  if (!isNonNegativeFinite(credits) || credits === 0) return "0";
  if (credits < 0.0001) return "<0,0001";
  if (credits < 0.01) return formatPtBrNumber(credits, 4);
  if (credits < 1) return formatPtBrNumber(credits, 3);
  return formatPtBrNumber(credits, 2);
}

export function formatCompactTokens(tokens: number): string {
  if (!isNonNegativeFinite(tokens)) return "0";
  if (tokens < 1_000) return String(Math.floor(tokens));
  if (tokens >= 1e15) return formatPtBrNumber(tokens, 2);
  if (tokens < 1_000_000) return `${formatPtBrNumber(tokens / 1_000, 1)}k`;
  return `${formatPtBrNumber(tokens / 1_000_000, 2)}M`;
}

export function formatAiCreditsBadge(usage: UsageMetrics): string {
  if (usage.calls === 0) {
    return "0 AI credits";
  }
  if (isNonNegativeFinite(usage.aiCredits) && usage.aiCreditsStatus !== "unavailable") {
    const prefix = usage.aiCreditsStatus === "partial" ? "~" : "";
    return `${prefix}${formatAiCreditsNumber(usage.aiCredits)} AI credits`;
  }
  const totalTokens = sum(usage.inputTokens, usage.outputTokens);
  if (isNonNegativeFinite(usage.premiumCost) && usage.premiumCost > 0) {
    const reqPart = `${formatPtBrNumber(usage.premiumCost, 2)}x req`;
    return totalTokens > 0 ? `${reqPart} · ${formatCompactTokens(totalTokens)} tok` : reqPart;
  }
  if (totalTokens > 0) {
    return `${formatCompactTokens(totalTokens)} tok`;
  }
  return "AI credits indisponíveis";
}

export function formatUsageDetails(usage: UsageMetrics): string {
  const creditsLabel = formatAiCreditsBadge(usage);
  const calls = isNonNegativeFinite(usage.calls) ? usage.calls : 0;
  const parts = [
    creditsLabel,
    `${calls} ${calls === 1 ? "chamada" : "chamadas"}`,
    `entrada ${formatCompactTokens(usage.inputTokens)}`,
    `saída ${formatCompactTokens(usage.outputTokens)}`,
  ];
  if (usage.cacheReadTokens > 0) {
    parts.push(`cache ${formatCompactTokens(usage.cacheReadTokens)}`);
  }
  if (usage.reasoningTokens > 0) {
    parts.push(`raciocínio ${formatCompactTokens(usage.reasoningTokens)}`);
  }
  if (usage.aiCreditsStatus === "unavailable" && calls > 0 &&
      (sum(usage.inputTokens, usage.outputTokens) > 0 || sum(0, usage.premiumCost) > 0)) {
    parts.push("AI credits não informados pelo provedor");
  }
  return parts.join(" · ");
}

export function budgetUsage(usage: UsageMetrics, budget?: RunBudget): UsageMetrics {
  return budget?.previousUsage ? mergeUsageMetrics(budget.previousUsage, usage) : usage;
}

export function formatBudgetLimit(budget?: RunBudget): string | undefined {
  if (!budget) return undefined;
  const parts: string[] = [];
  if (budget.maxAiCredits !== undefined && Number.isFinite(budget.maxAiCredits) && budget.maxAiCredits > 0) {
    parts.push(`${formatAiCreditsNumber(budget.maxAiCredits)} AI credits`);
  }
  if (budget.maxCalls !== undefined && Number.isSafeInteger(budget.maxCalls) && budget.maxCalls > 0) {
    parts.push(`${budget.maxCalls} ${budget.maxCalls === 1 ? "chamada" : "chamadas"}`);
  }
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

export function formatAiCreditsBadgeWithBudget(usage: UsageMetrics, budget?: RunBudget): string {
  usage = budgetUsage(usage, budget);
  const base = formatAiCreditsBadge(usage);
  if (!budget) return base;
  const hasCreditsLimit =
    budget.maxAiCredits !== undefined && Number.isFinite(budget.maxAiCredits) && budget.maxAiCredits > 0;
  const hasCallsLimit =
    budget.maxCalls !== undefined && Number.isSafeInteger(budget.maxCalls) && budget.maxCalls > 0;
  if (!hasCreditsLimit && !hasCallsLimit) return base;

  const parts: string[] = [];
  if (hasCreditsLimit) {
    const spent =
      usage.calls === 0
        ? "0"
        : isNonNegativeFinite(usage.aiCredits) && usage.aiCreditsStatus !== "unavailable"
          ? `${usage.aiCreditsStatus === "partial" ? "~" : ""}${formatAiCreditsNumber(usage.aiCredits)}`
          : "?";
    parts.push(`${spent}/${formatAiCreditsNumber(budget.maxAiCredits!)} AI credits`);
  } else {
    parts.push(base);
  }
  if (hasCallsLimit) {
    parts.push(`${usage.calls}/${budget.maxCalls} chamadas`);
  }
  return parts.join(" · ");
}
