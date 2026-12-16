import { describe, expect, it } from "vitest";
import {
  AgentRegistry,
  MockAgentRuntime,
  SkillRegistry,
  WorkflowEngine,
  WorkflowRegistry,
  resolveDefaultDirectories,
} from "../../src/index.js";

const REPO_ROOT = process.cwd();

describe("On-demand (lazy) loading of agents and skills", () => {
  it("reads ZERO agent TOMLs and ZERO skill bodies during discovery and reference validation", async () => {
    const dirs = resolveDefaultDirectories(REPO_ROOT);
    const workflowRegistry = new WorkflowRegistry(dirs.workflowDirs);
    const agentRegistry = new AgentRegistry(dirs.agentDirs);
    const skillRegistry = new SkillRegistry(dirs.skillDirs);

    await Promise.all([
      workflowRegistry.discover(),
      agentRegistry.discover(),
      skillRegistry.discover(),
    ]);

    expect(agentRegistry.listAvailableIds().length).toBeGreaterThanOrEqual(5);
    expect(skillRegistry.listAvailableIds().length).toBeGreaterThanOrEqual(6);

    for (const wf of workflowRegistry.list()) {
      const check = await workflowRegistry.validateReferences(wf, agentRegistry, skillRegistry);
      expect(check.valid).toBe(true);
    }

    // Strict laziness guarantee: nothing parsed or read eagerly!
    expect(agentRegistry.getDiskReadCount()).toBe(0);
    expect(agentRegistry.getLoadedIds()).toEqual([]);
    expect(skillRegistry.getDiskBodyReadCount()).toBe(0);
    expect(skillRegistry.getLoadedIds()).toEqual([]);
  });

  it("loads ONLY the agents and required skills used by executed workflow stages", async () => {
    const dirs = resolveDefaultDirectories(REPO_ROOT);
    const workflowRegistry = new WorkflowRegistry(dirs.workflowDirs);
    const agentRegistry = new AgentRegistry(dirs.agentDirs);
    const skillRegistry = new SkillRegistry(dirs.skillDirs);
    const runtime = new MockAgentRuntime();

    const engine = new WorkflowEngine({
      workflowRegistry,
      agentRegistry,
      skillRegistry,
      runtime,
    });

    const state = await engine.run({
      task: "Fix typo in README",
      workflowId: "quick-fix",
      workingDirectory: REPO_ROOT,
      autoApprove: true,
    });

    expect(state.status).toBe("completed");

    // quick-fix only uses developer, tester, reviewer — planner & architect must NEVER be loaded!
    expect(agentRegistry.getLoadedIds()).toEqual(["developer", "reviewer", "tester"]);
    expect(agentRegistry.getLoadedIds()).not.toContain("planner");
    expect(agentRegistry.getLoadedIds()).not.toContain("architect");
    expect(agentRegistry.getDiskReadCount()).toBe(3);

    // quick-fix requires typescript-engineering, automated-testing, code-review.
    // Optional skill repo-analysis was NOT invoked, and implementation-planning / security-audit were never needed!
    expect(skillRegistry.getLoadedIds()).toEqual([
      "automated-testing",
      "code-review",
      "typescript-engineering",
    ]);
    expect(skillRegistry.getLoadedIds()).not.toContain("repo-analysis");
    expect(skillRegistry.getLoadedIds()).not.toContain("implementation-planning");
    expect(skillRegistry.getLoadedIds()).not.toContain("security-audit");
    expect(skillRegistry.getDiskBodyReadCount()).toBe(3);
  });

  it("loads optional skills on demand via Copilot SDK SkillProvider ONLY when invoked, and blocks out-of-scope skills", async () => {
    const dirs = resolveDefaultDirectories(REPO_ROOT);
    const workflowRegistry = new WorkflowRegistry(dirs.workflowDirs);
    const agentRegistry = new AgentRegistry(dirs.agentDirs);
    const skillRegistry = new SkillRegistry(dirs.skillDirs);

    let outOfScopeResult: string | null | undefined = "not-checked";
    let listedDescriptorNames: string[] = [];

    const runtime = new MockAgentRuntime({
      scripts: {
        implement: async (req) => {
          const descriptors = await req.skillProvider.listSkills({
            signal: new AbortController().signal,
          });
          listedDescriptorNames = descriptors.map((d) => d.name).sort();

          // Out-of-scope skill (security-audit is NOT allowed on quick-fix.implement) must return null.
          outOfScopeResult = await req.skillProvider.readSkill("security-audit", {
            signal: new AbortController().signal,
          });

          return {
            output: "Inspected repo on demand and applied fix.",
            // Dynamically invoke optional skill `repo-analysis`!
            invokeSkills: ["repo-analysis"],
          };
        },
      },
    });

    const engine = new WorkflowEngine({
      workflowRegistry,
      agentRegistry,
      skillRegistry,
      runtime,
    });

    const state = await engine.run({
      task: "Fix typo in README",
      workflowId: "quick-fix",
      workingDirectory: REPO_ROOT,
      autoApprove: true,
    });

    expect(state.status).toBe("completed");
    expect(listedDescriptorNames).toEqual(["repo-analysis", "typescript-engineering"]);
    expect(outOfScopeResult).toBeNull();

    // repo-analysis WAS loaded dynamically on demand during implement!
    expect(skillRegistry.getLoadedIds()).toContain("repo-analysis");
    expect(skillRegistry.getLoadedIds()).not.toContain("security-audit");

    const dynamicLoad = state.loadHistory.find(
      (e) => e.kind === "skill" && e.id === "repo-analysis" && e.trigger === "runtime-on-demand",
    );
    expect(dynamicLoad).toBeDefined();
    expect(dynamicLoad?.stageId).toBe("implement");
    expect(dynamicLoad?.fromCache).toBe(false);
  });
});

it("invalida dados antigos na redescoberta sem antecipar leituras", async () => {
  const dirs = resolveDefaultDirectories(REPO_ROOT);
  const agents = new AgentRegistry(dirs.agentDirs);
  const skills = new SkillRegistry(dirs.skillDirs);
  const context = { stageId: "plan", trigger: "stage-required" } as const;
  await agents.loadAgent("planner", context);
  await skills.loadSkill("repo-analysis", context);
  await Promise.all([agents.discover(), skills.discover()]);
  expect(agents.getLoadedIds()).toEqual([]);
  expect(skills.getLoadedIds()).toEqual([]);
  expect(agents.getDiskReadCount()).toBe(1);
  expect(skills.getDiskBodyReadCount()).toBe(1);
  await agents.loadAgent("planner", context);
  await skills.loadSkill("repo-analysis", context);
  expect(agents.getDiskReadCount()).toBe(2);
  expect(skills.getDiskBodyReadCount()).toBe(2);
});

it("compartilha leituras simultâneas da mesma skill por etapa", async () => {
  const registry = new SkillRegistry(resolveDefaultDirectories(REPO_ROOT).skillDirs);
  await registry.discover();
  for (const stageId of ["plan", "review"]) {
    const provider = registry.createScopedCopilotSkillProvider({ stageId, allowedSkillIds: ["repo-analysis"] });
    const results = await Promise.all(Array.from({ length: 5 }, () =>
      provider.readSkill("repo-analysis", { signal: new AbortController().signal })));
    expect(new Set(results).size).toBe(1);
    expect(registry.getLoadEvents().filter((e) => e.stageId === stageId)).toHaveLength(1);
  }
  expect(registry.getDiskBodyReadCount()).toBe(1);
});
