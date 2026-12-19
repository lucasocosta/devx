import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AgentDefinitionSchema,
  createHarness,
  WorkflowStore,
  AgentRegistry,
  MockAgentRuntime,
  RESERVED_BUILTIN_WORKFLOW_IDS,
  SkillRegistry,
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
    expect(tomlBlocks.length).toBe(4);

    // 1: AgentDefinitionSchema, 2: ToolDefinitionSchema, 3 e 4: WorkflowDefinitionSchema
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

    const homeDir = await makeTempDir("devx-perfil-");
    const workingDirectory = await makeTempDir("devx-projeto-");
    const store = new WorkflowStore({ homeDir });
    for (const [indice, wf] of [wf1, wf2].entries()) {
      const pacote = path.join(homeDir, wf.id);
      await mkdir(pacote);
      await writeFile(path.join(pacote, "workflow.toml"), tomlBlocks[indice + 2]!);
      expect((await store.add(pacote)).id).toBe(wf.id);
    }
    const runtime = new MockAgentRuntime();
    const { workflowRegistry, agentRegistry, skillRegistry: skills, toolRegistry, mcpRegistry, engine } =
      createHarness({ workingDirectory, homeDir, runtime });
    await workflowRegistry.discover();
    for (const id of [wf1.id, wf2.id]) {
      const entrada = workflowRegistry.getEntry(id)!;
      expect(entrada.sourceKind).toBe("installed");
      const validacao = await workflowRegistry.validateReferences(
        entrada.workflow, agentRegistry, skills, toolRegistry,
        { validateToolDefinitions: true, validateMcpDefinitions: true, mcpRegistry },
      );
      expect(validacao.errors).toEqual([]);
    }
    const opcoes = { workingDirectory, task: "Auditar contratos", autoApprove: true };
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

    const { workflowRegistry, agentRegistry, skillRegistry, toolRegistry, mcpRegistry, engine } =
      createHarness({ workingDirectory, homeDir, mock: true, runtime: new MockAgentRuntime() });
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

      const defaultRun = await engine.run({
        workingDirectory,
        task: `Validar exemplo ${ex.dir}`,
        workflowId: ex.id,
        autoApprove: true,
      });
      expect(defaultRun.status).toBe("completed");

      const fullRun = await engine.run({
        workingDirectory,
        task: `Validar exemplo ${ex.dir} com opcionais`,
        workflowId: ex.id,
        autoApprove: true,
        includeOptionalStages: ex.optionals,
      });
      expect(fullRun.status).toBe("completed");
    }
  });
});
