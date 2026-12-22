import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createHarness,
  formatSessionDetailCli,
  LocalScriptExecutor,
  MockAgentRuntime,
  RecordReplayRuntime,
  parseCassette,
  resolveRunAttachments,
  SessionStore,
  type ElicitationSchema, type StageRunRequest,
} from "../../src/index.js";
import { runCli } from "../../src/cli.js";

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

let tmpDir: string;
let tmpHome: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), "devx-p3-int-"));
  tmpHome = await mkdtemp(path.join(os.tmpdir(), "devx-p3-int-home-"));
  await mkdir(path.join(tmpDir, ".devx", "workflows"), { recursive: true });
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
  await rm(tmpHome, { recursive: true, force: true });
});

describe("Pacote 3 (integration): Anexos Nativos & Formulários Elicitation", () => {
  async function setupForm(mode = "elicitation", isolated = false) {
    const dir = path.join(tmpDir, ".devx", "workflows");
    await writeFile(path.join(dir, "fila.toml"), `
id = "fila"
name = "Fila"
description = "Formulários concorrentes"

[[stages]]
id = "form"
title = "Formulário"
agent = "architect"
ask_user = true
ask_user_mode = "${mode}"
isolated = ${isolated}
reuse_session = true
prompt_template = "{{task}} {{user_inputs}}"
gate = "none"
`);
    return { workingDirectory: tmpDir, workflowDirs: [dir], homeDir: tmpHome };
  }

  it("invalida reuse_session por mudança de modo, anexos ou isolamento", async () => {
    const runtime = new MockAgentRuntime();
    const options = { task: "teste", workingDirectory: tmpDir, workflowId: "fila" };
    const first = createHarness({ ...await setupForm(), runtime });
    const state = await first.engine.run(options);
    expect(Object.keys(state.reusableSessions ?? {})).toHaveLength(1);
    const again = { ...options, initialReusableSessions: state.reusableSessions };
    await first.engine.run(again);
    expect(runtime.calls.at(-1)?.resumeSessionId).toBeTruthy();
    await first.engine.run({ ...again, permissions: { mode: "rules", allow_shell: ["npm test"] } });
    expect(runtime.calls.at(-1)?.resumeSessionId).toBeUndefined();
    const legacy = createHarness({ ...await setupForm("legacy"), runtime });
    await legacy.engine.run(again);
    expect(runtime.calls.at(-1)?.resumeSessionId).toBeUndefined();
    await writeFile(path.join(tmpDir, "a"), "teste");
    const attachments = await resolveRunAttachments(["a"], tmpDir);
    const updated = createHarness({ ...await setupForm(), runtime });
    await updated.engine.run({ ...again, attachments });
    expect(runtime.calls.at(-1)?.resumeSessionId).toBeUndefined();
    const blind = createHarness({ ...await setupForm("elicitation", true), runtime });
    await blind.engine.run({ ...again, attachments });
    expect(runtime.calls.at(-1)?.attachments).toBeUndefined();
    expect(runtime.calls.at(-1)?.resumeSessionId).toBeUndefined();
  });

  it("desfaz o registro quando o sinal é abortado durante a gravação", async () => {
    const controller = new AbortController();
    class Store extends SessionStore {
      override async save(record: Parameters<SessionStore["save"]>[0]) {
        const abort = record.userInputs?.some(r => r.mode === "elicitation");
        await super.save(record);
        if (abort) controller.abort();
      }
    }
    const store = new Store({ homeDir: tmpHome });
    const runtime = new MockAgentRuntime({ scripts: {
      form: { elicitation: [{ message: "Confirmar?", requestedSchema: { type: "object", properties: { ok: { type: "boolean" } } } }] },
    } });
    const { engine } = createHarness({ ...await setupForm(), runtime, sessionStore: store });
    let published = false;
    let runId = "";
    engine.subscribe(event => {
      if (event.type === "workflow.started") runId = event.runId;
      if (event.type === "user_input.resolved") published = true;
    });
    await expect(engine.run({
      task: "teste", workflowId: "fila", workingDirectory: tmpDir, signal: controller.signal,
      elicitationHandler: () => ({ action: "accept", content: { ok: true } }),
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(controller.signal.aborted).toBe(true);
    expect(published).toBe(false);
    const saved = await store.get(runId);
    expect(saved).toBeTruthy();
    expect(saved?.userInputs ?? []).toEqual([]);
    expect(JSON.stringify(saved?.timeline)).not.toContain("ok=sim");
  });

  it("preserva FIFO, descarta resposta tardia e aborta pedido ainda na fila", async () => {
    const order: string[] = [];
    const schema: ElicitationSchema = { type: "object", properties: { ok: { type: "boolean" } } };
    let finish!: () => void;
    const started = new Promise<void>(resolve => { finish = resolve; });
    let release!: () => void;
    const late = new Promise<void>(resolve => { release = resolve; });
    const runtime = {
      name: "teste",
      async executeStage(req: StageRunRequest) {
        const ask = (message: string, signal?: AbortSignal) => req.onElicitationRequest!({ message, requestedSchema: schema, signal });
        const current = new AbortController();
        const queued = new AbortController();
        const first = ask("1", current.signal);
        const second = ask("2", queued.signal);
        const third = ask("3");
        await started;
        queued.abort();
        await expect(second).rejects.toThrow();
        expect(order).toEqual(["1"]);
        current.abort();
        await expect(first).rejects.toThrow();
        await third;
        release();
        return { status: "passed" as const, output: "ok", invokedSkills: [] };
      },
    };
    const { engine } = createHarness({ ...await setupForm(), runtime });
    const state = await engine.run({
      workflowId: "fila", workingDirectory: tmpDir, task: "teste",
      elicitationHandler: async req => {
        order.push(req.message);
        if (req.message === "1") { finish(); await late; }
        return { action: "accept", content: { ok: true } };
      },
    });
    expect(order).toEqual(["1", "3"]);
    expect(state.userInputs?.map(i => i.question)).toEqual(["3"]);
  });

  it("entrega anexos para etapas agent, isola branches parallel e persiste apenas metadados sem base64 no histórico", async () => {
    await writeFile(path.join(tmpDir, "codigo.ts"), "const a = 1;\nconst b = 2;\nconst c = 3;\n", "utf8");
    await writeFile(path.join(tmpDir, "tela.png"), VALID_PNG);
    await writeFile(
      path.join(tmpDir, ".devx", "workflows", "att-flow.toml"),
      `
id = "att-flow"
name = "Fluxo com Anexos"
description = "Testa entrega de anexos"

[[stages]]
id = "analise"
title = "Análise"
agent = "architect"
prompt_template = "Analise {{task}}"
gate = "none"

[[stages]]
id = "lentes"
title = "Lentes"
kind = "parallel"
gate = "none"

[[stages.branches]]
id = "b1"
title = "Branch 1"
agent = "architect"
prompt_template = "Revise {{task}}"
[[stages.branches.outputs]]
key = "b1_out"
mode = "capture"

[[stages.branches]]
id = "b2"
title = "Branch 2"
agent = "reviewer"
prompt_template = "Verifique {{task}}"
[[stages.branches.outputs]]
key = "b2_out"
mode = "capture"
`,
      "utf8",
    );

    const sessionStore = new SessionStore({ homeDir: tmpHome });
    const mockRuntime = new MockAgentRuntime();
    const { engine } = createHarness({
      workingDirectory: tmpDir,
      workflowDirs: [path.join(tmpDir, ".devx", "workflows")],
      homeDir: tmpHome,
      sessionStore,
      runtime: mockRuntime,
    });

    const attachments = await resolveRunAttachments(["codigo.ts:1-2", "tela.png"], tmpDir);
    const state = await engine.run({
      task: "Inspecionar tela e código",
      workingDirectory: tmpDir,
      workflowId: "att-flow",
      attachments,
      autoApprove: true,
    });

    expect(state.status).toBe("completed");
    expect(state.attachments).toHaveLength(2);
    expect(JSON.stringify(state.attachments)).not.toContain(VALID_PNG.toString("base64"));

    // Etapa agent recebeu os anexos; branches parallel (readOnlyStrict) não receberam
    const agentCall = mockRuntime.calls.find((c) => c.stageId === "analise");
    const parallelCalls = mockRuntime.calls.filter((c) => c.readOnlyStrict);
    expect(agentCall?.attachments).toHaveLength(2);
    expect(parallelCalls).toHaveLength(2);
    for (const pCall of parallelCalls) {
      expect(pCall.attachments).toBeUndefined();
    }

    // Sessão persistida tem metadados enxutos sem base64 e exibe em formatSessionDetailCli
    const saved = await sessionStore.get(state.runId);
    expect(saved?.attachments).toHaveLength(2);
    expect(JSON.stringify(saved)).not.toContain(VALID_PNG.toString("base64"));
    const formatted = formatSessionDetailCli(saved!);
    expect(formatted).toContain("Anexos:");
    expect(formatted).toContain("codigo.ts:1-2");
    expect(formatted).toContain("tela.png (image/png");
  });

  it("executa formulário elicitation com persistência antes do retorno, exposição em {{user_inputs}}/stdin de script e recusa em -y", async () => {
    const schema: ElicitationSchema = {
      type: "object",
      properties: {
        ambiente: { type: "string", title: "Ambiente", enum: ["staging", "prod"] },
        confirmar: { type: "boolean", title: "Confirmar" },
        replicas: { type: "integer", title: "Réplicas", minimum: 1, maximum: 5 },
      },
      required: ["ambiente", "confirmar", "replicas"],
    };

    const capturedScriptStdin = path.join(tmpDir, "script-stdin.json");
    await writeFile(
      path.join(tmpDir, ".devx", "workflows", "el-flow.toml"),
      `
id = "el-flow"
name = "Fluxo Elicitation"
description = "Testa formulário estruturado"

[[stages]]
id = "coletar"
title = "Coletar"
agent = "architect"
ask_user = true
ask_user_mode = "elicitation"
prompt_template = "Colete parâmetros para {{task}}"
gate = "none"

[[stages]]
id = "verificar"
title = "Verificar"
kind = "script"
command = ["node", "-e", 'const fs = require("fs"); let d=""; process.stdin.on("data",c=>d+=c); process.stdin.on("end",()=>{ fs.writeFileSync(process.argv[1], d); console.log("ok"); });', ${JSON.stringify(capturedScriptStdin)}]
gate = "none"

[[stages]]
id = "implementar"
title = "Implementar"
agent = "developer"
prompt_template = "Aplique:\\n{{user_inputs}}"
gate = "none"
`,
      "utf8",
    );

    const sessionStore = new SessionStore({ homeDir: tmpHome });
    const mockRuntime = new MockAgentRuntime({
      scripts: {
        coletar: {
          elicitation: [{ message: "Configure o deploy", requestedSchema: schema }],
          output: "Respostas recebidas: {{elicitation_answers}}",
        },
        implementar: { output: "Deploy configurado." },
      },
    });
    const { engine } = createHarness({
      workingDirectory: tmpDir,
      workflowDirs: [path.join(tmpDir, ".devx", "workflows")],
      homeDir: tmpHome,
      sessionStore,
      runtime: mockRuntime,
      scriptExecutor: new LocalScriptExecutor(),
    });

    // 1. Em -y / autoApprove, deve falhar explicitamente sem inventar respostas
    const failState = await engine.run({
      task: "Publicar release",
      workingDirectory: tmpDir,
      workflowId: "el-flow",
      autoApprove: true,
      permissions: { mode: "approve-all" },
    });
    expect(failState.status).toBe("failed");
    expect(failState.stageResults[0]?.error).toMatch(/não possui entrada interativa/i);

    // 2. Com elicitationHandler, valida, persiste no disco e propaga para {{user_inputs}} e stdin do script
    const okState = await engine.run({
      task: "Publicar release",
      workingDirectory: tmpDir,
      workflowId: "el-flow",
      permissions: { mode: "approve-all" },
      elicitationHandler: async () => ({
        action: "accept",
        content: { ambiente: "staging", confirmar: true, replicas: 2 },
      }),
    });

    expect(okState.status).toBe("completed");
    expect(okState.userInputs).toHaveLength(1);
    expect(okState.userInputs?.[0]).toMatchObject({
      mode: "elicitation",
      action: "accept",
      fields: { ambiente: "staging", confirmar: true, replicas: 2 },
    });

    const implCall = mockRuntime.calls.find((c) => c.stageId === "implementar");
    expect(implCall?.prompt).toContain("ambiente=staging");
    expect(implCall?.prompt).toContain("confirmar=sim");
    expect(implCall?.prompt).toContain("replicas=2");
    expect(implCall?.prompt).toContain("formulário · aceito");

    const scriptJson = JSON.parse(await readFile(capturedScriptStdin, "utf8")) as {
      userInputs: Array<{ mode?: string; action?: string; fields?: Record<string, unknown> }>;
    };
    expect(scriptJson.userInputs[0]).toMatchObject({
      mode: "elicitation",
      action: "accept",
      fields: { ambiente: "staging", confirmar: true, replicas: 2 },
    });

    const saved = await sessionStore.get(okState.runId);
    const detail = formatSessionDetailCli(saved!);
    expect(detail).toContain("[formulário · aceito]");
    expect(detail).toContain("ambiente=staging");
  });

  it("grava e reproduz elicitation e metadados de anexo (sem base64) no cassette v3 sem reabrir prompts", async () => {
    await writeFile(path.join(tmpDir, "img.png"), VALID_PNG);
    const cassettePath = path.join(tmpDir, "cassette.jsonl");
    await writeFile(
      path.join(tmpDir, ".devx", "workflows", "rec-el.toml"),
      `
id = "rec-el"
name = "Record Elicitation"
description = "Cassette v3"

[[stages]]
id = "perguntar"
title = "Perguntar"
agent = "architect"
ask_user = true
ask_user_mode = "elicitation"
prompt_template = "Tarefa: {{task}}"
gate = "none"
`,
      "utf8",
    );

    const token = "github_pat_" + "1aB_".repeat(12);
    const outro = "ghp_" + "z".repeat(36);
    const schema: ElicitationSchema = {
      type: "object",
      properties: {
        nome: { type: "string", title: "Nome", minLength: 20 },
        valores: { type: "array", items: { type: "string", enum: [token, outro, "ok"] } },
      },
      required: ["nome"],
    };

    const inner = new MockAgentRuntime({
      scripts: {
        perguntar: {
          elicitation: [{ message: "Informe o nome", requestedSchema: schema }],
          output: "Ok: {{elicitation_answers}}",
        },
      },
    });
    const recorder = new RecordReplayRuntime({ mode: "record", cassettePath, innerRuntime: inner });
    const h1 = createHarness({
      workingDirectory: tmpDir,
      workflowDirs: [path.join(tmpDir, ".devx", "workflows")],
      homeDir: tmpHome,
      runtime: recorder,
    });

    const attachments = await resolveRunAttachments(["img.png"], tmpDir);
    const recState = await h1.engine.run({
      task: "Gravar",
      workingDirectory: tmpDir,
      workflowId: "rec-el",
      attachments,
      elicitationHandler: async () => ({ action: "accept", content: { nome: token, valores: [outro, token, "ok"] } }),
    });
    expect(recState.status).toBe("completed");
    await recorder.stop();

    const cassetteRaw = await readFile(cassettePath, "utf8");
    expect(cassetteRaw).not.toContain(token);
    expect(cassetteRaw).not.toContain(outro);
    expect(cassetteRaw).not.toContain(VALID_PNG.toString("base64"));
    const cassette = parseCassette(cassetteRaw) as { version: number; interactions: Array<{ attachments?: unknown[] }> };
    expect(cassette.version).toBe(3);
    expect(cassette.interactions[0]?.attachments).toHaveLength(1);

    const broken = parseCassette(cassetteRaw);
    broken.interactions[0].response.userInputs = [];
    const brokenPath = cassettePath + ".incompleto";
    await writeFile(brokenPath, JSON.stringify(broken));
    const bad = new RecordReplayRuntime({ mode: "replay", cassettePath: brokenPath });
    await expect(bad.executeStage(inner.calls[0]!)).rejects.toThrow(/incompatível/);

    // Replay offline sem elicitationHandler e sem reabrir arquivo de imagem
    await rm(path.join(tmpDir, "img.png"));
    const replayer = new RecordReplayRuntime({ mode: "replay", cassettePath });
    const h2 = createHarness({
      workingDirectory: tmpDir,
      workflowDirs: [path.join(tmpDir, ".devx", "workflows")],
      homeDir: tmpHome,
      runtime: replayer,
    });
    const replayState = await h2.engine.run({
      task: "Gravar",
      workingDirectory: tmpDir,
      workflowId: "rec-el",
    });
    expect(replayState.status).toBe("completed");
    expect(replayState.userInputs?.[0]).toMatchObject({
      mode: "elicitation",
      action: "accept",
      fields: { nome: "[REDACTED]", valores: ["[REDACTED-2]", "[REDACTED-1]", "ok"] },
    });
  });

  it("runCli aceita --attach em --mock --headless -y e falha com erro claro para anexo inválido", async () => {
    await writeFile(path.join(tmpDir, "nota.txt"), "conteúdo válido\nsegunda linha\n", "utf8");
    const prevHome = process.env.HOME;
    const prevProfile = process.env.USERPROFILE;
    process.env.USERPROFILE = tmpHome;
    process.env.HOME = tmpHome;
    try {
      const code = await runCli([
        "run",
        "Revisar nota",
        "--cwd",
        tmpDir,
        "--workflow",
        "quick-fix",
        "--attach",
        "nota.txt:1-2",
        "--mock",
        "--headless",
        "-y",
      ]);
      expect(code).toBe(0);

      await expect(
        runCli([
          "run",
          "Revisar inexistente",
          "--cwd",
          tmpDir,
          "--attach",
          "nao-existe.txt",
          "--mock",
          "--headless",
          "-y",
        ]),
      ).rejects.toThrow(/não encontrado/i);
    } finally {
      if (prevProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = prevProfile;
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
    }
  });

  it("CLI --headless responde formulário elicitation via stdin e cancela em EOF sem inventar respostas", async () => {
    await writeFile(
      path.join(tmpDir, ".devx", "workflows", "cli-el.toml"),
      `
id = "cli-el"
name = "CLI Elicitation"
description = "Testa stdin headless"

[[stages]]
id = "perguntar"
title = "Perguntar"
agent = "architect"
ask_user = true
ask_user_mode = "elicitation"
prompt_template = "{{task}}"
gate = "none"
`,
      "utf8",
    );

    const runChild = (stdinText: string) =>
      new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
        const child = spawn(
          process.execPath,
          [
            "--import",
            "tsx",
            "-e",
            `
import { createHarness, MockAgentRuntime } from ${JSON.stringify(pathToFileURL(path.resolve("src/index.ts")).href)};
import { createApprovalPrompt } from ${JSON.stringify(pathToFileURL(path.resolve("src/cli.ts")).href)};

const schema = {
  type: "object",
  properties: {
    ambiente: { type: "string", title: "Ambiente", enum: ["staging", "prod"] },
    confirmar: { type: "boolean", title: "Confirmar" },
  },
  required: ["ambiente", "confirmar"],
};
const runtime = new MockAgentRuntime({
  scripts: {
    perguntar: {
      elicitation: [{ message: "Defina ambiente", requestedSchema: schema }],
      output: "OK: {{elicitation_answers}}",
    },
  },
});
const { engine } = createHarness({
  workingDirectory: ${JSON.stringify(tmpDir)},
  workflowDirs: [${JSON.stringify(path.join(tmpDir, ".devx", "workflows"))}],
  homeDir: ${JSON.stringify(tmpHome)},
  runtime,
});
const approval = createApprovalPrompt();
const state = await engine.run({
  task: "Deploy",
  workingDirectory: ${JSON.stringify(tmpDir)},
  workflowId: "cli-el",
  elicitationHandler: approval.askElicitation,
});
approval.close();
console.log(JSON.stringify({ status: state.status, userInputs: state.userInputs }));
`,
          ],
          { env: { ...process.env, HOME: tmpHome, USERPROFILE: tmpHome } },
        );
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d) => (stdout += d.toString()));
        child.stderr.on("data", (d) => (stderr += d.toString()));
        child.on("close", (code) => resolve({ code, stdout, stderr }));
        child.stdin.end(stdinText);
      });

    const okRes = await runChild("9\n1\ns\n");
    expect(okRes.stdout).toContain("Opção inválida");
    expect(okRes.code).toBe(0);
    expect(okRes.stdout).toContain('"action":"accept"');
    expect(okRes.stdout).toContain('"ambiente":"staging"');
    expect(okRes.stdout).toContain('"confirmar":true');

    const eofRes = await runChild("");
    expect(eofRes.code).toBe(0);
    expect(eofRes.stdout).toContain('"status":"failed"');
    expect(eofRes.stdout).not.toContain('"action":"accept"');
    expect((await runChild("decline\n")).stdout).toContain('"action":"decline"');
  }, 30_000); // Abre o devx três vezes.
});
