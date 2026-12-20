import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CopilotClient, SessionEvent, SkillProvider } from "@microsoft/copilot-sdk";
import {
  AgentDefinitionSchema,
  CopilotSdkRuntime,
  DevxConfigSchema,
  WorkflowDefinitionSchema,
  buildCopilotSessionOptions,
  createCopilotScriptTool,
  loadDevxConfig,
  resolveInfiniteSessionsConfig,
  saveDevxConfig,
  serializeDevxConfigToml,
  type AgentDefinition,
  type ScriptExecutor,
  type StageRunRequest,
  type ToolDefinition,
} from "../../src/index.js";
import { parseCliArgs } from "../../src/cli.js";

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

const emptySkillProvider: SkillProvider = {
  listSkills: async () => [],
  readSkill: async () => null,
};

function makeAgent(overrides: Partial<AgentDefinition> = {}): AgentDefinition {
  return {
    id: "developer",
    name: "Desenvolvedor",
    role: "Implementação",
    description: "Agente de teste",
    custom_tools: [],
    mcp_servers: [],
    default_skills: [],
    prompt: "Implemente a tarefa.",
    ...overrides,
  };
}

function makeRequest(overrides: Partial<StageRunRequest> = {}): StageRunRequest {
  return {
    workflowId: "wf-test",
    stageId: "implement",
    attempt: 1,
    prompt: "Faça a tarefa",
    agent: makeAgent(),
    subagents: [],
    requiredSkills: [],
    optionalSkillIds: [],
    skillProvider: emptySkillProvider,
    sandbox: { kind: "local", workingDirectory: "/tmp/devx-unit-workspace" },
    emit: () => {},
    ...overrides,
  };
}

describe("Pacote 1 (unit): execution.maxToolTurns e state.infiniteSessions", () => {
  it("mapeia execution.maxToolTurns com precedência stage > agent e omite quando ausente", () => {
    const none = buildCopilotSessionOptions(makeRequest());
    expect(none.execution).toBeUndefined();

    const fromAgent = buildCopilotSessionOptions(
      makeRequest({ agent: makeAgent({ max_tool_turns: 12 }) }),
    );
    expect(fromAgent.execution).toEqual({ maxToolTurns: 12 });
    expect(fromAgent.agents?.definitions?.[0]?.maxToolTurns).toBe(12);

    const fromStage = buildCopilotSessionOptions(
      makeRequest({
        agent: makeAgent({ max_tool_turns: 12 }),
        maxToolTurns: 5,
      }),
    );
    expect(fromStage.execution).toEqual({ maxToolTurns: 5 });
    expect(fromStage.agents?.definitions?.[0]?.maxToolTurns).toBe(5);
  });

  it("omite state.infiniteSessions por padrão e só envia quando explicitamente configurado", () => {
    const defaultOpts = buildCopilotSessionOptions(makeRequest());
    expect(defaultOpts.state).toBeUndefined();

    const emptyOpts = buildCopilotSessionOptions(makeRequest({ infiniteSessions: {} }));
    expect(emptyOpts.state).toBeUndefined();

    const customOpts = buildCopilotSessionOptions(
      makeRequest({
        infiniteSessions: {
          enabled: true,
          backgroundCompactionThreshold: 0.72,
          bufferExhaustionThreshold: 0.94,
        },
      }),
    );
    expect(customOpts.state).toEqual({
      infiniteSessions: {
        enabled: true,
        backgroundCompactionThreshold: 0.72,
        bufferExhaustionThreshold: 0.94,
      },
    });
  });
});

describe("Pacote 1 (unit): steering imediato no CopilotSdkRuntime", () => {
  it.each(["abort", "timeout", "disconnect"])("encerra o envio pendente com %s sem reiniciar o timeout", async (reason) => {
    const controller = new AbortController();
    let finish!: () => void;
    let reject!: (error: Error) => void;
    const turn = new Promise<void>((resolve, fail) => { finish = resolve; reject = fail; });
    const session = {
      on: () => () => {},
      sendAndWait: vi.fn(() => turn),
      send: vi.fn(() => new Promise<string>(() => {})),
      abort: vi.fn(async () => {}),
      disconnect: vi.fn(async () => {}),
    };
    const runtime = new CopilotSdkRuntime({
      clientFactory: () => ({
        start: async () => {}, stop: async () => {}, createSession: async () => session,
      } as unknown as CopilotClient),
    });
    const stage = runtime.executeStage(makeRequest({ steeringKey: "k", timeoutMs: 321, signal: controller.signal }));
    await vi.waitFor(() => expect(session.sendAndWait).toHaveBeenCalledWith({ prompt: "Faça a tarefa" }, 321));
    const steering = runtime.steer("k", "nota");
    if (reason === "abort") controller.abort();
    else if (reason === "timeout") reject(new Error("Timeout waiting for session.idle"));
    else finish();
    await stage;
    expect(await steering).toBe(false);
    expect(session.disconnect).toHaveBeenCalledOnce();
    expect(session.sendAndWait).toHaveBeenCalledOnce();
    expect(session.abort).toHaveBeenCalledTimes(reason === "disconnect" ? 0 : 1);
    await runtime.stop();
  });

  it("envia session.send({ prompt, mode: 'immediate' }) sem maxToolTurns enquanto sendAndWait está ativo e trata corrida com idle/erro", async () => {
    let listener: ((event: SessionEvent) => void) | undefined;
    let resolveSendAndWait!: (value: { data: { content: string } }) => void;
    const sendSpy = vi.fn(async (_opts: unknown) => "msg-id-1");
    const disconnectSpy = vi.fn(async () => {});

    const fakeSession = {
      sessionId: "sdk-sess-1",
      on: vi.fn((cb: (event: SessionEvent) => void) => {
        listener = cb;
        return () => {
          listener = undefined;
        };
      }),
      sendAndWait: vi.fn(
        () =>
          new Promise<{ data: { content: string } }>((resolve) => {
            resolveSendAndWait = resolve;
          }),
      ),
      send: sendSpy,
      abort: vi.fn(async () => {}),
      disconnect: disconnectSpy,
    };

    const resumeSession = vi.fn(async () => fakeSession);
    const fakeClient = {
      resumeSession,
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
      createSession: vi.fn(async () => fakeSession),
    } as unknown as CopilotClient;

    const runtime = new CopilotSdkRuntime({
      clientFactory: () => fakeClient,
    });

    const stagePromise = runtime.executeStage(
      makeRequest({ steeringKey: "run-1:implement#1", resumeSessionId: "old", maxToolTurns: 4, infiniteSessions: { enabled: false } }),
    );

    // Aguarda sessão ser registrada antes de enviar steering
    while (fakeSession.sendAndWait.mock.calls.length === 0) {
      await new Promise((r) => setTimeout(r, 5));
    }

    expect(resumeSession).toHaveBeenCalledWith("old", expect.objectContaining({
      execution: { maxToolTurns: 4 }, state: { infiniteSessions: { enabled: false } },
    }));
    const delivered = await runtime.steer("run-1:implement#1", "Foque nos testes de borda");
    expect(delivered).toBe(true);
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy).toHaveBeenCalledWith({
      prompt: "Foque nos testes de borda",
      mode: "immediate",
    });
    expect(sendSpy.mock.calls[0]![0]).not.toHaveProperty("maxToolTurns");

    // Se session.send rejeitar, retorna false sem derrubar o turno
    sendSpy.mockRejectedValueOnce(new Error("sessão ocupada"));
    const failedSend = await runtime.steer("run-1:implement#1", "Outra nota");
    expect(failedSend).toBe(false);

    sendSpy.mockImplementationOnce(() => new Promise<string>(() => {}));
    const inFlight = runtime.steer("run-1:implement#1", "Pendente");

    // Após session.idle, steer retorna false imediatamente sem chamar send novamente
    listener?.({
      id: "ev-idle",
      timestamp: new Date().toISOString(),
      parentId: null,
      type: "session.idle",
      data: {},
    } as SessionEvent);
    const afterIdle = await runtime.steer("run-1:implement#1", "Tarde demais");
    expect(afterIdle).toBe(false);
    expect(await inFlight).toBe(false);
    expect(sendSpy).toHaveBeenCalledTimes(3);

    resolveSendAndWait({ data: { content: "Concluído." } });
    const res = await stagePromise;
    expect(res.status).toBe("passed");
    expect(res.output).toBe("Concluído.");

    // Depois do término/disconnect, steer continua retornando false
    expect(await runtime.steer("run-1:implement#1", "Pós-fim")).toBe(false);
    await runtime.stop();
  });
});

describe("Pacote 1 (unit): reportProgress resiliente em createCopilotScriptTool", () => {
  const toolDef: ToolDefinition = {
    id: "check_status",
    description: "Verifica status do workspace",
    command: ["node", "-e", "console.log('ok')"],
    args: [],
    timeout_ms: 5_000,
    env: [],
    read_only: true,
    parameters: {},
  };

  const okExecutor: ScriptExecutor = {
    execute: async () => ({
      exitCode: 0,
      stdout: "ok",
      stderr: "",
      durationMs: 5,
      timedOut: false,
      aborted: false,
    }),
  };

  it("chama reportProgress quando disponível e não falha quando rejeita ou é omitido", async () => {
    const tool = createCopilotScriptTool(toolDef, {
      workingDirectory: "/tmp",
      workflowId: "wf",
      stageId: "st",
      agentId: "dev",
      exposure: "automatic",
      scriptExecutor: okExecutor,
    });

    const progressMessages: string[] = [];
    const resWithProgress = await tool.handler(
      {},
      {
        sessionId: "s1",
        toolCallId: "tc1",
        toolName: "check_status",
        arguments: {},
        reportProgress: async (msg: string) => {
          progressMessages.push(msg);
        },
      },
    );
    expect(resWithProgress).toBe("ok");
    expect(progressMessages.length).toBeGreaterThanOrEqual(2);
    expect(progressMessages[0]).toContain('check_status');

    // Quando reportProgress rejeita, a tool ainda conclui normalmente
    const resWithRejectingProgress = await tool.handler(
      {},
      {
        sessionId: "s1",
        toolCallId: "tc2",
        toolName: "check_status",
        arguments: {},
        reportProgress: async () => {
          throw new Error("progresso indisponível");
        },
      },
    );
    expect(resWithRejectingProgress).toBe("ok");

    // Quando reportProgress não existe, funciona normalmente
    const resWithoutProgress = await tool.handler(
      {},
      {
        sessionId: "s1",
        toolCallId: "tc3",
        toolName: "check_status",
        arguments: {},
      },
    );
    expect(resWithoutProgress).toBe("ok");
    expect(await tool.handler({}, {
      sessionId: "session", toolCallId: "tc4", toolName: "check_status", arguments: {},
      get reportProgress(): never { throw new Error("indisponível"); },
    })).toBe("ok");
  });
});

describe("Pacote 1 (unit): schemas, config.toml e flags de CLI", () => {
  it("valida max_tool_turns (1..200) e [budget] em WorkflowDefinitionSchema", () => {
    const valid = WorkflowDefinitionSchema.parse({
      id: "wf-budget",
      name: "Teste",
      description: "Teste",
      budget: { max_ai_credits: 1.5, max_calls: 6 },
      stages: [
        {
          id: "plan",
          title: "Planejar",
          agent: "planner",
          max_tool_turns: 15,
          prompt_template: "Planeje {{task}}",
        },
        {
          id: "lenses",
          kind: "parallel",
          title: "Lentes",
          branches: [
            {
              id: "a",
              title: "A",
              agent: "reviewer",
              max_tool_turns: 8,
              prompt_template: "Revise A",
              outputs: [{ key: "out_a", mode: "capture" }],
            },
            {
              id: "b",
              title: "B",
              agent: "reviewer",
              max_tool_turns: 4,
              prompt_template: "Revise B",
              outputs: [{ key: "out_b", mode: "capture" }],
            },
          ],
        },
      ],
    });
    expect(valid.budget).toEqual({ max_ai_credits: 1.5, max_calls: 6 });
    expect(valid.stages[0]?.max_tool_turns).toBe(15);
    expect(valid.stages[1]?.branches[0]?.max_tool_turns).toBe(8);

    expect(() => AgentDefinitionSchema.parse(makeAgent({ max_tool_turns: 201 }))).toThrow();
    const invalid = structuredClone(valid);
    invalid.stages[1]!.branches[0]!.max_tool_turns = 201;
    expect(() => WorkflowDefinitionSchema.parse(invalid)).toThrow();
    expect(() => WorkflowDefinitionSchema.parse({
      ...valid, stages: [{ id: "child", title: "Child", kind: "workflow", workflow: "sub", max_tool_turns: 2 }],
    })).toThrow(/max_tool_turns/);

    // max_tool_turns fora do intervalo ou em script/parallel raiz deve falhar
    expect(() =>
      WorkflowDefinitionSchema.parse({
        id: "wf-bad",
        name: "Bad",
        description: "Bad",
        stages: [
          { id: "s1", title: "S1", agent: "planner", max_tool_turns: 201, prompt_template: "x" },
        ],
      }),
    ).toThrow();

    expect(() =>
      WorkflowDefinitionSchema.parse({
        id: "wf-bad-script",
        name: "Bad",
        description: "Bad",
        stages: [
          { id: "s1", kind: "script", title: "S1", command: ["echo", "ok"], max_tool_turns: 5 },
        ],
      }),
    ).toThrow(/max_tool_turns/);

    expect(() =>
      WorkflowDefinitionSchema.parse({
        id: "wf-bad-budget",
        name: "Bad",
        description: "Bad",
        budget: { max_ai_credits: 0 },
        stages: [{ id: "s1", title: "S1", agent: "planner", prompt_template: "x" }],
      }),
    ).toThrow();
  });

  it("carrega, mescla, serializa e preserva [budget] e [context] em config.toml", async () => {
    const homeDir = await makeTempDir("devx-cfg-home-");
    const workDir = await makeTempDir("devx-cfg-work-");

    await mkdir(path.join(homeDir, ".devx"), { recursive: true });
    await mkdir(path.join(workDir, ".devx"), { recursive: true });

    await writeFile(
      path.join(homeDir, ".devx", "config.toml"),
      `
[budget]
max_ai_credits = 5.0
max_calls = 20

[context]
infinite_sessions = true
compaction_threshold = 0.75
`,
      "utf8",
    );

    await writeFile(
      path.join(workDir, ".devx", "config.toml"),
      `
[budget]
max_ai_credits = 2.5

[context]
buffer_exhaustion_threshold = 0.92
`,
      "utf8",
    );

    const loaded = await loadDevxConfig(workDir, homeDir);
    expect(loaded.config.budget).toEqual({ max_ai_credits: 2.5, max_calls: 20 });
    expect(loaded.config.context).toEqual({
      infinite_sessions: true,
      compaction_threshold: 0.75,
      buffer_exhaustion_threshold: 0.92,
    });
    expect(resolveInfiniteSessionsConfig(loaded.config.context)).toEqual({
      enabled: true,
      backgroundCompactionThreshold: 0.75,
      bufferExhaustionThreshold: 0.92,
    });

    // saveDevxConfig preserva [budget] e [context]
    const saved = await saveDevxConfig(workDir, { default_model: "gpt-5.4" });
    expect(saved.config.budget).toEqual({ max_ai_credits: 2.5 });
    expect(saved.config.context).toEqual({ buffer_exhaustion_threshold: 0.92 });
    const toml = serializeDevxConfigToml(saved.config);
    expect(toml).toContain("[budget]");
    expect(toml).toContain("max_ai_credits = 2.5");
    expect(toml).toContain("[context]");
    expect(toml).toContain("buffer_exhaustion_threshold = 0.92");
    await writeFile(path.join(workDir, ".devx", "config.toml"), "[context]\nbuffer_exhaustion_threshold = 0.75");
    await expect(loadDevxConfig(workDir, homeDir)).rejects.toThrow(/compaction_threshold/);
    expect(() => buildCopilotSessionOptions(makeRequest({
      infiniteSessions: { backgroundCompactionThreshold: 0.8, bufferExhaustionThreshold: 0.8 },
    }))).toThrow(/backgroundCompactionThreshold/);

    // Valida limites inválidos em [context]
    expect(() =>
      DevxConfigSchema.parse({ context: { compaction_threshold: 0.4 } }),
    ).toThrow();
    expect(() =>
      DevxConfigSchema.parse({
        context: { compaction_threshold: 0.9, buffer_exhaustion_threshold: 0.8 },
      }),
    ).toThrow(/compaction_threshold/);
  });

  it("valida --max-credits e --max-calls em parseCliArgs", () => {
    for (const raw of ["NaN", "Infinity", "0", "-1", "12foo"]) {
      for (const flag of ["--max-credits", "--max-calls"]) {
        expect(() => parseCliArgs(["run", "t", flag, raw])).toThrow();
      }
    }
    for (const value of [NaN, Infinity, 0, -1, "2"]) {
      for (const field of ["max_calls", "max_ai_credits"]) {
        expect(() => DevxConfigSchema.parse({ budget: { [field]: value } })).toThrow();
      }
    }
    const okRun = parseCliArgs(["run", "tarefa", "--max-credits", "2.5", "--max-calls", "4"]);
    expect(okRun.maxAiCredits).toBe(2.5);
    expect(okRun.maxCalls).toBe(4);

    const okComma = parseCliArgs(["tui", "--max-credits", "1,25", "--max-calls", "3"]);
    expect(okComma.maxAiCredits).toBe(1.25);
    expect(okComma.maxCalls).toBe(3);

    const okResume = parseCliArgs(["resume", "run-1234", "--max-credits", "0.5", "--max-calls", "2"]);
    expect(okResume.maxAiCredits).toBe(0.5);
    expect(okResume.maxCalls).toBe(2);

    expect(() => parseCliArgs(["run", "t", "--max-credits", "0"])).toThrow(/--max-credits/);
    expect(() => parseCliArgs(["run", "t", "--max-credits", "-1"])).toThrow();
    expect(() => parseCliArgs(["run", "t", "--max-credits", "abc"])).toThrow(/--max-credits/);
    expect(() => parseCliArgs(["run", "t", "--max-calls", "0"])).toThrow(/--max-calls/);
    expect(() => parseCliArgs(["run", "t", "--max-calls", "1.5"])).toThrow(/--max-calls/);
    expect(() => parseCliArgs(["list", "--max-credits", "2"])).toThrow(/Opção inválida/);
  });
});
