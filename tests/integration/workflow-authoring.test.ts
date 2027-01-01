import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AgentDefinitionSchema,
  createHarness,
  LocalScriptExecutor,
  GitWorktreeSandbox,
  resolveRunAttachments,
  WorkflowStore,
  AgentRegistry,
  MockAgentRuntime,
  RESERVED_BUILTIN_WORKFLOW_IDS,
  SkillRegistry,
  type StageRunRequest,
  ToolDefinitionSchema,
  WorkflowDefinitionSchema,
  WorkflowEngine,
  WorkflowRegistry,
  parseTomlString,
  resolveDefaultDirectories,
} from "../../src/index.js";

const REPO_ROOT = process.cwd();
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("Skill devx-workflow-authoring e workflow embutido workflow-author", () => {
  it("descobre e carrega a skill portátil devx-workflow-authoring com referências e exemplos TOML válidos", async () => {
    const dirs = resolveDefaultDirectories(REPO_ROOT);
    const skillRegistry = new SkillRegistry(dirs.skillDirs);
    await skillRegistry.discover();

    expect(skillRegistry.has("devx-workflow-authoring")).toBe(true);

    const skill = await skillRegistry.loadSkill("devx-workflow-authoring", {
      stageId: "design",
      trigger: "stage-required",
    });

    expect(skill.metadata.name).toBe("devx-workflow-authoring");
    expect(skill.metadata.description.length).toBeGreaterThan(20);
    expect(skill.body).toContain("devx workflow add");
    expect(skill.body).toContain("Ergonomia, custo e higiene do pacote");

    const schemaRefPath = path.join(skill.directory, "references", "schema-e-exemplos.md");
    const migrationRefPath = path.join(skill.directory, "references", "conversao-e-ajustes.md");
    const [schemaRef, migrationRef] = await Promise.all([
      readFile(schemaRefPath, "utf8"),
      readFile(migrationRefPath, "utf8"),
    ]);

    expect(migrationRef).toContain("Padrões Universais de Tradução");
    expect(migrationRef).toContain("devx workflow update");
    expect(migrationRef).not.toContain("## 1. Conversão a partir do GitHub Spec Kit");
    expect(migrationRef).not.toContain("## 2. Conversão a partir do BMAD Method");

    // Todos os blocos TOML de exemplo em references/schema-e-exemplos.md precisam respeitar o schema real
    const tomlBlocks = Array.from(schemaRef.matchAll(/```toml\r?\n([\s\S]*?)\r?\n```/g), (m) => m[1]!);
    expect(tomlBlocks.length).toBe(5);

    // 1: AgentDefinitionSchema, 2: ToolDefinitionSchema, 3 a 5: WorkflowDefinitionSchema
    const parsedAgent = parseTomlString(tomlBlocks[0]!, AgentDefinitionSchema, "example-agent.toml");
    expect(parsedAgent.id).toBe("analista-dominio");

    const parsedTool = parseTomlString(tomlBlocks[1]!, ToolDefinitionSchema, "example-tool.toml");
    expect(parsedTool.id).toBe("validar_openapi");

    const wf1 = parseTomlString(tomlBlocks[2]!, WorkflowDefinitionSchema, "example-wf1.toml");
    expect(wf1.id).toBe("auditoria-api");
    expect(wf1.routing).toBeUndefined();

    const wf2 = parseTomlString(tomlBlocks[3]!, WorkflowDefinitionSchema, "example-wf2.toml");
    expect(wf2.id).toBe("entrega-estruturada");
    expect(wf2.stages.some((s) => s.optional)).toBe(true);
    expect(wf2.stages.some((s) => s.kind === "workflow")).toBe(true);

    const wf3 = parseTomlString(tomlBlocks[4]!, WorkflowDefinitionSchema, "continuidade.toml");
    const homeDir = await makeTempDir("devx-perfil-");
    const workingDirectory = await makeTempDir("devx-projeto-");
    const store = new WorkflowStore({ homeDir });
    for (const [indice, wf] of [wf1, wf2, wf3].entries()) {
      const pacote = path.join(homeDir, wf.id);
      await mkdir(pacote);
      await writeFile(path.join(pacote, "workflow.toml"), tomlBlocks[indice + 2]!);
      expect((await store.add(pacote)).id).toBe(wf.id);
    }
    const runtime = new MockAgentRuntime();
    const { workflowRegistry, agentRegistry, skillRegistry: skills, toolRegistry, mcpRegistry, engine } =
      createHarness({ workingDirectory, homeDir, runtime });
    await workflowRegistry.discover();
    for (const id of [wf1.id, wf2.id, wf3.id]) {
      const entrada = workflowRegistry.getEntry(id)!;
      expect(entrada.sourceKind).toBe("installed");
      const validacao = await workflowRegistry.validateReferences(
        entrada.workflow, agentRegistry, skills, toolRegistry,
        { validateToolDefinitions: true, validateMcpDefinitions: true, mcpRegistry },
      );
      expect(validacao.errors).toEqual([]);
    }
    const opcoes = { workingDirectory, task: "Auditar contratos", autoApprove: true };
    const continuidade = await engine.run({ ...opcoes, workflowId: wf3.id });
    expect(continuidade.stageResults.map(s => s.sessionMode)).toEqual(["fresh", "resumed"]);
    expect(runtime.calls[0]?.readOnlyStrict).toBe(true);
    const auditoria = await engine.run({ ...opcoes, workflowId: wf1.id });
    expect(auditoria.status).toBe("completed");
    expect(auditoria.artifacts.relatorio).toContain("## Achados");
    for (const incluir of [false, true]) {
      runtime.calls.length = 0;
      const entrega = await engine.run({
        ...opcoes, workflowId: wf2.id,
        ...(incluir ? { includeOptionalStages: ["clarify"] } : { skipOptionalStages: ["clarify"] }),
      });
      expect(entrega.status).toBe("completed");
      expect(entrega.artifacts.test_report).toContain("verify-and-test");
      const verificacao = runtime.calls.find(c => c.workflowId === "verify-and-test");
      expect(verificacao).toBeDefined();
      expect(verificacao!.prompt.includes('Etapa "clarify"')).toBe(incluir);
      expect(runtime.calls.at(-1)?.prompt.includes('Etapa "clarify"')).toBe(incluir);
    }
  });

  it("simula etapas kind=script com required_sections no modo mock sem falhar no contrato de saída", async () => {
    const homeDir = await makeTempDir("devx-script-mock-home-");
    const workingDirectory = await makeTempDir("devx-script-mock-work-");
    const pkgDir = path.join(homeDir, "fluxo-script-secoes");
    await mkdir(path.join(pkgDir, "scripts"), { recursive: true });
    await writeFile(
      path.join(pkgDir, "scripts", "consolidar.mjs"),
      'console.log("## Resumo\\nReal\\n## Decisões\\nReal");\n',
      "utf8",
    );
    await writeFile(
      path.join(pkgDir, "workflow.toml"),
      [
        'id = "fluxo-script-secoes"',
        'name = "Fluxo Script com Seções"',
        'description = "Valida captura simulada de seções obrigatórias em etapa de script."',
        'version = "1.0.0"',
        "",
        "[[stages]]",
        'id = "consolidar"',
        'title = "Consolidar"',
        'kind = "script"',
        'script = "scripts/consolidar.mjs"',
        "",
        "[[stages.outputs]]",
        'key = "consolidado"',
        'mode = "capture"',
        "required = true",
        'required_sections = ["## Resumo", "## Decisões"]',
      ].join("\n"),
      "utf8",
    );

    const store = new WorkflowStore({ homeDir });
    await store.add(pkgDir);

    const { engine } = createHarness({ workingDirectory, homeDir, mock: true });
    const estado = await engine.run({
      workingDirectory,
      task: "Consolidar artefatos",
      workflowId: "fluxo-script-secoes",
      autoApprove: true,
    });

    expect(estado.status).toBe("completed");
    expect(estado.artifacts.consolidado).toContain("## Resumo");
    expect(estado.artifacts.consolidado).toContain("## Decisões");
  });

  it("simula as quatro etapas de autoria sem respostas pré-programadas", async () => {
    const workingDirectory = await makeTempDir("devx-autoria-");
    const { engine } = createHarness({ workingDirectory, mock: true });
    const estado = await engine.run({
      workingDirectory, task: "Criar fluxo de auditoria", workflowId: "workflow-author", autoApprove: true,
    });
    expect(estado.status).toBe("completed");
    expect(estado.stageResults.map(etapa => etapa.stageId)).toEqual(["design", "author", "validate", "review"]);
    expect(estado.artifacts.workflow_design).toContain("## Plano de Validação");
  });

  it("registra workflow-author como built-in reservado, manual (fora do roteamento auto) e executa ciclo com retry de validação", async () => {
    expect(RESERVED_BUILTIN_WORKFLOW_IDS.has("workflow-author")).toBe(true);

    const dirs = resolveDefaultDirectories(REPO_ROOT);
    const workflowRegistry = new WorkflowRegistry(dirs.workflowDirs);
    const agentRegistry = new AgentRegistry(dirs.agentDirs);
    const skillRegistry = new SkillRegistry(dirs.skillDirs);

    await Promise.all([
      workflowRegistry.discover(),
      agentRegistry.discover(),
      skillRegistry.discover(),
    ]);

    const wf = workflowRegistry.get("workflow-author");
    expect(wf).toBeDefined();
    expect(wf!.routing).toBeUndefined();

    const validation = await workflowRegistry.validateReferences(wf!, agentRegistry, skillRegistry);
    expect(validation.valid).toBe(true);
    expect(validation.errors).toEqual([]);

    // Nunca deve ser selecionado pelo roteamento automático
    const routed = await workflowRegistry.selectWorkflow("Criar um novo workflow a partir do Spec Kit", "standard");
    expect(routed.workflow.id).not.toBe("workflow-author");

    const workspace = await makeTempDir("devx-workflow-author-run-");
    let validateAttempts = 0;
    let receivedAuthorFeedback = "";

    const runtime = new MockAgentRuntime({
      scripts: {
        design: async () => ({
          output: [
            "## Objetivo e Modo",
            "Conversão de fluxo estilo Spec Kit para pacote do devx.",
            "",
            "## Arquitetura do Workflow",
            "- Pacote em `./meu-sdd/` com etapas `spec`, `clarify` (opcional), `implement`, `verify` e `review`.",
            "",
            "## Plano de Validação",
            "- Executar `devx validate` e `devx doctor -w meu-sdd --mock` em HOME isolado.",
          ].join("\n"),
        }),
        author: async (req) => {
          if (req.prompt.includes("DIAGNOSTICO_SCHEMA_INVALIDO")) {
            receivedAuthorFeedback = req.prompt;
          }
          return { output: "Arquivos `workflow.toml` e skills privadas gerados." };
        },
        validate: async () => {
          validateAttempts += 1;
          if (validateAttempts === 1) {
            return {
              output: "STATUS: FAIL\nDIAGNOSTICO_SCHEMA_INVALIDO: entrada obrigatória depende de etapa opcional.",
              status: "failed" as const,
              error: "Validação falhou (STATUS: FAIL)",
            };
          }
          return { output: "STATUS: PASS\nTodas as validações passaram com saída 0." };
        },
        review: async () => ({
          output: "Revisão final aprovada sem pendências.",
        }),
      },
    });

    const engine = new WorkflowEngine({
      workflowRegistry,
      agentRegistry,
      skillRegistry,
      runtime,
    });

    const state = await engine.run({
      task: "Converter Spec Kit para workflow do devx",
      workflowId: "workflow-author",
      workingDirectory: workspace,
      autoApprove: true,
    });

    expect(state.status).toBe("completed");
    expect(validateAttempts).toBe(2);
    expect(receivedAuthorFeedback).toContain("DIAGNOSTICO_SCHEMA_INVALIDO");
    expect(Object.keys(state.artifacts)).toEqual(
      expect.arrayContaining(["workflow_design", "authoring_summary", "validation_report", "review"]),
    );
    expect(skillRegistry.getLoadedIds()).toContain("devx-workflow-authoring");
  });

  it("instala, valida e executa em mock os pacotes de exemplo em examples/", async () => {
    const homeDir = await makeTempDir("devx-examples-home-");
    const workingDirectory = await makeTempDir("devx-examples-work-");
    const store = new WorkflowStore({ homeDir });

    const expectedExamples = [
      { dir: "superpowers", id: "superpowers-devx", optionals: ["revisar-desenho"] },
      { dir: "bmad", id: "entrega-adaptativa", optionals: ["descobrir", "ux", "arquitetura", "retrospectiva"] },
      { dir: "spec-kit", id: "spec-kit-devx", optionals: ["constitution", "clarify", "checklist", "analysis"] },
    ];

    for (const ex of expectedExamples) {
      const pkgDir = path.join(REPO_ROOT, "examples", ex.dir);
      const installed = await store.add(pkgDir);
      expect(installed.id).toBe(ex.id);
    }

    const exampleRuntime = new MockAgentRuntime();
    const { workflowRegistry, agentRegistry, skillRegistry, toolRegistry, mcpRegistry, engine } =
      createHarness({ workingDirectory, homeDir, mock: true, runtime: exampleRuntime });
    await workflowRegistry.discover();

    for (const ex of expectedExamples) {
      const entry = workflowRegistry.getEntry(ex.id);
      expect(entry?.sourceKind).toBe("installed");
      const check = await workflowRegistry.validateReferences(
        entry!.workflow,
        agentRegistry,
        skillRegistry,
        toolRegistry,
        { validateToolDefinitions: true, validateMcpDefinitions: true, mcpRegistry },
      );
      expect(check.errors).toEqual([]);
      expect(check.valid).toBe(true);

      // Cada exemplo instalável deve usar agentes próprios do pacote (não os built-ins genéricos)
      const genericBuiltins = new Set(["planner", "architect", "developer", "reviewer", "tester"]);
      expect(entry!.privateAgentDir, `${ex.id} deve possuir pasta privada agents/`).toBeTruthy();
      const privateAgents = new AgentRegistry([entry!.privateAgentDir!]);
      await privateAgents.discover();
      const referencedAgents = entry!.workflow.stages.flatMap((stage) => {
        if (stage.kind === "parallel") return stage.branches.map((b) => b.agent);
        return stage.agent ? [stage.agent] : [];
      });
      expect(referencedAgents.length).toBeGreaterThan(0);
      for (const agentId of referencedAgents) {
        expect(genericBuiltins.has(agentId), `${ex.id} não deve usar agente genérico "${agentId}"`).toBe(false);
        const def = await privateAgents.loadAgent(agentId, {});
        expect(def, `${ex.id} deve declarar agente local "${agentId}"`).toBeDefined();
        if (def!.role === "developer") {
          expect(def!.tools, `${ex.id}/${agentId} escritor deve omitir tools`).toBeUndefined();
        } else {
          expect(def!.tools, `${ex.id}/${agentId} leitor deve restringir tools`).toEqual(["view", "grep", "glob"]);
        }
        expect(def!.default_skills, `${ex.id}/${agentId} deve manter default_skills vazio`).toEqual([]);
      }
      for (const stage of entry!.workflow.stages) {
        if (stage.kind === "agent") {
          expect(stage.skills, `${ex.id}/${stage.id} não deve acoplar typescript-engineering`).not.toContain("typescript-engineering");
        }
      }
      if (ex.id === "entrega-adaptativa") {
        const parallel = entry!.workflow.stages.find((s) => s.id === "lentes-revisao");
        expect(parallel?.kind).toBe("parallel");
        const blind = parallel?.kind === "parallel" ? parallel.branches.find((b) => b.id === "lente-cega") : undefined;
        expect(blind?.isolated).toBe(true);
        expect(blind?.skills).not.toContain("code-review");
        expect(blind?.inputs.map((i) => i.key)).toEqual(["diff_evidencia"]);
      }
      if (ex.id === "superpowers-devx") {
        const builderCheck = entry!.workflow.stages.find((s) => s.id === "revisar-desenho");
        expect(builderCheck?.isolated).toBe(true);
        expect(builderCheck?.read_only).toBe(true);
        expect(builderCheck?.skills).toEqual([]);
        expect(builderCheck?.prompt_template).not.toContain("{{task}}");
      }
      if (ex.id === "spec-kit-devx") {
        for (const sid of ["tasks", "analysis", "convergence"]) {
          const st = entry!.workflow.stages.find((s) => s.id === sid);
          expect(st?.inputs.some((i) => i.key === "constitution" && i.required === false), `${sid} deve receber constitution`).toBe(true);
        }
      }

      exampleRuntime.calls.length = 0;
      const defaultRun = await engine.run({
        workingDirectory,
        task: `Validar exemplo ${ex.dir}`,
        workflowId: ex.id,
        autoApprove: true,
      });
      expect(defaultRun.status).toBe("completed");
      expect(exampleRuntime.calls.find(call => call.workflowId === "verify-and-test")?.askUser).toBe(true);

      exampleRuntime.calls.length = 0;
      const fullRun = await engine.run({
        workingDirectory,
        task: `Validar exemplo ${ex.dir} com opcionais SENHA_UNICA_TASK_${ex.dir}`,
        workflowId: ex.id,
        autoApprove: true,
        includeOptionalStages: ex.optionals,
      });
      expect(fullRun.status).toBe("completed");
      if (ex.id === "superpowers-devx") {
        const builderCall = exampleRuntime.calls.find((c) => c.stageId === "revisar-desenho");
        expect(builderCall).toBeDefined();
        expect(builderCall!.prompt).not.toContain(`SENHA_UNICA_TASK_${ex.dir}`);
      }
      if (ex.id === "spec-kit-devx") {
        for (const sid of ["tasks", "analysis", "convergence"]) {
          const call = exampleRuntime.calls.find((c) => c.stageId === sid);
          expect(call?.prompt, `${sid} deve receber caminho de constitution.md`).toContain("constitution.md");
        }
      }
    }

    // Valida também referências e agentes privados em software-factory e egm
    for (const extra of [
      { dir: "software-factory", id: "software-factory" },
      { dir: "egm", id: "egm-design-review" },
    ]) {
      const installed = await store.add(path.join(REPO_ROOT, "examples", extra.dir));
      expect(installed.id).toBe(extra.id);
    }
    await workflowRegistry.discover();
    const genericBuiltinsExtra = new Set(["planner", "architect", "developer", "reviewer", "tester"]);
    for (const extraId of ["software-factory", "egm-design-review"]) {
      const entry = workflowRegistry.getEntry(extraId);
      expect(entry?.sourceKind).toBe("installed");
      const check = await workflowRegistry.validateReferences(
        entry!.workflow,
        agentRegistry,
        skillRegistry,
        toolRegistry,
        { validateToolDefinitions: true, validateMcpDefinitions: true, mcpRegistry },
      );
      expect(check.errors).toEqual([]);
      expect(check.valid).toBe(true);
      expect(entry!.privateAgentDir, `${extraId} deve possuir pasta privada agents/`).toBeTruthy();
      const privateAgents = new AgentRegistry([entry!.privateAgentDir!]);
      await privateAgents.discover();
      const referencedAgents = entry!.workflow.stages.flatMap((stage) => {
        if (stage.kind === "parallel") return stage.branches.map((b) => b.agent);
        return stage.agent ? [stage.agent] : [];
      });
      expect(referencedAgents.length).toBeGreaterThan(0);
      for (const agentId of referencedAgents) {
        expect(genericBuiltinsExtra.has(agentId), `${extraId} não deve usar agente genérico "${agentId}"`).toBe(false);
        const def = await privateAgents.loadAgent(agentId, {});
        expect(def, `${extraId} deve declarar agente local "${agentId}"`).toBeDefined();
        if (def!.role === "developer") {
          expect(def!.tools, `${extraId}/${agentId} escritor deve omitir tools`).toBeUndefined();
        } else {
          expect(def!.tools, `${extraId}/${agentId} leitor deve restringir tools`).toEqual(["view", "grep", "glob"]);
        }
        expect(def!.default_skills).toEqual([]);
      }
    }
  });

  it("confere o contrato do checklist e os marcadores efetivos dos hooks", () => {
    function hook(script: string, mode: string, data: object) {
      return spawnSync(process.execPath, [path.join(REPO_ROOT, "examples", script), mode], {
        input: JSON.stringify(data),
      }).status;
    }
    const guard = "spec-kit/scripts/guard.mjs";
    const plan = "- **VERDICT: pass**";
    for (const checklist of [
      "## Checklist", "- [ ] sem ID", "- [ ]\nCHK001 teste", "- [x] CHK001 A\n- [ ] CHK001 B",
      "- [ ] CHK001 A\nWAIVER: CHK001 |  \n## Decisões", "- [x] CHK001 A\nWAIVER: CHK002 | órfã",
      "- [ ] CHK001 A\nWAIVER: CHK001 | razão\nWAIVER: CHK001 | outra",
      "- [ ] CHK001 A\n> WAIVER: CHK001 | citação", "- [ ] CHK001 A\n~~~~\n~~~\nWAIVER: CHK001 | exemplo\n~~~~",
    ]) {
      expect(hook(guard, "preflight", { artifacts: { plan, checklist } }), checklist).toBe(1);
    }
    expect(hook(guard, "preflight", { artifacts: { plan, checklist: "- [x] CHK001 OK\n- [ ] CHK040 A\nWAIVER: CHK040 | exceção" } })).toBe(0);
    expect(hook(guard, "preflight", { artifacts: { plan, analysis: "VERDICT: bloqueio" } })).toBe(1);
    expect(hook(guard, "tests", { artifacts: { test_report: "STATUS: FAIL\n    STATUS: PASS" } })).toBe(1);
    expect(hook(guard, "verdict", { verdict: "convergido", output: "VERDICT: remediar" })).toBe(1);
    expect(hook("superpowers/scripts/conferir-contrato.mjs", "delivery", {
      artifacts: { test_report: "- **STATUS:** PASS", review: "VERDICT: pass\n- **VERDICT: fix**" },
    })).toBe(1);
    expect(hook("superpowers/scripts/conferir-contrato.mjs", "exclusions", {
      artifacts: { review: "## Fora do julgamento\n- FJ-1: Timeout de rede sem especificação\n- FJ-2: Migração de registros históricos\n" },
      output: "## Entrega\nOK\n## Evidências\nOK\n## Decisões e pendências\n- FJ-1 — Decisão: aceito fora; Custo se errada: retries podem travar.\n- FJ-2 — Decisão: · Custo se errada:\n## Integração\nManter",
    })).toBe(1);
    expect(hook("superpowers/scripts/conferir-contrato.mjs", "exclusions", {
      artifacts: { review: "## Fora do julgamento\n- FJ-1: Timeout de rede sem especificação\n- FJ-2: Migração de registros históricos\n" },
      output: "## Entrega\nOK\n## Evidências\nOK\n## Decisões e pendências\n- FJ-1 — Decisão: aceito fora; Custo se errada: retries podem travar.\n- FJ-2 — Decisão: aceito fora · Custo se errada:\n## Integração\nManter",
    })).toBe(1);
    expect(hook("superpowers/scripts/conferir-contrato.mjs", "exclusions", {
      artifacts: { review: "## Fora do julgamento\n- FJ-1: Timeout de rede sem especificação\n- FJ-2: Migração de registros históricos\n" },
      output: "## Entrega\nOK\n## Evidências\nOK\n## Decisões e pendências\n- FJ-1 — Decisão: aceito fora; Custo se errada: retries podem travar.\n- FJ-2 — Decisão: · Custo se errada: registros ficam sem campo novo.\n## Integração\nManter",
    })).toBe(1);
    expect(hook("superpowers/scripts/conferir-contrato.mjs", "exclusions", {
      artifacts: { review: "## Fora do julgamento\n- Timeout de rede sem especificação\n- Migração de registros históricos\n" },
      output: "## Entrega\nOK\n## Evidências\nOK\n## Decisões e pendências\nNenhuma.\n## Integração\nManter",
    })).toBe(1);
    expect(hook("superpowers/scripts/conferir-contrato.mjs", "exclusions", {
      artifacts: { review: "## Fora do julgamento\n- Timeout de rede sem especificação\n- Migração de registros históricos\n" },
      output: "## Entrega\nOK\n## Evidências\nOK\n## Decisões e pendências\n- Timeout de rede: mantido fora; custo se errado: retries podem travar.\n## Integração\nManter",
    })).toBe(1);
    expect(hook("superpowers/scripts/conferir-contrato.mjs", "exclusions", {
      artifacts: { review: "## Fora do julgamento\n- Timeout de rede sem especificação\n- Migração de registros históricos\n" },
      output: "## Entrega\nOK\n## Evidências\nOK\n## Decisões e pendências\n- Usar a branch principal para integração.\n## Integração\nManter",
    })).toBe(1);
    expect(hook("superpowers/scripts/conferir-contrato.mjs", "exclusions", {
      artifacts: { review: "## Fora do julgamento\n- FJ-1: Timeout de rede sem especificação\n- FJ-2: Migração de registros históricos\n" },
      output: "## Entrega\nOK\n## Evidências\nOK\n## Decisões e pendências\n- FJ-1 — Decisão: aceito fora; Custo se errada: retries podem travar.\n- FJ-1 — Decisão: duplicado; Custo se errada: risco.\n## Integração\nManter",
    })).toBe(1);
    expect(hook("superpowers/scripts/conferir-contrato.mjs", "exclusions", {
      artifacts: { review: "## Fora do julgamento\n- Timeout de rede sem especificação\n- Migração de registros históricos\n" },
      output: "## Entrega\nOK\n## Evidências\nOK\n## Decisões e pendências\n- Timeout de rede: mantido fora nesta entrega; custo se errado: retries podem travar.\n- Migração de registros históricos: aceito fora; custo se errado: registros antigos ficam sem campo novo.\n## Integração\nManter",
    })).toBe(0);
    expect(hook("bmad/scripts/checar-contrato.mjs", "plan", { artifacts: { plan: "~~~\nPRONTO: SIM\nPENDENCIAS: 0\n~~~" } })).toBe(1);
    expect(hook("bmad/scripts/checar-contrato.mjs", "review", { verdict: "pass", output: "VERDICT: patch" })).toBe(1);
  });

  it.each(["superpowers", "bmad", "spec-kit"])("%s distingue NO_VCS e UNBORN e recusa bases inválidas", async dir => {
    const cwd = await makeTempDir("devx-base-");
    const script = path.join(REPO_ROOT, "examples", dir, "scripts/coletar-diff.mjs");
    const run = (mode: string, baseline?: string) => spawnSync(process.execPath, [script, mode], {
      cwd, encoding: "utf8", input: JSON.stringify({ artifacts: { baseline } }),
    });
    await writeFile(path.join(cwd, "base.ts"), "export const a = 1;\n");
    const semGit = run("baseline").stdout;
    await writeFile(path.join(cwd, "base.ts"), "export const a = 2;\n");
    await writeFile(path.join(cwd, "criado.ts"), "export const b = 3;\n");
    const bypass = run("diff", semGit);
    expect(bypass.status).toBe(0);
    expect(bypass.stdout).toContain("VCS: NO_VCS");
    expect(bypass.stdout).toContain("export const a = 2;");
    expect(bypass.stdout).toContain("+export const b = 3;");
    await rm(path.join(cwd, "base.ts"));
    await rm(path.join(cwd, "criado.ts"));
    if (dir === "superpowers") {
      expect(bypass.stdout).toContain("VCS: NO_VCS");
      expect(bypass.stdout).not.toContain("indisponível");
      await writeFile(path.join(cwd, ".git"), "gitdir: nao-existe\n");
      expect(run("baseline").status).toBe(1);
      expect(run("diff", semGit).status).toBe(1);
      await rm(path.join(cwd, ".git"));
    }
    execFileSync("git", ["init", "-q"], { cwd });
    const unborn = run("baseline").stdout;
    expect(unborn).toContain("BASE_HEAD: UNBORN");
    await writeFile(path.join(cwd, "novo.ts"), "início\n");
    execFileSync("git", ["add", "novo.ts"], { cwd });
    expect(run("diff", unborn).stdout).toContain("+início");
    for (const base of [undefined, semGit, unborn.replace("UNBORN", "inválido"), unborn + "BASE_HEAD: UNBORN\n"]) {
      const result = run("diff", base);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Baseline");
      expect(result.stdout).toBe("");
    }
  });

  it("coleta staged, unstaged e inventário com BASE igual a HEAD sem vazar nomes escapados nem exceder 256 KiB", async () => {
    const cwd = await makeTempDir("devx-diff-");
    const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    const script = (dir: string) => path.join(REPO_ROOT, "examples", dir, "scripts/coletar-diff.mjs");
    const run = (dir: string, mode: string, baseline = "") =>
      execFileSync(process.execPath, [script(dir), mode], { cwd, encoding: "utf8", input: JSON.stringify({ artifacts: { baseline } }) });
    git("init", "-q");
    git("config", "core.quotePath", "true");
    git("config", "diff.noprefix", "true");
    await writeFile(path.join(cwd, "app.ts"), "inicial\n");
    git("add", "app.ts");
    expect(run("bmad", "diff", run("bmad", "baseline"))).toContain("+inicial");
    git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "init");
    await writeFile(path.join(cwd, "prévio.ts"), "anterior");
    const base = run("bmad", "baseline");
    const invalid = base.replace(/^BASE_HEAD: .+$/m, "BASE_HEAD: " + "0".repeat(40));
    const missing = spawnSync(process.execPath, [script("bmad"), "diff"], {
      cwd, encoding: "utf8", input: JSON.stringify({ artifacts: { baseline: invalid } }),
    });
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("commit de origem");
    await mkdir(path.join(cwd, "á"));
    await mkdir(path.join(cwd, ".devx"));
    for (const name of ["á/.env.local", ".devx/log", "segredo.key", "credentials.json"]) {
      await writeFile(path.join(cwd, name), "NUNCA_PUBLICAR");
      git("add", "-f", name);
    }
    await writeFile(path.join(cwd, "staged.ts"), "preparado");
    git("add", "staged.ts");
    await writeFile(path.join(cwd, "app.ts"), "modificado");
    await writeFile(path.join(cwd, "novo.ts"), "novo");
    const head = git("rev-parse", "HEAD");
    for (const dir of ["bmad", "superpowers", "spec-kit"]) {
      const diff = run(dir, "diff", base);
      expect(diff).toContain("BASE=" + head + " · HEAD=" + head);
      expect(diff).toContain("+modificado");
      expect(diff).toContain("+preparado");
      expect(diff).toContain("novo.ts");
      expect(diff.split("### Pré-existentes").at(-1)).toContain("prévio.ts");
      expect(diff).not.toContain("NUNCA_PUBLICAR");
    }
    await writeFile(path.join(cwd, "app.ts"), "界".repeat(100000));
    const large = run("spec-kit", "diff", base);
    expect(Buffer.byteLength(large)).toBeLessThan(256 * 1024);
    expect(large).toContain("truncado");
    expect(large).toContain("## Arquivos Omitidos");
  });

  it.each(["bad_plan", "intent_gap", "defer"])("BMAD preserva a base e roteia %s", async (cause) => {
    const homeDir = await makeTempDir("devx-bmad-home-");
    const workingDirectory = await makeTempDir("devx-bmad-work-");
    await new WorkflowStore({ homeDir }).add(path.join(REPO_ROOT, "examples/bmad"));
    if (cause === "intent_gap") {
      // 1. Com autoApprove (-y) e sem decisão humana, intent_gap NÃO pode concluir (plano-pronto recusa!)
      let autoReviews = 0;
      const autoRuntime = new MockAgentRuntime({
        scripts: {
          planejar: async req => ({
            output: [...(req.captureSections ?? []), "PRONTO: SIM", "PENDENCIAS: 0"].join("\n"),
          }),
          test: { output: "STATUS: PASS" },
          revisar: async req => {
            autoReviews += 1;
            const v = autoReviews === 1 ? "intent_gap" : "pass";
            const extra = v === "intent_gap"
              ? ["MOTIVO: Critério de aceite ambíguo.", "KEEP: preservar KIT_AUDIT_728"]
              : [];
            return { output: [...(req.captureSections ?? []), ...extra, "VERDICT: " + v].join("\n") };
          },
        },
      });
      const autoWorkDir = await makeTempDir("devx-bmad-ig-auto-");
      const autoHarness = createHarness({ workingDirectory: autoWorkDir, homeDir, runtime: autoRuntime, scriptExecutor: new LocalScriptExecutor() });
      const autoState = await autoHarness.engine.run({
        permissions: { mode: "approve-all" },
        workingDirectory: autoWorkDir,
        workflowId: "entrega-adaptativa",
        task: "Verificar intent_gap sem humano",
        autoApprove: true,
        skipOptionalStages: ["descobrir", "ux", "arquitetura", "retrospectiva"],
      });
      expect(autoState.status).toBe("failed");

      // 2. Com defer em ask_user de planejar (bloqueio), retomar em revisar (com ou sem feedback) ou em planejar com -y DEVE recusar;
      //    retomar em planejar COM decisão humana + aprovação interativa preserva KEEP e atualiza critério de aceite -> completed!
      let deferPlanCalls = 0;
      let deferReviews = 0;
      let sofiaSawKeep = false;
      let sofiaSawReviewPath = false;
      const deferWorkDir = await makeTempDir("devx-bmad-ig-defer-");
      const deferRuntime = new MockAgentRuntime({
        scripts: {
          planejar: async req => {
            deferPlanCalls += 1;
            if (deferPlanCalls === 2) {
              if (req.prompt.includes("KIT_AUDIT_728")) sofiaSawKeep = true;
              if (req.prompt.includes("review.md")) sofiaSawReviewPath = true;
              return {
                askUser: [{ question: "Qual regra de arredondamento adotar?", allowFreeform: true }],
                output: [...(req.captureSections ?? []), "PRONTO: NAO", "PENDENCIAS: 1"].join("\n"),
              };
            }
            const kept = req.prompt.includes("KIT_AUDIT_728") ? "KEEP: preservar KIT_AUDIT_728" : "";
            const decision = req.prompt.includes("half-up") ? "Critério atualizado: half-up." : "";
            return {
              output: [...(req.captureSections ?? []), kept, decision, "PRONTO: SIM", "PENDENCIAS: 0"].filter(Boolean).join("\n"),
            };
          },
          test: { output: "STATUS: PASS" },
          revisar: async req => {
            deferReviews += 1;
            const v = deferReviews === 1 ? "intent_gap" : "pass";
            const extra = v === "intent_gap"
              ? ["MOTIVO: Critério de aceite ambíguo.", "KEEP: preservar KIT_AUDIT_728"]
              : [];
            return { output: [...(req.captureSections ?? []), ...extra, "VERDICT: " + v].join("\n") };
          },
        },
      });
      const deferHarness = createHarness({ workingDirectory: deferWorkDir, homeDir, runtime: deferRuntime, scriptExecutor: new LocalScriptExecutor() });
      const blockedState = await deferHarness.engine.run({
        permissions: { mode: "approve-all" },
        workingDirectory: deferWorkDir,
        workflowId: "entrega-adaptativa",
        task: "Verificar intent_gap bloqueado",
        skipOptionalStages: ["descobrir", "ux", "arquitetura", "retrospectiva"],
        approvalHandler: async () => ({ action: "approve" }),
        userInputHandler: async () => ({ deferred: true, answer: "", wasFreeform: false }),
      });
      expect(blockedState.status).toBe("blocked");
      expect(blockedState.blocker?.stageId).toBe("planejar");
      expect(sofiaSawKeep).toBe(true);
      expect(sofiaSawReviewPath).toBe(true);

      const saved = await deferHarness.sessionStore.get(blockedState.runId);
      const { buildResumePlan } = await import("../../src/index.js");

      // 2a. Retomar pulando para revisar com plan.md copiado na raiz e as outras 4 entradas diretas obrigatórias (5 no total) -> hook verificar-intent-gap-resolvido RECUSA!
      const copiedPlan = path.join(deferWorkDir, "plan-copia.md");
      await writeFile(copiedPlan, await readFile(path.join(blockedState.artifactsDir, "plan.md"), "utf8"));
      const preloadReviewArtifacts: Record<string, string> = {
        plan: copiedPlan,
        implementation: path.join(blockedState.artifactsDir, "implementation.md"),
        test_report: path.join(blockedState.artifactsDir, "test-report.md"),
        parecer_cego: path.join(blockedState.artifactsDir, "parecer-cego.md"),
        parecer_cobertura: path.join(blockedState.artifactsDir, "parecer-cobertura.md"),
      };
      const skipToReviewPlan = await buildResumePlan(saved!, {
        fromStage: "revisar",
        feedback: "tentando pular Sofia",
        overrideKeys: Object.keys(preloadReviewArtifacts),
      });
      const skipToReviewRes = await deferHarness.engine.run({
        ...skipToReviewPlan,
        initialArtifacts: { ...skipToReviewPlan.initialArtifacts, ...preloadReviewArtifacts },
        workingDirectory: deferWorkDir,
        permissions: { mode: "approve-all" },
        autoApprove: true,
        skipOptionalStages: ["descobrir", "ux", "arquitetura", "retrospectiva"],
      });
      expect(skipToReviewRes.status).toBe("failed");
      const skipReviewErr = skipToReviewRes.stageResults.find((r) => r.stageId === "revisar")?.error ?? "";
      expect(skipReviewErr).toContain("verificar-intent-gap-resolvido");
      expect(skipReviewErr).toContain("Há intent_gap pendente");

      // 2b. Retomar em planejar sem decisão humana (tanto com autoApprove quanto com callback apenas aprovando após defer!) -> plano-pronto RECUSA!
      const noDecisionPlan = await buildResumePlan(saved!, {});
      const noDecisionRes = await deferHarness.engine.run({
        ...noDecisionPlan,
        workingDirectory: deferWorkDir,
        permissions: { mode: "approve-all" },
        autoApprove: true,
        skipOptionalStages: ["descobrir", "ux", "arquitetura", "retrospectiva"],
      });
      expect(noDecisionRes.status).toBe("failed");

      const approveWithoutDecisionRes = await deferHarness.engine.run({
        ...noDecisionPlan,
        workingDirectory: deferWorkDir,
        permissions: { mode: "approve-all" },
        skipOptionalStages: ["descobrir", "ux", "arquitetura", "retrospectiva"],
        approvalHandler: async () => ({ action: "approve" }),
      });
      expect(approveWithoutDecisionRes.status).toBe("failed");

      // 2c. Retomar em planejar COM decisão humana + aprovação interativa -> Sofia atualiza plano com half-up + KEEP -> completed!
      const validResumePlan = await buildResumePlan(saved!, {
        feedback: "Decisão humana: adotar arredondamento half-up e preservar KIT_AUDIT_728.",
      });
      const resumed = await deferHarness.engine.run({
        ...validResumePlan,
        workingDirectory: deferWorkDir,
        permissions: { mode: "approve-all" },
        includeOptionalStages: ["retrospectiva"],
        skipOptionalStages: ["descobrir", "ux", "arquitetura"],
        approvalHandler: async () => ({ action: "approve" }),
      });
      expect(resumed.status, resumed.stageResults.at(-1)?.error).toBe("completed");
      expect(resumed.artifacts.plan).toContain("half-up");
      expect(resumed.artifacts.plan).toContain("KIT_AUDIT_728");
      return;
    }

    let reviewCalls = 0;
    const runtime = new MockAgentRuntime({
      scripts: {
        planejar: async req => ({
          output: [...(req.captureSections ?? []), "PRONTO: SIM", "PENDENCIAS: 0"].join("\n"),
        }),
        test: { output: "STATUS: PASS" },
        revisar: async req => {
          reviewCalls += 1;
          const v = reviewCalls === 1 ? cause : "pass";
          return {
            output: [...(req.captureSections ?? []), "VERDICT: " + v].join("\n"),
          };
        },
      },
    });
    const { engine } = createHarness({ workingDirectory, homeDir, runtime, scriptExecutor: new LocalScriptExecutor() });
    const gates: string[] = [];
    const state = await engine.run({
      permissions: { mode: "approve-all" },
      workingDirectory, workflowId: "entrega-adaptativa", task: "Verificar triagem",
      includeOptionalStages: ["retrospectiva"],
      skipOptionalStages: ["descobrir", "ux", "arquitetura"],
      approvalHandler: async req => {
        if (req.allowSkip === false && req.verdict) gates.push(req.verdict.value);
        return { action: "approve" };
      },
    });
    expect(state.status, state.stageResults.at(-1)?.error).toBe("completed");
    expect(state.stageResults.filter(r => r.stageId === "capturar-baseline")).toHaveLength(1);
    expect(state.stageResults.filter(r => r.stageId === "planejar")).toHaveLength(cause === "bad_plan" ? 2 : 1);
    expect(gates).toEqual(cause === "bad_plan" ? [] : [cause]);
  });

  it.each([false, true])("exercita scripts reais, lentes e correções nos três exemplos (worktree=%s)", async worktree => {
    const homeDir = await makeTempDir("devx-examples-real-home-");
    const workingDirectory = await makeTempDir("devx-examples-real-git-");

    // Cria repositório Git real com arquivo inicial, alteração não commitada, arquivo novo e .env sensível
    execFileSync("git", ["init", "-q"], { cwd: workingDirectory });
    execFileSync("git", ["config", "core.autocrlf", "false"], { cwd: workingDirectory });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: workingDirectory });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: workingDirectory });
    await writeFile(path.join(workingDirectory, "app.ts"), "export const x = 1;\n", "utf8");
    execFileSync("git", ["add", "app.ts"], { cwd: workingDirectory });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: workingDirectory });

    const store = new WorkflowStore({ homeDir });
    await store.add(path.join(REPO_ROOT, "examples", "superpowers"));
    await store.add(path.join(REPO_ROOT, "examples", "bmad"));
    await store.add(path.join(REPO_ROOT, "examples", "spec-kit"));

    // 1) BMAD: baseline + alteração real + lentes paralelas (cego sem plan!) + triagem patch -> reuse_session -> pass
    let bmadReviewCalls = 0;
    let bmadBlindPrompt = "";
    const bmadRuntime = new MockAgentRuntime({
      scripts: {
        planejar: {
          output: [
            "## Intenção\nEntrega\n## Requisitos e Aceite\nR1\n## Limites e Invariantes\nL1\n## Mapa do Código\napp.ts",
            "## Tarefas\nT1\n## Verificação\nV1\n## Decisões\nD1\n## Questões\nNenhuma\n## Prontidão\nPRONTO: SIM\nPENDENCIAS: 0",
            "SEGREDO_PLANO_BMAD",
          ].join("\n"),
        },
        implementar: async (req) => {
          await writeFile(path.join(req.sandbox.workingDirectory, "app.ts"), `export const x = ${req.attempt + 1};\n`, "utf8");
          await writeFile(path.join(req.sandbox.workingDirectory, "novo.ts"), "export const ok = true;\n", "utf8");
          await writeFile(path.join(req.sandbox.workingDirectory, ".env"), "SECRET_TOKEN=nao_vazar\n", "utf8");
          return {
            output: "## Baseline\ngit\n## Alterações\napp.ts\n## Progresso\nT1\n## Verificação\nOK\n## Desvios\nNenhum",
          };
        },
        "verificar#1/verify-and-test/test#1": { output: "STATUS: PASS" },
        "verificar#2/verify-and-test/test#1": { output: "STATUS: PASS" },
        "lentes-revisao#1/lente-cega#1": async (req) => {
          bmadBlindPrompt = req.prompt;
          return { output: "## Achados Cegos\nBug pontual\n## Evidências\napp.ts" };
        },
        "lentes-revisao#2/lente-cega#1": { output: "## Achados Cegos\nLimpo\n## Evidências\napp.ts" },
        "lentes-revisao#1/lente-cobertura#1": { output: "## Cobertura\nR1\n## Lacunas\nAjuste menor" },
        "lentes-revisao#2/lente-cobertura#1": { output: "## Cobertura\nR1\n## Lacunas\nNenhuma" },
        revisar: async (req) => {
          expect(req.prompt.split("## Artefatos Esperados").at(-1)).toContain("## Evidências, ## Triagem, ## Aceite, ## Próximas Ações");
          bmadReviewCalls += 1;
          return {
            output:
              bmadReviewCalls === 1
                ? "## Evidências\nDiff\n## Triagem\nPatch\n## Aceite\nPendente\n## Próximas Ações\nCorrigir\nVERDICT: patch"
                : "## Evidências\nDiff\n## Triagem\nOK\n## Aceite\nbuilt\n## Próximas Ações\nNenhuma\nVERDICT: pass",
          };
        },
      },
    });
    const bmadHarness = createHarness({
      workingDirectory,
      homeDir,
      runtime: bmadRuntime,
      sandbox: worktree ? new GitWorktreeSandbox({ homeDir, runSlug: "bmad" }) : undefined,
      scriptExecutor: new LocalScriptExecutor(),
    });
    const bmadState = await bmadHarness.engine.run({
      permissions: { mode: "approve-all" },
      workingDirectory,
      task: "Testar BMAD v2 real",
      includeOptionalStages: ["descobrir", "retrospectiva"],
      workflowId: "entrega-adaptativa",
      autoApprove: true,
    });
    expect(bmadState.status, bmadState.stageResults.at(-1)?.error).toBe("completed");
    expect(bmadReviewCalls).toBe(2);
    expect(bmadBlindPrompt).not.toContain("SEGREDO_PLANO_BMAD");
    expect(bmadBlindPrompt).not.toContain("Testar BMAD v2 real");
    expect(bmadBlindPrompt).toContain("diff_evidencia");
    expect(bmadState.artifacts.diff_evidencia).toContain("+export const x = 3;");
    expect(bmadState.artifacts.diff_evidencia).toContain("app.ts");
    expect(bmadState.artifacts.diff_evidencia).toContain("novo.ts");
    expect(bmadState.artifacts.diff_evidencia).not.toContain("SECRET_TOKEN=nao_vazar");
    expect(bmadState.artifacts.diff_evidencia).toContain("Omitidos por política de segurança/sigilo");
    const diff = bmadState.artifacts.diff_evidencia!;
    if (worktree) {
      expect(diff.match(/\+export const ok = true;/g)).toHaveLength(1);
      expect(diff).not.toContain("+export const x = 2;");
      expect(diff).toContain("Novos não rastreados: 0");
    } else {
      expect(diff).toContain('## Arquivos Novos\n\n- "novo.ts"');
      expect(diff).toContain("+export const ok = true;");
    }
    const bmadImplRuns = bmadState.stageResults.filter((r) => r.stageId === "implementar");
    expect(bmadImplRuns.map((r) => r.sessionMode)).toEqual(["fresh", "resumed"]);

    // Cria o arquivo só na primeira tentativa. O diff final precisa sobreviver ao retorno.
    const criarArquivo = async (req: StageRunRequest) => {
      if (req.attempt === 1) await writeFile(path.join(req.sandbox.workingDirectory, "entrega.ts"), "export const entrega = 1;\n");
      return { output: (req.captureSections ?? []).join("\n") };
    };

    // 2) Superpowers: revisar VERDICT: fix -> volta para implementar (reuse_session) -> VERDICT: pass -> entregar
    let spRevCalls = 0;
    const spRuntime = new MockAgentRuntime({
      scripts: {
        desenhar: {
          output: "## Intenção\nI\n## Abordagens\nA\n## Restrições\nR\n## Critérios de aceite\nC\n## Decisões\nDECISOES: FECHADAS",
        },
        planejar: {
          output: "## Objetivo\nO\n## Restrições globais\nR\n## Tarefas\nT\n## Foco da revisão\nF",
        },
        implementar: criarArquivo,
        "verificar#1/verify-and-test/test#1": { output: "STATUS: PASS" },
        "verificar#2/verify-and-test/test#1": { output: "STATUS: PASS" },
        revisar: async () => {
          spRevCalls += 1;
          return {
            output:
              spRevCalls === 1
                ? "## Achados\nBloqueante\n## Fora do julgamento\nNenhum\n## Veredito\nVERDICT: fix"
                : "## Achados\nNenhum\n## Fora do julgamento\nNenhum\n## Veredito\nVERDICT: pass",
          };
        },
        entregar: {
          output: "## Entrega\nOK\n## Evidências\nPASS\n## Decisões e pendências\nNenhuma\n## Integração\nManter branch",
        },
      },
    });
    const spHarness = createHarness({
      workingDirectory,
      homeDir,
      runtime: spRuntime,
      sandbox: worktree ? new GitWorktreeSandbox({ homeDir, runSlug: "sp" }) : undefined,
      scriptExecutor: new LocalScriptExecutor(),
    });
    const spState = await spHarness.engine.run({
      permissions: { mode: "approve-all" },
      workingDirectory,
      task: "Testar Superpowers v2 real",
      attachments: await resolveRunAttachments(["app.ts"], workingDirectory),
      includeOptionalStages: ["revisar-desenho"],
      workflowId: "superpowers-devx",
      autoApprove: true,
    });
    expect(spState.status, spState.stageResults.at(-1)?.error).toBe("completed");
    expect(spState.artifacts.diff_evidencia).toContain(worktree ? "+export const entrega = 1;" : "entrega.ts");
    expect(spState.stageResults.slice(0, 4).map(r => r.stageId)).toEqual(["desenhar", "revisar-desenho", "aprovar-desenho", "planejar"]);
    expect(spRuntime.calls.find(c => c.stageId === "desenhar")?.attachments).toHaveLength(1);
    const designReview = spRuntime.calls.find(c => c.stageId === "revisar-desenho")!;
    expect(designReview.attachments).toBeUndefined();
    expect(designReview.prompt).toContain("rascunho.md");
    expect(spRevCalls).toBe(2);
    expect(spState.stageResults.filter((r) => r.stageId === "implementar").map((r) => r.sessionMode)).toEqual([
      "fresh",
      "resumed",
    ]);

    // 3) Spec Kit: checklist dispensado e convergence remediar -> implementation (reuse_session) -> convergido
    let skConvCalls = 0;
    const skRuntime = new MockAgentRuntime({
      scripts: {
        spec: {
          output: "## Histórias e Cenários\nH\n## Requisitos\nFR1\n## Critérios de Aceite\nSC1\n## Premissas\nP\n## Qualidade\nOK",
        },
        plan: {
          output: "## Requisitos Efetivos e Governança\nR\n## Contexto Técnico\nC\n## Checagem Constitucional\nOK\n## Estrutura\nE\n## Pesquisa\nP\n## Modelo de Dados\nM\n## Contratos\nK\n## Guia de Validação\nG\nVERDICT: pass",
        },
        tasks: {
          output: "## Tarefas\nT001\n## Dependências\nNenhuma\n## Estratégia\nSequencial",
        },
        checklist: {
          output: "## Checklist\n- [ ] CHK001 Verificar requisito\n## Decisões do Revisor\nWAIVER: CHK001 | Aprovado pelo revisor",
        },
        implementation: criarArquivo,
        "verify#1/verify-and-test/test#1": { output: "STATUS: PASS" },
        "verify#2/verify-and-test/test#1": { output: "STATUS: PASS" },
        convergence: async () => {
          skConvCalls += 1;
          return {
            output:
              skConvCalls === 1
                ? "## Achados\nFalta T002\n## Delta de Tarefas\nT002\n## Métricas\n50%\nVERDICT: remediar"
                : "## Achados\nNenhum\n## Delta de Tarefas\nNenhum\n## Métricas\n100%\nVERDICT: convergido",
          };
        },
      },
    });
    const skHarness = createHarness({
      workingDirectory,
      homeDir,
      runtime: skRuntime,
      sandbox: worktree ? new GitWorktreeSandbox({ homeDir, runSlug: "sk" }) : undefined,
      scriptExecutor: new LocalScriptExecutor(),
    });
    const skState = await skHarness.engine.run({
      permissions: { mode: "approve-all" },
      workingDirectory,
      task: "Testar Spec Kit v2 real",
      workflowId: "spec-kit-devx",
      autoApprove: true,
      includeOptionalStages: ["constitution", "clarify", "checklist", "analysis"],
    });
    expect(skState.status, skState.stageResults.at(-1)?.error).toBe("completed");
    expect(skState.artifacts.diff_evidencia).toContain(worktree ? "+export const entrega = 1;" : "entrega.ts");
    expect(skConvCalls).toBe(2);
    expect(skState.stageResults.filter((r) => r.stageId === "implementation").map((r) => r.sessionMode)).toEqual([
      "fresh",
      "resumed",
    ]);
  }, 90000);

  it("fixa matriz independente completa dos 33 agentes privados e 49 atribuições dos 5 pacotes de exemplo (B2)", async () => {
    const RO = ["view", "grep", "glob"];
    const expectedPackages: Record<
      string,
      {
        dir: string;
        agents: Record<string, { role: string; tools: string[] | undefined }>;
        assignments: Record<
          string,
          { agent: string; skills: string[]; optional_skills: string[]; isolated: boolean; read_only: boolean }
        >;
      }
    > = {
      "software-factory": {
        dir: "software-factory",
        agents: {
          "especificador-fabrica": { role: "planner", tools: RO },
          "construtor-fabrica": { role: "developer", tools: undefined },
          "revisor-fabrica": { role: "reviewer", tools: RO },
          "curador-fabrica": { role: "reviewer", tools: RO },
        },
        assignments: {
          pedido: { agent: "especificador-fabrica", skills: ["repo-analysis", "pedir-decisao-humana"], optional_skills: [], isolated: false, read_only: false },
          construir: { agent: "construtor-fabrica", skills: ["fabrica-construir", "pedir-decisao-humana"], optional_skills: ["repo-analysis", "typescript-engineering"], isolated: false, read_only: false },
          revisar: { agent: "revisor-fabrica", skills: ["fabrica-revisar"], optional_skills: [], isolated: true, read_only: true },
          "fechar-circulo": { agent: "curador-fabrica", skills: [], optional_skills: [], isolated: true, read_only: true },
        },
      },
      "superpowers-devx": {
        dir: "superpowers",
        agents: {
          "sp-estrategista": { role: "architect", tools: RO },
          "sp-revisor-desenho": { role: "reviewer", tools: RO },
          "sp-planejador": { role: "planner", tools: RO },
          "sp-executor": { role: "developer", tools: undefined },
          "sp-revisor-codigo": { role: "reviewer", tools: RO },
        },
        assignments: {
          desenhar: { agent: "sp-estrategista", skills: ["repo-analysis", "descobrir-e-planejar"], optional_skills: [], isolated: false, read_only: false },
          "revisar-desenho": { agent: "sp-revisor-desenho", skills: [], optional_skills: [], isolated: true, read_only: true },
          planejar: { agent: "sp-planejador", skills: ["implementation-planning", "descobrir-e-planejar"], optional_skills: [], isolated: false, read_only: false },
          implementar: { agent: "sp-executor", skills: ["executar-com-evidencias"], optional_skills: [], isolated: false, read_only: false },
          revisar: { agent: "sp-revisor-codigo", skills: ["code-review", "revisar-e-entregar"], optional_skills: [], isolated: false, read_only: true },
          entregar: { agent: "sp-planejador", skills: ["revisar-e-entregar"], optional_skills: [], isolated: false, read_only: true },
        },
      },
      "entrega-adaptativa": {
        dir: "bmad",
        agents: {
          "bmad-analista": { role: "planner", tools: RO },
          "bmad-designer-ux": { role: "architect", tools: RO },
          "bmad-arquiteto": { role: "architect", tools: RO },
          "bmad-po": { role: "planner", tools: RO },
          "bmad-dev": { role: "developer", tools: undefined },
          "bmad-revisor-cego": { role: "reviewer", tools: RO },
          "bmad-revisor-cobertura": { role: "reviewer", tools: RO },
          "bmad-triador": { role: "reviewer", tools: RO },
        },
        assignments: {
          descobrir: { agent: "bmad-analista", skills: ["repo-analysis", "entrega-planejamento"], optional_skills: [], isolated: false, read_only: false },
          ux: { agent: "bmad-designer-ux", skills: ["entrega-planejamento"], optional_skills: [], isolated: false, read_only: false },
          arquitetura: { agent: "bmad-arquiteto", skills: ["repo-analysis", "entrega-planejamento"], optional_skills: [], isolated: false, read_only: false },
          planejar: { agent: "bmad-po", skills: ["repo-analysis", "entrega-planejamento"], optional_skills: [], isolated: false, read_only: false },
          implementar: { agent: "bmad-dev", skills: ["entrega-construcao"], optional_skills: [], isolated: false, read_only: false },
          "lentes-revisao/lente-cega": { agent: "bmad-revisor-cego", skills: ["entrega-revisao"], optional_skills: [], isolated: true, read_only: true },
          "lentes-revisao/lente-cobertura": { agent: "bmad-revisor-cobertura", skills: ["entrega-revisao"], optional_skills: [], isolated: false, read_only: true },
          revisar: { agent: "bmad-triador", skills: ["entrega-revisao"], optional_skills: [], isolated: false, read_only: true },
          retrospectiva: { agent: "bmad-triador", skills: ["entrega-revisao"], optional_skills: [], isolated: false, read_only: true },
        },
      },
      "spec-kit-devx": {
        dir: "spec-kit",
        agents: {
          "sdd-governanca": { role: "architect", tools: RO },
          "sdd-especificador": { role: "planner", tools: RO },
          "sdd-arquiteto": { role: "architect", tools: RO },
          "sdd-planejador-tarefas": { role: "planner", tools: RO },
          "sdd-implementador": { role: "developer", tools: undefined },
          "sdd-auditor-spec": { role: "reviewer", tools: RO },
          "sdd-auditor-convergencia": { role: "reviewer", tools: RO },
        },
        assignments: {
          constitution: { agent: "sdd-governanca", skills: ["sdd-spec"], optional_skills: [], isolated: false, read_only: false },
          spec: { agent: "sdd-especificador", skills: ["sdd-spec"], optional_skills: [], isolated: false, read_only: false },
          clarify: { agent: "sdd-especificador", skills: ["sdd-spec"], optional_skills: [], isolated: false, read_only: false },
          plan: { agent: "sdd-arquiteto", skills: ["sdd-design"], optional_skills: [], isolated: false, read_only: false },
          tasks: { agent: "sdd-planejador-tarefas", skills: ["sdd-design"], optional_skills: [], isolated: false, read_only: false },
          checklist: { agent: "sdd-auditor-spec", skills: ["sdd-review"], optional_skills: [], isolated: false, read_only: false },
          analysis: { agent: "sdd-auditor-spec", skills: ["sdd-review"], optional_skills: [], isolated: false, read_only: true },
          implementation: { agent: "sdd-implementador", skills: ["sdd-implement"], optional_skills: [], isolated: false, read_only: false },
          convergence: { agent: "sdd-auditor-convergencia", skills: ["sdd-review"], optional_skills: [], isolated: false, read_only: true },
        },
      },
      "egm-design-review": {
        dir: "egm",
        agents: {
          "egm-elephant": { role: "architect", tools: RO },
          "egm-zoom-out": { role: "reviewer", tools: RO },
          "egm-design": { role: "reviewer", tools: RO },
          "egm-inventive-catalyst": { role: "reviewer", tools: RO },
          "egm-structural": { role: "reviewer", tools: RO },
          "egm-comprehension": { role: "reviewer", tools: RO },
          "egm-implementation-readiness": { role: "reviewer", tools: RO },
          "egm-codebase-details": { role: "reviewer", tools: RO },
          "egm-style": { role: "reviewer", tools: RO },
        },
        assignments: {
          brainstorm: { agent: "egm-elephant", skills: ["egm-elefante"], optional_skills: [], isolated: false, read_only: true },
          "lentes-brainstorm/brainstorm-zoom-out": { agent: "egm-zoom-out", skills: [], optional_skills: [], isolated: false, read_only: true },
          "lentes-brainstorm/brainstorm-design": { agent: "egm-design", skills: [], optional_skills: [], isolated: false, read_only: true },
          "lentes-brainstorm/brainstorm-inventive": { agent: "egm-inventive-catalyst", skills: [], optional_skills: [], isolated: false, read_only: true },
          "lentes-brainstorm/brainstorm-structural": { agent: "egm-structural", skills: [], optional_skills: [], isolated: false, read_only: true },
          "lentes-brainstorm/brainstorm-ux": { agent: "egm-comprehension", skills: [], optional_skills: [], isolated: false, read_only: true },
          "lentes-brainstorm/brainstorm-migration": { agent: "egm-implementation-readiness", skills: [], optional_skills: [], isolated: false, read_only: true },
          "lentes-brainstorm/brainstorm-observability": { agent: "egm-codebase-details", skills: [], optional_skills: [], isolated: false, read_only: true },
          rascunho: { agent: "egm-elephant", skills: ["egm-elefante", "egm-padrao-spec", "egm-padrao-prontidao"], optional_skills: [], isolated: false, read_only: true },
          "revisao-zoom-out/zoom-out": { agent: "egm-zoom-out", skills: ["egm-padrao-zoom-out"], optional_skills: [], isolated: true, read_only: true },
          "revisao-zoom-out/catalisador-inventivo": { agent: "egm-inventive-catalyst", skills: [], optional_skills: [], isolated: true, read_only: true },
          "teste-compreensao": { agent: "egm-comprehension", skills: [], optional_skills: [], isolated: true, read_only: true },
          "revisao-critica/critico-design": { agent: "egm-design", skills: ["egm-padrao-spec"], optional_skills: [], isolated: true, read_only: true },
          "revisao-critica/estrutural": { agent: "egm-structural", skills: ["egm-padrao-spec"], optional_skills: [], isolated: true, read_only: true },
          "revisao-critica/estilo": { agent: "egm-style", skills: [], optional_skills: [], isolated: true, read_only: true },
          "zoom-out-intermediario": { agent: "egm-zoom-out", skills: ["egm-padrao-zoom-out"], optional_skills: [], isolated: true, read_only: true },
          "revisao-prontidao/prontidao-implementacao": { agent: "egm-implementation-readiness", skills: ["egm-padrao-prontidao"], optional_skills: [], isolated: true, read_only: true },
          "revisao-prontidao/detalhes-codigo": { agent: "egm-codebase-details", skills: ["egm-padrao-prontidao"], optional_skills: [], isolated: true, read_only: true },
          "revisao-prontidao/estilo-plano": { agent: "egm-style", skills: [], optional_skills: [], isolated: true, read_only: true },
          resolver: { agent: "egm-elephant", skills: ["egm-resolver"], optional_skills: [], isolated: false, read_only: true },
          "relatorio-drift": { agent: "egm-codebase-details", skills: ["egm-drift"], optional_skills: [], isolated: false, read_only: true },
        },
      },
    };

    const homeDir = await makeTempDir("devx-matrix-home-");
    const workingDirectory = await makeTempDir("devx-matrix-work-");
    const store = new WorkflowStore({ homeDir });
    for (const cfg of Object.values(expectedPackages)) {
      await store.add(path.join(REPO_ROOT, "examples", cfg.dir));
    }
    const { workflowRegistry } = createHarness({ workingDirectory, homeDir, mock: true });
    await workflowRegistry.discover();

    let totalAgents = 0;
    let totalAssignments = 0;
    for (const [wfId, cfg] of Object.entries(expectedPackages)) {
      const entry = workflowRegistry.getEntry(wfId)!;
      expect(entry.privateAgentDir).toBeTruthy();
      const privateAgents = new AgentRegistry([entry.privateAgentDir!]);
      await privateAgents.discover();

      // Conjunto exato de IDs privados (sem ausentes nem órfãos)
      const actualIds = [...privateAgents.listAvailableIds()].sort();
      const expectedIds = Object.keys(cfg.agents).sort();
      expect(actualIds, `${wfId}: conjunto exato de agentes privados`).toEqual(expectedIds);
      totalAgents += actualIds.length;

      for (const [agentId, spec] of Object.entries(cfg.agents)) {
        const def = await privateAgents.loadAgent(agentId, {});
        expect(def.role, `${wfId}/${agentId}: role`).toBe(spec.role);
        expect(def.tools, `${wfId}/${agentId}: tools`).toEqual(spec.tools);
        expect(def.default_skills, `${wfId}/${agentId}: default_skills`).toEqual([]);
      }

      // Matriz exata de atribuições (etapas + branches paralelas)
      const actualAssignments: Record<
        string,
        { agent: string; skills: string[]; optional_skills: string[]; isolated: boolean; read_only: boolean }
      > = {};
      for (const stage of entry.workflow.stages) {
        if (stage.kind === "parallel") {
          for (const branch of stage.branches) {
            actualAssignments[`${stage.id}/${branch.id}`] = {
              agent: branch.agent,
              skills: branch.skills,
              optional_skills: branch.optional_skills,
              isolated: Boolean(branch.isolated ?? stage.isolated ?? false),
              read_only: true,
            };
          }
        } else if (stage.kind === "agent" && stage.agent) {
          actualAssignments[stage.id] = {
            agent: stage.agent,
            skills: stage.skills,
            optional_skills: stage.optional_skills,
            isolated: Boolean(stage.isolated ?? false),
            read_only: Boolean(stage.read_only ?? false),
          };
        }
      }
      expect(actualAssignments, `${wfId}: matriz exata de atribuições`).toEqual(cfg.assignments);
      totalAssignments += Object.keys(actualAssignments).length;
    }

    expect(totalAgents).toBe(33);
    expect(totalAssignments).toBe(49);
  });
});
