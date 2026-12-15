import React from "react";
import { render } from "ink-testing-library";
import { describe, expect, it } from "vitest";
import { MockAgentRuntime, createHarness, type WorkflowRunState } from "../../src/index.js";
import { HarnessApp } from "../../src/tui/App.js";

async function waitForFrame(
  getFrame: () => string | undefined,
  predicate: (frame: string) => boolean,
  timeoutMs = 3000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const frame = getFrame() ?? "";
    if (predicate(frame)) return frame;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out waiting for TUI frame. Last frame:\n${getFrame() ?? "(empty)"}`);
}

describe("Ink + React TUI interactive harness tests", () => {
  it("renders live workflow progress, on-demand loaded skills, and handles interactive revise -> approve gates", async () => {
    const runtime = new MockAgentRuntime({
      scripts: {
        "plan#1": {
          output: "Initial draft plan without edge-case tests.",
        },
        "plan#2": {
          output: "Revised plan including Vitest edge-case tests.",
        },
        implement: {
          output: "Implemented feature cleanly.",
        },
        test: {
          output: "All Vitest checks passed.",
        },
        review: {
          output: "Review passed.",
        },
      },
    });

    const harness = createHarness({
      workingDirectory: process.cwd(),
      runtime,
    });

    let completedState: WorkflowRunState | undefined;

    const app = render(
      <HarnessApp
        engine={harness.engine}
        runOptions={{
          task: "Add export feature to dashboard",
          workingDirectory: process.cwd(),
          workflowId: "feature",
        }}
        runtimeName={harness.runtime.name}
        sandboxKind={harness.sandbox.kind}
        onComplete={(state) => {
          completedState = state;
        }}
      />,
    );

    try {
      // 1. Wait for Plan approval gate to appear
      const planGateFrame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("Approval Gate: Analyze & Plan (attempt 1)"),
      );
      expect(planGateFrame).toContain("Feature Delivery");
      expect(planGateFrame).toContain("repo-analysis");
      expect(planGateFrame).toContain("implementation-planning");

      // 2. Developer presses 'r' to request revision with feedback
      app.stdin.write("r");
      await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("Revision feedback"),
      );
      app.stdin.write("Add edge-case tests");
      await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("Add edge-case tests"),
      );
      app.stdin.write("\r");

      // 3. Plan re-runs (attempt 2) and asks for approval again
      await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("Approval Gate: Analyze & Plan (attempt 2)"),
      );

      // 4. Developer presses 'a' to approve plan
      app.stdin.write("a");

      // 5. Wait for final Code Review approval gate
      const reviewGateFrame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("Approval Gate: Code Review"),
      );
      expect(reviewGateFrame).toContain("typescript-engineering");
      expect(reviewGateFrame).toContain("automated-testing");
      expect(reviewGateFrame).toContain("code-review");

      // 6. Developer presses 'a' to approve final review
      app.stdin.write("a");

      // 7. Wait for workflow completion frame
      const doneFrame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("[COMPLETED]"),
      );
      expect(doneFrame).toContain("Finished with status: completed");
      expect(completedState?.status).toBe("completed");
      expect(completedState?.artifacts["plan"]).toContain("Revised plan");
    } finally {
      app.unmount();
    }
  });

  it("opens straight into interactive task composer when launched with no initial task", async () => {
    const runtime = new MockAgentRuntime({
      scripts: {
        implement: { output: "Fixed README typo cleanly." },
        test: { output: "All tests pass." },
        review: { output: "Approved." },
      },
    });

    const harness = createHarness({
      workingDirectory: process.cwd(),
      runtime,
    });

    await Promise.all([
      harness.workflowRegistry.discover(),
      harness.agentRegistry.discover(),
      harness.skillRegistry.discover(),
    ]);

    let completedState: WorkflowRunState | undefined;

    const app = render(
      <HarnessApp
        engine={harness.engine}
        runOptions={{
          workingDirectory: process.cwd(),
        }}
        runtimeName={harness.runtime.name}
        sandboxKind={harness.sandbox.kind}
        availableWorkflows={harness.workflowRegistry.list().map((w) => ({
          id: w.id,
          name: w.name,
          complexities: w.routing.complexities,
          stageCount: w.stages.length,
        }))}
        availableAgentsCount={harness.agentRegistry.listAvailableIds().length}
        availableSkillsCount={harness.skillRegistry.listAvailableIds().length}
        interactiveLoop={true}
        onComplete={(state) => {
          completedState = state;
        }}
      />,
    );

    try {
      const composeFrame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("Descreva a tarefa em linguagem natural"),
      );
      expect(composeFrame).toContain("0 carregados em memória");

      // Wait one tick for Ink's mount useEffect(useInput) to attach to stdin.
      await new Promise((r) => setTimeout(r, 25));

      // Type task directly inside TUI and verify live adaptive preview
      app.stdin.write("Fix typo in README");
      const previewFrame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("Fix typo in README") && f.includes("complexidade detectada: simple"),
      );
      expect(previewFrame).toContain("auto");

      // Press Enter to launch workflow inside TUI
      app.stdin.write("\r");

      // Approve quick-fix review gate
      await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("Approval Gate: Final Check"),
      );
      app.stdin.write("a");

      const doneFrame = await waitForFrame(
        () => app.lastFrame(),
        (f) => f.includes("Press [n] for a new task or [q] to quit."),
      );
      expect(doneFrame).toContain("[COMPLETED]");
      expect(completedState?.workflowId).toBe("quick-fix");
    } finally {
      app.unmount();
    }
  });
});
