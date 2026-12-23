import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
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

it("lê cada skill pelo nome anunciado, mesmo diferente da pasta, e só as permitidas", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "devx-skills-"));
  try {
    // "api" e "web" repetem um nome; "troca" usa como nome a pasta de outra skill.
    for (const [id, name] of [["regras", "regras-do-time"], ["api", "servico"], ["web", "servico"], ["troca", "regras"], ["privada", "oculta"]]) {
      await mkdir(path.join(dir, id!));
      await writeFile(path.join(dir, id!, "SKILL.md"), `---\nname: ${name}\ndescription: d\n---\nCorpo de ${id}\n`);
    }
    const registry = new SkillRegistry([dir]);
    const required = await registry.loadSkill("regras", { stageId: "s", trigger: "stage-required" });
    const signal = { signal: new AbortController().signal };
    for (const requiredSkills of [[], [required]]) {
      const provider = registry.createScopedCopilotSkillProvider({
        stageId: "s", allowedSkillIds: ["regras", "api", "web", "troca"], requiredSkills,
      });
      const read = async (name: string) => /Corpo de (.+)/.exec(await provider.readSkill(name, signal) ?? "")?.[1];
      expect(await read("regras-do-time")).toBe("regras");
      const listed = (await provider.listSkills(signal)).map((skill) => [skill.name, path.basename(skill.directory!)]);
      expect(listed).toEqual([["regras-do-time", "regras"], ["servico", "api"], ["web", "web"], ["troca", "troca"]]);
      for (const [name, folder] of listed) expect(await read(name!)).toBe(folder);
      expect(await read("regras")).toBe("regras");
      expect(await read("api")).toBe("api");
      for (const name of ["oculta", "privada", "inexistente"]) expect(await provider.readSkill(name, signal)).toBeNull();
    }
    expect(registry.getLoadEvents().filter((e) => e.trigger === "runtime-on-demand").map((e) => e.id)).toContain("api");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("propaga argumentHint, userInvocable e disableModelInvocation e garante frontmatter canônico compatível com o SDK", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "devx-skills-meta-"));
  try {
    // 1. Skill com todos os campos do SkillProviderDescriptor, campos extras futuros, descrição multiline e nome != pasta
    await mkdir(path.join(dir, "pasta-issue"));
    await writeFile(
      path.join(dir, "pasta-issue", "SKILL.md"),
      [
        "---",
        "name: jira-issue",
        "description: >-",
        "  Analisa e resume issues do Jira",
        "  com foco em critérios de aceite.",
        'argument-hint: "<chave-da-issue>"',
        "user-invocable: false",
        "disable-model-invocation: true",
        "allowed-tools:",
        "  - view",
        "  - grep",
        "future-sdk-field: valor-desconhecido",
        "license: MIT",
        "---",
        "---",
        "# Instruções da skill",
        "Use os dados da issue.",
      ].join("\n"),
    );

    // 2. Skill com frontmatter > 2 KB (acima do antigo limite fixo de 2048 bytes)
    await mkdir(path.join(dir, "grande"));
    const longPadding = "x".repeat(3000);
    await writeFile(
      path.join(dir, "grande", "SKILL.md"),
      [
        "---",
        "name: skill-grande",
        `notes: "${longPadding}"`,
        "description: Descrição depois de 3KB",
        'argument-hint: "[alvo]"',
        "---",
        "Corpo grande.",
      ].join("\n"),
    );

    // 3. Colisão de nome ignorando caixa: a segunda cai para o nome da pasta e o readSkill alinha o name:
    await mkdir(path.join(dir, "colisao-a"));
    await writeFile(path.join(dir, "colisao-a", "SKILL.md"), "---\nname: MesmoNome\ndescription: Primeira\n---\nA\n");
    await mkdir(path.join(dir, "colisao-b"));
    await writeFile(path.join(dir, "colisao-b", "SKILL.md"), "---\nname: mesmonome\ndescription: Segunda\n---\nB\n");

    const registry = new SkillRegistry([dir]);
    const provider = registry.createScopedCopilotSkillProvider({
      stageId: "s",
      allowedSkillIds: ["pasta-issue", "grande", "colisao-a", "colisao-b"],
    });
    const signal = { signal: new AbortController().signal };

    const listed = await provider.listSkills(signal);
    const byName = new Map(listed.map((d) => [d.name, d]));

    expect(byName.get("jira-issue")).toMatchObject({
      name: "jira-issue",
      description: "Analisa e resume issues do Jira com foco em critérios de aceite.",
      argumentHint: "<chave-da-issue>",
      userInvocable: false,
      disableModelInvocation: true,
      directory: path.join(dir, "pasta-issue"),
    });
    expect(byName.get("skill-grande")).toMatchObject({
      name: "skill-grande",
      description: "Descrição depois de 3KB",
      argumentHint: "[alvo]",
    });
    expect(byName.has("MesmoNome")).toBe(true);
    expect(byName.has("colisao-b")).toBe(true);

    // readSkill emite frontmatter canônico idêntico ao descritor + allowed-tools, sem campos extras/futuros
    const issueMd = await provider.readSkill("jira-issue", signal);
    expect(issueMd).toContain('name: "jira-issue"');
    expect(issueMd).toContain('description: "Analisa e resume issues do Jira com foco em critérios de aceite."');
    expect(issueMd).toContain("user-invocable: false");
    expect(issueMd).toContain("disable-model-invocation: true");
    expect(issueMd).toContain('argument-hint: "<chave-da-issue>"');
    expect(issueMd).toContain('allowed-tools: ["view", "grep"]');
    expect(issueMd).not.toContain("future-sdk-field");
    expect(issueMd).not.toContain("license:");
    expect(issueMd).toContain("---\n# Instruções da skill");

    // Na colisão, o frontmatter de readSkill usa o nome anunciado ("colisao-b"), nunca o nome conflitante ("mesmonome")
    const collidedMd = await provider.readSkill("colisao-b", signal);
    expect(collidedMd).toContain('name: "colisao-b"');
    expect(collidedMd).not.toContain('name: "mesmonome"');
    expect(collidedMd).toContain("\nB\n");

    // Lookup case-insensitive pelo nome anunciado funciona
    expect(await provider.readSkill("mesmonome", signal)).toContain('name: "MesmoNome"');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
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
