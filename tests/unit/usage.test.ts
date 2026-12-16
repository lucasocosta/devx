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
