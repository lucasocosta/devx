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
export declare function createEmptyUsageMetrics(): UsageMetrics;
export declare function accumulateUsage(current: UsageMetrics, record: UsageRecordInput): UsageMetrics;
export declare function mergeUsageMetrics(a: UsageMetrics, b: UsageMetrics): UsageMetrics;
export declare function formatPtBrNumber(value: number, decimals: number): string;
export declare function formatAiCreditsNumber(credits: number): string;
export declare function formatCompactTokens(tokens: number): string;
export declare function formatAiCreditsBadge(usage: UsageMetrics): string;
export declare function formatUsageDetails(usage: UsageMetrics): string;
export declare function budgetUsage(usage: UsageMetrics, budget?: RunBudget): UsageMetrics;
export declare function formatBudgetLimit(budget?: RunBudget): string | undefined;
export declare function formatAiCreditsBadgeWithBudget(usage: UsageMetrics, budget?: RunBudget): string;
