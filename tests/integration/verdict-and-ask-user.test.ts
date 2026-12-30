import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  LocalScriptExecutor,
  buildResumePlan,
  MockAgentRuntime,
  RecordReplayRuntime,
  parseCassette,
  serializeCassette,
  SessionStore,
  WorkflowStore,
  createHarness,
  formatSessionDetailCli,
} from "../../src/index.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

async function installWorkflow(homeDir: string, id: string, toml: string, scripts?: Record<string, string>) {
  const pkgDir = path.join(homeDir, `pkg-${id}`);
  await mkdir(pkgDir, { recursive: true });
  await writeFile(path.join(pkgDir, "workflow.toml"), toml, "utf8");
  if (scripts) {
    await mkdir(path.join(pkgDir, "scripts"), { recursive: true });
    for (const [name, content] of Object.entries(scripts)) {
      await writeFile(path.join(pkgDir, "scripts", name), content, "utf8");
    }
  }
  const store = new WorkflowStore({ homeDir });
  await store.add(pkgDir);
}

describe("P0.1 e P0.2: Integração no WorkflowEngine", () => {
  it("roteia por causa via [stages.on], preserva achados publicados, abre gate em intent_gap e bloqueia skip em gate_allow_skip=false", async () => {
    const homeDir = await makeTempDir("devx-p01-home-");
    const workingDirectory = await makeTempDir("devx-p01-work-");

    await installWorkflow(
      homeDir,
      "triagem-bmad",
      `
id = "triagem-bmad"
name = "Triagem por Veredito"
description = "Roteamento condicional estilo BMAD"

[artifacts]
dir = ".devx/specs/{{run_slug}}"

[[stages]]
id = "plan"
title = "Planejar"
agent = "planner"
prompt_template = "Planeje {{task}}\\nFeedback: {{feedback}}"

[[stages.outputs]]
key = "plan"
path = "{{artifacts_dir}}/plan.md"
mode = "capture"
required = true

[[stages]]
id = "implement"
title = "Implementar"
agent = "developer"
max_attempts = 4
prompt_template = "Implemente {{task}}\\nFeedback: {{feedback}}"

[[stages.inputs]]
key = "plan"
inject = "inline"

[[stages.outputs]]
key = "implementation"
path = "{{artifacts_dir}}/implementation.md"
mode = "capture"
required = true

[[stages]]
id = "review"
title = "Revisar"
agent = "reviewer"
gate_allow_skip = false
max_attempts = 4
prompt_template = "Revise {{task}}"

[stages.on]
pass = "next"
patch = "implement"
bad_plan = "plan"
intent_gap = "gate"

[[stages.inputs]]
key = "implementation"
inject = "inline"

[[stages.outputs]]
key = "review"
path = "{{artifacts_dir}}/review.md"
mode = "capture"
required = true
`,
    );

    const visited: string[] = [];
    let reviewCalls = 0;
    let implementSawPatchFeedback = false;
    let planSawBadPlanFeedback = false;
    let gateRequestSeen: { verdict?: { field: string; value: string; target: string }; allowSkip?: boolean } | undefined;

    const runtime = new MockAgentRuntime({
      scripts: {
        plan: async (req) => {
          visited.push(`plan#${req.attempt}`);
          if (req.prompt.includes("ACHADO_BAD_PLAN")) planSawBadPlanFeedback = true;
          return { output: "Plano atualizado." };
        },
        implement: async (req) => {
          visited.push(`implement#${req.attempt}`);
          if (req.prompt.includes("ACHADO_PATCH")) implementSawPatchFeedback = true;
          return { output: "Implementação aplicada." };
        },
        review: async (req) => {
          reviewCalls += 1;
          visited.push(`review#${req.attempt}`);
          if (reviewCalls === 1) {
            return { output: "Encontrei bug pontual: ACHADO_PATCH.\nVERDICT: patch" };
          }
          if (reviewCalls === 2) {
            return { output: "O plano está errado: ACHADO_BAD_PLAN.\nVERDICT: bad_plan" };
          }
          return { output: "Dúvida de intenção exige decisão humana.\nVERDICT: intent_gap" };
        },
      },
    });

    const { engine } = createHarness({ workingDirectory, homeDir, runtime });
    const state = await engine.run({
      workingDirectory,
      task: "Implementar triagem",
      workflowId: "triagem-bmad",
      approvalHandler: async (req) => {
        gateRequestSeen = { verdict: req.verdict, allowSkip: req.allowSkip };
        return { action: "approve" };
      },
    });

    expect(state.status).toBe("completed");
    expect(visited).toEqual([
      "plan#1",
      "implement#1",
      "review#1",
      "implement#2",
      "review#2",
      "plan#2",
      "implement#3",
      "review#3",
    ]);
    expect(implementSawPatchFeedback).toBe(true);
    expect(planSawBadPlanFeedback).toBe(true);
    expect(gateRequestSeen).toEqual({
      verdict: { field: "VERDICT", value: "intent_gap", target: "gate" },
      allowSkip: false,
    });
    expect(state.artifacts.review).toContain("VERDICT: intent_gap");

    // Garante que decision.action === "skip" é bloqueado no engine quando gate_allow_skip = false
    let reviewSkipAttempt = 0;
    const runtimeSkip = new MockAgentRuntime({
      scripts: {
        review: async () => {
          reviewSkipAttempt += 1;
          return { output: "Precisa decisão.\nVERDICT: intent_gap" };
        },
      },
    });
    const harnessSkip = createHarness({ workingDirectory, homeDir, runtime: runtimeSkip });
    const failedSkip = await harnessSkip.engine.run({
      workingDirectory,
      task: "Tentar pular gate obrigatório",
      workflowId: "triagem-bmad",
      approvalHandler: async () => ({ action: "skip" }),
    });
    expect(failedSkip.status).toBe("failed");
    expect(reviewSkipAttempt).toBe(1);
    expect(failedSkip.stageResults.some((r) => r.error?.includes("gate_allow_skip = false"))).toBe(true);
  });

  it("falha sem publicar quando veredito está ausente, e encerra terminalmente publicando achados em destino fail", async () => {
    const homeDir = await makeTempDir("devx-p01-fail-home-");
    const workingDirectory = await makeTempDir("devx-p01-fail-work-");

    await installWorkflow(
      homeDir,
      "veredito-terminal",
      `
id = "veredito-terminal"
name = "Veredito Terminal"
description = "Testa ausência de veredito e destino fail"

[[stages]]
id = "check"
title = "Checar"
agent = "reviewer"
max_attempts = 1
prompt_template = "Cheque {{task}}"

[stages.on]
ok = "next"
bloqueado = "fail"

[[stages.outputs]]
key = "relatorio"
mode = "capture"
required = true
`,
    );

    // 1. Veredito ausente -> falha sem publicar
    const missingRuntime = new MockAgentRuntime({
      scripts: { check: { output: "Relatório sem marcador final." } },
    });
    const h1 = createHarness({ workingDirectory, homeDir, runtime: missingRuntime });
    const r1 = await h1.engine.run({
      workingDirectory,
      task: "Sem veredito",
      workflowId: "veredito-terminal",
    });
    expect(r1.status).toBe("failed");
    expect(r1.artifacts.relatorio).toBeUndefined();
    expect(r1.stageResults[0]?.error).toContain("Veredito ausente");

    // 2. Destino "fail" -> publica os achados e encerra como falha terminal sem retry
    const failRuntime = new MockAgentRuntime({
      scripts: { check: { output: "Achado crítico persistido.\nVERDICT: bloqueado" } },
    });
    const h2 = createHarness({ workingDirectory, homeDir, runtime: failRuntime });
    const r2 = await h2.engine.run({
      workingDirectory,
      task: "Bloqueado",
      workflowId: "veredito-terminal",
    });
    expect(r2.status).toBe("failed");
    expect(r2.artifacts.relatorio).toContain("Achado crítico persistido.");
    expect(r2.stageResults[0]?.verdict).toBe("bloqueado");
    expect(r2.stageResults[0]?.verdictTarget).toBe("fail");
  });

  it("executa ask_user na mesma sessão, persiste Q&A no histórico, expõe em {{user_inputs}}/hooks, bloqueia -y e suporta record/replay", async () => {
    const homeDir = await makeTempDir("devx-p02-home-");
    const workingDirectory = await makeTempDir("devx-p02-work-");

    await installWorkflow(
      homeDir,
      "entrevista-ask-user",
      `
id = "entrevista-ask-user"
name = "Entrevista com ask_user"
description = "Testa ask_user, histórico, hooks e replay"

[artifacts]
dir = ".devx/specs/{{run_slug}}"

[[stages]]
id = "clarify"
title = "Clarificar"
agent = "architect"
ask_user = true
prompt_template = "Clarifique {{task}}"

[[stages.after]]
name = "checar-decisoes"
script = "scripts/check-qa.mjs"

[[stages.outputs]]
key = "spec"
path = "{{artifacts_dir}}/spec.md"
mode = "capture"
required = true

[[stages]]
id = "plan"
title = "Planejar"
agent = "planner"
prompt_template = "Planeje considerando:\\n{{user_inputs}}"

[[stages.inputs]]
key = "spec"
inject = "inline"

[[stages.outputs]]
key = "plan"
path = "{{artifacts_dir}}/plan.md"
mode = "capture"
required = true
`,
      {
        "check-qa.mjs": [
          'import { readFileSync } from "node:fs";',
          'const data = JSON.parse(readFileSync(0, "utf8"));',
          'if (!Array.isArray(data.userInputs) || data.userInputs.length !== 1 || data.userInputs[0].answer !== "PostgreSQL") {',
          '  console.error("userInputs ausente no hook");',
          '  process.exit(1);',
          '}',
          'console.log("QA validado no hook");',
        ].join("\n"),
      },
    );

    const cassettePath = path.join(workingDirectory, "qa-cassette.jsonl");
    let planPromptReceived = "";

    const innerRuntime = new MockAgentRuntime({
      scripts: {
        clarify: {
          askUser: [
            {
              question: "Qual banco de dados prefere?",
              choices: ["PostgreSQL", "SQLite"],
              allowFreeform: true,
            },
          ],
          output: "Decisão registrada: {{ask_user_answers}}",
        },
        plan: async (req) => {
          planPromptReceived = req.prompt;
          return { output: "Plano com base nas decisões humanas." };
        },
      },
    });

    const recordRuntime = new RecordReplayRuntime({
      mode: "record",
      cassettePath,
      innerRuntime,
    });
    const sessionStore = new SessionStore({ homeDir });
    const harness = createHarness({
      workingDirectory,
      homeDir,
      sessionStore,
      runtime: recordRuntime,
      scriptExecutor: new LocalScriptExecutor(),
    });

    let askCalls = 0;
    const state = await harness.engine.run({
      permissions: { mode: "approve-all" },
      workingDirectory,
      task: "Criar serviço de relatórios",
      workflowId: "entrevista-ask-user",
      userInputHandler: async (req) => {
        askCalls += 1;
        expect(req.question).toBe("Qual banco de dados prefere?");
        expect(req.choices).toEqual(["PostgreSQL", "SQLite"]);
        return { answer: "PostgreSQL", wasFreeform: false };
      },
    });

    expect(state.status).toBe("completed");
    expect(askCalls).toBe(1);
    expect(state.artifacts.spec).toContain("PostgreSQL");
    expect(state.userInputs).toHaveLength(1);
    expect(state.userInputs?.[0]?.answer).toBe("PostgreSQL");
    expect(planPromptReceived).toContain("Qual banco de dados prefere? -> PostgreSQL");

    // Histórico persistiu a pergunta e formata no CLI
    const saved = await sessionStore.get(state.runId);
    expect(saved?.userInputs).toHaveLength(1);
    expect(saved?.userInputs?.[0]?.answer).toBe("PostgreSQL");
    const detail = formatSessionDetailCli(saved!);
    expect(detail).toContain("Perguntas ao usuário (1):");
    expect(detail).toContain("PostgreSQL");

    // Em -y (sem userInputHandler), chamar ask_user DEVE falhar sem inventar resposta
    const noInputHarness = createHarness({
      workingDirectory,
      homeDir,
      runtime: innerRuntime,
    });
    const autoFail = await noInputHarness.engine.run({
      workingDirectory,
      task: "Sem humano",
      workflowId: "entrevista-ask-user",
      autoApprove: true,
    });
    expect(autoFail.status).toBe("failed");
    expect(autoFail.stageResults[0]?.error).toContain("ask_user");

    // Replay reproduz sem reabrir prompt de usuário
    const cassetteJson = parseCassette(await readFile(cassettePath, "utf8"));
    expect(cassetteJson.version).toBe(3);
    expect(cassetteJson.interactions[0].response.userInputs).toEqual(saved?.userInputs);
    expect(cassetteJson.interactions[0].events.filter((event: { type: string }) => event.type === "user_input.resolved")).toHaveLength(1);

    const replayRuntime = new RecordReplayRuntime({ mode: "replay", cassettePath });
    let replayAskCalled = false;
    // Cria um workflow equivalente sem hook after (replay bloqueia scripts locais)
    await installWorkflow(
      homeDir,
      "entrevista-ask-user-replay",
      `
id = "entrevista-ask-user-replay"
name = "Replay"
description = "Replay"
[[stages]]
id = "clarify"
title = "Clarificar"
agent = "architect"
ask_user = true
prompt_template = "{{task}}"
[[stages]]
id = "plan"
title = "Planejar"
agent = "planner"
prompt_template = "{{user_inputs}}"
`,
    );
    // Ajusta o workflowId no cassette para testar replay sem hook local
    cassetteJson.interactions.forEach((it: { key: string; workflowId: string }) => {
      it.key = it.key.replace("entrevista-ask-user:", "entrevista-ask-user-replay:");
      it.workflowId = "entrevista-ask-user-replay";
    });
    await writeFile(cassettePath, serializeCassette(cassetteJson), "utf8");

    const replayHarness = createHarness({ workingDirectory, homeDir, runtime: replayRuntime });
    const replayed = await replayHarness.engine.run({
      workingDirectory,
      task: "Criar serviço de relatórios",
      workflowId: "entrevista-ask-user-replay",
      userInputHandler: async () => {
        replayAskCalled = true;
        return { answer: "SQLite", wasFreeform: false };
      },
    });
    expect(replayed.status).toBe("completed");
    expect(replayAskCalled).toBe(false);
    expect(replayed.userInputs?.[0]?.answer).toBe("PostgreSQL");
  });

  it("suporta [stages.on] em etapa script (real, mock e bloqueio quando stdout truncado) e reavalia veredito + hook after em edição no gate", async () => {
    const workingDirectory = await makeTempDir("devx-verdict-script-proj-");
    const homeDir = await makeTempDir("devx-verdict-script-home-");

    // 1) Etapa script com [stages.on]: 1ª execução retorna retry -> volta para fix; 2ª retorna ok -> complete
    const markerFile = path.join(workingDirectory, ".check-count");
    await installWorkflow(
      homeDir,
      "script-verdict",
      `
id = "script-verdict"
name = "Script com Veredito"
description = "Testa veredito em script real e mock"

[[stages]]
id = "fix"
title = "Ajustar"
agent = "developer"
max_attempts = 3
prompt_template = "Ajuste {{task}}\\nFeedback: {{feedback}}"

[[stages]]
id = "check"
title = "Checar"
kind = "script"
script = "scripts/check.mjs"
max_attempts = 3

[stages.on]
ok = "complete"
retry = "fix"

[[stages.outputs]]
key = "check_report"
path = "{{artifacts_dir}}/check.md"
mode = "capture"
required = true
`,
      {
        "check.mjs": `import { existsSync, writeFileSync } from "node:fs";
const marker = ${JSON.stringify(markerFile)};
if (!existsSync(marker)) {
  writeFileSync(marker, "1", "utf8");
  console.log("Falha encontrada na 1a checagem\\nVERDICT: retry");
} else {
  console.log("Tudo limpo\\nVERDICT: ok");
}
`,
      },
    );

    let fixCalls = 0;
    const runtime = new MockAgentRuntime({
      scripts: {
        fix: async () => {
          fixCalls += 1;
          return { output: `Fix #${fixCalls}` };
        },
      },
    });
    const realScriptHarness = createHarness({
      workingDirectory,
      homeDir,
      runtime,
      scriptExecutor: new LocalScriptExecutor(),
    });
    const scriptState = await realScriptHarness.engine.run({
      permissions: { mode: "approve-all" },
      workingDirectory,
      task: "Validar script com veredito",
      workflowId: "script-verdict",
    });
    expect(scriptState.status).toBe("completed");
    expect(fixCalls).toBe(2);
    expect(scriptState.artifacts.check_report).toContain("VERDICT: ok");

    // 2) Script com stdout truncado (> 256 KiB) NÃO pode ter veredito aceito nem publicar
    await installWorkflow(
      homeDir,
      "script-verdict-trunc",
      `
id = "script-verdict-trunc"
name = "Script Truncado"
description = "Bloqueia stdout truncado"

[[stages]]
id = "check"
title = "Checar"
kind = "script"
script = "scripts/check.mjs"

[stages.on]
ok = "complete"

[[stages.outputs]]
key = "check_report"
path = "{{artifacts_dir}}/check.md"
mode = "capture"
required = true
`,
      {
        "check.mjs": `process.stdout.write("A".repeat(270 * 1024) + "\\nVERDICT: ok\\n");\n`,
      },
    );
    const truncHarness = createHarness({
      workingDirectory,
      homeDir,
      runtime,
      scriptExecutor: new LocalScriptExecutor(),
    });
    const truncState = await truncHarness.engine.run({
      permissions: { mode: "approve-all" },
      workingDirectory,
      task: "Stdout truncado",
      workflowId: "script-verdict-trunc",
    });
    expect(truncState.status).toBe("failed");
    expect(truncState.artifacts.check_report).toBeUndefined();
    expect(truncState.stageResults.at(-1)?.error).toMatch(/truncad/i);

    // 3) MockScriptExecutor emite veredito padrão válido automaticamente
    const mockHarness = createHarness({
      workingDirectory,
      homeDir,
      mock: true,
    });
    const mockState = await mockHarness.engine.run({
      workingDirectory,
      task: "Mock com script veredito",
      workflowId: "script-verdict",
    });
    expect(mockState.status).toBe("completed");

    // 4) Edição no gate reavalia veredito e reexecuta hook after, redirecionando rota
    const afterLog = path.join(workingDirectory, "after-log.txt");
    await installWorkflow(
      homeDir,
      "edit-reavaliacao",
      `
id = "edit-reavaliacao"
name = "Edição com Reavaliação"
description = "Reavalia veredito e hook after após edição no gate"

[[stages]]
id = "draft"
title = "Rascunho"
agent = "developer"
max_attempts = 3
prompt_template = "Rascunho {{task}}\\nFeedback: {{feedback}}"

[[stages]]
id = "audit"
title = "Auditar"
agent = "reviewer"
gate = "approval"
max_attempts = 3
prompt_template = "Audite {{task}}"

[stages.on]
pass = "next"
rework = "draft"

[[stages.after]]
name = "registrar-veredito"
script = "scripts/after.mjs"

[[stages.outputs]]
key = "audit_doc"
path = "{{artifacts_dir}}/audit.md"
mode = "capture"
required = true
`,
      {
        "after.mjs": `import { appendFileSync, readFileSync } from "node:fs";
const input = JSON.parse(readFileSync(0, "utf8"));
appendFileSync(${JSON.stringify(afterLog)}, (input.verdict ?? "none") + "->" + (input.verdictTarget ?? "none") + "\\n", "utf8");
`,
      },
    );

    let auditAttempts = 0;
    let draftAttempts = 0;
    const editRuntime = new MockAgentRuntime({
      scripts: {
        draft: async () => {
          draftAttempts += 1;
          return { output: `Draft #${draftAttempts}` };
        },
        audit: async () => {
          auditAttempts += 1;
          return { output: `Auditoria #${auditAttempts}\nVERDICT: pass` };
        },
      },
    });
    const editHarness = createHarness({
      workingDirectory,
      homeDir,
      runtime: editRuntime,
      scriptExecutor: new LocalScriptExecutor(),
    });
    let gateCount = 0;
    const editState = await editHarness.engine.run({
      permissions: { mode: "approve-all" },
      workingDirectory,
      task: "Editar veredito no gate",
      workflowId: "edit-reavaliacao",
      approvalHandler: async (req) => {
        gateCount += 1;
        if (gateCount === 1) {
          const candidatePath = req.producedArtifacts?.[0]?.path;
          expect(candidatePath).toBeTruthy();
          await writeFile(candidatePath!, "Auditoria editada pelo humano.\nVERDICT: rework\n", "utf8");
        }
        return { action: "approve" };
      },
    });
    expect(editState.status).toBe("completed");
    expect(draftAttempts).toBe(2);
    expect(auditAttempts).toBe(2);
    const logged = (await readFile(afterLog, "utf8")).trim().split("\n");
    expect(logged).toEqual(["pass->next", "rework->draft", "pass->next"]);
  });
});

const interview = `
id = "resume-qa"
name = "Resume"
description = "Resume"
[[stages]]
id = "route"
title = "Route"
agent = "planner"
max_attempts = 1
prompt_template = "{{task}}"
[stages.on]
go = "ask"
[[stages]]
id = "unused"
title = "Unused"
agent = "developer"
prompt_template = "{{task}}"
[[stages]]
id = "ask"
title = "Ask"
agent = "architect"
prompt_template = "{{task}} {{feedback}} {{user_inputs}}"
ask_user = true
gate = "approval"
gate_allow_skip = false
artifact_key = "report"
[[stages]]
id = "end"
title = "End"
agent = "developer"
prompt_template = "{{task}}"
`;

it("retoma o salto com feedback e respostas duráveis e impede bypass por -y, artefato e --from-stage", async () => {
  const homeDir = await makeTempDir("qa-home-");
  const workingDirectory = await makeTempDir("qa-work-");
  await installWorkflow(homeDir, "resume-qa", interview);
  const runtime = new MockAgentRuntime({ scripts: {
    route: { output: "ACHADO\nVERDICT: go" },
    "ask#1": { askUser: [{ question: "Texto?" }, { question: "Outro?" }], output: "ok" },
  } });
  const { engine, sessionStore } = createHarness({ homeDir, workingDirectory, runtime });
  let calls = 0;
  const state = await engine.run({
    workingDirectory, task: "test", workflowId: "resume-qa",
    userInputHandler: () => ++calls === 1
      ? { answer: "\x1b[31mResposta\x1b[0m", wasFreeform: true }
      : { answer: "", wasFreeform: true, cancelled: true },
  });
  expect(state.status).toBe("aborted");
  expect(calls).toBe(2);
  expect(state.stageStatuses.unused).toBe("skipped");
  const saved = (await sessionStore!.get(state.runId))!;
  await expect(buildResumePlan(saved, { fromStage: "end" })).rejects.toThrow(/obrigatória/);
  const plan = await buildResumePlan(saved);
  expect(plan.fromStage).toBe("ask");
  expect(plan.initialUserInputs?.[0]?.answer).toBe("Resposta");
  expect(plan.initialFeedback).toContain("ACHADO");
  const second = new MockAgentRuntime();
  const resumed = createHarness({ homeDir, workingDirectory, runtime: second });
  const result = await resumed.engine.run({ ...plan, approvalHandler: () => ({ action: "approve" }) });
  expect(result.status).toBe("completed");
  expect(second.calls[0]?.prompt).toContain("Resposta");
  expect(second.calls[0]?.prompt).toContain("ACHADO");
  const blocked = await resumed.engine.run({
    workingDirectory, task: "test", workflowId: "resume-qa", autoApprove: true,
    initialArtifacts: { report: { content: "preloaded" } },
  });
  expect(blocked.status).toBe("failed");
  expect(blocked.stageResults.at(-1)?.error).toMatch(/gate_allow_skip/);
});

it("não reutiliza produtos derivados ao voltar e retoma no destino interrompido", async () => {
  const homeDir = await makeTempDir("back-home-");
  const workingDirectory = await makeTempDir("back-work-");
  await installWorkflow(homeDir, "resume-qa", interview.replace("max_attempts = 1", "ask_user = true")
    .replace('go = "ask"', 'go = "next"').replace('gate = "approval"\ngate_allow_skip = false\nartifact_key = "report"', '[stages.on]\nback = "route"'));
  const runtime = new MockAgentRuntime({ scripts: {
    "route#1": { output: "VERDICT: go" },
    "route#2": { askUser: [{ question: "?" }] },
    ask: { output: "Problema\nVERDICT: back" },
  } });
  const { engine, sessionStore } = createHarness({ homeDir, workingDirectory, runtime });
  const state = await engine.run({
    workingDirectory, task: "test", workflowId: "resume-qa",
    userInputHandler: () => ({ answer: "", wasFreeform: true, cancelled: true }),
  });
  expect(state.artifacts.unused).toBeUndefined();
  expect(state.artifacts.ask).toContain("Problema");
  const saved = (await sessionStore!.get(state.runId))!;
  expect(saved.artifactRecords.unused).toBeUndefined();
  const plan = await buildResumePlan(saved);
  expect(plan.fromStage).toBe("route");
  expect(plan.initialFeedback).toContain("Problema");
  expect(plan.initialArtifacts.ask?.content).toContain("Problema");
});

it("CLI --headless lê ask_user e gate obrigatório no mesmo stdin e aborta no EOF", async () => {
  const homeDir = await makeTempDir("cli-qa-");
  await installWorkflow(homeDir, "resume-qa", interview);
  const script = `
    import { runCli } from "./src/cli.ts";
    import { MockAgentRuntime } from "./src/index.ts";
    const scripted = new MockAgentRuntime({ scripts: {
      ask: { askUser: [{ question: "Banco?", choices: ["A", "B"], allowFreeform: false }], output: "Banco={{ask_user_answers}}" }
    }});
    MockAgentRuntime.prototype.executeStage = scripted.executeStage.bind(scripted);
    process.exitCode = await runCli(["run","test","--headless","--mock","--cwd",process.env.HOME,"-w","resume-qa"]);
  `;
  const run = (input: string) => spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
    input, encoding: "utf8", env: { ...process.env, HOME: homeDir, USERPROFILE: homeDir }, timeout: 12000,
  });
  const ok = run("0\n2\ns\na\n");
  expect(ok.status, ok.stderr + ok.stdout).toBe(0);
  expect(ok.stdout).toContain("Banco=B");
  expect(ok.stdout).toContain("não pode ser pulada");
  const eof = run("");
  expect(eof.status, eof.stderr + eof.stdout).toBe(1);
  expect(eof.stdout.match(/Banco\?/g)).toHaveLength(1);
}, 30000);

it("preserva a aprovação obrigatória do filho com gates=skip e complete encerra apenas o filho", async () => {
  const homeDir = await makeTempDir("nested-qa-");
  const workingDirectory = await makeTempDir("nested-qa-work-");
  await writeFile(path.join(homeDir, "child.toml"), `
id = "child"
name = "Child"
description = "Child"
[[stages]]
id = "check"
title = "Check"
agent = "reviewer"
gate = "approval"
gate_allow_skip = false
prompt_template = "{{task}}"
[stages.on]
ok = "complete"
[[stages]]
id = "unused"
title = "Unused"
agent = "developer"
prompt_template = "{{task}}"
`);
  await writeFile(path.join(homeDir, "parent.toml"), `
id = "parent"
name = "Parent"
description = "Parent"
[[stages]]
id = "nested"
title = "Nested"
kind = "workflow"
workflow = "child"
gates = "skip"
[[stages]]
id = "finish"
title = "Finish"
agent = "developer"
prompt_template = "{{task}}"
`);
  const runtime = new MockAgentRuntime({ scripts: { check: { output: "STATUS: FAIL - legado\nVERDICT: ok" } } });
  const { engine } = createHarness({ homeDir, workflowDirs: [homeDir], workingDirectory, runtime });
  const gates: string[] = [];
  const base = { workingDirectory, task: "test", workflowId: "parent" };
  const state = await engine.run({ ...base, approvalHandler: request => {
    gates.push(request.stageId);
    return { action: "approve" };
  } });
  expect(state.status).toBe("completed");
  expect(gates).toEqual(["check"]);
  expect(runtime.calls.map(req => req.stageId)).toEqual(["check", "finish"]);
  expect((await engine.run({ ...base, autoApprove: true })).status).toBe("failed");
  expect(runtime.calls).toHaveLength(3);
});

it.each(["empty", "invalid", "freeform", "auto", "storage"])("ask_user falha sem retry nem aceite indevido (%s)", async mode => {
  const homeDir = await makeTempDir("fail-qa-");
  const workingDirectory = await makeTempDir("fail-qa-work-");
  await installWorkflow(homeDir, "resume-qa", interview);
  const runtime = new MockAgentRuntime({ scripts: {
    ask: { askUser: [{ question: "Escolha", choices: ["A"], allowFreeform: false }], output: "ok" },
  } });
  const { engine, sessionStore } = createHarness({ homeDir, workingDirectory, runtime });
  let calls = 0;
  if (mode === "storage") {
    const save = sessionStore!.save.bind(sessionStore!);
    sessionStore!.save = async record => {
      if (record.userInputs?.length) throw new Error("disk full");
      return save(record);
    };
  }
  const state = await engine.run({
    workflowId: "resume-qa", workingDirectory, task: "test", autoApprove: mode === "auto",
    approvalHandler: () => ({ action: "approve" }),
    userInputHandler: () => {
      ++calls;
      return { answer: mode === "empty" ? "  " : mode === "invalid" ? "B" : "A", wasFreeform: mode === "freeform" };
    },
  });
  expect(calls).toBe(mode === "auto" ? 0 : 1);
  expect(state.status).toBe("failed");
  expect(state.stageResults.at(-1)?.error).toMatch(/ask_user/);
  expect(state.artifacts.report).toBeUndefined();
});

it.each([
  { verdict: "loop", maxTotalSteps: 1, expected: 1 },
  { verdict: "loop", maxTotalSteps: 8, expected: 2 },
  { verdict: "stop", maxTotalSteps: 8, expected: 1 },
  { verdict: "unknown", maxTotalSteps: 8, expected: 2 },
])("respeita limites de salto e separa falha terminal de on_fail ($verdict, $maxTotalSteps)", async ({ verdict, maxTotalSteps, expected }) => {
  const homeDir = await makeTempDir("limit-qa-");
  const workingDirectory = await makeTempDir("limit-work-");
  await installWorkflow(homeDir, "limits", `
id = "limits"
name = "Limits"
description = "Limits"
[[stages]]
id = "review"
title = "Review"
agent = "reviewer"
prompt_template = "{{task}}"
max_attempts = 2
on_fail = "recover"
[stages.on]
loop = "review"
stop = "fail"
[[stages]]
id = "recover"
agent = "developer"
title = "Recover"
prompt_template = "{{task}}"
`);
  const runtime = new MockAgentRuntime({ scripts: { review: { output: `Achados\nVERDICT: ${verdict}` } } });
  const { engine } = createHarness({ homeDir, workingDirectory, runtime });
  const state = await engine.run({ workingDirectory, workflowId: "limits", task: "test", maxTotalSteps });
  expect(runtime.calls).toHaveLength(expected);
  if (verdict === "unknown") {
    expect(runtime.calls.at(-1)?.stageId).toBe("recover");
    expect(state.artifacts.review).toBeUndefined();
  } else {
    expect(state.status).toBe("failed");
    expect(state.artifacts.review).toContain("Achados");
    expect(runtime.calls.every(req => req.stageId === "review")).toBe(true);
  }
});

it("completa mais de 20 passos por padrão e respeita maxTotalSteps explícito", async () => {
  const homeDir = await makeTempDir("long-home-");
  const workingDirectory = await makeTempDir("long-work-");
  const stages = Array.from({ length: 21 }, (_, i) => `
[[stages]]
id = "step-${i}"
title = "Etapa ${i}"
agent = "developer"
prompt_template = "{{task}}"
`).join("");
  await installWorkflow(homeDir, "long-run", `id = "long-run"
name = "Long run"
description = "21 etapas"
${stages}`);
  const { engine, sessionStore } = createHarness({ homeDir, workingDirectory, runtime: new MockAgentRuntime() });
  const options = { workingDirectory, task: "teste", workflowId: "long-run" };
  const state = await engine.run(options);
  expect(state.status).toBe("completed");
  expect(state.stageResults).toHaveLength(21);
  const capped = await engine.run({ ...options, maxTotalSteps: 2 });
  expect(capped.status).toBe("failed");
  expect(capped.stopReason).toContain("Limite global de etapas (2)");
  expect((await sessionStore.get(capped.runId))?.error).toBe(capped.stopReason);
});

it("retoma o destino do veredito com tentativas novas, parecer e artefatos anteriores", async () => {
  const homeDir = await makeTempDir("fix-home-");
  const workingDirectory = await makeTempDir("fix-work-");
  await installWorkflow(homeDir, "blocked-fix", `
id = "blocked-fix"
name = "Blocked fix"
description = "Revisão com retorno bloqueado"
[[stages]]
id = "plan"
title = "Planejar"
agent = "planner"
prompt_template = "{{task}}"
[[stages]]
id = "implement"
title = "Implementar"
agent = "developer"
max_attempts = 1
prompt_template = "{{task}} {{feedback}}"
[[stages]]
id = "review"
title = "Revisar"
agent = "reviewer"
prompt_template = "{{task}}"
[stages.on]
fix = "implement"
pass = "next"
`);
  const runtime = new MockAgentRuntime({ scripts: { review: { output: "ACHADO importante\nVERDICT: fix" } } });
  const { engine, sessionStore } = createHarness({ homeDir, workingDirectory, runtime });
  const state = await engine.run({ workingDirectory, task: "teste", workflowId: "blocked-fix" });
  expect(state.stopReason).toContain('Limite de tentativas de "implement" (1/1)');
  const saved = (await sessionStore.get(state.runId))!;
  const plan = await buildResumePlan(saved);
  expect(plan.fromStage).toBe("implement");
  expect(plan.initialFeedback).toContain("ACHADO importante");
  expect(plan.initialArtifacts.plan).toBeDefined();
  expect(plan.initialArtifacts.implement).toBeUndefined();
  expect(plan.initialArtifacts.review?.content).toContain("ACHADO");
  const next = new MockAgentRuntime({ scripts: { review: { output: "VERDICT: pass" } } });
  const resumed = createHarness({ homeDir, workingDirectory, runtime: next });
  const result = await resumed.engine.run(plan);
  expect(result.status).toBe("completed");
  expect(next.calls[0]).toMatchObject({ stageId: "implement", attempt: 1 });
  expect(next.calls[0]?.prompt).toContain("ACHADO importante");
  expect(result.runId).toBe(state.runId);
  expect(result.resumeCount).toBe(1);
});

describe("validação humana no tester", () => {
  const choices = ["Sim, validei e funciona", "Não, encontrei um problema", "Não consigo validar agora"];
  const askUser = [{ question: "O agente está na lista e pode ser selecionado?", choices, allowFreeform: false }];
  const approvalHandler = () => ({ action: "approve" as const });

  it("adia sem reimplementar e retoma no tester mesmo com o piloto ligado", async () => {
    const homeDir = await makeTempDir("manual-home-");
    const workingDirectory = await makeTempDir("manual-work-");
    const runtime = new MockAgentRuntime({ scripts: {
      test: { askUser, output: "Evidência humana: {{ask_user_answers}}\nSTATUS: PASS" },
    } });
    const { engine, sessionStore } = createHarness({ homeDir, workingDirectory, runtime });
    const options = { workingDirectory, task: "perfil", workflowId: "feature", approvalHandler,
      isAutopilotEnabled: () => true };
    const state = await engine.run({ ...options, userInputHandler: () => ({ answer: choices[2]!, wasFreeform: false }) });
    expect(state.status).toBe("blocked");
    expect(state.stopReason).toContain("Validação manual adiada");
    expect(state.artifacts.test_report).toBeUndefined();
    expect(runtime.calls.map(c => c.stageId)).toEqual(["plan", "implement", "test"]);
    const saved = (await sessionStore.get(state.runId))!;
    expect(saved.userInputs?.at(-1)?.answer).toBe(choices[2]);
    const plan = await buildResumePlan(saved);
    expect(plan.fromStage).toBe("test");
    const done = await engine.run({ ...options, ...plan,
      userInputHandler: () => ({ answer: choices[0]!, wasFreeform: false }) });
    expect(done.status).toBe("completed");
    expect(done.artifacts.test_report).toContain(choices[0]);
    expect(runtime.calls.map(c => c.stageId)).toEqual(["plan", "implement", "test", "test", "review"]);
  });

  it("não libera uma reprovação manual mesmo se o agente responder PASS", async () => {
    const homeDir = await makeTempDir("manual-home-");
    const workingDirectory = await makeTempDir("manual-work-");
    const runtime = new MockAgentRuntime({ scripts: { test: { askUser, output: "STATUS: PASS" } } });
    const { engine } = createHarness({ homeDir, workingDirectory, runtime });
    const result = await engine.run({ workingDirectory, task: "perfil", workflowId: "verify-and-test",
      userInputHandler: () => ({ answer: choices[1]!, wasFreeform: false }) });
    expect(result.status).toBe("failed");
    expect(result.stopReason).toContain("reprovada");
    expect(result.artifacts.test_report).toBeUndefined();
  });

  it("sem entrada não aprova nem volta à implementação", async () => {
    const homeDir = await makeTempDir("manual-home-");
    const workingDirectory = await makeTempDir("manual-work-");
    const runtime = new MockAgentRuntime({ scripts: { test: { askUser, output: "STATUS: PASS" } } });
    const { engine } = createHarness({ homeDir, workingDirectory, runtime });
    const result = await engine.run({ workingDirectory, task: "perfil", workflowId: "feature", autoApprove: true });
    expect(result.status).toBe("failed");
    expect(result.stopReason).toContain("ask_user");
    expect(runtime.calls.map(c => c.stageId)).toEqual(["plan", "implement", "test"]);
  });

  it("prioriza a causa concreta da falha no subworkflow", async () => {
    const homeDir = await makeTempDir("manual-home-");
    const workingDirectory = await makeTempDir("manual-work-");
    const runtime = new MockAgentRuntime({ scripts: { test: {
      output: "MOTIVO: perfil não aparece na lista\nSTATUS: FAIL", error: "STATUS: FAIL",
    } } });
    const { engine } = createHarness({ homeDir, workingDirectory, runtime });
    const result = await engine.run({ workingDirectory, task: "perfil", workflowId: "feature", autoApprove: true });
    expect(result.stopReason).toContain("perfil não aparece na lista");
    expect(runtime.calls.filter(c => c.stageId === "implement")).toHaveLength(3);
  });
});

describe("Roteamento por veredito ([stages.on]) em kind = \"workflow\"", () => {
  it("roteia loop implementar -> sub-workflow revisor -> entregar pela saída final do filho e preserva artefato exportado", async () => {
    const homeDir = await makeTempDir("wf-on-loop-home-");
    const workingDirectory = await makeTempDir("wf-on-loop-work-");

    await installWorkflow(
      homeDir,
      "sub-revisor",
      `
id = "sub-revisor"
name = "Sub Revisor"
description = "Sub-workflow de revisão"

[[stages]]
id = "auditar"
title = "Auditar"
agent = "reviewer"
prompt_template = "Audite {{artifacts.codigo}}"

[[stages.inputs]]
key = "codigo"
inject = "inline"
required = true

[[stages.outputs]]
key = "parecer"
mode = "capture"
required = true
`,
    );

    await installWorkflow(
      homeDir,
      "pai-com-sub-revisor",
      `
id = "pai-com-sub-revisor"
name = "Pai com Sub Revisor"
description = "Usa [stages.on] direto em kind = workflow"

[artifacts]
dir = ".devx/specs/{{run_slug}}"

[dependencies]
sub-revisor = "../pkg-sub-revisor"

[[stages]]
id = "implementar"
title = "Implementar"
agent = "developer"
max_attempts = 3
prompt_template = "Implemente: {{task}}\\nFeedback: {{feedback}}"

[[stages.outputs]]
key = "codigo"
path = "{{artifacts_dir}}/codigo.md"
mode = "capture"
required = true

[[stages]]
id = "revisar"
title = "Revisar via sub-workflow"
kind = "workflow"
workflow = "sub-revisor"
max_attempts = 3

[stages.on]
pass = "next"
fix = "implementar"

[[stages.inputs]]
key = "codigo"
inject = "inline"
required = true

[[stages.outputs]]
key = "review_final"
from = "parecer"
path = "{{artifacts_dir}}/review-final.md"
required = true

[[stages]]
id = "entregar"
title = "Entregar"
agent = "developer"
prompt_template = "Entregue usando {{artifacts.review_final}}"

[[stages.inputs]]
key = "review_final"
inject = "inline"
required = true
`,
    );

    let auditRound = 0;
    const runtime = new MockAgentRuntime({
      scripts: {
        implementar: async (req) => ({ output: `Código v${req.attempt} (${req.prompt.includes("FALHA-CRITICA-42") ? "corrigido" : "inicial"})` }),
        auditar: async () => {
          auditRound += 1;
          return auditRound === 1
            ? { output: "FALHA-CRITICA-42: faltou validação.\n\nVERDICT: fix" }
            : { output: "Tudo validado.\n\nVERDICT: pass" };
        },
        entregar: async (req) => ({ output: `Entregue: ${req.prompt.includes("Tudo validado.") ? "ok" : "falhou"}` }),
      },
    });
    const { engine } = createHarness({ homeDir, workingDirectory, runtime });
    const state = await engine.run({
      workingDirectory,
      task: "Criar endpoint seguro",
      workflowId: "pai-com-sub-revisor",
    });

    expect(state.status).toBe("completed");
    expect(auditRound).toBe(2);
    const implCalls = runtime.calls.filter((c) => c.stageId === "implementar");
    expect(implCalls).toHaveLength(2);
    expect(implCalls[1]?.prompt).toContain("FALHA-CRITICA-42");
    expect(state.artifacts.review_final).toContain("Tudo validado.");
    expect(state.stageResults.findLast((r) => r.stageId === "revisar")).toMatchObject({
      verdict: "pass",
      verdictTarget: "next",
    });
  });

  it("lê veredito de verdict_from mesmo quando o sub-workflow termina com etapa auxiliar sem veredito, suporta block/gate/edição/hook after e protege arquivo aprovado", async () => {
    const homeDir = await makeTempDir("wf-vfrom-home-");
    const workingDirectory = await makeTempDir("wf-vfrom-work-");

    await installWorkflow(
      homeDir,
      "sub-dois-passos",
      `
id = "sub-dois-passos"
name = "Sub Dois Passos"
description = "Emite review_final e depois gera resumo auxiliar sem veredito"

[[stages]]
id = "consolidar"
title = "Consolidar parecer"
agent = "reviewer"
prompt_template = "Consolide {{task}}"

[[stages.outputs]]
key = "parecer_interno"
mode = "capture"
required = true

[[stages]]
id = "resumo-aux"
title = "Resumo auxiliar"
agent = "reviewer"
prompt_template = "Gere metadados sem veredito para {{task}}"

[[stages.outputs]]
key = "metadados"
mode = "capture"
required = true
`,
    );

    await installWorkflow(
      homeDir,
      "pai-verdict-from",
      `
id = "pai-verdict-from"
name = "Pai Verdict From"
description = "Lê veredito de verdict_from com gate, block, fail, complete e hook after"

[artifacts]
dir = ".devx/specs/{{run_slug}}"

[dependencies]
sub-dois-passos = "../pkg-sub-dois-passos"

[[stages]]
id = "implementar"
title = "Implementar"
agent = "developer"
max_attempts = 3
prompt_template = "Implemente {{task}}\\n{{feedback}}"

[[stages]]
id = "revisar"
title = "Revisar"
kind = "workflow"
workflow = "sub-dois-passos"
verdict_field = "PARECER"
verdict_from = "review_final"
gate_allow_skip = false
max_attempts = 3

[stages.on]
pass = "next"
fix = "implementar"
duvida = "gate"
bloquear = "block"
falhar = "fail"
encerrar = "complete"

[[stages.after]]
name = "checar-edicao"
script = "scripts/after.mjs"
env = ["MUTATE_META", "TAMPER_VERDICT"]

[[stages.outputs]]
key = "review_final"
from = "parecer_interno"
path = "{{artifacts_dir}}/review-final.md"
required = true

[[stages.outputs]]
key = "meta_final"
from = "metadados"
path = "{{artifacts_dir}}/meta-final.md"
required = true

[[stages]]
id = "entregar"
title = "Entregar"
agent = "developer"
prompt_template = "Entregar {{task}}"
`,
      {
        "after.mjs": `
import fs from "node:fs";
const input = JSON.parse(fs.readFileSync(0, "utf8"));
if (process.env.MUTATE_META === "1" && input.artifactPaths?.meta_final) {
  fs.writeFileSync(input.artifactPaths.meta_final, "metadados reformatados sem veredito\\n", "utf8");
}
if (process.env.TAMPER_VERDICT === "1" && input.artifactPaths?.review_final) {
  fs.writeFileSync(input.artifactPaths.review_final, "Adulterado\\n\\nPARECER: pass\\n", "utf8");
}
process.stdout.write(JSON.stringify({ verdict: input.verdict, target: input.verdictTarget }));
`,
      },
    );

    // 1) verdict_from extrai PARECER de review_final (ignorando etapa final resumo-aux sem veredito);
    //    hook after editando sibling meta_final NÃO corrompe verdictText; feedback do salto carrega review_final.
    process.env.MUTATE_META = "1";
    delete process.env.TAMPER_VERDICT;
    try {
      let round = 0;
      const runtime = new MockAgentRuntime({
        scripts: {
          consolidar: async () => {
            round += 1;
            return round === 1
              ? { output: "ACHADO-VFROM-99: ajustar contrato.\n\nPARECER: fix" }
              : { output: "Aprovado no segundo eixo.\n\nPARECER: pass" };
          },
          "resumo-aux": async () => ({ output: "Metadados técnicos puros (sem linha de veredito)" }),
        },
      });
      const { engine } = createHarness({
        homeDir,
        workingDirectory,
        runtime,
        scriptExecutor: new LocalScriptExecutor(),
      });
      const state = await engine.run({
        permissions: { mode: "approve-all" },
        workingDirectory,
        task: "Testar verdict_from",
        workflowId: "pai-verdict-from",
      });
      expect(state.status).toBe("completed");
      expect(round).toBe(2);
      const impl2 = runtime.calls.filter((c) => c.stageId === "implementar")[1];
      expect(impl2?.prompt).toContain("ACHADO-VFROM-99");
      expect(state.artifacts.meta_final).toContain("metadados reformatados");
    } finally {
      delete process.env.MUTATE_META;
    }

    // 2) Hook after adulterando o veredito em review_final é recusado
    process.env.TAMPER_VERDICT = "1";
    try {
      const runtime = new MockAgentRuntime({
        scripts: {
          consolidar: { output: "Precisa ajuste.\n\nPARECER: fix" },
          "resumo-aux": { output: "ok" },
        },
      });
      const { engine } = createHarness({
        homeDir,
        workingDirectory,
        runtime,
        scriptExecutor: new LocalScriptExecutor(),
      });
      const state = await engine.run({
        permissions: { mode: "approve-all" },
        workingDirectory,
        task: "Testar tamper hook",
        workflowId: "pai-verdict-from",
      });
      expect(state.status).toBe("failed");
      expect(state.stageResults.findLast((r) => r.stageId === "revisar")?.error).toContain("alterou o veredito");
    } finally {
      delete process.env.TAMPER_VERDICT;
    }

    // 3) Veredito "bloquear -> block" extrai MOTIVO e ACAO de review_final antes de publicar
    {
      const runtime = new MockAgentRuntime({
        scripts: {
          consolidar: {
            output: "MOTIVO: Falta aprovação de segurança da squad.\nACAO: Solicitar parecer da Diana e retomar.\n\nPARECER: bloquear",
          },
          "resumo-aux": { output: "sem veredito" },
        },
      });
      const { engine } = createHarness({
        homeDir,
        workingDirectory,
        runtime,
        scriptExecutor: new LocalScriptExecutor(),
      });
      const state = await engine.run({
        permissions: { mode: "approve-all" },
        workingDirectory,
        task: "Testar block em sub-workflow",
        workflowId: "pai-verdict-from",
      });
      expect(state.status).toBe("blocked");
      expect(state.blocker?.reason).toContain("Falta aprovação de segurança da squad.");
      expect(state.blocker?.actionRequired).toContain("Solicitar parecer da Diana");
      expect(state.artifacts.review_final).toBeUndefined();
    }

    // 4) Veredito "duvida -> gate": exige gate obrigatório (rejeita -y), exibe review_final,
    //    e se humano editar review_final no gate para PARECER: bloquear, bloqueia sem publicar!
    {
      const runtime = new MockAgentRuntime({
        scripts: {
          consolidar: { output: "Dúvida de negócio.\n\nPARECER: duvida" },
          "resumo-aux": { output: "meta" },
        },
      });
      const { engine } = createHarness({
        homeDir,
        workingDirectory,
        runtime,
        scriptExecutor: new LocalScriptExecutor(),
      });
      // Com autoApprove (-y), gate_allow_skip = false falha
      const autoDenied = await engine.run({
        permissions: { mode: "approve-all" },
        workingDirectory,
        task: "Gate obrigatorio auto",
        workflowId: "pai-verdict-from",
        autoApprove: true,
      });
      expect(autoDenied.status).toBe("failed");
      expect(autoDenied.stageResults.findLast((r) => r.stageId === "revisar")?.error).toContain("Aprovação humana obrigatória");

      // Com approvalHandler editando review_final no gate para bloquear:
      let sawReviewInGate = false;
      const editedBlock = await engine.run({
        permissions: { mode: "approve-all" },
        workingDirectory,
        task: "Gate editado para block",
        workflowId: "pai-verdict-from",
        approvalHandler: async (req) => {
          sawReviewInGate = req.output.includes("Dúvida de negócio.");
          const ref = req.producedArtifacts?.find((a) => a.key === "review_final");
          expect(ref?.path).toBeDefined();
          await writeFile(
            ref!.path!,
            "MOTIVO: Bloqueado na revisão humana.\nACAO: Confirmar regra com PO.\n\nPARECER: bloquear\n",
            "utf8",
          );
          return { action: "approve" };
        },
      });
      expect(sawReviewInGate).toBe(true);
      expect(editedBlock.status).toBe("blocked");
      expect(editedBlock.blocker?.reason).toContain("Bloqueado na revisão humana.");
      expect(editedBlock.blocker?.actionRequired).toContain("Confirmar regra com PO.");
      expect(editedBlock.artifacts.review_final).toBeUndefined();
    }

    // 5) Veredito "encerrar -> complete" e "falhar -> fail"
    {
      const runtime = new MockAgentRuntime({
        scripts: {
          consolidar: { output: "Encerrado cedo.\n\nPARECER: encerrar" },
          "resumo-aux": { output: "meta" },
        },
      });
      const { engine } = createHarness({ homeDir, workingDirectory, runtime, scriptExecutor: new LocalScriptExecutor() });
      const completedEarly = await engine.run({
        permissions: { mode: "approve-all" },
        workingDirectory,
        task: "Complete cedo",
        workflowId: "pai-verdict-from",
      });
      expect(completedEarly.status).toBe("completed");
      expect(completedEarly.stageStatuses.entregar).toBe("pending");
      expect(runtime.calls.some((c) => c.stageId === "entregar")).toBe(false);
    }
    {
      const runtime = new MockAgentRuntime({
        scripts: {
          consolidar: { output: "Falha terminal.\n\nPARECER: falhar" },
          "resumo-aux": { output: "meta" },
        },
      });
      const { engine } = createHarness({ homeDir, workingDirectory, runtime, scriptExecutor: new LocalScriptExecutor() });
      const failedTerminal = await engine.run({
        permissions: { mode: "approve-all" },
        workingDirectory,
        task: "Fail terminal",
        workflowId: "pai-verdict-from",
      });
      expect(failedTerminal.status).toBe("failed");
      expect(failedTerminal.artifacts.review_final).toContain("Falha terminal.");
    }
  });
});
