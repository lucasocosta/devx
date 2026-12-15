import { describe, expect, it } from "vitest";
import { CopilotSdkRuntime, createHarness } from "../../src/index.js";

const LIVE_ENABLED = process.env["DEVX_LIVE_TESTS"] === "1";

describe.skipIf(!LIVE_ENABLED)("Live Microsoft Copilot SDK 2.0 smoke test (opt-in)", () => {
  it(
    "executes a single lightweight workflow stage against real Copilot SDK 2.0",
    async () => {
      const runtime = new CopilotSdkRuntime({
        stageTimeoutMs: 45_000,
      });

      const harness = createHarness({
        workingDirectory: process.cwd(),
        runtime,
      });

      const state = await harness.engine.run({
        task: "Reply with exactly OK without modifying any files.",
        workflowId: "quick-fix",
        workingDirectory: process.cwd(),
        autoApprove: true,
        maxTotalSteps: 1,
      });

      expect(state.stageResults.length).toBe(1);
      expect(state.stageResults[0]?.output.length).toBeGreaterThan(0);
    },
    60_000,
  );
});
