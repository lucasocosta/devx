import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AgentRegistry,
  LocalScriptExecutor,
  MockScriptExecutor,
  SkillRegistry,
  ToolRegistry,
  ToolDefinitionSchema,
  ToolParameterSchema,
  BlockedScriptExecutor,
  WorkflowEngine,
  WorkflowRegistry,
  buildCopilotSessionOptions,
  buildToolJsonSchema,
  createCopilotScriptTool,
  validateToolArguments,
  type AgentDefinition,
  type AgentRuntime,
  type HarnessEvent,
  type StageRunRequest,
  type StageRunResponse,
  type ToolDefinition,
} from "../../src/index.js";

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

describe("ToolRegistry & script tools (Fase 3)", () => {
  it("descobre tools de forma preguiçosa (0 leituras em disco), carrega sob demanda com cache e rejeita colisões com nativas", async () => {
    const root = await makeTempDir("devx-tools-reg-");
    const toolsDir = path.join(root, "tools");
    await mkdir(toolsDir, { recursive: true });

    await writeFile(
      path.join(toolsDir, "lookup_issue.toml"),
      `id = "lookup_issue"
title = "Consultar Issue"
description = "Consulta metadados de uma issue"
script = "scripts/lookup.mjs"
timeout_ms = 5000
read_only = true

[parameters.issue_id]
type = "string"
description = "ID da issue"
required = true
`,
      "utf8",
    );

    await writeFile(
      path.join(toolsDir, "unused_tool.toml"),
      `id = "unused_tool"
description = "Não deve ser lida"
command = ["node", "-e", "console.log('unused')"]
`,
      "utf8",
    );

    await writeFile(
      path.join(toolsDir, "bash.toml"),
      `id = "bash"
description = "Colide com ferramenta nativa"
command = ["node", "-e", "console.log('nope')"]
`,
      "utf8",
    );

    await writeFile(
      path.join(toolsDir, "wrong_name.toml"),
      `id = "different_id"
description = "ID diferente do nome do arquivo"
command = ["node", "-e", "console.log('nope')"]
`,
      "utf8",
    );

    await writeFile(path.join(toolsDir, "Nome Inválido.toml"), "inválido");
    const registry = new ToolRegistry([toolsDir]);
    await registry.discover();

    expect(registry.getDiskReadCount()).toBe(0);
    expect(registry.listAvailableIds()).toEqual(["lookup_issue", "unused_tool", "wrong_name"]);
    expect(registry.getLoadedIds()).toEqual([]);
    expect(registry.has("bash")).toBe(false);
    expect(registry.getDiscoveryErrors()).toHaveLength(2);

    const events: string[] = [];
    const first = await registry.loadTool("lookup_issue", {
      stageId: "plan",
      onLoaded: (e) => events.push(`${e.kind}:${e.id}:cache=${e.fromCache}`),
    });
    expect(first.id).toBe("lookup_issue");
    expect(first.read_only).toBe(true);
    expect(registry.getDiskReadCount()).toBe(1);

    const second = await registry.loadTool("lookup_issue", {
      stageId: "implement",
      onLoaded: (e) => events.push(`${e.kind}:${e.id}:cache=${e.fromCache}`),
    });
    expect(second).toBe(first);
    expect(registry.getDiskReadCount()).toBe(1);
    expect(events).toEqual(["tool:lookup_issue:cache=false", "tool:lookup_issue:cache=true"]);

    await expect(registry.loadTool("bash", { stageId: "plan" })).rejects.toThrow(/colide com uma ferramenta nativa/i);
    await expect(registry.loadTool("wrong_name", { stageId: "plan" })).rejects.toThrow(/Incompatibilidade de ID/i);
    await expect(registry.loadTool("inexistente", { stageId: "plan" })).rejects.toThrow(/Tool customizada desconhecida/i);
    await registry.discover();
    expect(registry.getLoadedIds()).toEqual([]);
    expect(registry.getLoadEvents()).toEqual([]);
    const loads = await Promise.all(["a", "b"].map(stageId => registry.loadTool("lookup_issue", { stageId })));
    expect(loads[0]).toBe(loads[1]);
    expect(registry.getDiskReadCount()).toBe(1);
  });

  it("recusa esquemas incompatíveis, chaves reservadas e argumentos não JSON", () => {
    for (const invalid of [
      { type: "boolean", enum: ["true"] },
      { type: "string", items_type: "number" },
      { type: "string", enum: ["a", "a"] },
    ]) expect(ToolParameterSchema.safeParse({ description: "teste", ...invalid }).success).toBe(false);
    const definition = { id: "lookup", command: ["node"], description: "teste" };
    for (const key of ["__proto__", "prototype", "constructor"]) {
      expect(ToolDefinitionSchema.safeParse({ ...definition, parameters: { [key]: { description: "x" } } }).success).toBe(false);
    }
    const tool = ToolDefinitionSchema.parse({ ...definition, parameters: {
      data: { type: "object", description: "dados" },
      nums: { type: "array", items_type: "number", description: "lista" },
    } });
    let deep = {};
    for (let i = 0; i < 70; i++) deep = { deep };
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    for (const invalid of [
      null, Object.create({ nums: [1] }), { nums: [NaN] }, { nums: [Infinity] }, { nums: Array(2) },
      { data: { x: undefined } }, { data: { x: 1n } }, { data: new Date() }, { data: deep }, { data: cycle },
      { data: JSON.parse('{"__proto__":{}}') }, { toJSON: () => undefined },
    ]) expect(validateToolArguments(tool, invalid).ok).toBe(false);
    expect(validateToolArguments(tool, { data: { nested: [null, 123] } }).ok).toBe(true);
  });

  it("gera JSON Schema correto e valida argumentos rigorosamente", () => {
    const tool: ToolDefinition = {
      id: "query_metrics",
      title: "Consultar Métricas",
      description: "Consulta métricas do ambiente",
      command: ["node", "-e", "console.log('ok')"],
      args: [],
      timeout_ms: 5000,
      env: [],
      read_only: true,
      parameters: {
        env: { type: "string", description: "Ambiente", required: true, enum: ["dev", "prod"] },
        limit: { type: "number", description: "Limite", required: false },
        tags: { type: "array", description: "Tags", required: false, items_type: "string" },
        dry_run: { type: "boolean", description: "Dry run", required: false },
        meta: { type: "object", description: "Metadados", required: false },
      },
    };

    const schema = buildToolJsonSchema(tool);
    expect(schema).toEqual({
      type: "object",
      properties: {
        env: { type: "string", description: "Ambiente", enum: ["dev", "prod"] },
        limit: { type: "number", description: "Limite" },
        tags: { type: "array", description: "Tags", items: { type: "string" } },
        dry_run: { type: "boolean", description: "Dry run" },
        meta: { type: "object", description: "Metadados" },
      },
      required: ["env"],
      additionalProperties: false,
    });

    expect(validateToolArguments(tool, { env: "dev", limit: 10, tags: ["a"], dry_run: true, meta: { x: 1 } })).toEqual({
      ok: true,
      value: { env: "dev", limit: 10, tags: ["a"], dry_run: true, meta: { x: 1 } },
    });

    expect(validateToolArguments(tool, {})).toMatchObject({ ok: false, error: expect.stringMatching(/obrigatório "env"/) });
    expect(validateToolArguments(tool, { env: "staging" })).toMatchObject({ ok: false, error: expect.stringMatching(/dev, prod/) });
    expect(validateToolArguments(tool, { env: "dev", extra: 1 })).toMatchObject({ ok: false, error: expect.stringMatching(/desconhecido "extra"/) });
    expect(validateToolArguments(tool, { env: "dev", limit: Number.NaN })).toMatchObject({ ok: false, error: expect.stringMatching(/número finito/) });
    expect(validateToolArguments(tool, { env: "dev", tags: ["ok", 123] })).toMatchObject({ ok: false, error: expect.stringMatching(/tipo string/) });
    expect(validateToolArguments(tool, { env: "dev", meta: ["not-object"] })).toMatchObject({ ok: false, error: expect.stringMatching(/objeto/) });
    expect(validateToolArguments(tool, { env: "dev", meta: { big: "x".repeat(70_000) } })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/excedem o limite/),
    });
  });

  it("mapeia corretamente exposure e tools no buildCopilotSessionOptions para agentes restritos e irrestritos sem mutar AgentDefinition", () => {
    const customTool: ToolDefinition = {
      id: "echo_tool",
      description: "Ecoa argumentos",
      command: ["node", "-e", "console.log('ok')"],
      args: [],
      timeout_ms: 5000,
      env: [],
      read_only: true,
      parameters: {},
    };

    const restrictedAgent: AgentDefinition = {
      id: "planner",
      name: "Planner",
      role: "planner",
      description: "Read-only planner",
      tools: ["view", "grep", "glob"],
      custom_tools: [],
      default_skills: [],
      prompt: "Plan.",
    };

    const unrestrictedAgent: AgentDefinition = {
      id: "developer",
      name: "Developer",
      role: "developer",
      description: "Full developer",
      custom_tools: [],
      default_skills: [],
      prompt: "Code.",
    };

    const baseRequest = (agent: AgentDefinition): StageRunRequest => ({
      workflowId: "wf",
      stageId: "stage-1",
      attempt: 1,
      prompt: "Do it",
      agent,
      subagents: [],
      requiredSkills: [],
      optionalSkillIds: [],
      skillProvider: new SkillRegistry([]).createScopedCopilotSkillProvider({ stageId: "stage-1", allowedSkillIds: [] }),
      customTools: [customTool],
      scriptExecutor: new MockScriptExecutor(),
      sandbox: {
        id: "sb",
        kind: "local",
        workingDirectory: process.cwd(),
      },
      emit: () => {},
    });

    const restrictedOpts = buildCopilotSessionOptions(baseRequest(restrictedAgent));
    expect(restrictedOpts.agents?.definitions?.[0]?.tools).toEqual(["view", "grep", "glob", "echo_tool"]);
    expect(restrictedAgent.tools).toEqual(["view", "grep", "glob"]);
    expect(restrictedOpts.tools?.definitions).toHaveLength(1);
    expect(restrictedOpts.tools?.definitions?.[0]?.name).toBe("echo_tool");
    expect(restrictedOpts.tools?.definitions?.[0]?.exposure).toBe("explicit");
    expect(restrictedOpts.tools?.definitions?.[0]?.defer).toBe("never");
    expect(restrictedOpts.tools?.definitions?.[0]?.idempotent).toBe(true);

    const unrestrictedOpts = buildCopilotSessionOptions(baseRequest(unrestrictedAgent));
    expect(unrestrictedOpts.agents?.definitions?.[0]?.tools).toBeNull();
    expect(unrestrictedOpts.tools?.definitions).toHaveLength(1);
    expect(unrestrictedOpts.tools?.definitions?.[0]?.exposure).toBe("automatic");
  });

  it("executa handler real de script tool (.mjs), retorna ToolResultObject em falha/timeout e respeita MockScriptExecutor", async () => {
    const cwd = await makeTempDir("devx-tool-exec-");
    const scriptsDir = path.join(cwd, "scripts");
    await mkdir(scriptsDir, { recursive: true });

    await writeFile(
      path.join(scriptsDir, "echo.mjs"),
      `import { readFileSync } from "node:fs";
const input = JSON.parse(readFileSync(0, "utf8"));
if (input.args.mode === "fail") {
  console.error("falha proposital");
  process.exit(2);
}
if (input.args.mode === "slow") {
  await new Promise((r) => setTimeout(r, 2000));
}
console.log(JSON.stringify({
  toolId: input.toolId,
  stageId: input.stageId,
  envTool: process.env.DEVX_TOOL_ID,
  text: input.args.text,
}));
`,
      "utf8",
    );

    const toolDef: ToolDefinition = {
      id: "echo_tool",
      title: "Echo Tool",
      description: "Ecoa texto",
      script: "scripts/echo.mjs",
      args: [],
      timeout_ms: 250,
      env: [],
      read_only: true,
      parameters: {
        text: { type: "string", description: "Texto", required: true },
        mode: { type: "string", description: "Modo", required: false, enum: ["ok", "fail", "slow"] },
      },
    };

    const sdkTool = createCopilotScriptTool(toolDef, {
      workingDirectory: cwd,
      workflowId: "sdd",
      stageId: "spec",
      agentId: "planner",
      exposure: "explicit",
      scriptExecutor: new LocalScriptExecutor(),
    });

    const invocation = {
      sessionId: "sess-1",
      toolCallId: "call-1",
      toolName: "echo_tool",
      arguments: {},
    };

    const okResult = await sdkTool.handler!({ text: "olá" }, invocation);
    expect(typeof okResult).toBe("string");
    expect(JSON.parse(okResult as string)).toEqual({
      toolId: "echo_tool",
      stageId: "spec",
      envTool: "echo_tool",
      text: "olá",
    });

    const invalidResult = await sdkTool.handler!({}, invocation);
    expect(invalidResult).toMatchObject({
      resultType: "failure",
      textResultForLlm: expect.stringMatching(/obrigatório "text"/),
      error: expect.stringMatching(/obrigatório "text"/),
    });

    const failResult = await sdkTool.handler!({ text: "x", mode: "fail" }, invocation);
    expect(failResult).toMatchObject({
      resultType: "failure",
      textResultForLlm: expect.stringMatching(/falha proposital/),
    });

    const timeoutResult = await sdkTool.handler!({ text: "x", mode: "slow" }, invocation);
    expect(timeoutResult).toMatchObject({
      resultType: "timeout",
    });

    const mockExec = new MockScriptExecutor({
      "tool:echo_tool": { stdout: "resposta-mock" },
    });
    const mockTool = createCopilotScriptTool(toolDef, {
      workingDirectory: cwd,
      workflowId: "sdd",
      stageId: "spec",
      agentId: "planner",
      exposure: "explicit",
      scriptExecutor: mockExec,
    });
    const mockedOut = await mockTool.handler!({ text: "ignored" }, invocation);
    expect(mockedOut).toBe("resposta-mock");
    expect(mockExec.calls).toHaveLength(1);
    expect(mockExec.calls[0]?.label).toBe("tool:echo_tool");
    const cancelled = await mockTool.handler!({ text: "x" }, { ...invocation, signal: AbortSignal.abort() });
    expect(cancelled).toMatchObject({ resultType: "failure", error: expect.stringMatching(/cancelada/) });
    expect(mockExec.calls).toHaveLength(1);
    const context = { workingDirectory: cwd, workflowId: "wf", stageId: "a", agentId: "b", exposure: "automatic" as const };
    const blocked = createCopilotScriptTool(toolDef, { ...context, scriptExecutor: new BlockedScriptExecutor() });
    expect(await blocked.handler!({ text: "x" }, invocation)).toMatchObject({ resultType: "failure", error: expect.stringMatching(/replay/) });
    const outside = await makeTempDir("devx-outside-");
    await writeFile(path.join(outside, "test.mjs"), 'console.log("fora")');
    if (process.platform !== "win32") await symlink(path.join(outside, "test.mjs"), path.join(cwd, "link.mjs"));
    const unsafeScripts = [path.relative(cwd, path.join(outside, "test.mjs")),
      ...(process.platform !== "win32" ? ["link.mjs"] : [])];
    for (const script of unsafeScripts) {
      const unsafe = createCopilotScriptTool({ ...toolDef, script }, { ...context, scriptExecutor: new LocalScriptExecutor() });
      expect(await unsafe.handler!({ text: "x" }, invocation)).toMatchObject({ resultType: "failure" });
    }
  });

  it("carrega custom_tools sob demanda no WorkflowEngine e valida referências antes de executar", async () => {
    const root = await makeTempDir("devx-engine-tools-");
    const wfDir = path.join(root, "workflows");
    const agentsDir = path.join(root, "agents");
    const skillsDir = path.join(root, "skills");
    const toolsDir = path.join(root, "tools");
    await Promise.all([
      mkdir(wfDir, { recursive: true }),
      mkdir(agentsDir, { recursive: true }),
      mkdir(skillsDir, { recursive: true }),
      mkdir(toolsDir, { recursive: true }),
    ]);

    await writeFile(
      path.join(agentsDir, "worker.toml"),
      `id = "worker"
name = "Worker"
role = "developer"
description = "Agente com tool padrão"
custom_tools = ["agent_tool"]
prompt = "Execute a tarefa."
`,
      "utf8",
    );

    await writeFile(
      path.join(toolsDir, "stage_tool.toml"),
      `id = "stage_tool"
description = "Tool da etapa"
command = ["node", "-e", "console.log('stage')"]
`,
      "utf8",
    );
    await writeFile(
      path.join(toolsDir, "agent_tool.toml"),
      `id = "agent_tool"
description = "Tool do agente"
command = ["node", "-e", "console.log('agent')"]
`,
      "utf8",
    );
    await writeFile(
      path.join(toolsDir, "never_used.toml"),
      `id = "never_used"
description = "Nunca usada"
command = ["node", "-e", "console.log('never')"]
`,
      "utf8",
    );

    await writeFile(
      path.join(wfDir, "with-tools.toml"),
      `id = "with-tools"
name = "Workflow com Tools"
description = "Testa custom_tools"

[routing]
complexities = ["standard"]

[[stages]]
id = "work"
title = "Executar"
agent = "worker"
custom_tools = ["stage_tool"]
prompt_template = "Tarefa: {{task}}"
`,
      "utf8",
    );

    await writeFile(
      path.join(wfDir, "bad-tools.toml"),
      `id = "bad-tools"
name = "Workflow inválido"
description = "Referencia tool ausente"

[routing]
complexities = ["simple"]

[[stages]]
id = "work"
title = "Executar"
agent = "worker"
custom_tools = ["missing_tool"]
prompt_template = "Tarefa: {{task}}"
`,
      "utf8",
    );

    const workflowRegistry = new WorkflowRegistry([wfDir]);
    const agentRegistry = new AgentRegistry([agentsDir]);
    const skillRegistry = new SkillRegistry([skillsDir]);
    const toolRegistry = new ToolRegistry([toolsDir]);

    await Promise.all([
      workflowRegistry.discover(),
      agentRegistry.discover(),
      skillRegistry.discover(),
      toolRegistry.discover(),
    ]);

    const badCheck = await workflowRegistry.validateReferences(
      workflowRegistry.get("bad-tools")!,
      agentRegistry,
      skillRegistry,
      toolRegistry,
    );
    expect(badCheck.valid).toBe(false);
    expect(badCheck.errors.join("\n")).toMatch(/missing_tool/);
    expect(toolRegistry.getDiskReadCount()).toBe(0);

    const capturedRequests: StageRunRequest[] = [];
    const runtime: AgentRuntime = {
      name: "spy-runtime",
      scriptMode: "mock",
      async executeStage(request): Promise<StageRunResponse> {
        capturedRequests.push(request);
        return { status: "passed", output: "feito", invokedSkills: [] };
      },
    };

    const engine = new WorkflowEngine({
      workflowRegistry,
      agentRegistry,
      skillRegistry,
      toolRegistry,
      runtime,
    });

    const events: HarnessEvent[] = [];
    engine.subscribe((e) => events.push(e));

    const state = await engine.run({
      task: "testar tools",
      workingDirectory: root,
      workflowId: "with-tools",
      autoApprove: true,
    });

    expect(state.status).toBe("completed");
    expect(capturedRequests).toHaveLength(1);
    expect(capturedRequests[0]?.customTools?.map((t) => t.id)).toEqual(["stage_tool", "agent_tool"]);
    expect(capturedRequests[0]?.scriptExecutor).toBe(engine.scriptExecutor);
    expect(toolRegistry.getLoadedIds()).toEqual(["agent_tool", "stage_tool"]);
    expect(toolRegistry.getDiskReadCount()).toBe(2);

    const startedEvent = events.find((e) => e.type === "stage.started");
    expect(startedEvent && startedEvent.type === "stage.started" ? startedEvent.customTools : undefined).toEqual([
      "stage_tool",
      "agent_tool",
    ]);

    const loadedTools = events
      .filter((e): e is Extract<HarnessEvent, { type: "resource.loaded" }> => e.type === "resource.loaded" && e.resource.kind === "tool")
      .map((e) => `${e.resource.id}:${e.resource.trigger}`);
    expect(loadedTools).toEqual(["stage_tool:stage-required", "agent_tool:agent-default"]);
    expect(state.stageResults[0]?.loadedSkills).toEqual([]);

    const wf = workflowRegistry.get("with-tools")!;
    wf.stages[0]!.custom_tools = ["bash"];
    expect((await workflowRegistry.validateReferences(wf, agentRegistry, skillRegistry, toolRegistry)).errors.join(" ")).toMatch(/nativa/);
    wf.stages[0]!.custom_tools = ["stage_tool"];
    await rm(path.join(toolsDir, "agent_tool.toml"));
    await toolRegistry.discover();
    const validate = await workflowRegistry.validateReferences(wf, agentRegistry, skillRegistry, toolRegistry, { validateToolDefinitions: true });
    expect(validate.errors.join(" ")).toMatch(/worker.*agent_tool/);
    const start = vi.fn(async () => {});
    const failing = new WorkflowEngine({ workflowRegistry, agentRegistry, skillRegistry, toolRegistry,
      runtime: { ...runtime, start }, scriptExecutor: new MockScriptExecutor({ "pre.mjs": { exitCode: 1, error: "pré-condição" } }),
    });
    const options = { task: "teste", workingDirectory: root, workflowId: wf.id, autoApprove: true };
    await expect(failing.run(options)).rejects.toThrow(/work.*worker.*agent_tool/);
    expect(start).not.toHaveBeenCalled();
    await toolRegistry.discover();
    wf.stages[0]!.before = [{ name: "pre", script: "pre.mjs", args: [], timeout_ms: 5000, env: [] }];
    wf.stages[0]!.max_attempts = 1;
    expect((await failing.run(options)).status).toBe("failed");
    expect(toolRegistry.getDiskReadCount()).toBe(0);
    expect(start).not.toHaveBeenCalled();
  });
});
