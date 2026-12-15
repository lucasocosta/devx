import { describe, expect, it } from "vitest";
import {
  MockAgentRuntime,
  createHarness,
  type GateDecision,
  type HumanApprovalRequest,
} from "../../src/index.js";

const REPO_ROOT = process.cwd();

describe("WorkflowEngine full orchestration flows", () => {
  it("runs adaptive feature workflow with plan revision loop, test failure -> dev fix loop, and final approval", async () => {
    let sawRevisionFeedbackInPlan = false;
    let sawTestFailureInImplement = false;

    const runtime = new MockAgentRuntime({
      scripts: {
        "plan#1": {
          output: "Plan v1: Add export button without tests.",
          tools: [{ name: "glob", argsSummary: "src/**/*.ts" }],
        },
        "plan#2": (req) => {
          sawRevisionFeedbackInPlan = req.prompt.includes("Add fast Vitest tests");
          return {
            output: "Plan v2: Add export service + fast Vitest unit tests.",
          };
        },
        "implement#1": {
          output: "Implemented export service (missing edge case).",
        },
        "test#1": {
          status: "failed",
          error: "Expected empty CSV to include header row",
          output: "STATUS: FAIL - empty CSV edge case failed",
        },
        "implement#2": (req) => {
          sawTestFailureInImplement = req.prompt.includes("Expected empty CSV");
          return {
            output: "Fixed empty CSV header handling.",
          };
        },
        "test#2": {
          status: "passed",
          output: "STATUS: PASS - 14/14 tests passed in 180ms",
        },
        "review#1": {
          output: "LGTM: clean types, edge case covered, fast tests.",
          invokeSkills: ["security-audit"],
        },
      },
    });

    const harness = createHarness({
      workingDirectory: REPO_ROOT,
      runtime,
    });

    const gateHistory: string[] = [];
    const approvalHandler = (req: HumanApprovalRequest): GateDecision => {
      gateHistory.push(`${req.stageId}#${req.attempt}`);
      if (req.stageId === "plan" && req.attempt === 1) {
        return { action: "revise", feedback: "Add fast Vitest tests to the plan." };
      }
      return { action: "approve" };
    };

    const state = await harness.engine.run({
      task: "Add CSV export feature to reports module",
      workingDirectory: REPO_ROOT,
      approvalHandler,
    });

    expect(state.workflowId).toBe("feature");
    expect(state.complexity).toBe("standard");
    expect(state.status).toBe("completed");
    expect(sawRevisionFeedbackInPlan).toBe(true);
    expect(sawTestFailureInImplement).toBe(true);
    expect(gateHistory).toEqual(["plan#1", "plan#2", "review#1"]);
    expect(state.artifacts["plan"]).toContain("Plan v2");
    expect(state.artifacts["test_report"]).toContain("14/14 tests passed");
    expect(state.stageResults.map((r) => `${r.stageId}#${r.attempt}:${r.status}`)).toEqual([
      "plan#1:passed",
      "plan#2:passed",
      "implement#1:passed",
      "test#1:failed",
      "implement#2:passed",
      "test#2:passed",
      "review#1:passed",
    ]);

    // Optional skill `security-audit` was loaded on demand ONLY during review!
    expect(
      state.loadHistory.some(
        (e) => e.kind === "skill" && e.id === "security-audit" && e.stageId === "review",
      ),
    ).toBe(true);
  });

  it("injects developer mid-run interventions into subsequent stage prompts", async () => {
    let sawIntervention = false;
    const runtime = new MockAgentRuntime({
      scripts: {
        implement: (req) => {
          sawIntervention = req.prompt.includes("Use node:path for Windows compatibility");
          return { output: "Implemented with Windows-safe path handling." };
        },
      },
    });

    const harness = createHarness({
      workingDirectory: REPO_ROOT,
      runtime,
    });

    harness.engine.intervene("Use node:path for Windows compatibility");

    const state = await harness.engine.run({
      task: "Fix typo in logger path",
      workflowId: "quick-fix",
      workingDirectory: REPO_ROOT,
      autoApprove: true,
    });

    expect(state.status).toBe("completed");
    expect(sawIntervention).toBe(true);
  });

  it("aborts cleanly at the plan approval gate without loading downstream agents or skills", async () => {
    const runtime = new MockAgentRuntime();
    const harness = createHarness({
      workingDirectory: REPO_ROOT,
      runtime,
    });

    const state = await harness.engine.run({
      task: "Add user notifications feature",
      workflowId: "feature",
      workingDirectory: REPO_ROOT,
      approvalHandler: () => ({ action: "abort", feedback: "Scope changed" }),
    });

    expect(state.status).toBe("aborted");
    // Only planner + its skills were loaded; developer/tester/reviewer were NEVER loaded!
    expect(harness.agentRegistry.getLoadedIds()).toEqual(["planner"]);
    expect(harness.skillRegistry.getLoadedIds()).toEqual([
      "implementation-planning",
      "repo-analysis",
    ]);
  });
});
