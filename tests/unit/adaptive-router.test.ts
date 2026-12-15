import { describe, expect, it } from "vitest";
import {
  WorkflowRegistry,
  classifyTaskComplexity,
  resolveDefaultDirectories,
} from "../../src/index.js";

const REPO_ROOT = process.cwd();

describe("Adaptive complexity routing", () => {
  it("classifies simple, standard, and complex tasks accurately", () => {
    expect(classifyTaskComplexity("Fix typo in login button").complexity).toBe("simple");
    expect(
      classifyTaskComplexity("Add pagination endpoint for project activity history").complexity,
    ).toBe("standard");
    expect(
      classifyTaskComplexity("Refactor sandbox architecture for Kubernetes multi-tenant isolation")
        .complexity,
    ).toBe("complex");
  });

  it("adaptively selects the matching TOML workflow based on task complexity", async () => {
    const dirs = resolveDefaultDirectories(REPO_ROOT);
    const registry = new WorkflowRegistry(dirs.workflowDirs);
    await registry.discover();

    const simplePick = await registry.selectWorkflow("Quick fix typo in README");
    expect(simplePick.workflow.id).toBe("quick-fix");
    expect(simplePick.complexity).toBe("simple");

    const featurePick = await registry.selectWorkflow(
      "Add CSV export feature to the developer dashboard",
    );
    expect(featurePick.workflow.id).toBe("feature");
    expect(featurePick.complexity).toBe("standard");

    const complexPick = await registry.selectWorkflow(
      "Migrate authentication architecture to isolated Kubernetes sandbox",
    );
    expect(complexPick.workflow.id).toBe("architecture");
    expect(complexPick.complexity).toBe("complex");
  });

  it("respects explicit workflowId and complexityOverride", async () => {
    const dirs = resolveDefaultDirectories(REPO_ROOT);
    const registry = new WorkflowRegistry(dirs.workflowDirs);
    await registry.discover();

    const forced = await registry.selectWorkflow("Fix typo", {
      workflowId: "architecture",
      complexityOverride: "complex",
    });
    expect(forced.workflow.id).toBe("architecture");
    expect(forced.complexity).toBe("complex");
  });
});
