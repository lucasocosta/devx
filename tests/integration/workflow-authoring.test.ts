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

      exampleRuntime.calls.length = 0;
      const defaultRun = await engine.run({
        workingDirectory,
        task: `Validar exemplo ${ex.dir}`,
        workflowId: ex.id,
        autoApprove: true,
      });
      expect(defaultRun.status).toBe("completed");
      expect(exampleRuntime.calls.find(call => call.workflowId === "verify-and-test")?.askUser).toBe(true);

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
    expect(hook("bmad/scripts/checar-contrato.mjs", "plan", { artifacts: { plan: "~~~\nPRONTO: SIM\nPENDENCIAS: 0\n~~~" } })).toBe(1);
    expect(hook("bmad/scripts/checar-contrato.mjs", "review", { verdict: "pass", output: "VERDICT: patch" })).toBe(1);
  });

  it.each(["superpowers", "bmad", "spec-kit"])("%s distingue NO_VCS e UNBORN e recusa bases inválidas", async dir => {
    const cwd = await makeTempDir("devx-base-");
    const script = path.join(REPO_ROOT, "examples", dir, "scripts/coletar-diff.mjs");
    const run = (mode: string, baseline?: string) => spawnSync(process.execPath, [script, mode], {
      cwd, encoding: "utf8", input: JSON.stringify({ artifacts: { baseline } }),
    });
    const semGit = run("baseline").stdout;
    const bypass = run("diff", semGit);
    expect(bypass.status).toBe(0);
    expect(bypass.stdout).toContain("VCS: NO_VCS");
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
    const runtime = new MockAgentRuntime({
      scripts: {
        planejar: async req => ({
          output: [...(req.captureSections ?? []), "PRONTO: SIM", "PENDENCIAS: 0"].join("\n"),
        }),
        test: { output: "STATUS: PASS" },
        revisar: async req => ({
          output: [...(req.captureSections ?? []), "VERDICT: " + (req.attempt === 1 ? cause : "pass")].join("\n"),
        }),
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
                ? "## Achados\nBloqueante\n## Fora do julgamento\nN\n## Veredito\nVERDICT: fix"
                : "## Achados\nNenhum\n## Fora do julgamento\nN\n## Veredito\nVERDICT: pass",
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
});
