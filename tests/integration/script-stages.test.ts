import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BlockedScriptExecutor,
  LocalScriptExecutor,
  MockAgentRuntime,
  MockScriptExecutor,
  RecordReplayRuntime,
  TomlValidationError,
  WorkflowDefinitionSchema,
  WorkflowStore,
  buildSanitizedEnv,
  createHarness,
  parseTomlString,
  type AgentRuntime,
  type HarnessEvent,
} from "../../src/index.js";

describe("Fase 1: ScriptExecutor & Script Stages (kind='script')", () => {
  it("executes real .mjs script stages without starting the LLM runtime, passes JSON stdin, and persists outputs", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "devx-script-stage-"));
    try {
      await mkdir(path.join(tmpDir, ".devx", "scripts"), { recursive: true });
      await mkdir(path.join(tmpDir, ".devx", "workflows"), { recursive: true });

      await writeFile(
        path.join(tmpDir, ".devx", "scripts", "fetch.mjs"),
        `import fs from "node:fs";
const input = JSON.parse(fs.readFileSync(0, "utf8"));
const allowed = process.env.DEVX_TEST_TOKEN ?? "missing";
const leaked = process.env.DEVX_TEST_SECRET ?? "not-leaked";
process.stdout.write(\`# Contexto\\nTarefa: \${input.task}\\nToken: \${allowed}\\nSecret: \${leaked}\\n\`);
`,
        "utf8",
      );

      await writeFile(
        path.join(tmpDir, ".devx", "scripts", "check.mjs"),
        `import fs from "node:fs";
const input = JSON.parse(fs.readFileSync(0, "utf8"));
if (!input.artifactPaths?.ctx || input.artifacts?.ctx) {
  process.stderr.write("Esperava inject=path para ctx");
  process.exit(1);
}
process.stdout.write("OK:" + input.artifactPaths.ctx);
`,
        "utf8",
      );

      await writeFile(
        path.join(tmpDir, ".devx", "workflows", "script-only.toml"),
        `
id = "script-only"
name = "Somente Scripts"
description = "Workflow determinístico sem LLM"

[artifacts]
dir = ".devx/specs/{{run_slug}}"

[routing]
complexities = ["simple"]

[[stages]]
id = "fetch"
kind = "script"
title = "Coletar Dados"
script = ".devx/scripts/fetch.mjs"
env = ["DEVX_TEST_TOKEN"]

[[stages.outputs]]
key = "ctx"
path = "{{artifacts_dir}}/ctx.md"
mode = "capture"

[[stages]]
id = "verify"
kind = "script"
title = "Verificar Caminho"
script = ".devx/scripts/check.mjs"

[[stages.inputs]]
key = "ctx"
inject = "path"
`,
        "utf8",
      );

      vi.stubEnv("DEVX_TEST_TOKEN", "ok-token");
      vi.stubEnv("DEVX_TEST_SECRET", "top-secret");
      try {
        const startSpy = vi.fn(async () => {});
        const stopSpy = vi.fn(async () => {});
        const runtime = Object.assign(new MockAgentRuntime(), {
          start: startSpy,
          stop: stopSpy,
        });

        const { engine } = createHarness({
          workingDirectory: tmpDir,
          workflowDirs: [path.join(tmpDir, ".devx", "workflows")],
          runtime,
          scriptExecutor: new LocalScriptExecutor(),
        });

        const state = await engine.run({
          permissions: { mode: "approve-all" },
          task: "Rodar pipeline determinístico",
          workflowId: "script-only",
          workingDirectory: tmpDir,
          autoApprove: true,
        });

        expect(state.status).toBe("completed");
        // Pure script workflow must NEVER start the LLM runtime!
        expect(startSpy).not.toHaveBeenCalled();
        expect(stopSpy).not.toHaveBeenCalled();
        expect(runtime.calls).toHaveLength(0);

        const ctxOnDisk = await readFile(path.join(state.artifactsDir!, "ctx.md"), "utf8");
        expect(ctxOnDisk).toContain("Token: [oculto]");
        expect(ctxOnDisk).toContain("Secret: not-leaked");
        // Stage `verify` had no outputs/artifact_key -> does NOT pollute state.artifacts!
        expect(state.artifacts["verify"]).toBeUndefined();
        expect(state.stageResults[1]?.output).toContain("OK:.devx/specs/");
      } finally {
        vi.unstubAllEnvs();
      }
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("routes script stage failure via on_fail back to developer agent with stderr feedback", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "devx-script-onfail-"));
    try {
      await mkdir(path.join(tmpDir, ".devx", "scripts"), { recursive: true });
      await mkdir(path.join(tmpDir, ".devx", "workflows"), { recursive: true });

      const markerPath = path.join(tmpDir, "fixed.txt");
      await writeFile(
        path.join(tmpDir, ".devx", "scripts", "verify.mjs"),
        `import fs from "node:fs";
if (!fs.existsSync("fixed.txt")) {
  process.stderr.write("Falta o arquivo fixed.txt");
  process.exit(1);
}
process.stdout.write("Tudo validado!");
`,
        "utf8",
      );

      await writeFile(
        path.join(tmpDir, ".devx", "workflows", "hybrid.toml"),
        `
id = "hybrid"
name = "Híbrido Agente + Script"
description = "Agente implementa e script valida"

[routing]
complexities = ["simple"]

[[stages]]
id = "implement"
title = "Implementar"
agent = "developer"
max_attempts = 3
prompt_template = "Implemente: {{task}}\\n{{feedback}}"

[[stages]]
id = "verify"
kind = "script"
title = "Validar"
script = ".devx/scripts/verify.mjs"
on_fail = "implement"
max_attempts = 3
`,
        "utf8",
      );

      const runtime = new MockAgentRuntime({
        scripts: {
          "implement#1": { output: "Primeira tentativa sem fixed.txt." },
          "implement#2": async () => {
            await writeFile(markerPath, "ok", "utf8");
            return { output: "Criei fixed.txt conforme feedback." };
          },
        },
      });

      const { engine } = createHarness({
        workingDirectory: tmpDir,
        workflowDirs: [path.join(tmpDir, ".devx", "workflows")],
        runtime,
        scriptExecutor: new LocalScriptExecutor(),
      });

      const state = await engine.run({
        permissions: { mode: "approve-all" },
        task: "Criar marcador",
        workflowId: "hybrid",
        workingDirectory: tmpDir,
        autoApprove: true,
      });

      expect(state.status).toBe("completed");
      expect(runtime.calls).toHaveLength(2);
      expect(runtime.calls[1]?.prompt).toContain("Falta o arquivo fixed.txt");
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("enforces timeout, path traversal protection, env sanitization, and mock/replay executors", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "devx-script-sec-"));
    try {
      const local = new LocalScriptExecutor();
      const escaped = await local.execute({
        script: "../outside.mjs",
        workingDirectory: tmpDir,
      });
      expect(escaped.exitCode).toBeNull();
      expect(escaped.error).toMatch(/escapa|inválido/i);

      const timedOut = await local.execute({
        command: [process.execPath, "-e", "setTimeout(() => {}, 5000)"],
        workingDirectory: tmpDir,
        timeoutMs: 80,
      });
      expect(timedOut.timedOut).toBe(true);
      expect(timedOut.error).toContain("Tempo limite");

      const env = buildSanitizedEnv(
        ["MY_SAFE_VAR"],
        { DEVX_STAGE_ID: "check" },
        { PATH: "/usr/bin", NODE_OPTIONS: "--require evil.js", MY_SAFE_VAR: "123", SECRET: "nope" },
      );
      expect(env.MY_SAFE_VAR).toBe("123");
      expect(env.DEVX_STAGE_ID).toBe("check");
      expect(env.NODE_OPTIONS).toBeUndefined();
      expect(env.SECRET).toBeUndefined();

      const mockExec = new MockScriptExecutor({ "s#1": { exitCode: 0, stdout: "mocked" } });
      const mockRes = await mockExec.execute({ label: "s#1", command: ["false"], workingDirectory: tmpDir });
      expect(mockRes.exitCode).toBe(0);
      expect(mockRes.stdout).toBe("mocked");

      const blocked = new BlockedScriptExecutor();
      const blockedRes = await blocked.execute({ command: ["echo", "hi"], workingDirectory: tmpDir });
      expect(blockedRes.exitCode).toBeNull();
      expect(blockedRes.error).toContain("replay");
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("does not publish rejected/skipped gate candidates into state.artifacts and validates script schema rules", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "devx-gate-publish-"));
    try {
      const runtime = new MockAgentRuntime({
        scripts: {
          "plan#1": { output: "Plano rejeitado." },
          "plan#2": { output: "Plano aprovado." },
          implement: { output: "Ok." },
          test: { output: "Ok." },
          review: { output: "Ok." },
        },
      });
      const { engine } = createHarness({ workingDirectory: tmpDir, runtime });
      let sawPlanArtifactBeforeApprove = false;
      const savedDuringRun: string[] = [];
      engine.subscribe((ev) => {
        if (ev.type === "artifact.saved") savedDuringRun.push(`${ev.key}:${ev.content}`);
      });

      const state = await engine.run({
        task: "Validar publicação após gate",
        workflowId: "feature",
        workingDirectory: tmpDir,
        approvalHandler: async (req) => {
          if (req.stageId === "plan" && req.attempt === 1) {
            sawPlanArtifactBeforeApprove = savedDuringRun.some((s) => s.includes("Plano rejeitado"));
            return { action: "revise", feedback: "Melhore o plano" };
          }
          return { action: "approve" };
        },
      });

      expect(state.status).toBe("completed");
      expect(sawPlanArtifactBeforeApprove).toBe(false);
      expect(state.artifacts["plan"]).toBe("Plano aprovado.");

      // Schema rejects script stage with both script & command, or missing both
      expect(() =>
        parseTomlString(
          `
id = "bad-script"
name = "Bad"
description = "Bad"
[routing]
complexities = ["simple"]
[[stages]]
id = "s1"
kind = "script"
title = "S1"
command = ["echo", "a"]
script = "a.mjs"
`,
          WorkflowDefinitionSchema,
        ),
      ).toThrow(TomlValidationError);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});

async function scriptFixture(stage: string) {
  const workingDirectory = await mkdtemp(path.join(os.tmpdir(), "devx-stage-contract-"));
  const workflows = path.join(workingDirectory, ".devx", "workflows");
  await mkdir(workflows, { recursive: true });
  await writeFile(path.join(workflows, "contract.toml"), `
id = "contract"
name = "Contract"
description = "Contract"
[routing]
complexities = ["simple"]
[[stages]]
id = "generate"
kind = "script"
title = "Generate"
command = ["node", "-e", "process.exit(9)"]
${stage}
`);
  return {
    workingDirectory, workflowDirs: [workflows], workflowId: "contract", task: "test",
    cleanup: () => rm(workingDirectory, { recursive: true, force: true }),
  };
}

const fileOutput = `
[[stages.outputs]]
key = "report"
mode = "file"
path = "report.md"
`;

it.each(["revise", "skip", "abort", "approve"] as const)("publishes only approved script files (%s)", async action => {
  const { cleanup, ...options } = await scriptFixture('gate = "approval"\n' + fileOutput);
  try {
    const report = path.join(options.workingDirectory, "report.md");
    const scriptExecutor = new MockScriptExecutor({
      "generate#1": async () => {
        await writeFile(report, "draft");
        return { stdout: "diagnostic" };
      },
      "generate#2": { stdout: "no new file" },
    });
    const { engine } = createHarness({ ...options, mock: true, scriptExecutor });
    const saved: string[] = [];
    engine.subscribe(event => { if (event.type === "artifact.saved") saved.push(event.content!); });
    const state = await engine.run({ ...options, approvalHandler: async req => {
      expect(req.output).toBe("draft");
      expect(saved).toEqual([]);
      if (action === "approve") await writeFile(report, "edited");
      return { action };
    } });
    const result = state.stageResults[0]!;
    expect(result.gateAction).toBe(action);
    expect(result.output).toBe("diagnostic");
    if (action === "approve") {
      expect(saved).toEqual(["edited"]);
      expect(result.artifactContents).toEqual({ report: "edited" });
      expect(state.artifacts).toEqual(result.artifactContents);
      expect(result.producedArtifacts?.[0]?.path).toBe(report);
    } else {
      expect(result.producedArtifacts).toBeUndefined();
      expect(result.artifactContents).toBeUndefined();
      expect(state.artifacts).toEqual({});
      expect(saved).toEqual([]);
      if (action === "revise") {
        expect(state.status).toBe("failed");
        expect(state.stageResults[1]?.error).toContain("não foi atualizado");
      }
    }
  } finally { await cleanup(); }
});

it("ignores unchanged optional files and re-reads approved capture edits", async () => {
  const { cleanup, ...options } = await scriptFixture('gate = "approval"\n' + fileOutput + `
required = false
[[stages.outputs]]
key = "summary"
mode = "capture"
`);
  try {
    await writeFile(path.join(options.workingDirectory, "report.md"), "old");
    const { engine } = createHarness({ ...options, mock: true });
    const state = await engine.run({ ...options, approvalHandler: async req => {
      expect(req.producedArtifacts).toHaveLength(1);
      await writeFile(req.producedArtifacts![0]!.path!, "edited capture");
      return { action: "approve" };
    } });
    expect(state.artifacts).toEqual({ summary: "edited capture" });
    expect(state.stageResults[0]).toMatchObject({ output: "edited capture", artifactContents: state.artifacts });
  } finally { await cleanup(); }
});

it("keeps scripts mocked when recording and blocked during replay", async () => {
  const { cleanup, ...options } = await scriptFixture("max_attempts = 1");
  try {
    const cassette = path.join(options.workingDirectory, "cassette.jsonl");
    const recRuntime = new RecordReplayRuntime({
      mode: "record",
      cassettePath: cassette,
      innerRuntime: new MockAgentRuntime({ defaultDelayMs: 0 }),
    });
    const recHarness = createHarness({ ...options, runtime: recRuntime });
    const recState = await recHarness.engine.run({ ...options, autoApprove: true });
    expect(recState.status).toBe("completed");

    const repRuntime = new RecordReplayRuntime({
      mode: "replay",
      cassettePath: cassette,
    });
    const repHarness = createHarness({ ...options, runtime: repRuntime });
    const repState = await repHarness.engine.run({ ...options, autoApprove: true });
    expect(repState.status).toBe("failed");
    expect(repState.stageResults[0]?.error).toContain("replay");
  } finally { await cleanup(); }
});

it("variáveis comuns em env não corrompem artefatos, saídas nem a ligação dos eventos com a etapa", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "devx-env-comum-"));
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("CI", "1");
  vi.stubEnv("DEVX_T_TOKEN", "tes");
  try {
    const dir = path.join(root, ".devx", "workflows");
    await mkdir(dir, { recursive: true });
    const text = "cobertura: 41% de 12 testes em tests/api.test.ts e src/latest.ts";
    await writeFile(path.join(root, "medir.mjs"), `console.log(${JSON.stringify(text)});`);
    const workflow = (id: string, env: string) => `
id = "${id}"
name = "Env"
description = "Variáveis comuns"

[[stages]]
id = "medir"
kind = "script"
title = "Medir"
command = ["node", "medir.mjs"]
env = ${env}
gate = "none"

[[stages.outputs]]
key = "metrics"
path = "metrics.md"
mode = "capture"

[[stages]]
id = "test"
title = "Testar"
agent = "developer"
gate = "none"
prompt_template = "Use {{artifacts.metrics}}"
`;
    await writeFile(path.join(dir, "comum.toml"), workflow("comum", '["NODE_ENV", "CI"]'));
    await writeFile(path.join(dir, "secreto.toml"), workflow("secreto", '["DEVX_T_TOKEN"]'));
    const runtime: AgentRuntime = {
      name: "fake",
      executeStage: async req => {
        const base = { timestamp: new Date().toISOString(), stageId: req.stageId, agentId: req.agent.id };
        req.emit({ ...base, type: "tool.started", toolCallId: "test-1", toolName: "bash", args: { command: "npm test" } });
        req.emit({ ...base, type: "tool.completed", toolCallId: "test-1", toolName: "bash", success: true });
        return { status: "passed", output: "STATUS: PASS\nCorrigido src/latest.ts linha 114", invokedSkills: [] };
      },
    };
    const { engine } = createHarness({
      workingDirectory: root, homeDir: root, workflowDirs: [dir], runtime, scriptExecutor: new LocalScriptExecutor(),
    });
    const run = async (workflowId: string) => {
      const events: HarnessEvent[] = [];
      const stop = engine.subscribe(event => events.push(event));
      const state = await engine.run({
        task: "medir", workingDirectory: root, workflowId, autoApprove: true, permissions: { mode: "approve-all" },
      });
      stop();
      const tools = events.filter(event => event.type === "tool.started" && event.toolName === "bash");
      return { state, tools, disk: await readFile(path.join(root, "metrics.md"), "utf8") };
    };

    const common = await run("comum");
    expect(common.disk).toContain(text);
    expect(common.state.stageResults[1]?.output).toContain("src/latest.ts linha 114");
    expect(common.tools).toMatchObject([{ stageId: "test", toolCallId: "test-1", args: { command: "npm test" } }]);

    // Um segredo que coincide com o ID só oculta o conteúdo.
    const secret = await run("secreto");
    expect(secret.disk).toContain("em [oculto]ts/api.[oculto]t.ts e src/la[oculto]t.ts");
    expect(secret.tools).toMatchObject([{ stageId: "test", toolCallId: "test-1", args: { command: "npm [oculto]t" } }]);
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

describe("simulação de workflow com script ausente", () => {
  const scriptStage = (id: string, script: string, extra = "") =>
    `[[stages]]\nid = "${id}"\ntitle = "${id}"\nkind = "script"\nscript = "${script}"\n${extra}\n`;
  const agentStage = (id: string, extra = "") => `[[stages]]\nid = "${id}"\ntitle = "${id}"\nagent = "developer"\nprompt_template = "x"\n${extra}\n`;
  const head = (id: string) => `id = "${id}"\nname = "${id}"\ndescription = "teste"\n`;
  let root: string;
  let homeDir: string;
  let workingDirectory: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "devx-script-ausente-"));
    homeDir = path.join(root, "home");
    workingDirectory = path.join(root, "projeto");
    await mkdir(path.join(workingDirectory, ".devx", "workflows"), { recursive: true });
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  /** Instala os pacotes na ordem informada. `files` são os scripts que existem. */
  const install = async (packages: Record<string, { toml: string; files?: string[] }>) => {
    for (const [id, { toml, files = [] }] of Object.entries(packages)) {
      await mkdir(path.join(root, id, "scripts"), { recursive: true });
      await writeFile(path.join(root, id, "workflow.toml"), head(id) + toml);
      for (const file of files) await writeFile(path.join(root, id, "scripts", file), "process.exit(9);\n");
    }
    const store = new WorkflowStore({ homeDir });
    for (const id of Object.keys(packages)) await store.add(path.join(root, id));
  };
  const loose = (id: string, toml: string) => writeFile(path.join(workingDirectory, ".devx", "workflows", `${id}.toml`), head(id) + toml);
  const simulate = async (workflowId: string, runtime: AgentRuntime = new MockAgentRuntime(), scriptExecutor?: MockScriptExecutor) => {
    const looseDir = path.join(workingDirectory, ".devx", "workflows");
    const harness = createHarness({ homeDir, workingDirectory, runtime, scriptExecutor,
      ...(existsSync(path.join(looseDir, `${workflowId}.toml`)) ? { workflowDirs: [looseDir] } : {}) });
    const events: HarnessEvent[] = [];
    harness.engine.subscribe(event => events.push(event));
    const result = await harness.engine.run({ task: "t", workingDirectory, workflowId, autoApprove: true })
      .then(state => state.status, (error: Error) => error.message);
    return { result, events, sessions: await harness.sessionStore!.list({ all: true }) };
  };

  it("falha antes de executar qualquer etapa, com a etapa e o caminho, em pacotes, hooks e sub-workflows", async () => {
    await install({
      neto: { toml: scriptStage("conferir", "scripts/some.mjs") },
      gancho: { toml: agentStage("fazer", '[[stages.after]]\nname = "h"\nscript = "scripts/hook.mjs"') },
      raiz: { toml: `[dependencies]\nneto = "../neto"\n` + agentStage("antes") +
        `[[stages]]\nid = "filho"\ntitle = "filho"\nkind = "workflow"\nworkflow = "neto"\n` },
    });
    await loose("avulso", agentStage("antes") + scriptStage("rodar", "scripts/projeto.mjs"));
    for (const [id, stage, script] of [["neto", "conferir", "scripts/some.mjs"], ["gancho", "fazer", "scripts/hook.mjs"],
      ["raiz", "conferir", "scripts/some.mjs"], ["avulso", "rodar", "scripts/projeto.mjs"]] as const) {
      const runtime = new MockAgentRuntime();
      const { result, events, sessions } = await simulate(id, runtime);
      expect(result).toContain(`Etapa "${stage}", script "${script}": arquivo não encontrado em "`);
      expect(result).toContain(path.join(...script.split("/")));
      expect({ events, calls: runtime.calls, sessions }).toEqual({ events: [], calls: [], sessions: [] });
    }
  });

  it("continua a simular scripts presentes, saídas de etapas anteriores e respostas definidas em teste", async () => {
    await install({ ok: { toml: scriptStage("rodar", "scripts/ok.mjs"), files: ["ok.mjs"] } });
    expect((await simulate("ok")).result).toBe("completed");

    await loose("gerado", agentStage("gerar", '[[stages.outputs]]\nkey = "codigo"\nmode = "capture"\npath = "scripts/gerado.mjs"') +
      scriptStage("rodar", "scripts/gerado.mjs"));
    expect((await simulate("gerado")).result).toBe("completed");

    const output = (file: string) => `[[stages.outputs]]\nkey = "codigo"\nmode = "capture"\npath = "${file}"`;
    const after = '\n[[stages.after]]\nname = "h"\nscript = "scripts/gerado.mjs"';
    await loose("filho", scriptStage("rodar", "scripts/gerado.mjs"));
    const fresh = async (id: string) => {
      await rm(path.join(workingDirectory, "scripts"), { recursive: true, force: true });
      return (await simulate(id)).result;
    };
    const call = `[[stages]]\nid = "chamar"\ntitle = "chamar"\nkind = "workflow"\nworkflow = "filho"\n`;
    await loose("pai", agentStage("gerar", output("scripts/gerado.mjs")) + call);
    expect(await fresh("pai")).toBe("completed");
    await loose("proprio", agentStage("gerar", output("scripts/gerado.mjs") + after));
    expect(await fresh("proprio")).toBe("completed");
    // A saída tem de existir antes de o script rodar.
    await loose("tarde", call + agentStage("gerar", output("scripts/gerado.mjs")));
    expect(await fresh("tarde")).toContain('Etapa "rodar", script "scripts/gerado.mjs"');
    await loose("antes", agentStage("gerar", output("scripts/gerado.mjs") + after.replace("after", "before")));
    expect(await fresh("antes")).toContain('Etapa "gerar", script "scripts/gerado.mjs"');

    await loose("avulso", scriptStage("rodar", "scripts/projeto.mjs"));
    const scripted = new MockScriptExecutor({ "scripts/projeto.mjs": { stdout: "ok" } });
    expect((await simulate("avulso", undefined, scripted)).result).toBe("completed");
  });

  it("reproduz um cassette mesmo sem o script, que a reprodução nunca executa", async () => {
    const toml = agentStage("fazer") + scriptStage("extra", "scripts/extra.mjs", "optional = true");
    const cassettePath = path.join(root, "gravacao.jsonl");
    await install({ misto: { toml, files: ["extra.mjs"] } });
    const record = new RecordReplayRuntime({ mode: "record", cassettePath, innerRuntime: new MockAgentRuntime() });
    expect((await simulate("misto", record)).result).toBe("completed");

    homeDir = path.join(root, "outra-maquina");
    await rm(path.join(root, "misto", "scripts"), { recursive: true });
    await new WorkflowStore({ homeDir }).add(path.join(root, "misto"));
    expect((await simulate("misto")).result).toContain('Etapa "extra", script "scripts/extra.mjs"');
    expect((await simulate("misto", new RecordReplayRuntime({ mode: "replay", cassettePath }))).result).toBe("completed");
  });

  it("a CLI termina com código 1 em --mock", async () => {
    await install({ quebrado: { toml: scriptStage("rodar", "scripts/projeto.mjs") } });
    const child = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "run", "t", "-w", "quebrado", "--mock", "--headless", "-y", "--cwd", workingDirectory], {
      encoding: "utf8", timeout: 30_000, env: { ...process.env, HOME: homeDir, USERPROFILE: homeDir, DEVX_HOME: "" },
    });
    expect(child.status).toBe(1);
    expect(child.stderr).toContain('Etapa "rodar", script "scripts/projeto.mjs": arquivo não encontrado');
    expect(child.stdout).not.toContain("[etapa");
  }, 40_000);

  it("injeta runId, startedAt, elapsedMs, usage no stdin e DEVX_RUN_ID no env de etapas script e hooks", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "devx-script-metrics-"));
    try {
      await mkdir(path.join(tmpDir, ".devx", "scripts"), { recursive: true });
      await mkdir(path.join(tmpDir, ".devx", "workflows"), { recursive: true });

      await writeFile(
        path.join(tmpDir, ".devx", "scripts", "inspect.mjs"),
        `import fs from "node:fs";
const input = JSON.parse(fs.readFileSync(0, "utf8"));
process.stdout.write(JSON.stringify({
  kind: input.kind,
  runId: input.runId,
  envRunId: process.env.DEVX_RUN_ID ?? null,
  hasStartedAt: typeof input.startedAt === "string" && input.startedAt.length > 0,
  elapsedValid: typeof input.elapsedMs === "number" && input.elapsedMs >= 0,
  calls: input.usage?.calls,
  aiCredits: input.usage?.aiCredits,
  aiCreditsStatus: input.usage?.aiCreditsStatus,
}));
`,
        "utf8",
      );

      await writeFile(
        path.join(tmpDir, ".devx", "workflows", "metrics-wf.toml"),
        `
id = "metrics-wf"
name = "Métricas para Scripts"
description = "Verifica runId e usage no stdin de scripts e hooks"

[[stages]]
id = "planejar"
title = "Planejar"
agent = "planner"
prompt_template = "Planeje {{task}}"

[[stages.outputs]]
key = "plano"
mode = "capture"

[[stages.after]]
name = "inspecionar-hook"
script = ".devx/scripts/inspect.mjs"

[[stages]]
id = "placar"
title = "Placar"
kind = "script"
script = ".devx/scripts/inspect.mjs"

[[stages.outputs]]
key = "resumo"
mode = "capture"
`,
        "utf8",
      );

      let hookPayloadText = "";
      const { engine } = createHarness({
        workingDirectory: tmpDir,
        workflowDirs: [path.join(tmpDir, ".devx", "workflows")],
        runtime: new MockAgentRuntime({ defaultDelayMs: 0 }),
        scriptExecutor: new LocalScriptExecutor(),
      });
      engine.subscribe((event) => {
        if (event.type === "tool.completed" && event.toolName === "hook" && event.detailedOutput) {
          hookPayloadText = event.detailedOutput;
        }
      });

      const state = await engine.run({
        task: "Gerar placar",
        workingDirectory: tmpDir,
        workflowId: "metrics-wf",
        permissions: { mode: "approve-all" },
      });

      expect(state.status).toBe("completed");
      const stageData = JSON.parse(state.artifacts.resumo ?? "{}");
      expect(stageData).toMatchObject({
        kind: "stage",
        runId: state.runId,
        envRunId: state.runId,
        hasStartedAt: true,
        elapsedValid: true,
        calls: 1,
        aiCreditsStatus: "complete",
      });
      expect(stageData.aiCredits).toBeGreaterThan(0);

      const hookData = JSON.parse(hookPayloadText);
      expect(hookData).toMatchObject({
        kind: "hook",
        runId: state.runId,
        envRunId: state.runId,
        hasStartedAt: true,
        elapsedValid: true,
        calls: 1,
        aiCreditsStatus: "complete",
      });
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});
