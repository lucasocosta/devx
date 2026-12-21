import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  MockAgentRuntime,
  createHarness,
  resolveDefaultDirectories,
  type HarnessEvent,
} from "../../src/index.js";
import { parseCliArgs } from "../../src/cli.js";

describe("Declarative TOML artifacts, handoff (inline/path), and Spec-Driven Development (sdd)", () => {
  it("persists SDD artifacts to .devx/specs/<slug>/, enforces required_sections with retry, and respects inline vs path handoff", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "devx-sdd-run-"));
    try {
      const runtime = new MockAgentRuntime({
        scripts: {
          // Attempt #1 omits "## Critérios de Aceite" -> contract validation fails & triggers retry!
          "spec#1": {
            output: "## Objetivo\nExportar CSV.\n\n## Requisitos\n- RF-01: UTF-8 BOM.",
          },
          "spec#2": {
            output: [
              "## Objetivo",
              "Exportar relatórios em CSV com compatibilidade Excel PT-BR.",
              "",
              "## Requisitos",
              "- RF-01: Delimitador ';' configurável e BOM UTF-8.",
              "",
              "## Critérios de Aceite",
              "- Arquivo abre sem corromper acentos.",
            ].join("\n"),
          },
          plan: {
            output: "## Arquitetura\nCriar `src/reports/csv.ts`.",
          },
          tasks: {
            output: "1. Criar serializador CSV\n2. Adicionar testes unitários",
          },
          implement: {
            output: "Implementado `src/reports/csv.ts`.",
          },
          test: {
            output: "Todos os testes dos critérios de aceite passaram.",
          },
          review: {
            output: "Aprovado contra a especificação.",
          },
        },
      });

      const { engine } = createHarness({ workingDirectory: tmpDir, runtime });
      const savedEvents: HarnessEvent[] = [];
      engine.subscribe((e) => {
        if (e.type === "artifact.saved") savedEvents.push(e);
      });

      const state = await engine.run({
        task: "Criar spec para exportação CSV",
        workingDirectory: tmpDir,
        autoApprove: true,
      });

      // Adaptive router picked `sdd` because of "spec" keyword!
      expect(state.workflowId).toBe("sdd");
      expect(state.status).toBe("completed");
      expect(state.artifactsDir).toBe(path.join(tmpDir, ".devx", "specs", "criar-spec-para-exportacao-csv"));

      // Spec retried once after missing required_sections, then persisted to disk
      const specCalls = runtime.calls.filter((c) => c.stageId === "spec");
      expect(specCalls).toHaveLength(2);
      expect(specCalls[1]?.prompt).toContain("## Critérios de Aceite");

      const specPath = path.join(state.artifactsDir!, "spec.md");
      const specOnDisk = await readFile(specPath, "utf8");
      expect(specOnDisk).toContain("RF-01: Delimitador ';' configurável");

      // `plan` declared `spec` with inject="inline" -> full content is in prompt
      const planCall = runtime.calls.find((c) => c.stageId === "plan")!;
      expect(planCall.prompt).toContain("RF-01: Delimitador ';' configurável");

      // `tasks` declared `spec` with inject="path" and `plan` with inject="inline"
      const tasksCall = runtime.calls.find((c) => c.stageId === "tasks")!;
      expect(tasksCall.prompt).toContain(".devx/specs/criar-spec-para-exportacao-csv/spec.md");
      expect(tasksCall.prompt).not.toContain("RF-01: Delimitador ';' configurável");
      expect(tasksCall.prompt).toContain("Criar `src/reports/csv.ts`.");

      // All 6 artifacts persisted on disk and recorded
      expect(Object.keys(state.artifactRecords ?? {}).sort()).toEqual([
        "implementation",
        "plan",
        "review",
        "spec",
        "tasks",
        "test_report",
      ]);
      expect(savedEvents).toHaveLength(6);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("supports pre-loaded artifacts (auto-skipping satisfied stages), --from-stage, and reloading manual edits at approval gate", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "devx-sdd-preload-"));
    try {
      const preSpecDir = path.join(tmpDir, ".devx", "specs", "existente");
      await mkdir(preSpecDir, { recursive: true });
      const preSpecPath = path.join(preSpecDir, "spec.md");
      await writeFile(
        preSpecPath,
        "## Objetivo\nSpec pré-existente.\n\n## Requisitos\n- RF-01\n\n## Critérios de Aceite\n- OK\n",
        "utf8",
      );

      const runtime = new MockAgentRuntime({
        scripts: {
          plan: { output: "Plano inicial gerado pelo arquiteto." },
          tasks: { output: "Tarefa 1: aplicar plano editado." },
          implement: { output: "Implementado." },
          test: { output: "Testes ok." },
          review: { output: "Aprovado." },
        },
      });

      const { engine } = createHarness({ workingDirectory: tmpDir, runtime });
      const state = await engine.run({
        task: "Executar com spec pronta",
        workflowId: "sdd",
        workingDirectory: tmpDir,
        initialArtifacts: { spec: preSpecPath },
        approvalHandler: async (req) => {
          // Simulate developer editing plan.md manually on disk before approving the gate!
          if (req.stageId === "plan" && req.producedArtifacts?.[0]?.path) {
            await writeFile(
              req.producedArtifacts[0].path,
              "Plano EDITADO manualmente pelo desenvolvedor.",
              "utf8",
            );
          }
          return { action: "approve" };
        },
      });

      expect(state.status).toBe("completed");
      // `spec` stage was automatically skipped because `spec` artifact was pre-loaded!
      expect(state.stageStatuses["spec"]).toBe("skipped");
      expect(runtime.calls.some((c) => c.stageId === "spec")).toBe(false);

      // `plan` received the pre-loaded spec content
      const planCall = runtime.calls.find((c) => c.stageId === "plan")!;
      expect(planCall.prompt).toContain("Spec pré-existente.");

      // `tasks` received the manually edited plan.md content!
      const tasksCall = runtime.calls.find((c) => c.stageId === "tasks")!;
      expect(state.stageResults.find((r) => r.stageId === "plan")?.output).toContain("Plano EDITADO");
      expect(tasksCall.prompt).toContain("Plano EDITADO manualmente pelo desenvolvedor.");

      // Test explicit `fromStage` skipping all earlier stages
      const runtime2 = new MockAgentRuntime({
        scripts: {
          implement: { output: "Direto na implementação." },
          test: { output: "Testes ok." },
          review: { output: "Revisado." },
        },
      });
      const { engine: engine2 } = createHarness({ workingDirectory: tmpDir, runtime: runtime2 });
      const state2 = await engine2.run({
        task: "Pular direto para implement",
        workflowId: "sdd",
        workingDirectory: tmpDir,
        fromStage: "implement",
        initialArtifacts: {
          spec: preSpecPath,
          plan: { content: "Plano pronto em memória." },
          tasks: { content: "1. Fazer X" },
        },
        autoApprove: true,
      });

      expect(state2.status).toBe("completed");
      expect(state2.stageStatuses["spec"]).toBe("skipped");
      expect(state2.stageStatuses["plan"]).toBe("skipped");
      expect(state2.stageStatuses["tasks"]).toBe("skipped");
      expect(runtime2.calls.map((c) => c.stageId)).toEqual(["implement", "test", "review"]);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("validates mode='file' outputs created by agents and rejects path traversal in TOML outputs", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "devx-file-artifact-"));
    try {
      const wfDir = path.join(tmpDir, ".devx", "workflows");
      await mkdir(wfDir, { recursive: true });
      await writeFile(
        path.join(wfDir, "file-mode.toml"),
        `
id = "file-mode"
name = "File Artifact Workflow"
description = "Tests mode=file outputs"

[artifacts]
dir = ".devx/specs/{{run_slug}}"

[routing]
complexities = ["simple"]

[[stages]]
id = "generate"
title = "Gerar Spec em Disco"
agent = "developer"
max_attempts = 2
prompt_template = "Gere o arquivo."

[[stages.outputs]]
key = "openapi"
path = "{{artifacts_dir}}/openapi.md"
mode = "file"
required = true
required_sections = ["## Endpoints"]

[[stages]]
id = "consume"
title = "Consumir Spec"
agent = "reviewer"
prompt_template = "Revise a spec."

[[stages.inputs]]
key = "openapi"
inject = "inline"
`,
        "utf8",
      );

      await writeFile(
        path.join(wfDir, "escape.toml"),
        `
id = "escape"
name = "Escape Test"
description = "Attempts path traversal"

[routing]
complexities = ["simple"]

[[stages]]
id = "bad"
title = "Bad"
agent = "planner"
prompt_template = "{{task}}"

[[stages.outputs]]
key = "leak"
path = "../../outside.md"
mode = "capture"
`,
        "utf8",
      );

      const runtime = new MockAgentRuntime({
        scripts: {
          "generate#1": {
            // Forgot to write the file on attempt #1 -> must retry!
            output: "Esqueci de escrever o arquivo.",
          },
          "generate#2": async (req) => {
            const target = path.join(req.sandbox.workingDirectory, ".devx", "specs", "criar-contrato", "openapi.md");
            await mkdir(path.dirname(target), { recursive: true });
            await writeFile(target, "## Endpoints\n- GET /health\n", "utf8");
            return { output: "Arquivo gerado." };
          },
          consume: { output: "Consumido com sucesso." },
        },
      });

      const { engine } = createHarness({
        workingDirectory: tmpDir,
        workflowDirs: [path.join(tmpDir, ".devx", "workflows")],
        runtime,
      });
      const state = await engine.run({
        task: "Criar contrato",
        workflowId: "file-mode",
        workingDirectory: tmpDir,
        autoApprove: true,
      });

      expect(state.status).toBe("completed");
      expect(runtime.calls.filter((c) => c.stageId === "generate")).toHaveLength(2);
      const consumeCall = runtime.calls.find((c) => c.stageId === "consume")!;
      expect(consumeCall.prompt).toContain("GET /health");
      expect(state.artifactRecords?.["openapi"]?.source).toBe("stage-file");

      // Path traversal must throw a clear security error
      const { engine: badEngine } = createHarness({
        workingDirectory: tmpDir,
        workflowDirs: [path.join(tmpDir, ".devx", "workflows")],
        runtime: new MockAgentRuntime(),
      });
      await expect(
        badEngine.run({
          task: "Tentar escapar",
          workflowId: "escape",
          workingDirectory: tmpDir,
          autoApprove: true,
        }),
      ).rejects.toThrow(/escapa do diretório de trabalho/);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("parses repeatable --artifact (-a) and --from-stage CLI flags", () => {
    const parsed = parseCliArgs([
      "run",
      "Implementar CSV",
      "-w",
      "sdd",
      "-a",
      "spec=.devx/specs/csv/spec.md",
      "--artifact",
      "plan=.devx/specs/csv/plan.md",
      "--from-stage",
      "tasks",
    ]);

    expect(parsed.command).toBe("run");
    expect(parsed.workflowId).toBe("sdd");
    expect(parsed.fromStage).toBe("tasks");
    expect(parsed.initialArtifacts).toEqual({
      spec: ".devx/specs/csv/spec.md",
      plan: ".devx/specs/csv/plan.md",
    });

    expect(() => parseCliArgs(["--artifact", "invalid-no-equals"])).toThrow(/Formato inválido/);
  });
});

async function fixture() {
  const workingDirectory = await mkdtemp(path.join(os.tmpdir(), "devx-contract-"));
  const dir = path.join(workingDirectory, ".devx", "workflows");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "contract.toml"), `
id = "contract"
name = "Contract"
description = "Artifact contract"
[routing]
complexities = ["simple"]
[[stages]]
id = "produce"
agent = "planner"
title = "Produce"
prompt_template = "{{task}}"
gate = "approval"
max_attempts = 2
[[stages.outputs]]
key = "data"
path = "data.md"
mode = "file"
required_sections = ["## Data"]
[[stages.outputs]]
key = "extra"
mode = "capture"
required = false
required_sections = ["## Extra"]
[[stages]]
id = "check"
title = "Check"
agent = "reviewer"
prompt_template = "{{task}}"
gate = "approval"
on_reject = "produce"
max_attempts = 2
[[stages.inputs]]
key = "data"
`);
  const runtime = Object.assign(new MockAgentRuntime({ scripts: {
    produce: async () => {
      await writeFile(path.join(workingDirectory, "data.md"), "## Data\nGenerated");
      return { output: "" };
    },
  } }), { stop: vi.fn(async () => {}) });
  const workflowsDir = path.join(workingDirectory, ".devx", "workflows");
  const workflowDirs = [...resolveDefaultDirectories().workflowDirs, workflowsDir];
  const harness = createHarness({ workingDirectory, workflowDirs, runtime });
  const dispose = vi.spyOn(harness.sandbox, "dispose");
  return {
    engine: harness.engine, runtime, dispose, workflowDirs,
    options: { workingDirectory, workflowId: "contract", task: "contract", autoApprove: true },
    cleanup: () => rm(workingDirectory, { recursive: true, force: true }),
  };
}

it("validates preload contracts before skipping and releases prepared resources on failure", async () => {
  const { engine, options, runtime, dispose, cleanup } = await fixture();
  try {
    await expect(engine.run({ ...options, fromStage: "missing" })).rejects.toThrow(/desconhecida/);
    expect(dispose).not.toHaveBeenCalled();
    for (const data of [{ content: "  " }, { content: "## Database" }, "missing.md", "../outside"]) {
      await expect(engine.run({ ...options, fromStage: "check", initialArtifacts: { data } }))
        .rejects.toThrow(/vazio|## Data|ler o artefato/);
    }
    expect(dispose).toHaveBeenCalledTimes(4);
    expect(runtime.stop).toHaveBeenCalledTimes(4);
    expect(runtime.calls).toHaveLength(0);
  } finally { await cleanup(); }
});

it.each([undefined, "check"])("revisits preloaded stages after rejection from %s and reloads edited files", async (fromStage) => {
  const { engine, options, runtime, cleanup } = await fixture();
  try {
    const state = await engine.run({ ...options, fromStage, initialArtifacts: { data: { content: "## Data\nSeed" } },
      approvalHandler: async (req) => {
        if (req.stageId === "check" && req.attempt === 1) return { action: "revise", feedback: "regenerate" };
        if (req.stageId === "produce") {
          expect(req.output).toContain("Generated");
          await writeFile(req.producedArtifacts![0]!.path!, "## Data\nEdited");
        }
        return { action: "approve" };
      },
    });
    expect(state.status).toBe("completed");
    expect(runtime.calls.map((call) => call.stageId)).toEqual(["check", "produce", "check"]);
    expect(runtime.calls[1]?.prompt).toContain("regenerate");
    expect(runtime.calls[2]?.prompt).toContain("Edited");
    expect(state.stageResults[2]?.artifactContents).toEqual({ data: "## Data\nEdited" });
    expect(state.artifacts).not.toHaveProperty("extra");
  } finally { await cleanup(); }
});

it.each([undefined, " ", "## Wrong"])("retries invalid approved files (%s) without handing off stale data", async (content) => {
  const { engine, options, runtime, cleanup } = await fixture();
  try {
    const state = await engine.run({ ...options, approvalHandler: async (req) => {
      const file = req.producedArtifacts![0]!.path!;
      if (content === undefined) await rm(file);
      else await writeFile(file, content);
      return { action: "approve" };
    } });
    expect(state.status).toBe("failed");
    expect(state.artifacts).not.toHaveProperty("data");
    expect(runtime.calls.map((call) => call.stageId)).toEqual(["produce", "produce"]);
    expect(runtime.calls[1]?.prompt).toContain(content?.trim() ? "## Data" : "ausente ou vazio");
  } finally { await cleanup(); }
});

it("isolates identical SDD tasks and supports the default mock workflow", async () => {
  const { engine, options, cleanup } = await fixture();
  try {
    const run = () => engine.run({ ...options, workflowId: "sdd" });
    const first = await run();
    expect(first.status).toBe("completed");
    const spec = path.join(first.artifactsDir!, "spec.md");
    await writeFile(spec, "Keep me");
    const second = await run();
    expect(second.status).toBe("completed");
    expect(second.artifactsDir).not.toBe(first.artifactsDir);
    expect(await readFile(spec, "utf8")).toBe("Keep me");
  } finally { await cleanup(); }
});

it("rejects two outputs that resolve to the same file before invoking the runtime", async () => {
  const { engine, options, runtime, cleanup } = await fixture();
  try {
    const file = path.join(options.workingDirectory, ".devx/workflows/contract.toml");
    await writeFile(file, (await readFile(file, "utf8")).replace('key = "extra"', 'key = "extra"\npath = "./data.md"'));
    await expect(engine.run(options)).rejects.toThrow(/Caminho de saída duplicado/);
    expect(runtime.calls).toHaveLength(0);
  } finally { await cleanup(); }
});

it("runs optional-only stages and discards stale optional captures", async () => {
  const { engine, options, runtime, cleanup } = await fixture();
  try {
    const file = path.join(options.workingDirectory, ".devx/workflows/contract.toml");
    await writeFile(file, (await readFile(file, "utf8")).replace('mode = "file"', 'mode = "file"\nrequired = false'));
    const state = await engine.run({ ...options, initialArtifacts: {
      data: { content: "## Data" }, extra: { content: "## Extra" },
    } });
    expect(state.status).toBe("completed");
    expect(runtime.calls[0]?.stageId).toBe("produce");
    expect(state.artifacts).not.toHaveProperty("extra");
  } finally { await cleanup(); }
});

it("blocks path handoff if an intervening stage changed the approved spec", async () => {
  const { engine, options, runtime, cleanup } = await fixture();
  try {
    const file = path.join(options.workingDirectory, "spec.md");
    await writeFile(file, "## Objetivo\n## Requisitos\n## Critérios de Aceite");
    await expect(engine.run({ ...options, workflowId: "sdd", initialArtifacts: { spec: file },
      approvalHandler: async () => {
        await writeFile(file, "Unvalidated change");
        return { action: "approve" };
      },
    })).rejects.toThrow(/alterado ou removido/);
    expect(runtime.calls.map((call) => call.stageId)).toEqual(["plan"]);
  } finally { await cleanup(); }
});

it("does not publish failed runtime responses under undeclared stage keys", async () => {
  const { options, workflowDirs, cleanup } = await fixture();
  try {
    const runtime = new MockAgentRuntime({ scripts: { produce: { status: "failed", output: "failure" } } });
    const { engine } = createHarness({ workingDirectory: options.workingDirectory, workflowDirs, runtime });
    const state = await engine.run(options);
    expect(state.status).toBe("failed");
    expect(state.artifacts).toEqual({});
  } finally { await cleanup(); }
});

it("protege tasks e o relatório independente antes da publicação mesmo com piloto automático", async () => {
  const workingDirectory = await mkdtemp(path.join(os.tmpdir(), "devx-protected-"));
  try {
    const runtime = new MockAgentRuntime({ scripts: {
      implement: async req => {
        const write = (fileName: string) => req.permissionHandler!({
          kind: "write", fileName, intention: "test", diff: "", canOfferSessionApproval: true,
        }, { sessionId: "s" });
        expect((await write(".devx/specs/teste/tasks.md")).kind).toBe("denied-by-rules");
        expect((await write(".devx/specs/teste/test-report.md")).kind).toBe("denied-by-rules");
        expect((await write("src/app.ts")).kind).toBe("approved");
        return { output: "Implementação" };
      },
    } });
    const { engine } = createHarness({ workingDirectory, runtime });
    const result = await engine.run({ workingDirectory, task: "teste", workflowId: "sdd",
      isAutopilotEnabled: () => true, autoApprove: true });
    expect(result.status).toBe("completed");
    expect(result.permissionDecisions?.filter(p => p.decision === "denied_by_rules")).toHaveLength(2);
  } finally {
    await rm(workingDirectory, { recursive: true, force: true });
  }
});

it("detecta escrita externa no relatório e identifica a etapa responsável", async () => {
  const workingDirectory = await mkdtemp(path.join(os.tmpdir(), "devx-tamper-"));
  try {
    const runtime = new MockAgentRuntime({ scripts: {
      implement: async () => {
        await writeFile(path.join(workingDirectory, ".devx/specs/teste/test-report.md"), "STATUS: PASS");
        return { output: "Implementação" };
      },
    } });
    const { engine } = createHarness({ workingDirectory, runtime });
    await expect(engine.run({ workingDirectory, task: "teste", workflowId: "sdd", autoApprove: true }))
      .rejects.toThrow(/"implement".*protegido.*test-report.md/);
  } finally {
    await rm(workingDirectory, { recursive: true, force: true });
  }
});
