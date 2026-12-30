import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseCliArgs } from "../../src/cli.js";
import {
  MockAgentRuntime,
  SESSION_JSONL,
  encodeJsonl,
  MockScriptExecutor,
  WorkflowStore,
  buildResumePlan,
  SessionStore,
  WorkflowDefinitionSchema,
  createHarness,
  formatSessionDetailCli,
  parseTomlString,
  type HumanApprovalRequest,
} from "../../src/index.js";

let tmpDir: string;
let tmpHome: string;
let workflowsDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), "devx-opt-stage-"));
  tmpHome = await mkdtemp(path.join(os.tmpdir(), "devx-opt-home-"));
  workflowsDir = path.join(tmpDir, "workflows");
  await mkdir(workflowsDir, { recursive: true });
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
  await rm(tmpHome, { recursive: true, force: true });
});

async function writeWorkflow(id: string, toml: string): Promise<void> {
  const dir = path.join(workflowsDir, id);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "workflow.toml"), toml, "utf8");
}

const SAMPLE_WORKFLOW_TOML = `
id = "opt-flow"
name = "Fluxo com Etapas Opcionais"
description = "Testa pré-gate de etapas opcionais"

[routing]
complexities = ["standard"]

[[stages]]
id = "implement"
title = "Implementar"
agent = "developer"
skills = ["typescript-engineering"]
artifact_key = "implementation"
gate = "none"
prompt_template = "Implementar: {{task}}"

[[stages]]
id = "security"
title = "Auditoria de Segurança"
description = "Verifica vulnerabilidades e exposições na implementação."
agent = "reviewer"
skills = ["security-audit"]
optional = true
optional_default = "skip"
optional_message = "Deseja rodar a auditoria de segurança nesta entrega?"
artifact_key = "security_report"
gate = "approval"
prompt_template = "Auditar: {{task}}\\nImpl: {{artifacts.implementation}}\\nNota: {{feedback}}"

[[stages]]
id = "docs"
title = "Atualizar Documentação"
agent = "planner"
optional = true
optional_default = "run"
artifact_key = "docs_update"
gate = "none"
prompt_template = "Documentar: {{task}}"

[[stages]]
id = "finish"
title = "Resumo Final"
agent = "reviewer"
gate = "none"
prompt_template = "Resumir: {{task}} | sec={{artifacts.security_report}}"

[[stages.inputs]]
key = "implementation"
required = true

[[stages.inputs]]
key = "security_report"
required = false
`;

describe("Optional stages (pre-gate) schema, engine, session history, and CLI flags", () => {
  it("validates optional stage schema constraints and rejects required inputs from optional-only producers", () => {
    expect(() =>
      parseTomlString(
        `
id = "bad-opt-default"
name = "Inválido"
description = "optional_default sem optional = true"
[[stages]]
id = "s1"
title = "Etapa 1"
agent = "developer"
optional_default = "skip"
prompt_template = "{{task}}"
`,
        WorkflowDefinitionSchema,
      ),
    ).toThrow(/optional_default.*optional = true/);

    expect(() =>
      parseTomlString(
        `
id = "bad-req-dep"
name = "Dependência quebrada"
description = "Entrada obrigatória dependendo de etapa opcional"
[[stages]]
id = "audit"
title = "Audit"
agent = "reviewer"
optional = true
artifact_key = "audit_report"
prompt_template = "{{task}}"
[[stages]]
id = "final"
title = "Final"
agent = "developer"
prompt_template = "{{task}}"
[[stages.inputs]]
key = "audit_report"
required = true
`,
        WorkflowDefinitionSchema,
      ),
    ).toThrow(/entrada obrigatória "audit_report".*etapa opcional "audit"/i);

    const valid = parseTomlString(SAMPLE_WORKFLOW_TOML, WorkflowDefinitionSchema);
    expect(valid.stages[1]!.optional).toBe(true);
    expect(valid.stages[1]!.optional_default).toBe("skip");
    expect(valid.stages[2]!.optional).toBe(true);
    expect(valid.stages[2]!.optional_default).toBe("run");
  });

  it("skips optional stage at zero cost (no agent/skill loaded, no runtime call) and records decision in session history", async () => {
    await writeWorkflow("opt-flow", SAMPLE_WORKFLOW_TOML);
    const store = new SessionStore({ homeDir: tmpHome });
    const runtime = new MockAgentRuntime({ defaultDelayMs: 0 });
    const harness = createHarness({
      workingDirectory: tmpDir,
      workflowDirs: [workflowsDir],
      homeDir: tmpHome,
      sessionStore: store,
      runtime,
    });

    const gateRequests: HumanApprovalRequest[] = [];
    const state = await harness.engine.run({
      task: "Adicionar filtro por data",
      workingDirectory: tmpDir,
      workflowId: "opt-flow",
      approvalHandler: (req) => {
        gateRequests.push(req);
        if (req.kind === "optional_stage" && req.stageId === "security") {
          return { action: "skip" };
        }
        return { action: "approve" };
      },
    });

    expect(state.status).toBe("completed");
    expect(state.stageStatuses.security).toBe("skipped");
    expect(state.stageStatuses.docs).toBe("completed");
    expect(state.stageStatuses.finish).toBe("completed");

    // Pre-gate requests were sent for both optional stages
    expect(gateRequests.map((r) => `${r.kind}:${r.stageId}`)).toEqual([
      "optional_stage:security",
      "optional_stage:docs",
    ]);
    expect(gateRequests[0]!.summary).toBe("Deseja rodar a auditoria de segurança nesta entrega?");
    expect(gateRequests[0]!.loadedSkills).toEqual([]);

    // Zero runtime call and zero skill load for skipped `security` stage!
    expect(runtime.calls.map((c) => c.stageId)).toEqual(["implement", "docs", "finish"]);
    expect(state.loadHistory.some((r) => r.kind === "skill" && r.id === "security-audit")).toBe(false);

    // Session history records optional stage decisions distinctly
    const saved = await store.get(state.runId);
    expect(saved).toBeDefined();
    expect(saved!.decisions).toEqual([
      expect.objectContaining({ stageId: "security", kind: "optional_stage", action: "skip" }),
      expect.objectContaining({ stageId: "docs", kind: "optional_stage", action: "approve" }),
    ]);
    const cliDetail = formatSessionDetailCli(saved!);
    expect(cliDetail).toContain("security [opcional]: pular");
    expect(cliDetail).toContain("docs [opcional]: executar");
    const record = path.join(tmpHome, ".devx", "sessions", state.runId + ".jsonl");
    await writeFile(record, encodeJsonl({ ...saved, decisions: [{ ...saved!.decisions[0], kind: "invalid" }] }, SESSION_JSONL));
    expect(await store.get(state.runId)).toBeUndefined();
  });

  it("executes optional stage with guidance, supports post-stage revision without re-asking pre-gate, and aborts cleanly", async () => {
    await writeWorkflow("opt-flow", SAMPLE_WORKFLOW_TOML);
    const store = new SessionStore({ homeDir: tmpHome });
    const runtime = new MockAgentRuntime({ defaultDelayMs: 0 });
    const harness = createHarness({
      workingDirectory: tmpDir,
      workflowDirs: [workflowsDir],
      homeDir: tmpHome,
      sessionStore: store,
      runtime,
    });

    const promptsSeen: string[] = [];
    let securityPostGateCount = 0;
    const state = await harness.engine.run({
      task: "Revisar autenticação",
      workingDirectory: tmpDir,
      workflowId: "opt-flow",
      approvalHandler: (req) => {
        promptsSeen.push(`${req.kind ?? "approval"}:${req.stageId}#${req.attempt}`);
        if (req.kind === "optional_stage" && req.stageId === "security") {
          return { action: "approve", feedback: "Focar em validação de JWT" };
        }
        if (req.kind !== "optional_stage" && req.stageId === "security") {
          securityPostGateCount += 1;
          if (securityPostGateCount === 1) {
            return { action: "revise", feedback: "Adicionar checagem de expiração" };
          }
          return { action: "approve" };
        }
        return { action: "skip" };
      },
    });

    expect(state.status).toBe("completed");
    // Optional pre-gate was asked ONCE for security, NOT repeated on attempt 2!
    expect(promptsSeen).toEqual([
      "optional_stage:security#0",
      "approval:security#1",
      "approval:security#2",
      "optional_stage:docs#0",
    ]);
    const securityCall1 = runtime.calls.find((c) => c.stageId === "security" && c.attempt === 1);
    expect(securityCall1?.prompt).toContain("Focar em validação de JWT");

    // Aborting at optional pre-gate marks session aborted and resumable from that stage
    const abortState = await harness.engine.run({
      task: "Tarefa abortada no pré-gate",
      workingDirectory: tmpDir,
      workflowId: "opt-flow",
      approvalHandler: (req) => {
        if (req.kind === "optional_stage" && req.stageId === "security") {
          return { action: "abort", feedback: "Cancelado antes da auditoria" };
        }
        return { action: "approve" };
      },
    });
    expect(abortState.status).toBe("aborted");
    expect(abortState.stageStatuses.security).toBe("pending");
    const abortedSession = await store.get(abortState.runId);
    expect(abortedSession?.resumePoint?.fromStage).toBe("security");
    const plan = await buildResumePlan(abortedSession!);
    const resumed = await harness.engine.run({ ...plan, skipOptionalStages: ["security", "docs"] });
    expect(resumed.stageStatuses.security).toBe("skipped");
    expect(resumed.status).toBe("completed");
  });

  it("respects optional_default in autoApprove, CLI overrides (--run-optional / --skip-optional), and sub-workflow gates policy", async () => {
    await writeWorkflow("opt-flow", SAMPLE_WORKFLOW_TOML);
    await writeWorkflow(
      "parent-skip",
      `
id = "parent-skip"
name = "Pai com gates skip"
description = "Chama opt-flow com gates = skip"
[[stages]]
id = "sub"
kind = "workflow"
title = "Sub"
workflow = "opt-flow"
gates = "skip"
`,
    );

    const runtime = new MockAgentRuntime({ defaultDelayMs: 0 });
    const harness = createHarness({
      workingDirectory: tmpDir,
      workflowDirs: [workflowsDir],
      homeDir: tmpHome,
      runtime,
    });

    // 1. autoApprove follows optional_default: security=skip, docs=run
    const autoState = await harness.engine.run({
      task: "CI auto",
      workingDirectory: tmpDir,
      workflowId: "opt-flow",
      autoApprove: true,
    });
    expect(autoState.status).toBe("completed");
    expect(autoState.stageStatuses.security).toBe("skipped");
    expect(autoState.stageStatuses.docs).toBe("completed");

    // 2. Explicit overrides flip both defaults
    const overrideState = await harness.engine.run({
      task: "CI override",
      workingDirectory: tmpDir,
      workflowId: "opt-flow",
      autoApprove: true,
      includeOptionalStages: ["security"],
      skipOptionalStages: ["docs"],
    });
    expect(overrideState.status).toBe("completed");
    expect(overrideState.stageStatuses.security).toBe("completed");
    expect(overrideState.stageStatuses.docs).toBe("skipped");

    // 3. Invalid override stage fails clearly
    await expect(
      harness.engine.run({
        task: "Erro",
        workingDirectory: tmpDir,
        workflowId: "opt-flow",
        autoApprove: true,
        skipOptionalStages: ["implement"],
      }),
    ).rejects.toThrow(/não é opcional/i);

    // 4. Sub-workflow with gates="skip" applies optional_default without prompting
    let asked = 0;
    const subState = await harness.engine.run({
      task: "Sub com gates skip",
      workingDirectory: tmpDir,
      workflowId: "parent-skip",
      approvalHandler: () => {
        asked += 1;
        return { action: "approve" };
      },
    });
    expect(subState.status).toBe("completed");
    expect(asked).toBe(0);

    // 5. CLI arg parsing for --run-optional / --skip-optional
    const parsed = parseCliArgs([
      "run",
      "Minha tarefa",
      "--run-optional",
      "security",
      "--skip-optional",
      "docs",
    ]);
    expect(parsed.includeOptionalStages).toEqual(["security"]);
    expect(parsed.skipOptionalStages).toEqual(["docs"]);
    expect(() =>
      parseCliArgs(["run", "X", "--run-optional", "security", "--skip-optional", "security"]),
    ).toThrow(/ao mesmo tempo/);
    expect(() => parseCliArgs(["history", "--run-optional", "security"])).toThrow(/Opção inválida/);
  });
});

const onlyOptional = `
id = "audit-flow"
name = "Auditoria"
description = "Teste de auditoria"
[[stages]]
id = "audit"
title = "Auditar"
agent = "developer"
optional = true
artifact_key = "report"
prompt_template = "{{task}}"
`;

const options = () => ({ workingDirectory: tmpDir, workflowId: "audit-flow", task: "teste" });
const dirs = () => ({ workingDirectory: tmpDir, homeDir: tmpHome, workflowDirs: [workflowsDir] });

it("valida mensagens e padrões nos três tipos de etapa e considera a complexidade do consumidor", () => {
  const base = { id: "flow", name: "Teste", description: "Teste" };
  const agent = { id: "a", title: "A", agent: "developer", prompt_template: "{{task}}" };
  for (const kind of [agent, { kind: "script", command: ["true"] }, { kind: "workflow", workflow: "child" }]) {
    const stage = { id: "a", title: "A", ...kind };
    for (const invalid of [{ optional_message: "Executar?" }, { optional_default: "run" },
      { optional: true, optional_message: "  " }, { optional: true, optional_default: "invalid" }]) {
      expect(WorkflowDefinitionSchema.safeParse({ ...base, stages: [{ ...stage, ...invalid }] }).success).toBe(false);
    }
  }
  const stages = [
    { ...agent, artifact_key: "x", when_complexity: ["simple"] },
    { ...agent, id: "b", optional: true, outputs: [{ key: "x" }] },
  ];
  const consumer = { ...agent, id: "c", inputs: [{ key: "x" }] };
  expect(() => WorkflowDefinitionSchema.parse({ ...base, stages: [...stages, consumer] })).toThrow(/etapa opcional/);
  expect(WorkflowDefinitionSchema.safeParse({ ...base, stages: [...stages,
    { ...consumer, when_complexity: ["simple"] }] }).success).toBe(true);
});

it("não inicia nem encerra runtime, carrega recursos ou executa hooks ao pular ou cancelar", async () => {
  await writeWorkflow("audit-flow", onlyOptional + `
skills = ["security-audit"]
custom_tools = ["probe"]
mcp_servers = ["probe"]
before = [{ name = "pre", command = ["true"] }]
after = [{ name = "post", command = ["true"] }]
`);
  const runtime = Object.assign(new MockAgentRuntime(), { start: vi.fn(), stop: vi.fn() });
  const scriptExecutor = new MockScriptExecutor();
  // Discovery sees the ID, but parsing either definition would fail.
  await writeFile(path.join(tmpDir, "probe.toml"), "invalid = [");
  const { engine, agentRegistry, skillRegistry, toolRegistry, mcpRegistry } = createHarness({
    ...dirs(), runtime, scriptExecutor, toolDirs: [tmpDir], mcpDirs: [tmpDir],
  });
  await expect(engine.run(options())).rejects.toThrow(/approvalHandler/);
  const controller = new AbortController();
  const aborted = await engine.run({ ...options(), signal: controller.signal, approvalHandler: () => {
    controller.abort();
    return new Promise<never>(() => {});
  } });
  expect(aborted.status).toBe("aborted");
  expect(aborted.stageStatuses.audit).toBe("pending");
  const skipped = await engine.run({ ...options(), autoApprove: true });
  expect(skipped.stageStatuses.audit).toBe("skipped");
  expect(agentRegistry.getLoadedIds()).toEqual([]);
  expect(skillRegistry.getLoadedIds()).toEqual([]);
  expect(toolRegistry.getLoadedIds()).toEqual([]);
  expect(mcpRegistry.getLoadedIds()).toEqual([]);
  expect(scriptExecutor.calls).toEqual([]);
  expect(runtime.calls).toEqual([]);
  expect(runtime.start).not.toHaveBeenCalled();
  expect(runtime.stop).not.toHaveBeenCalled();
});

it("respeita pré-carga, execução explícita, filtro de complexidade e orientação sem marcador", async () => {
  await writeWorkflow("audit-flow", onlyOptional + 'when_complexity = ["standard"]');
  const runtime = new MockAgentRuntime({ defaultDelayMs: 0 });
  const { engine } = createHarness({ ...dirs(), runtime });
  const run = { ...options(), complexityOverride: "standard" as const, initialArtifacts: { report: { content: "prévio" } } };
  expect((await engine.run(run)).stageStatuses.audit).toBe("skipped");
  await engine.run({ ...run, includeOptionalStages: ["audit"] });
  await engine.run({ ...run, fromStage: "audit" });
  await engine.run({ ...run, includeOptionalStages: ["audit"], complexityOverride: "simple" });
  await engine.run({ ...run, skipSatisfiedStages: false, approvalHandler: () => ({ action: "approve", feedback: "Dica" }) });
  expect(runtime.calls).toHaveLength(3);
  expect(runtime.calls[2]?.prompt).toContain("Dica");
});

it.each(["on_fail", "on_reject"])("salto %s preserva o pré-gate e combina as orientações", async (jump) => {
  await writeWorkflow("audit-flow", onlyOptional.replace("[[stages]]", `
[[stages]]
id = "start"
title = "Iniciar"
agent = "developer"
prompt_template = "{{task}}"
gate = "approval"
${jump} = "audit"
[[stages]]`));
  const runtime = new MockAgentRuntime({ defaultDelayMs: 0, scripts: {
    start: jump === "on_fail" ? { status: "failed", error: "ajustar" } : { output: "ok" },
  } });
  const { engine } = createHarness({ ...dirs(), runtime });
  await engine.run({ ...options(), approvalHandler: (req) => req.kind === "optional_stage"
    ? { action: "approve", feedback: "rever" } : { action: "revise", feedback: "ajustar" } });
  expect(runtime.calls.at(-1)?.prompt).toMatch(/ajustar[\s\S]*rever/);
  await engine.run({ ...options(), skipOptionalStages: ["audit"], approvalHandler: () => ({ action: "revise" }) });
  expect(runtime.calls.at(-1)?.stageId).toBe("start");
});

it("valida exportação renomeada e repassa orientação da etapa pai e do script filho", async () => {
  await writeWorkflow("audit-flow", onlyOptional.replace('agent = "developer"', 'kind = "script"\ncommand = ["true"]')
    .replace('prompt_template = "{{task}}"', ""));
  const parent = `
name = "Pai"
description = "Pai"
[[stages]]
id = "sub"
title = "Sub"
kind = "workflow"
workflow = "audit-flow"
optional = true
gates = "inherit"
[[stages.outputs]]
key = "export"
from = "report"
`;
  await writeWorkflow("bad", 'id = "bad"\n' + parent);
  await writeWorkflow("good", 'id = "good"\n' + parent + 'required = false');
  const scriptExecutor = new MockScriptExecutor();
  const { engine, sessionStore } = createHarness({ ...dirs(), mock: true, scriptExecutor });
  await expect(engine.run({ ...options(), workflowId: "bad" })).rejects.toThrow(/não garante "report"/);
  const state = await engine.run({ ...options(), workflowId: "good",
    approvalHandler: (req) => ({ action: "approve", feedback: req.stageId }) });
  expect(state.status).toBe("completed");
  expect(JSON.parse(scriptExecutor.calls[0]!.stdin!).feedback).toBe("sub\n\naudit");
  const saved = await sessionStore!.get(state.runId);
  expect(saved?.stages[0]).toMatchObject({ optional: true, optionalDefault: "skip" });
  expect(formatSessionDetailCli(saved!)).toContain("sub#1/audit-flow/audit#0 [opcional]");
});

it("permite flags repetidas apenas nos comandos de execução", () => {
  const flags = ["--run-optional", "a", "--run-optional", "b", "--skip-optional", "c", "--skip-optional", "d"];
  for (const command of ["run", "tui", "resume"]) {
    expect(parseCliArgs([command, ...flags])).toMatchObject({
      command, includeOptionalStages: ["a", "b"], skipOptionalStages: ["c", "d"],
    });
  }
  for (const command of ["history", "workflow", "models", "list", "validate"]) {
    expect(() => parseCliArgs([command, ...flags])).toThrow(/Opção inválida/);
  }
  expect(() => parseCliArgs(["resume", "id", "--from-stage", "c", ...flags])).toThrow(/Conflito/);
});

it("aborta com pipe incompleto ou inválido e reabre o pré-gate na retomada automática", async () => {
  await writeWorkflow("audit-flow", onlyOptional);
  await new WorkflowStore({ homeDir: tmpHome }).add(path.join(workflowsDir, "audit-flow"));
  const cli = (args: string[], input: string, status: number) => {
    const child = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", ...args,
      "--mock", "--headless", "--cwd", tmpDir], {
      env: { ...process.env, HOME: tmpHome, USERPROFILE: tmpHome }, encoding: "utf8", input, timeout: 10000,
    });
    expect(child.status, child.stderr + child.stdout).toBe(status);
    return child.stdout;
  };
  const args = ["run", "teste", "-w", "audit-flow"];
  for (const input of ["", "\n", "talvez\n", "n\n", "n\n  \n"]) {
    expect(cli(args, input, 1)).toContain("workflow abortado");
  }
  const id = cli(args, "q\n", 1).match(/run-[a-f0-9]+/)![0];
  expect(cli(["resume", id, "--new-run"], "s\n", 0)).toContain("Etapa opcional: Auditar");
  expect(cli(["resume", id, "--skip-optional", "audit"], "", 0)).not.toContain("Etapa opcional: Auditar");
}, 45000);
