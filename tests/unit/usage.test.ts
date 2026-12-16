import { describe, expect, it } from "vitest";
import {
  accumulateUsage,
  createEmptyUsageMetrics,
  formatAiCreditsBadge,
  formatUsageDetails,
} from "../../src/index.js";

describe("AI Credits & Usage metrics tracking", () => {
  it("accumulates AI credits across calls and formats complete, partial, and fallback badges", () => {
    let usage = createEmptyUsageMetrics();
    expect(formatAiCreditsBadge(usage)).toBe("0 AI credits");

    usage = accumulateUsage(usage, {
      aiCredits: 0.0125,
      aiCreditsStatus: "complete",
      inputTokens: 1200,
      outputTokens: 300,
      cacheReadTokens: 400,
      reasoningTokens: 150,
    });
    expect(usage.aiCreditsStatus).toBe("complete");
    expect(formatAiCreditsBadge(usage)).toBe("0,013 AI credits");

    // Partial call (no AI credits returned on second call)
    usage = accumulateUsage(usage, {
      aiCreditsStatus: "unavailable",
      inputTokens: 800,
      outputTokens: 200,
    });
    expect(usage.aiCreditsStatus).toBe("partial");
    expect(formatAiCreditsBadge(usage)).toBe("~0,013 AI credits");
    expect(formatUsageDetails(usage)).toContain("2 chamadas");
    expect(formatUsageDetails(usage)).toContain("entrada 2,0k");
    expect(formatUsageDetails(usage)).toContain("saída 500");
    expect(formatUsageDetails(usage)).toContain("cache 400");
    expect(formatUsageDetails(usage)).toContain("raciocínio 150");
  });

  it("falls back gracefully to premium request multiplier or token count when AI credits are unavailable", () => {
    const premiumOnly = accumulateUsage(createEmptyUsageMetrics(), {
      aiCreditsStatus: "unavailable",
      premiumCost: 1.5,
      inputTokens: 4000,
      outputTokens: 1200,
    });
    expect(formatAiCreditsBadge(premiumOnly)).toBe("1,50x req · 5,2k tok");

    const tokensOnly = accumulateUsage(createEmptyUsageMetrics(), {
      aiCreditsStatus: "unavailable",
      inputTokens: 900,
      outputTokens: 300,
    });
    expect(formatAiCreditsBadge(tokensOnly)).toBe("1,2k tok");
  });
});

it("distingue zero informado, subtotal, valores ausentes e créditos muito pequenos", () => {
  const empty = createEmptyUsageMetrics();
  expect(formatAiCreditsBadge(accumulateUsage(empty, { aiCredits: 0, premiumCost: 2 }))).toBe("0 AI credits");
  expect(formatAiCreditsBadge(accumulateUsage(empty, { aiCredits: 0, aiCreditsStatus: "unavailable" }))).toBe("AI credits indisponíveis");
  expect(formatAiCreditsBadge(accumulateUsage(empty, { aiCredits: 1e-9 }))).toBe("<0,0001 AI credits");
  const partial = accumulateUsage(empty, { aiCredits: 0, aiCreditsStatus: "partial" });
  expect(formatAiCreditsBadge(accumulateUsage(partial, { aiCredits: 1 }))).toBe("~1,00 AI credits");
});

it("descarta métricas inválidas e mantém o resumo finito e compacto", () => {
  const usage = accumulateUsage(createEmptyUsageMetrics(), {
    aiCredits: -1, premiumCost: -2, inputTokens: NaN, outputTokens: Infinity,
    reasoningTokens: -5, cacheReadTokens: 1.9,
  });
  expect(usage).toMatchObject({ aiCreditsStatus: "unavailable", premiumCost: 0, inputTokens: 0,
    outputTokens: 0, reasoningTokens: 0, cacheReadTokens: 1 });
  const huge = accumulateUsage(usage, { premiumCost: 1e20, inputTokens: Number.MAX_VALUE, outputTokens: Number.MAX_VALUE });
  expect(formatUsageDetails(huge)).not.toMatch(/NaN|Infinity/);
  expect(formatAiCreditsBadge(huge).length).toBeLessThan(40);
});
