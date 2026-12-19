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

    // Sem invocações opcionais, apenas as duas skills obrigatórias de quick-fix são lidas.
    expect(skillRegistry.getLoadedIds()).toEqual([
      "automated-testing",
      "code-review",
    ]);
    expect(skillRegistry.getLoadedIds()).not.toContain("typescript-engineering");
    expect(skillRegistry.getLoadedIds()).not.toContain("repo-analysis");
    expect(skillRegistry.getLoadedIds()).not.toContain("implementation-planning");
    expect(skillRegistry.getLoadedIds()).not.toContain("security-audit");
    expect(skillRegistry.getDiskBodyReadCount()).toBe(2);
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

describe("Agnosticismo de stack e rigor de verificação nos ativos embutidos", () => {
  it("nenhum workflow embutido exige typescript-engineering como skill obrigatória", async () => {
    const dirs = resolveDefaultDirectories(REPO_ROOT);
    const workflowRegistry = new WorkflowRegistry(dirs.workflowDirs);
    await workflowRegistry.discover();

    for (const wf of workflowRegistry.list()) {
      for (const stage of wf.stages) {
        expect(stage.skills ?? []).not.toContain("typescript-engineering");
      }
    }

    for (const id of ["sdd", "feature", "architecture", "quick-fix"]) {
      const wf = workflowRegistry.get(id);
      const implementStage = wf?.stages.find((s) => s.id === "implement");
      expect(implementStage?.optional_skills ?? []).toContain("typescript-engineering");
    }
  });

  it("skills embutidas não vazam detalhes internos do repositório devx", async () => {
    const dirs = resolveDefaultDirectories(REPO_ROOT);
    const skillRegistry = new SkillRegistry(dirs.skillDirs);
    await skillRegistry.discover();

    const forbidden = [
      "MockAgentRuntime",
      "RecordReplayRuntime",
      "DEVX_LIVE_TESTS",
      "ink-testing-library",
      "TOML",
      "sandbox",
    ];
    for (const skillId of [
      "automated-testing", "code-review", "repo-analysis", "security-audit",
      "spec-writing", "implementation-planning", "typescript-engineering",
    ]) {
      const skill = await skillRegistry.loadSkill(skillId, {
        stageId: "audit",
        trigger: "stage-required",
      });
      for (const token of forbidden) {
        expect(skill.rawContent, skillId).not.toContain(token);
      }
    }
  });

  it("tester e verify-and-test exigem verificação independente além de resumo e nomes de testes", async () => {
    const dirs = resolveDefaultDirectories(REPO_ROOT);
    const agentRegistry = new AgentRegistry(dirs.agentDirs);
    const workflowRegistry = new WorkflowRegistry(dirs.workflowDirs);
    await Promise.all([agentRegistry.discover(), workflowRegistry.discover()]);

    const tester = await agentRegistry.loadAgent("tester", {
      stageId: "test",
      trigger: "stage-required",
    });
    const reviewer = await agentRegistry.loadAgent("reviewer", {
      stageId: "review",
      trigger: "stage-required",
    });
    expect(reviewer.tools).toEqual(["view", "grep", "glob"]);
    expect(reviewer.prompt).toContain("sem acesso a shell");

    const verifyWf = workflowRegistry.get("verify-and-test");
    const testStage = verifyWf?.stages.find((s) => s.id === "test");
    for (const prompt of [tester.prompt, testStage?.prompt_template]) {
      for (const termo of ["asserções", "build", "smoke test", "STATUS: PASS", "STATUS: FAIL", "bloqueada"]) {
        expect(prompt).toContain(termo);
      }
    }
  });
});
