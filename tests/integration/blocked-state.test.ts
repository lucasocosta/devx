import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildResumePlan,
  chooseDefaultMockVerdict,
  computeResumePoint,
  createExistingWorktreeContext,
  createHarness,
  formatSessionDetailCli,
  formatSessionListCli,
  formatSessionStatsCli,
  GitWorktreeSandbox,
  LocalScriptExecutor,
  MockAgentRuntime,
  RecordReplayRuntime,
  RESERVED_TRANSITION_TARGETS,
  runDoctor,
  SessionStore,
  WorkflowDefinitionSchema,
  WorkflowStore,
  type AgentRuntime,
  type IntegrationProvider,
  type PublishResultInput,
  type StageRunRequest,
  type StageRunResponse,
} from "../../src/index.js";
import { CLI_EXIT_CODES, exitCodeForWorkflowStatus, parseCliArgs, runCli } from "../../src/cli.js";

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function initGitRepo(dir: string): Promise<void> {
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "DevX Test",
    GIT_AUTHOR_EMAIL: "devx@example.com",
    GIT_COMMITTER_NAME: "DevX Test",
    GIT_COMMITTER_EMAIL: "devx@example.com",
  };
  await execFileAsync("git", ["init", "-b", "main"], { cwd: dir, env });
  await writeFile(path.join(dir, "README.md"), "# repo\n", "utf8");
  await execFileAsync("git", ["add", "-A"], { cwd: dir, env });
  await execFileAsync("git", ["commit", "-m", "initial"], { cwd: dir, env });
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Estado blocked: schema, veredito, publicação, propagação e retomada", () => {
  it("reserva 'block' em RESERVED_TRANSITION_TARGETS, rejeita etapa com id='block' e não escolhe 'block' no mock", () => {
    expect(RESERVED_TRANSITION_TARGETS.has("block")).toBe(true);
    expect(chooseDefaultMockVerdict({ blocked: "block", ok: "next" })).toBe("ok");
    expect(chooseDefaultMockVerdict({ blocked: "block", review: "gate" })).toBe("review");

    const invalid = WorkflowDefinitionSchema.safeParse({
      id: "wf-reserved",
      name: "Reservado",
      description: "Etapa com ID reservado",
      stages: [
        {
          id: "block",
          title: "Etapa inválida",
          agent: "developer",
          prompt_template: "Faça {{task}}",
        },
      ],
    });
    expect(invalid.success).toBe(false);
    expect(invalid.error?.issues.some((issue) => issue.message.includes("ID de etapa reservado"))).toBe(true);
  });

  it("veredito -> block encerra ANTES de validar outputs obrigatórios, hooks after, gate e publicação, preservando diagnóstico e restaurando aprovado", async () => {
    const homeDir = await makeTempDir("devx-blocked-verdict-home-");
    const cwd = await makeTempDir("devx-blocked-verdict-work-");

    const pkgDir = path.join(homeDir, "pkg-block-order");
    await mkdir(path.join(pkgDir, "scripts"), { recursive: true });
    const hookMarker = path.join(cwd, "after-hook-ran.txt");
    await writeFile(
      path.join(pkgDir, "scripts", "after.mjs"),
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(hookMarker)}, "ran");`,
      "utf8",
    );
    await writeFile(
      path.join(pkgDir, "workflow.toml"),
      `
id = "wf-block-order"
name = "Fluxo com Bloqueio"
description = "Verifica ordem crítica de block antes de outputs, hooks, gate e publicação"

[artifacts]
dir = ".devx/specs/test"

[[stages]]
id = "spec"
title = "Especificar"
agent = "architect"
prompt_template = "Crie spec para {{task}}"

[[stages.outputs]]
key = "spec"
mode = "capture"
path = "{{artifacts_dir}}/spec.md"

[[stages]]
id = "implement"
title = "Implementar"
agent = "developer"
gate = "approval"
gate_allow_skip = false
reuse_session = true
max_attempts = 3
prompt_template = "Implemente {{task}} com {{artifacts.spec}}\\n{{feedback}}"

[[stages.outputs]]
key = "impl"
mode = "file"
path = "{{artifacts_dir}}/implementation.md"
required = true
required_sections = ["## Alterações Aplicadas"]

[[stages.after]]
name = "verify-after"
script = "scripts/after.mjs"

[stages.on]
done = "next"
blocked = "block"
`,
      "utf8",
    );

    const store = new WorkflowStore({ homeDir });
    await store.add(pkgDir);

    let implementCalls = 0;
    let gateOpened = false;
    let capturedResumeFeedback = "";

    const customRuntime: AgentRuntime = {
      name: "custom-block-runtime",
      async executeStage(req: StageRunRequest): Promise<StageRunResponse> {
        if (req.stageId === "spec") {
          return { status: "passed", output: "# Spec Aprovada v1", invokedSkills: [], sdkSessionId: "sdk-spec-1", sessionDetached: true };
        }
        implementCalls += 1;
        if (implementCalls === 1) {
          // Simula o agente gravando apenas diagnóstico (SEM seção obrigatória "## Alterações Aplicadas")
          // e alterando o arquivo spec.md já aprovado (que NÃO deve ser corrompido)
          const implFile = path.join(cwd, ".devx", "specs", "test", "implementation.md");
          await mkdir(path.dirname(implFile), { recursive: true });
          await writeFile(implFile, "# Análise de Ambiguidade\nSem discriminador em dadosSeguro == null.", "utf8");
          return {
            status: "passed",
            output: [
              "Não é seguro implementar com dadosSeguro == null.",
              "MOTIVO: Falta discriminador explícito de domínio (token sk-secret12345678901234567890).",
              "ACAO: Confirmar contrato com o dono do domínio e informar a decisão na retomada.",
              "",
              "VERDICT: blocked",
            ].join("\n"),
            invokedSkills: [],
            sdkSessionId: "sdk-impl-blocked",
            sessionDetached: true,
          };
        }
        capturedResumeFeedback = req.prompt;
        const implFile = path.join(cwd, ".devx", "specs", "test", "implementation.md");
        await writeFile(implFile, "## Alterações Aplicadas\nUsado discriminador motivoRemocao.", "utf8");
        return {
          status: "passed",
          output: "Implementado com discriminador.\n\nVERDICT: done",
          invokedSkills: [],
          sdkSessionId: "sdk-impl-ok",
          sessionDetached: true,
        };
      },
    };

    const harness = createHarness({ workingDirectory: cwd, homeDir, runtime: customRuntime });
    const state = await harness.engine.run({
      task: "Implementar regra de seguro",
      workingDirectory: cwd,
      workflowId: "wf-block-order",
      permissions: { mode: "approve-all" },
      approvalHandler: async () => {
        gateOpened = true;
        return { action: "approve" };
      },
    });

    // 1. Terminou como blocked na 1ª tentativa, sem retries, sem gate, sem hook after, sem publicar impl
    expect(state.status).toBe("blocked");
    expect(implementCalls).toBe(1);
    expect(gateOpened).toBe(false);
    await expect(readFile(hookMarker, "utf8")).rejects.toThrow();
    expect(state.artifacts.impl).toBeUndefined();
    expect(state.reusableSessions?.["implement"]).toBeUndefined();
    expect(state.blocker).toBeDefined();
    expect(state.blocker?.source).toBe("verdict");
    expect(state.blocker?.verdict).toBe("blocked");
    expect(state.blocker?.reason).toContain("Falta discriminador explícito de domínio");
    expect(state.blocker?.reason).not.toContain("sk-secret12345678901234567890");
    expect(state.blocker?.actionRequired).toContain("Confirmar contrato com o dono do domínio");
    expect(state.blocker?.diagnosticPaths).toContain(".devx/specs/test/implementation.md");

    // 2. Histórico, resumo, stats, doctor e prune
    const session = await harness.sessionStore!.get(state.runId);
    expect(session?.status).toBe("blocked");
    expect(session?.blocker?.reason).toContain("Falta discriminador explícito");
    expect(computeResumePoint(session!)?.fromStage).toBe("implement");
    expect(computeResumePoint(session!)?.reason).toContain("Bloqueada em");

    const detailCli = formatSessionDetailCli(session!);
    expect(detailCli).toContain("Bloqueio:");
    expect(detailCli).toContain(`devx resume ${state.runId} --feedback`);

    const list = await harness.sessionStore!.list({ workingDirectory: cwd, status: "blocked" });
    expect(list).toHaveLength(1);
    expect(formatSessionListCli(list, { scopeLabel: "teste" })).toContain("bloqueio (implement)");

    const stats = await harness.sessionStore!.stats({ workingDirectory: cwd, includeSimulated: true });
    expect(stats.byStatus.blocked).toBe(1);
    expect(stats.successRate).toBe(0);
    expect(formatSessionStatsCli(stats, "teste")).toContain("1 bloqueadas");

    // prune protege sessões blocked por padrão
    const pruneDefault = await harness.sessionStore!.prune({ workingDirectory: cwd });
    expect(pruneDefault.removed).toHaveLength(0);
    expect(pruneDefault.keptBlocked.map((s) => s.runId)).toEqual([state.runId]);

    // doctor lê sessão blocked com status ok
    const doctorReport = await runDoctor({
      workingDirectory: cwd,
      homeDir,
      workflowRegistry: harness.workflowRegistry,
      agentRegistry: harness.agentRegistry,
      skillRegistry: harness.skillRegistry,
      sessionStore: harness.sessionStore!,
      runtime: new MockAgentRuntime(),
      mock: true,
    });
    const sessionCheck = doctorReport.checks.find((c) => c.id === "sessions.store");
    expect(sessionCheck?.status).toBe("ok");

    // 3. Retomada com feedback entrega a decisão e conclui
    const plan = await buildResumePlan(session!, {
      workingDirectory: cwd,
      homeDir,
      feedback: "Usar campo motivoRemocao=PERDA_ELEGIBILIDADE no payload.",
    });
    expect(plan.fromStage).toBe("implement");
    expect(plan.resumeBlockedStageId).toBe("implement");
    expect(plan.initialFeedback).toContain("motivoRemocao=PERDA_ELEGIBILIDADE");

    const resumed = await harness.engine.run({
      task: plan.task,
      workingDirectory: cwd,
      workflowId: plan.workflowId,
      fromStage: plan.fromStage,
      automaticResume: plan.automaticResume,
      resumeBlockedStageId: plan.resumeBlockedStageId,
      initialArtifacts: plan.initialArtifacts,
      initialFeedback: plan.initialFeedback,
      resumedFromRunId: plan.resumedFromRunId,
      permissions: { mode: "approve-all" },
      approvalHandler: async () => ({ action: "approve" }),
    });
    expect(resumed.status).toBe("completed");
    expect(capturedResumeFeedback).toContain("motivoRemocao=PERDA_ELEGIBILIDADE");
    expect(await readFile(hookMarker, "utf8")).toBe("ran");

    // prune com includeBlocked remove a sessão bloqueada antiga
    const pruneAll = await harness.sessionStore!.prune({ workingDirectory: cwd, includeBlocked: true });
    expect(pruneAll.removed.map((s) => s.runId)).toContain(state.runId);
  });

  it("edição no gate HITL que altera o veredito para block desfaz publicação e não roda after pós-gate", async () => {
    const homeDir = await makeTempDir("devx-blocked-gate-home-");
    const cwd = await makeTempDir("devx-blocked-gate-work-");

    const pkgDir = path.join(homeDir, "pkg-gate-block");
    await mkdir(path.join(pkgDir, "scripts"), { recursive: true });
    const hookCounter = path.join(cwd, "hook-count.txt");
    await writeFile(
      path.join(pkgDir, "scripts", "after.mjs"),
      `import { appendFileSync } from "node:fs"; appendFileSync(${JSON.stringify(hookCounter)}, "1");`,
      "utf8",
    );
    await writeFile(
      path.join(pkgDir, "workflow.toml"),
      `
id = "wf-gate-block"
name = "Gate para Block"
description = "Edição durante gate muda veredito para block"

[artifacts]
dir = ".devx/specs/gate-block"

[[stages]]
id = "review"
title = "Revisar"
agent = "architect"
gate = "approval"
prompt_template = "Revise {{task}}"

[[stages.outputs]]
key = "report"
mode = "capture"
path = "{{artifacts_dir}}/report.md"

[[stages.after]]
name = "count-after"
script = "scripts/after.mjs"

[stages.on]
ok = "next"
blocked = "block"
`,
      "utf8",
    );
    await new WorkflowStore({ homeDir }).add(pkgDir);

    const runtime = new MockAgentRuntime({
      scripts: {
        review: { output: "Tudo pronto inicialmente.\n\nVERDICT: ok" },
      },
    });
    const harness = createHarness({ workingDirectory: cwd, homeDir, runtime, scriptExecutor: new LocalScriptExecutor() });
    const state = await harness.engine.run({
      task: "Validar edição no gate",
      workingDirectory: cwd,
      workflowId: "wf-gate-block",
      permissions: { mode: "approve-all" },
      approvalHandler: async (req) => {
        const reportPath = req.producedArtifacts?.[0]?.path;
        expect(reportPath).toBeTruthy();
        await writeFile(
          reportPath!,
          "Falta aprovação do jurídico.\nMOTIVO: Aguardando parecer jurídico.\n\nVERDICT: blocked",
          "utf8",
        );
        return { action: "approve" };
      },
    });

    expect(state.status).toBe("blocked");
    expect(state.artifacts.report).toBeUndefined();
    expect(state.blocker?.reason).toContain("Aguardando parecer jurídico");
    // Hook after rodou apenas 1 vez (antes do gate), NÃO rodou pós-gate após editar para block
    expect(await readFile(hookCounter, "utf8")).toBe("1");
  });

  it("edição no gate para block sem required_sections não cai em on_fail e redige secret_env opaco em histórico e integração", async () => {
    const homeDir = await makeTempDir("devx-blocked-secret-home-");
    const cwd = await makeTempDir("devx-blocked-secret-work-");
    const prevSecret = process.env.DEVX_TEST_OPAQUE_SECRET;
    process.env.DEVX_TEST_OPAQUE_SECRET = "OPAQUE_DOMAIN_SECRET_999888";

    try {
      const pkgDir = path.join(homeDir, "pkg-gate-secret");
      await mkdir(pkgDir, { recursive: true });
      await writeFile(
        path.join(pkgDir, "workflow.toml"),
        `
id = "wf-gate-secret"
name = "Gate Secreto"
description = "Edição no gate remove required_sections e inclui secret_env"

[artifacts]
dir = ".devx/specs/gate-secret"

[[stages]]
id = "prep"
title = "Preparar"
agent = "architect"
prompt_template = "Prep {{task}}"

[[stages]]
id = "deliver"
title = "Entregar"
agent = "developer"
gate = "approval"
on_fail = "prep"
max_attempts = 3
prompt_template = "Entregue {{task}}"

[[stages.outputs]]
key = "delivery"
mode = "capture"
path = "{{artifacts_dir}}/delivery.md"
required_sections = ["## Entrega"]

[stages.on]
ok = "next"
blocked = "block"
`,
        "utf8",
      );
      await new WorkflowStore({ homeDir }).add(pkgDir);

      let prepCalls = 0;
      const runtime: AgentRuntime = {
        name: "custom-secret-runtime",
        async executeStage(req: StageRunRequest): Promise<StageRunResponse> {
          if (req.stageId === "prep") {
            prepCalls += 1;
            return { status: "passed", output: "Prep OK", invokedSkills: [] };
          }
          return {
            status: "passed",
            output: "## Entrega\nTudo implementado.\n\nVERDICT: ok",
            invokedSkills: [],
          };
        },
      };

      const publishedSummaries: PublishResultInput[] = [];
      const provider: IntegrationProvider = {
        name: "mock-provider",
        async publishWorkflowSummary(input) {
          publishedSummaries.push(input);
        },
      };

      const harness = createHarness({ workingDirectory: cwd, homeDir, runtime, integrations: [provider] });
      const state = await harness.engine.run({
        task: "Validar secret_env no gate",
        workingDirectory: cwd,
        workflowId: "wf-gate-secret",
        permissions: { mode: "approve-all", secret_env: ["DEVX_TEST_OPAQUE_SECRET"] },
        approvalHandler: async (req) => {
          const deliveryPath = req.producedArtifacts?.[0]?.path!;
          // Remove a seção obrigatória "## Entrega" e coloca um valor opaco de secret_env no MOTIVO
          await writeFile(
            deliveryPath,
            "MOTIVO: Falta chave OPAQUE_DOMAIN_SECRET_999888 do parceiro.\n\nVERDICT: blocked",
            "utf8",
          );
          return { action: "approve" };
        },
      });

      expect(state.status).toBe("blocked");
      expect(prepCalls).toBe(1); // NÃO acionou on_fail = "prep"!
      expect(state.blocker?.reason).not.toContain("OPAQUE_DOMAIN_SECRET_999888");
      expect(state.stopReason).not.toContain("OPAQUE_DOMAIN_SECRET_999888");
      expect(publishedSummaries).toHaveLength(1);
      expect(publishedSummaries[0]?.status).toBe("blocked");
      expect(publishedSummaries[0]?.summary).not.toContain("OPAQUE_DOMAIN_SECRET_999888");

      const saved = await harness.sessionStore!.get(state.runId);
      expect(JSON.stringify(saved)).not.toContain("OPAQUE_DOMAIN_SECRET_999888");
    } finally {
      if (prevSecret === undefined) delete process.env.DEVX_TEST_OPAQUE_SECRET;
      else process.env.DEVX_TEST_OPAQUE_SECRET = prevSecret;
    }
  });

  it("restaura artefato previamente aprovado sobrescrito antes de VERDICT: blocked e ignora capture preexistente intacto em diagnosticPaths", async () => {
    const homeDir = await makeTempDir("devx-blocked-restore-home-");
    const cwd = await makeTempDir("devx-blocked-restore-work-");

    // Cria um arquivo capture preexistente que NÃO deve aparecer como diagnóstico se a etapa não o tocar
    const untouchedCapture = path.join(cwd, ".devx", "specs", "restore", "summary.md");
    await mkdir(path.dirname(untouchedCapture), { recursive: true });
    await writeFile(untouchedCapture, "# Preexistente Intacto", "utf8");

    const pkgDir = path.join(homeDir, "pkg-restore-block");
    await mkdir(pkgDir, { recursive: true });
    await writeFile(
      path.join(pkgDir, "workflow.toml"),
      `
id = "wf-restore-block"
name = "Restauração no Bloqueio"
description = "Garante restauração de artefato aprovado e exclusão de capture intacto"

[artifacts]
dir = ".devx/specs/restore"

[[stages]]
id = "implement"
title = "Implementar"
agent = "developer"
max_attempts = 3
prompt_template = "Impl {{task}} {{feedback}}"

[[stages.outputs]]
key = "doc"
mode = "file"
path = "{{artifacts_dir}}/doc.md"

[[stages.outputs]]
key = "summary"
mode = "capture"
path = "{{artifacts_dir}}/summary.md"

[stages.on]
ok = "next"
blocked = "block"

[[stages]]
id = "review"
title = "Revisar"
agent = "architect"
prompt_template = "Revise {{task}}"

[stages.on]
ok = "complete"
fix = "implement"
`,
      "utf8",
    );
    await new WorkflowStore({ homeDir }).add(pkgDir);

    const docPath = path.join(cwd, ".devx", "specs", "restore", "doc.md");
    let implCalls = 0;
    const runtime: AgentRuntime = {
      name: "custom-restore-runtime",
      async executeStage(req: StageRunRequest): Promise<StageRunResponse> {
        if (req.stageId === "implement") {
          implCalls += 1;
          if (implCalls === 1) {
            await writeFile(docPath, "# Versão Aprovada v1", "utf8");
            return { status: "passed", output: "Resumo v1\n\nVERDICT: ok", invokedSkills: [] };
          }
          // Na 2ª passagem (após review -> fix), sobrescreve doc.md aprovado e depois bloqueia
          await writeFile(docPath, "# Rascunho Bloqueado v2", "utf8");
          return { status: "passed", output: "MOTIVO: Ambiguidade na correção.\n\nVERDICT: blocked", invokedSkills: [] };
        }
        return { status: "passed", output: "Ajuste o doc.\n\nVERDICT: fix", invokedSkills: [] };
      },
    };

    const harness = createHarness({ workingDirectory: cwd, homeDir, runtime });
    const state = await harness.engine.run({
      task: "Testar restauração de aprovado",
      workingDirectory: cwd,
      workflowId: "wf-restore-block",
    });

    expect(state.status).toBe("blocked");
    // O arquivo aprovado v1 foi restaurado no disco!
    expect(await readFile(docPath, "utf8")).toBe("# Versão Aprovada v1");
    // A cópia do rascunho v2 foi salva em rascunhos/ e listada em diagnosticPaths
    const draftRel = state.blocker?.diagnosticPaths?.find((p) => p.includes("rascunhos") && p.endsWith("doc.md"));
    expect(draftRel).toBeTruthy();
    expect(await readFile(path.join(cwd, draftRel!), "utf8")).toBe("# Rascunho Bloqueado v2");
    // O arquivo capture preexistente intacto NÃO foi listado em diagnosticPaths
    expect(state.blocker?.diagnosticPaths?.some((p) => p.endsWith("summary.md"))).toBe(false);
  });

  it("ask_user (legacy), elicitation (defer + replay v3) e tester (DEFER_VALIDATION) encerram como blocked distinto de aborted", async () => {
    const homeDir = await makeTempDir("devx-blocked-ask-home-");
    const cwd = await makeTempDir("devx-blocked-ask-work-");

    const pkgDir = path.join(homeDir, "pkg-ask-defer");
    await mkdir(pkgDir, { recursive: true });
    await writeFile(
      path.join(pkgDir, "workflow.toml"),
      `
id = "wf-ask-defer"
name = "Pergunta Adiada"
description = "Testa adiamento tipado em ask_user e elicitation"

[[stages]]
id = "ask-legacy"
title = "Pergunta Legacy"
agent = "architect"
ask_user = true
prompt_template = "Pergunte sobre {{task}}"

[[stages]]
id = "ask-form"
title = "Formulário"
agent = "architect"
ask_user = true
ask_user_mode = "elicitation"
prompt_template = "Colete dados de {{task}}"
`,
      "utf8",
    );
    await new WorkflowStore({ homeDir }).add(pkgDir);

    // 1. Legacy ask_user com deferred: true -> blocked + record/replay v3 preservando a pergunta original!
    const legacyCassettePath = path.join(cwd, "legacy-defer-cassette.jsonl");
    const legacyRuntime = new MockAgentRuntime({
      scripts: {
        "ask-legacy": {
          askUser: [{ question: "Qual evento o PO escolheu?", choices: ["A", "B"] }],
          output: "Resposta: {{ask_user_answers}}",
        },
      },
    });
    const legacyRecorder = new RecordReplayRuntime({ mode: "record", cassettePath: legacyCassettePath, innerRuntime: legacyRuntime });
    const h1 = createHarness({ workingDirectory: cwd, homeDir, runtime: legacyRecorder });
    const s1 = await h1.engine.run({
      task: "Caso legacy",
      workingDirectory: cwd,
      workflowId: "wf-ask-defer",
      userInputHandler: async () => ({ answer: "", wasFreeform: false, deferred: true }),
    });
    await legacyRecorder.stop();
    expect(s1.status).toBe("blocked");
    expect(s1.blocker?.source).toBe("user_input");
    expect(s1.blocker?.reason).toContain("Qual evento o PO escolheu?");

    const legacyReplayer = new RecordReplayRuntime({ mode: "replay", cassettePath: legacyCassettePath });
    const h1Replay = createHarness({ workingDirectory: cwd, homeDir, runtime: legacyReplayer });
    const s1Replay = await h1Replay.engine.run({
      task: "Caso legacy",
      workingDirectory: cwd,
      workflowId: "wf-ask-defer",
      userInputHandler: async () => ({ answer: "", wasFreeform: false, deferred: true }),
    });
    expect(s1Replay.status).toBe("blocked");
    expect(s1Replay.blocker?.source).toBe("user_input");
    expect(s1Replay.blocker?.reason).toContain("Qual evento o PO escolheu?");

    // 2. Legacy ask_user com cancelled: true -> aborted (distinto de blocked!)
    const hCancel = createHarness({ workingDirectory: cwd, homeDir, runtime: legacyRuntime });
    const sCancel = await hCancel.engine.run({
      task: "Caso cancelado",
      workingDirectory: cwd,
      workflowId: "wf-ask-defer",
      userInputHandler: async () => ({ answer: "", wasFreeform: true, cancelled: true }),
    });
    expect(sCancel.status).toBe("aborted");

    // 3. Elicitation com action: "defer" -> blocked + record/replay v3
    const cassettePath = path.join(cwd, "defer-cassette.jsonl");
    const formInner = new MockAgentRuntime({
      scripts: {
        "ask-legacy": { output: "Sem perguntas." },
        "ask-form": {
          elicitation: [
            {
              message: "Informe o discriminador de domínio",
              requestedSchema: {
                type: "object",
                properties: {
                  discriminador: { type: "string", title: "Discriminador" },
                },
                required: ["discriminador"],
              },
            },
          ],
          output: "OK",
        },
      },
    });
    const recorder = new RecordReplayRuntime({ mode: "record", cassettePath, innerRuntime: formInner });
    const hRec = createHarness({ workingDirectory: cwd, homeDir, runtime: recorder });
    const sRec = await hRec.engine.run({
      task: "Caso elicitation",
      workingDirectory: cwd,
      workflowId: "wf-ask-defer",
      userInputHandler: async () => ({ answer: "ok", wasFreeform: true }),
      elicitationHandler: async () => ({ action: "defer" }),
    });
    await recorder.stop();
    expect(sRec.status).toBe("blocked");
    expect(sRec.blocker?.source).toBe("user_input");
    expect(sRec.blocker?.reason).toContain("Informe o discriminador de domínio");

    const replayer = new RecordReplayRuntime({ mode: "replay", cassettePath });
    const hReplay = createHarness({ workingDirectory: cwd, homeDir, runtime: replayer });
    const sReplay = await hReplay.engine.run({
      task: "Caso elicitation",
      workingDirectory: cwd,
      workflowId: "wf-ask-defer",
      userInputHandler: async () => ({ answer: "ok", wasFreeform: true }),
      elicitationHandler: async () => ({ action: "defer" }),
    });
    expect(sReplay.status).toBe("blocked");
    expect(sReplay.blocker?.source).toBe("user_input");

    // 4. Tester com DEFER_VALIDATION -> blocked (não mais aborted)
    const testerRuntime = new MockAgentRuntime({
      scripts: {
        test: {
          askUser: [{ question: "Consegue validar no ambiente real?", choices: ["Sim, passou", "Não, encontrei um problema"] }],
          output: "STATUS: PASS",
        },
      },
    });
    const hTester = createHarness({ workingDirectory: cwd, homeDir, runtime: testerRuntime });
    const sTester = await hTester.engine.run({
      task: "Validar no ambiente",
      workingDirectory: cwd,
      workflowId: "verify-and-test",
      userInputHandler: async (req) => {
        expect(req.choices).toContain("Não consigo validar agora");
        return { answer: "Não consigo validar agora", wasFreeform: false };
      },
    });
    expect(sTester.status).toBe("blocked");
    expect(sTester.blocker?.source).toBe("user_input");
  });

  it("propaga blocked em sub-workflow e for_each sem disparar on_fail, preserva checkpoints concluídos e retoma no item bloqueado", async () => {
    const homeDir = await makeTempDir("devx-blocked-foreach-home-");
    const cwd = await makeTempDir("devx-blocked-foreach-work-");

    const childDir = path.join(homeDir, "pkg-child-item");
    await mkdir(childDir, { recursive: true });
    await writeFile(
      path.join(childDir, "workflow.toml"),
      `
id = "child-item"
name = "Item Filho"
description = "Sub-workflow de item que pode bloquear"

[[stages]]
id = "work"
title = "Trabalhar no Item"
agent = "developer"
prompt_template = "Item {{artifacts.item_id}} ({{feedback}})"

[stages.on]
ok = "next"
blocked = "block"
`,
      "utf8",
    );

    const parentDir = path.join(homeDir, "pkg-parent-batch");
    await mkdir(parentDir, { recursive: true });
    await writeFile(
      path.join(parentDir, "workflow.toml"),
      `
id = "parent-batch"
name = "Lote com Bloqueio"
description = "Testa propagação de block em for_each sem acionar on_fail"

[dependencies]
child-item = "../pkg-child-item"

[[stages]]
id = "plan"
title = "Planejar Itens"
agent = "architect"
prompt_template = "Liste itens para {{task}}"

[[stages.outputs]]
key = "tasks_json"
mode = "capture"

[[stages]]
id = "execute-items"
title = "Executar Itens"
kind = "workflow"
workflow = "child-item"
for_each = "tasks_json"
on_fail = "plan"
max_attempts = 3

[[stages.outputs]]
key = "results"
from = "work"
mode = "capture"
`,
      "utf8",
    );

    const store = new WorkflowStore({ homeDir });
    await store.add(parentDir);

    let planCalls = 0;
    const itemCalls: string[] = [];
    const itemPrompts = new Map<string, string>();
    let shouldBlockSecond = true;

    const batchRuntime: AgentRuntime = {
      name: "custom-batch-runtime",
      async executeStage(req: StageRunRequest): Promise<StageRunResponse> {
        if (req.stageId === "plan") {
          planCalls += 1;
          return {
            status: "passed",
            output: JSON.stringify([
              { id: "t1", title: "Tarefa 1" },
              { id: "t2", title: "Tarefa 2" },
              { id: "t3", title: "Tarefa 3" },
            ]),
            invokedSkills: [],
          };
        }
        const match = req.callPath?.match(/item\[([^\]]+)\]/);
        const itemId = match?.[1] ?? "unknown";
        itemCalls.push(itemId);
        itemPrompts.set(itemId, req.prompt);
        if (itemId === "t2" && shouldBlockSecond) {
          return {
            status: "passed",
            output: "MOTIVO: Falta definição de t2.\n\nVERDICT: blocked",
            invokedSkills: [],
          };
        }
        return {
          status: "passed",
          output: `Concluído ${itemId}.\n\nVERDICT: ok`,
          invokedSkills: [],
        };
      },
    };

    const harness = createHarness({ workingDirectory: cwd, homeDir, runtime: batchRuntime });
    const state = await harness.engine.run({
      task: "Processar lote",
      workingDirectory: cwd,
      workflowId: "parent-batch",
    });

    // Não acionou on_fail = "plan", preservou t1 concluído e bloqueou em t2
    expect(state.status).toBe("blocked");
    expect(planCalls).toBe(1);
    expect(itemCalls).toEqual(["t1", "t2"]);
    expect(state.blocker?.itemId).toBe("t2");
    expect(state.blocker?.callPath).toContain("item[t2]");
    expect(state.forEachCheckpoints?.["execute-items"]?.completedItems.map((i) => i.id)).toEqual(["t1"]);

    // Retoma: reaproveita t1, envia feedback de desbloqueio APENAS para t2 e executa t3 sem vazar o feedback de t2
    shouldBlockSecond = false;
    const session = await harness.sessionStore!.get(state.runId);
    const plan = await buildResumePlan(session!, {
      workingDirectory: cwd,
      homeDir,
      feedback: "Definido t2: usar fluxo padrão.",
    });
    expect(plan.resumeBlockedItemId).toBe("t2");
    const resumed = await harness.engine.run({
      task: plan.task,
      workingDirectory: cwd,
      workflowId: plan.workflowId,
      fromStage: plan.fromStage,
      automaticResume: plan.automaticResume,
      resumeBlockedStageId: plan.resumeBlockedStageId,
      resumeBlockedCallPath: plan.resumeBlockedCallPath,
      resumeBlockedItemId: plan.resumeBlockedItemId,
      initialArtifacts: plan.initialArtifacts,
      initialForEachCheckpoints: plan.initialForEachCheckpoints,
      initialFeedback: plan.initialFeedback,
      resumedFromRunId: plan.resumedFromRunId,
    });
    expect(resumed.status).toBe("completed");
    expect(itemCalls).toEqual(["t1", "t2", "t2", "t3"]);
    expect(itemPrompts.get("t2")).toContain("Definido t2: usar fluxo padrão.");
    expect(itemPrompts.get("t3")).not.toContain("Definido t2: usar fluxo padrão.");
  });

  it("preserva pendingJump em etapa bloqueada, não pula etapa opcional bloqueada no resume -y e exige aprovação obrigatória", async () => {
    const homeDir = await makeTempDir("devx-blocked-invariants-home-");
    const cwd = await makeTempDir("devx-blocked-invariants-work-");

    const pkgDir = path.join(homeDir, "pkg-invariants");
    await mkdir(pkgDir, { recursive: true });
    await writeFile(
      path.join(pkgDir, "workflow.toml"),
      `
id = "wf-invariants"
name = "Invariantes de Retomada"
description = "Etapa opcional bloqueada e gate obrigatório"

[[stages]]
id = "opt-refine"
title = "Refinamento Opcional"
agent = "architect"
optional = true
optional_default = "skip"
gate = "approval"
gate_allow_skip = false
prompt_template = "Refine {{task}} {{feedback}}"

[stages.on]
ok = "next"
blocked = "block"

[[stages]]
id = "build"
title = "Construir"
agent = "developer"
prompt_template = "Construa {{task}}"
`,
      "utf8",
    );
    await new WorkflowStore({ homeDir }).add(pkgDir);

    let refineCalls = 0;
    const runtime: AgentRuntime = {
      name: "custom-inv-runtime",
      async executeStage(req: StageRunRequest): Promise<StageRunResponse> {
        if (req.stageId === "opt-refine") {
          refineCalls += 1;
          if (refineCalls === 1) {
            return { status: "passed", output: "MOTIVO: Ambiguidade inicial.\n\nVERDICT: blocked", invokedSkills: [] };
          }
          return { status: "passed", output: "Refinamento concluído.\n\nVERDICT: ok", invokedSkills: [] };
        }
        return { status: "passed", output: "Build OK", invokedSkills: [] };
      },
    };

    const harness = createHarness({ workingDirectory: cwd, homeDir, runtime });
    const state = await harness.engine.run({
      task: "Testar invariantes",
      workingDirectory: cwd,
      workflowId: "wf-invariants",
      includeOptionalStages: ["opt-refine"],
    });
    expect(state.status).toBe("blocked");

    const session = await harness.sessionStore!.get(state.runId);
    expect(session?.status).toBe("blocked");

    // Não pode pular diretamente para "build" sem resolver a aprovação obrigatória de "opt-refine"
    await expect(
      buildResumePlan(session!, { workingDirectory: cwd, homeDir, fromStage: "build" }),
    ).rejects.toThrow(/aprovação obrigatória/i);

    // Retomar automaticamente em etapa opcional bloqueada com autoApprove NÃO pode pular opt-refine
    const plan = await buildResumePlan(session!, {
      workingDirectory: cwd,
      homeDir,
      feedback: "Ambiguidade resolvida.",
    });
    expect(plan.fromStage).toBe("opt-refine");
    expect(plan.resumeBlockedStageId).toBe("opt-refine");

    // Com autoApprove=true, opt-refine executa (não é pulada) e falha apenas no gate_allow_skip=false ao concluir!
    const resumedAuto = await harness.engine.run({
      task: plan.task,
      workingDirectory: cwd,
      workflowId: plan.workflowId,
      fromStage: plan.fromStage,
      automaticResume: plan.automaticResume,
      resumeBlockedStageId: plan.resumeBlockedStageId,
      initialFeedback: plan.initialFeedback,
      resumedFromRunId: plan.resumedFromRunId,
      autoApprove: true,
    });
    expect(refineCalls).toBe(2);
    expect(resumedAuto.status).toBe("failed");
    expect(resumedAuto.stopReason).toMatch(/gate_allow_skip = false/i);

    // E com pendingJump já presente na etapa, bloquear NÃO apaga pendingJump
    const pkgJump = path.join(homeDir, "pkg-jump-block");
    await mkdir(pkgJump, { recursive: true });
    await writeFile(
      path.join(pkgJump, "workflow.toml"),
      `
id = "wf-jump-block"
name = "Salto e Bloqueio"
description = "Verifica que pendingJump sobrevive a blocked"

[[stages]]
id = "impl"
title = "Implementar"
agent = "developer"
max_attempts = 3
prompt_template = "Impl {{task}} {{feedback}}"

[stages.on]
ok = "next"
blocked = "block"

[[stages]]
id = "review"
title = "Revisar"
agent = "architect"
max_attempts = 2
prompt_template = "Revise {{task}}"

[stages.on]
ok = "complete"
fix = "impl"
`,
      "utf8",
    );
    await new WorkflowStore({ homeDir }).add(pkgJump);
    let implRound = 0;
    const jumpRuntime: AgentRuntime = {
      name: "custom-jump-runtime",
      async executeStage(req: StageRunRequest): Promise<StageRunResponse> {
        if (req.stageId === "impl") {
          implRound += 1;
          if (implRound === 1) return { status: "passed", output: "v1\n\nVERDICT: ok", invokedSkills: [] };
          return { status: "passed", output: "MOTIVO: Bloqueado ao tentar corrigir.\n\nVERDICT: blocked", invokedSkills: [] };
        }
        return { status: "passed", output: "Corrigir contrato X.\n\nVERDICT: fix", invokedSkills: [] };
      },
    };
    const hJump = createHarness({ workingDirectory: cwd, homeDir, runtime: jumpRuntime });
    const sJump = await hJump.engine.run({
      task: "Testar pendingJump",
      workingDirectory: cwd,
      workflowId: "wf-jump-block",
    });
    expect(sJump.status).toBe("blocked");
    const recJump = await hJump.sessionStore!.get(sJump.runId);
    expect(recJump?.pendingJump?.target).toBe("impl");
    expect(recJump?.pendingJump?.feedback).toContain("Corrigir contrato X");

    // Etapa opcional FILHA bloqueada (com optional_default="skip" e gate_allow_skip=false) NÃO é pulada em resume -y
    const childOptDir = path.join(homeDir, "pkg-child-opt");
    await mkdir(childOptDir, { recursive: true });
    await writeFile(
      path.join(childOptDir, "workflow.toml"),
      `
id = "child-opt"
name = "Filho Opcional"
description = "Sub-workflow com etapa opcional bloqueável"

[[stages]]
id = "opt-child"
title = "Opcional Filha"
agent = "architect"
optional = true
optional_default = "skip"
gate = "approval"
gate_allow_skip = false
prompt_template = "Filha {{task}}"

[stages.on]
ok = "next"
blocked = "block"
`,
      "utf8",
    );
    const parentOptDir = path.join(homeDir, "pkg-parent-opt");
    await mkdir(parentOptDir, { recursive: true });
    await writeFile(
      path.join(parentOptDir, "workflow.toml"),
      `
id = "parent-opt"
name = "Pai Opcional"
description = "Chama sub-workflow com etapa opcional"

[dependencies]
child-opt = "../pkg-child-opt"

[[stages]]
id = "delegate"
title = "Delegar"
kind = "workflow"
workflow = "child-opt"
`,
      "utf8",
    );
    await new WorkflowStore({ homeDir }).add(parentOptDir);

    let childOptCalls = 0;
    const childOptRuntime: AgentRuntime = {
      name: "custom-child-opt-runtime",
      async executeStage(): Promise<StageRunResponse> {
        childOptCalls += 1;
        if (childOptCalls === 1) {
          return { status: "passed", output: "MOTIVO: Bloqueio na filha.\n\nVERDICT: blocked", invokedSkills: [] };
        }
        return { status: "passed", output: "Concluído.\n\nVERDICT: ok", invokedSkills: [] };
      },
    };
    const hChildOpt = createHarness({ workingDirectory: cwd, homeDir, runtime: childOptRuntime });
    const sChildOpt = await hChildOpt.engine.run({
      task: "Testar opcional filha",
      workingDirectory: cwd,
      workflowId: "parent-opt",
      approvalHandler: async () => ({ action: "approve" }),
    });
    expect(sChildOpt.status).toBe("blocked");
    expect(childOptCalls).toBe(1);

    const savedChildOpt = (await hChildOpt.sessionStore!.get(sChildOpt.runId))!;
    const planChildOpt = await buildResumePlan(savedChildOpt, { workingDirectory: cwd, homeDir, feedback: "Resolvido." });
    expect(planChildOpt.resumeBlockedCallPath).toContain("opt-child");
    const resumedChildOpt = await hChildOpt.engine.run({
      task: planChildOpt.task,
      workingDirectory: cwd,
      workflowId: planChildOpt.workflowId,
      fromStage: planChildOpt.fromStage,
      automaticResume: planChildOpt.automaticResume,
      resumeBlockedStageId: planChildOpt.resumeBlockedStageId,
      resumeBlockedCallPath: planChildOpt.resumeBlockedCallPath,
      initialFeedback: planChildOpt.initialFeedback,
      resumedFromRunId: planChildOpt.resumedFromRunId,
      autoApprove: true,
    });
    // NÃO pulou opt-child com -y: executou opt-child e barrou em gate_allow_skip=false!
    expect(childOptCalls).toBe(2);
    expect(resumedChildOpt.status).toBe("failed");
    expect(resumedChildOpt.stopReason).toMatch(/gate_allow_skip = false/i);

    // Regressão de 3 níveis: ancestral intermediário opcional (optional_default="skip") NÃO é pulado em resume -y
    const leafDir = path.join(homeDir, "pkg-leaf-opt");
    await mkdir(leafDir, { recursive: true });
    await writeFile(
      path.join(leafDir, "workflow.toml"),
      `
id = "leaf-opt"
name = "Folha Obrigatória"
description = "Etapa folha bloqueável com gate obrigatório"

[[stages]]
id = "verify"
title = "Verificar"
agent = "architect"
gate = "approval"
gate_allow_skip = false
prompt_template = "Verifique {{task}}"

[stages.on]
ok = "next"
blocked = "block"
`,
      "utf8",
    );
    const middleDir = path.join(homeDir, "pkg-middle-opt");
    await mkdir(middleDir, { recursive: true });
    await writeFile(
      path.join(middleDir, "workflow.toml"),
      `
id = "middle-opt"
name = "Intermediário Opcional"
description = "Chama folha por uma etapa opcional com padrão skip"

[dependencies]
leaf-opt = "../pkg-leaf-opt"

[[stages]]
id = "delegate"
title = "Delegar Intermediário"
kind = "workflow"
workflow = "leaf-opt"
optional = true
optional_default = "skip"
`,
      "utf8",
    );
    const root3Dir = path.join(homeDir, "pkg-root3-opt");
    await mkdir(root3Dir, { recursive: true });
    await writeFile(
      path.join(root3Dir, "workflow.toml"),
      `
id = "root3-opt"
name = "Raiz 3 Níveis"
description = "Chama intermediário que delega opcionalmente à folha"

[dependencies]
middle-opt = "../pkg-middle-opt"

[[stages]]
id = "delegate"
title = "Delegar Raiz"
kind = "workflow"
workflow = "middle-opt"
`,
      "utf8",
    );
    await new WorkflowStore({ homeDir }).add(root3Dir);

    let leafVerifyCalls = 0;
    const leafRuntime: AgentRuntime = {
      name: "custom-leaf3-runtime",
      async executeStage(): Promise<StageRunResponse> {
        leafVerifyCalls += 1;
        if (leafVerifyCalls === 1) {
          return { status: "passed", output: "MOTIVO: Bloqueio na folha.\n\nVERDICT: blocked", invokedSkills: [] };
        }
        return { status: "passed", output: "Verificado.\n\nVERDICT: ok", invokedSkills: [] };
      },
    };
    const h3 = createHarness({ workingDirectory: cwd, homeDir, runtime: leafRuntime });
    const s3 = await h3.engine.run({
      task: "Testar ancestral opcional 3 níveis",
      workingDirectory: cwd,
      workflowId: "root3-opt",
      approvalHandler: async () => ({ action: "approve" }),
    });
    expect(s3.status).toBe("blocked");
    expect(leafVerifyCalls).toBe(1);

    const saved3 = (await h3.sessionStore!.get(s3.runId))!;
    const plan3 = await buildResumePlan(saved3, { workingDirectory: cwd, homeDir, feedback: "Resolvido." });
    expect(plan3.resumeBlockedCallPath).toContain("middle-opt/delegate");
    expect(plan3.resumeBlockedCallPath).toContain("leaf-opt/verify");
    const resumed3 = await h3.engine.run({
      task: plan3.task,
      workingDirectory: cwd,
      workflowId: plan3.workflowId,
      fromStage: plan3.fromStage,
      automaticResume: plan3.automaticResume,
      resumeBlockedStageId: plan3.resumeBlockedStageId,
      resumeBlockedCallPath: plan3.resumeBlockedCallPath,
      initialFeedback: plan3.initialFeedback,
      resumedFromRunId: plan3.resumedFromRunId,
      autoApprove: true,
    });
    expect(leafVerifyCalls).toBe(2);
    expect(resumed3.status).toBe("failed");
    expect(resumed3.stopReason).toMatch(/gate_allow_skip = false/i);
  });

  it("mantém worktree ativa em blocked e CLI parseia --feedback, --status blocked e --include-blocked", async () => {
    const homeDir = await makeTempDir("devx-blocked-wt-home-");
    const repoDir = await makeTempDir("devx-blocked-wt-repo-");
    await initGitRepo(repoDir);

    const pkgDir = path.join(homeDir, "pkg-wt-block");
    await mkdir(pkgDir, { recursive: true });
    await writeFile(
      path.join(pkgDir, "workflow.toml"),
      `
id = "wf-wt-block"
name = "Worktree Bloqueado"
description = "Mantém worktree ativa ao bloquear"

[[stages]]
id = "implement"
title = "Implementar"
agent = "developer"
prompt_template = "Implemente {{task}}"

[stages.on]
ok = "next"
blocked = "block"
`,
      "utf8",
    );
    await new WorkflowStore({ homeDir }).add(pkgDir);

    const wtRuntime = new MockAgentRuntime({
      scripts: {
        implement: { output: "MOTIVO: Aguardando contrato.\n\nVERDICT: blocked" },
      },
    });
    const sandbox = new GitWorktreeSandbox({ homeDir });
    const harness = createHarness({ workingDirectory: repoDir, homeDir, runtime: wtRuntime, sandbox });
    const state = await harness.engine.run({
      task: "Alterar em worktree",
      workingDirectory: repoDir,
      workflowId: "wf-wt-block",
    });
    expect(state.status).toBe("blocked");
    expect(state.worktree?.status).toBe("active");

    // CLI arg parsing checks
    const pResume = parseCliArgs(["resume", state.runId, "--feedback", "Usar enum NOVO"], repoDir);
    expect(pResume.command).toBe("resume");
    expect(pResume.feedback).toBe("Usar enum NOVO");

    const pHist = parseCliArgs(["history", "list", "--status", "blocked"], repoDir);
    expect(pHist.statusFilter).toBe("blocked");

    const pPrune = parseCliArgs(["history", "prune", "--include-blocked"], repoDir);
    expect(pPrune.includeBlocked).toBe(true);

    // --feedback fora de resume é rejeitado e --feedback --mock não consome --mock como valor
    expect(() => parseCliArgs(["run", "tarefa", "--feedback", "x"], repoDir)).toThrow(/Opção inválida/i);
    expect(() => parseCliArgs(["resume", state.runId, "--feedback", "--mock"], repoDir)).toThrow(/Falta o valor de --feedback/i);

    // Limpeza da worktree isolada
    if (state.worktree) {
      await sandbox.discard(createExistingWorktreeContext(state.worktree));
    }
  });

  it("CLI --headless sai com código 2 em workflow bloqueado", async () => {
    const homeDir = await makeTempDir("devx-blocked-cli-home-");
    const cwd = await makeTempDir("devx-blocked-cli-work-");
    const prevHome = process.env.HOME;
    const prevProfile = process.env.USERPROFILE;
    process.env.HOME = homeDir;
    process.env.USERPROFILE = homeDir;
    try {
      const pkgDir = path.join(homeDir, "pkg-cli-block");
      await mkdir(pkgDir, { recursive: true });
      await writeFile(
        path.join(pkgDir, "workflow.toml"),
        `
id = "wf-cli-block"
name = "CLI Bloqueado"
description = "Sempre bloqueia no mock"

[[stages]]
id = "check"
title = "Checar"
agent = "architect"
prompt_template = "Cheque {{task}}"

[stages.on]
blocked = "block"
`,
        "utf8",
      );
      await new WorkflowStore({ homeDir }).add(pkgDir);
      const code = await runCli(["run", "Testar CLI bloqueado", "-w", "wf-cli-block", "--mock", "--headless", "-y", "--cwd", cwd]);
      expect(code).toBe(CLI_EXIT_CODES.BLOCKED);
      expect(exitCodeForWorkflowStatus("completed")).toBe(0);
      expect(exitCodeForWorkflowStatus("blocked")).toBe(2);
      expect(exitCodeForWorkflowStatus("failed")).toBe(1);
      expect(exitCodeForWorkflowStatus("aborted")).toBe(1);
      expect(exitCodeForWorkflowStatus(undefined)).toBe(1);
      expect(exitCodeForWorkflowStatus(undefined, { emptyOk: true })).toBe(0);
    } finally {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      if (prevProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = prevProfile;
    }
  });
});
