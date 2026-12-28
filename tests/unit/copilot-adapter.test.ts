import { describe, expect, it, vi } from "vitest";
import { CopilotClient, RuntimeConnection, type CreateSessionOptions, type SessionEvent } from "@microsoft/copilot-sdk";
import {
  AgentRegistry,
  CopilotSdkRuntime,
  SkillRegistry,
  buildCopilotClientOptions,
  buildCopilotRuntimeEnv,
  buildCopilotSessionOptions,
  createHarness,
  resolveDefaultDirectories,
  type HarnessEvent,
  type StageRunRequest,
} from "../../src/index.js";

const REPO_ROOT = process.cwd();

describe("Copilot SDK 2.0 runtime contract adapter", () => {
  it("maps TOML agents, subagents, and scoped SkillProvider into exact SDK 2.0 CreateSessionOptions", async () => {
    const dirs = resolveDefaultDirectories(REPO_ROOT);
    const agentRegistry = new AgentRegistry(dirs.agentDirs);
    const skillRegistry = new SkillRegistry(dirs.skillDirs);

    const developer = await agentRegistry.loadAgent("developer", { stageId: "implement" });
    const tester = await agentRegistry.loadAgent("tester", { stageId: "implement" });
    const tsSkill = await skillRegistry.loadSkill("typescript-engineering", {
      stageId: "implement",
      trigger: "stage-required",
    });

    const skillProvider = skillRegistry.createScopedCopilotSkillProvider({
      stageId: "implement",
      allowedSkillIds: ["typescript-engineering", "security-audit"],
    });

    const request: StageRunRequest = {
      workflowId: "architecture",
      stageId: "implement",
      attempt: 1,
      prompt: "Implement isolated sandbox interface",
      agent: developer,
      subagents: [tester],
      requiredSkills: [tsSkill],
      optionalSkillIds: ["security-audit"],
      skillProvider,
      sandbox: {
        kind: "local",
        sandboxId: "local-test",
        workingDirectory: REPO_ROOT,
        readonly: false,
      },
      model: "gpt-5.4",
      emit: () => {},
    };

    const options = buildCopilotSessionOptions(request);

    expect(options).not.toHaveProperty("reasoningEffort");
    expect(options.agents?.definitions?.[0]).not.toHaveProperty("reasoningEffort");
    const explicit = buildCopilotSessionOptions({ ...request, reasoningEffort: "xhigh" });
    expect(explicit.reasoningEffort).toBe("xhigh");
    expect(explicit.agents?.definitions?.[0]?.reasoningEffort).toBe("xhigh");
    const automatic = buildCopilotSessionOptions({
      ...request, agent: { ...developer, reasoning_effort: "low" }, reasoningEffort: "auto",
    });
    expect(automatic).not.toHaveProperty("reasoningEffort");
    expect(automatic.agents?.definitions?.[0]).not.toHaveProperty("reasoningEffort");
    expect(options.clientName).toBe("devx-harness");
    expect(options.events?.streaming).toBe(true);
    expect(options.model).toBe("gpt-5.4");
    expect(options.workingDirectory).toBe(REPO_ROOT);
    expect(options.enableConfigDiscovery).toBe(false);
    expect(options.agents?.selected).toBe("developer");
    expect(options.agents?.includedBuiltinAgents).toEqual([]);
    expect(options.agents?.definitions?.map((a) => a.name)).toEqual(["developer", "tester"]);
    expect(options.agents?.definitions?.[0]?.skills).toEqual(["typescript-engineering"]);
    expect(options.skills?.enabled).toBe(true);
    expect(options.skills?.includedBuiltinSkills).toEqual([]);
    expect(options.skills?.provider).toBe(skillProvider);
    expect(options.permissions?.onRequest).toBeTypeOf("function");
    expect(options.systemMessage?.content).toContain("português do Brasil (PT-BR)");

    const listed = await options.skills!.provider!.listSkills({
      signal: new AbortController().signal,
    });
    expect(listed.map((d) => d.name).sort()).toEqual(["security-audit", "typescript-engineering"]);
  });

  it.each([false, true])("translates Copilot SDK events with MCP credentials = %s", async (withMcp) => {
    const dirs = resolveDefaultDirectories(REPO_ROOT);
    const agentRegistry = new AgentRegistry(dirs.agentDirs);
    const skillRegistry = new SkillRegistry(dirs.skillDirs);

    const planner = await agentRegistry.loadAgent("planner", { stageId: "plan" });
    const repoSkill = await skillRegistry.loadSkill("repo-analysis", {
      stageId: "plan",
      trigger: "stage-required",
    });
    const skillProvider = skillRegistry.createScopedCopilotSkillProvider({
      stageId: "plan",
      allowedSkillIds: ["repo-analysis"],
    });

    let capturedSessionOptions: CreateSessionOptions | undefined;
    const disconnectSpy = vi.fn(async () => {});
    const stopSpy = vi.fn(async () => {});

    const fakeClient = {
      start: vi.fn(async () => {}),
      stop: stopSpy,
      createSession: vi.fn(async (opts: CreateSessionOptions) => {
        capturedSessionOptions = opts;
        let handler: ((event: SessionEvent) => void) | undefined;
        return {
          on: (fn: (event: SessionEvent) => void) => {
            handler = fn;
            return () => {
              handler = undefined;
            };
          },
          sendAndWait: async () => {
            const now = new Date().toISOString();
            handler?.({
              id: "1",
              parentId: null,
              timestamp: now,
              type: "skill.invoked",
              data: { name: "repo-analysis", path: "", content: "...", trigger: "context-load" },
            } as SessionEvent);
            handler?.({
              id: "2",
              parentId: "1",
              timestamp: now,
              type: "tool.execution_start",
              data: { toolCallId: "tc-1", toolName: "glob", arguments: { pattern: "src/**/*.ts" } },
            } as SessionEvent);
            handler?.({
              id: "3",
              parentId: "2",
              timestamp: now,
              type: "tool.execution_complete",
              data: { toolCallId: "tc-1", success: true },
            } as SessionEvent);
            handler?.({
              id: "4",
              parentId: "3",
              timestamp: now,
              type: "assistant.message_delta",
              data: { messageId: "m-1", deltaContent: "Plan: " },
            } as SessionEvent);
            handler?.({
              id: "5",
              parentId: "4",
              timestamp: now,
              type: "assistant.message_delta",
              data: { messageId: "m-1", deltaContent: "Add feature cleanly." },
            } as SessionEvent);

            return {
              type: "assistant.message",
              data: { content: "Plan: Add feature cleanly." },
            };
          },
          disconnect: disconnectSpy,
        };
      }),
    } as unknown as CopilotClient;

    const runtime = new CopilotSdkRuntime({
      clientFactory: () => fakeClient,
      defaultModel: "gpt-5.4",
    });

    const emitted: HarnessEvent[] = [];
    const oauth = await import("../../src/runtime/mcp-oauth.js");
    const login = vi.spyOn(oauth, "authorize").mockResolvedValue("fake-mcp-token");
    const mcpServers = {
      jira: { type: "http" as const, url: "https://example.org/mcp", headers: {} },
      manual: { type: "http" as const, url: "https://example.org/manual", headers: { Authorization: "Basic manual" } },
    };
    const response = await runtime.executeStage({
      mcpServers: withMcp ? mcpServers : undefined,
      workflowId: "feature",
      stageId: "plan",
      attempt: 1,
      prompt: "Create plan",
      agent: planner,
      subagents: [],
      requiredSkills: [repoSkill],
      optionalSkillIds: [],
      skillProvider,
      sandbox: {
        kind: "local",
        sandboxId: "local-1",
        workingDirectory: REPO_ROOT,
        readonly: false,
      },
      emit: (e) => emitted.push(e),
    });

    await runtime.stop();

    expect(login).toHaveBeenCalledTimes(withMcp ? 1 : 0);
    login.mockRestore();
    if (withMcp) {
      const servers = capturedSessionOptions?.agents?.definitions?.[0]?.mcpServers;
      expect(servers?.jira).toMatchObject({ headers: { Authorization: "Bearer fake-mcp-token" } });
      expect(servers?.manual).toMatchObject({ headers: { Authorization: "Basic manual" } });
      expect(JSON.stringify({ emitted, mcpServers, response })).not.toContain("fake-mcp-token");
    }
    expect(capturedSessionOptions?.agents?.selected).toBe("planner");
    expect(capturedSessionOptions?.agents?.definitions?.[0]?.model).toBe("gpt-5.4");
    expect(response.status).toBe("passed");
    expect(response.output).toBe("Plan: Add feature cleanly.");
    expect(response.invokedSkills).toContain("repo-analysis");
    expect(emitted.map((e) => e.type)).toEqual([
      "skill.invoked",
      "tool.started",
      "tool.completed",
      // Com segredos ativos só publicamos mensagens completas.
      ...(withMcp ? [] : ["agent.delta", "agent.delta"]),
    ]);
    expect(emitted.find((e) => e.type === "tool.completed")).toMatchObject({ toolName: "glob" });
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    expect(stopSpy).toHaveBeenCalledTimes(1);
  });
});

it("reutiliza o cliente da consulta, cancela a sessão ativa e limpa os listeners", async () => {
  const controller = new AbortController();
  const unsubscribe = vi.fn();
  const session = {
    on: () => unsubscribe,
    abort: vi.fn(async () => {}),
    disconnect: vi.fn(async () => {}),
    sendAndWait: vi.fn(async () => { controller.abort(); }),
  };
  const client = {
    start: vi.fn(async () => {}), stop: vi.fn(async () => []),
    listModels: vi.fn(async () => []), createSession: vi.fn(async () => session),
  };
  const runtime = new CopilotSdkRuntime({ clientFactory: () => client as unknown as CopilotClient });
  await runtime.listModels();
  const { engine } = createHarness({ workingDirectory: REPO_ROOT, runtime });
  await expect(engine.run({
    task: "teste", workingDirectory: REPO_ROOT, signal: controller.signal, autoApprove: true,
  })).rejects.toMatchObject({ name: "AbortError" });
  for (const spy of [client.start, client.stop, session.abort, session.disconnect, unsubscribe]) {
    expect(spy).toHaveBeenCalledOnce();
  }
});

it.each([false, true])("não aprova uma resposta vazia do SDK (recusa: %s)", async (rejected) => {
  let emit: (event: SessionEvent) => void;
  const session = {
    on: (fn: typeof emit) => { emit = fn; return () => {}; },
    sendAndWait: async () => {
      if (rejected) emit({ type: "tool.execution_complete", data: {
        toolCallId: "denied", success: false, error: { message: "The user rejected this tool call." },
      } } as SessionEvent);
    },
    disconnect: async () => {},
  };
  const client = { start: async () => {}, stop: async () => [], createSession: async () => session };
  const runtime = new CopilotSdkRuntime({ clientFactory: () => client as unknown as CopilotClient });
  const { engine } = createHarness({ workingDirectory: REPO_ROOT, runtime });
  const result = await engine.run({ task: "teste", workingDirectory: REPO_ROOT, autoApprove: true });
  expect(result.status).toBe("failed");
  expect(result.stageResults[0]?.error).toContain(rejected ? "recusa de permissão" : "não retornou");
});

it.each([[undefined, 600_000], ["12345", 12345], ["-5", 600_000]] as const)(
  "informa o limite efetivo da etapa para DEVX_STAGE_TIMEOUT_MS=%s", async (value, expected) => {
    vi.stubEnv("DEVX_STAGE_TIMEOUT_MS", value);
    try {
      const sendAndWait = vi.fn(async () => { throw new Error("Timeout waiting for session.idle"); });
      const session = { on: () => () => {}, sendAndWait, disconnect: async () => {} };
      const client = { start: async () => {}, stop: async () => [], createSession: async () => session };
      const runtime = new CopilotSdkRuntime({ clientFactory: () => client as unknown as CopilotClient });
      const { engine } = createHarness({ workingDirectory: REPO_ROOT, runtime });
      const state = await engine.run({ task: "teste", workingDirectory: REPO_ROOT, autoApprove: true });
      expect(sendAndWait).toHaveBeenCalledWith(expect.anything(), expected);
      expect(state.stageResults[0]?.error).toContain(`Tempo limite de ${expected} ms`);
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

it("traduz assistant.usage (totalNanoAiu) para AI credits com deduplicação por usageId", async () => {
  let handler: ((event: SessionEvent) => void) | undefined;
  let stageCalls = 0;
  const session = {
    on: (fn: (event: SessionEvent) => void) => {
      handler = fn;
      return () => { handler = undefined; };
    },
    sendAndWait: async () => {
      stageCalls += 1;
      const usageEvent = {
        id: `u-${stageCalls}`,
        parentId: null,
        timestamp: new Date().toISOString(),
        type: "assistant.usage",
        ephemeral: true,
        data: {
          model: "gpt-6-luna",
          accounting: { usageId: `call-${stageCalls}`, sequence: 1, sourceSessionId: `s-${stageCalls}` },
          copilotUsage: { totalNanoAiu: 25_000_000 },
          aiCreditsStatus: "complete",
          inputTokens: 1000,
          outputTokens: 250,
          cacheReadTokens: 300,
          reasoningTokens: 80,
        },
      } as unknown as SessionEvent;
      // Emit twice with same usageId inside the same stage to prove deduplication
      handler?.(usageEvent);
      handler?.(usageEvent);
      if (stageCalls === 1) {
        const extra = (id: string, data: object) => handler?.({
          ...usageEvent, id, agentId: "auxiliar", data: { model: "luna", ...data },
        } as SessionEvent);
        extra("zero", { accounting: { usageId: "call-1", sourceSessionId: "sub", sequence: 1 },
          copilotUsage: { totalNanoAiu: 0 } });
        extra("parcial", { aiCreditsStatus: "partial", copilotUsage: { totalNanoAiu: 1_000_000 } });
        extra("sem-custo", { apiCallId: "api", aiCreditsStatus: "unavailable", copilotUsage: { totalNanoAiu: 0 }, cost: 1.5 });
        extra("cópia", { apiCallId: "api", cost: 1.5 });
        extra("inválido", { aiCreditsStatus: "complete", copilotUsage: { totalNanoAiu: -1 } });
      }
      return { type: "assistant.message", data: { content: "Plano pronto." } };
    },
    disconnect: async () => {},
  };
  const client = { start: async () => {}, stop: async () => [], createSession: async () => session };
  const runtime = new CopilotSdkRuntime({ clientFactory: () => client as unknown as CopilotClient });
  const { engine } = createHarness({ workingDirectory: REPO_ROOT, runtime });

  const events: HarnessEvent[] = [];
  engine.subscribe((event) => events.push(event));
  const state = await engine.run({
    task: "Corrigir typo no README",
    workingDirectory: REPO_ROOT,
    workflowId: "quick-fix",
    autoApprove: true,
  });

  expect(state.status).toBe("completed");
  const usage = events.filter((event) => event.type === "usage.recorded");
  expect(usage).toHaveLength(7);
  expect(usage[1]).toMatchObject({ agentId: "auxiliar", aiCredits: 0, aiCreditsStatus: "complete" });
  expect(usage[2]).toMatchObject({ aiCredits: 0.001, aiCreditsStatus: "partial" });
  expect(usage[3]).toMatchObject({ premiumCost: 1.5, aiCreditsStatus: "unavailable" });
  expect(usage[4]).toMatchObject({ aiCredits: undefined, aiCreditsStatus: "unavailable" });
  expect(state.usage).toMatchObject({ calls: 7, aiCreditsReportedCalls: 5, premiumCost: 1.5, aiCreditsStatus: "partial" });
  expect(state.usage?.aiCredits).toBeCloseTo(0.076, 6);
  expect(state.usage?.inputTokens).toBe(3000);
  expect(state.usage?.outputTokens).toBe(750);
});

it("traduz session.usage_info, session.compaction_complete, metadados de tools e maxContextWindowTokens", async () => {
  let handler: ((event: SessionEvent) => void) | undefined;
  const session = {
    on: (fn: (event: SessionEvent) => void) => {
      handler = fn;
      return () => { handler = undefined; };
    },
    sendAndWait: async () => {
      const now = new Date().toISOString();
      handler?.({
        id: "ctx-1",
        parentId: null,
        timestamp: now,
        ephemeral: true,
        type: "session.usage_info",
        data: {
          currentTokens: 48_200,
          tokenLimit: 200_000,
          systemTokens: 4_100,
          toolDefinitionsTokens: 12_800,
          conversationTokens: 31_300,
          messagesLength: 14,
        },
      } as unknown as SessionEvent);
      handler?.({
        id: "t-1",
        parentId: "ctx-1",
        timestamp: now,
        type: "tool.execution_start",
        data: {
          toolCallId: "tc-edit-1",
          toolName: "edit",
          toolTitle: "Editar arquivo",
          arguments: { password: "private-value", path: "/tmp/a.ts", old_str: "x", new_str: "y" },
          readOnly: false,
        },
      } as unknown as SessionEvent);
      handler?.({
        id: "t-2",
        parentId: "t-1",
        timestamp: now,
        type: "tool.execution_complete",
        data: {
          toolCallId: "tc-edit-1",
          success: true,
          fileEdits: [{ kind: "edit", path: "/tmp/a.ts" }],
          result: { content: "Arquivo editado", detailedContent: "-x\n+y" },
        },
      } as unknown as SessionEvent);
      handler?.({
        id: "cmp-1",
        parentId: "t-2",
        timestamp: now,
        type: "session.compaction_complete",
        data: {
          success: true,
          postCompactionTokens: 22_000,
          conversationTokens: 14_000,
          systemTokens: 4_100,
          targetPromptTokenLimit: 200_000,
        },
      } as unknown as SessionEvent);
      for (const type of ["subagent.started", "subagent.failed"]) {
        handler?.({ type, data: { agentName: "worker", agentDisplayName: "Worker", toolCallId: "sub-1", error: "falha" } } as SessionEvent);
      }
      handler?.({ type: "assistant.message_delta", agentId: "sub-1", data: { deltaContent: "private-delta" } } as SessionEvent);
      return { type: "assistant.message", data: { content: "Tudo certo." } };
    },
    disconnect: async () => {},
  };
  const client = {
    start: async () => {},
    stop: async () => [],
    listModels: async () => [
      {
        id: "claude-sonnet-4.5",
        name: "Claude Sonnet 4.5",
        vendor: "Anthropic",
        capabilities: { supports: { reasoningEffort: true }, limits: { max_context_window_tokens: 200_000 } },
      },
    ],
    createSession: async () => session,
  };
  const runtime = new CopilotSdkRuntime({ clientFactory: () => client as unknown as CopilotClient });
  const models = await runtime.listModels();
  expect(models[0]?.maxContextWindowTokens).toBe(200_000);

  const { engine } = createHarness({ workingDirectory: REPO_ROOT, runtime });
  const events: HarnessEvent[] = [];
  engine.subscribe((e) => events.push(e));
  await engine.run({
    task: "Ajuste rápido",
    workingDirectory: REPO_ROOT,
    workflowId: "quick-fix",
    autoApprove: true,
  });

  expect(JSON.stringify(events)).not.toContain("private-value");
  expect(JSON.stringify(events)).not.toContain("private-delta");
  expect(events.find((e) => e.type === "subagent.started")).toMatchObject({ toolCallId: "sub-1" });
  expect(events.find((e) => e.type === "subagent.completed")).toMatchObject({ toolCallId: "sub-1", success: false });
  expect(events.find((e) => e.type === "context.updated")).toMatchObject({
    currentTokens: 48_200,
    tokenLimit: 200_000,
    systemTokens: 4_100,
    toolDefinitionsTokens: 12_800,
    conversationTokens: 31_300,
    messagesLength: 14,
  });
  expect(events.find((e) => e.type === "tool.started")).toMatchObject({
    toolName: "edit",
    toolTitle: "Editar arquivo",
    readOnly: false,
  });
  expect(events.find((e) => e.type === "tool.completed")).toMatchObject({
    toolName: "edit",
    success: true,
    detailedOutput: "-x\n+y",
    fileEdits: [{ kind: "edit", path: "/tmp/a.ts" }],
  });
  expect(events.find((e) => e.type === "context.compacted")).toMatchObject({
    success: true,
    currentTokens: 22_000,
    tokenLimit: 200_000,
  });
});

describe("CopilotSdkRuntime env sanitization", () => {
  it("strips ambient secrets and injection vars while keeping safe OS/proxy/XDG keys and routing COPILOT_GITHUB_TOKEN", () => {
    const fakeEnv: NodeJS.ProcessEnv = {
      PATH: "/usr/bin:/bin",
      HOME: "/home/dev",
      XDG_CONFIG_HOME: "/home/dev/.config",
      HTTP_PROXY: "http://proxy.internal:8080",
      COPILOT_CLI_PATH: "/opt/copilot/bin/copilot",
      COPILOT_GITHUB_TOKEN: "ghu_copilot_only_token",
      JIRA_API_TOKEN: "jira-secret-123",
      GH_TOKEN: "ghp_should_not_leak",
      GITHUB_TOKEN: "ghs_should_not_leak",
      AWS_SECRET_ACCESS_KEY: "aws-secret",
      DATABASE_URL: "postgres://user:pass@db/prod",
      NODE_OPTIONS: "--require=/tmp/evil.cjs",
      LD_PRELOAD: "/tmp/evil.so",
      DYLD_LIBRARY_PATH: "/tmp/evil-dylib",
      CUSTOM_ALLOWED: "visible-value",
    };

    const sanitized = buildCopilotRuntimeEnv(["CUSTOM_ALLOWED", "NODE_OPTIONS", "DYLD_LIBRARY_PATH"], fakeEnv);
    expect(sanitized.PATH).toBe("/usr/bin:/bin");
    expect(sanitized.HOME).toBe("/home/dev");
    expect(sanitized.XDG_CONFIG_HOME).toBe("/home/dev/.config");
    expect(sanitized.HTTP_PROXY).toBe("http://proxy.internal:8080");
    expect(sanitized.GIT_TERMINAL_PROMPT).toBe("0");
    expect(sanitized.CUSTOM_ALLOWED).toBe("visible-value");

    for (const forbidden of [
      "JIRA_API_TOKEN",
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "COPILOT_GITHUB_TOKEN",
      "AWS_SECRET_ACCESS_KEY",
      "DATABASE_URL",
      "NODE_OPTIONS",
      "LD_PRELOAD",
      "DYLD_LIBRARY_PATH",
    ]) {
      expect(sanitized[forbidden]).toBeUndefined();
    }

    const clientOpts = buildCopilotClientOptions({ allowEnv: ["CUSTOM_ALLOWED"], sourceEnv: fakeEnv });
    expect(clientOpts.mode).toBe("coding-agent");
    expect(clientOpts.runtime?.kind).toBe("spawned-stdio");
    if (clientOpts.runtime?.kind === "spawned-stdio") {
      expect(clientOpts.runtime.path).toBe("/opt/copilot/bin/copilot");
      expect(clientOpts.runtime.env?.JIRA_API_TOKEN).toBeUndefined();
      expect(clientOpts.runtime.env?.GH_TOKEN).toBeUndefined();
      expect(clientOpts.runtime.env?.CUSTOM_ALLOWED).toBe("visible-value");
    }
    expect(clientOpts.github).toEqual({ token: "ghu_copilot_only_token" });
    expect(() => new CopilotClient(clientOpts)).not.toThrow();
  });

  it("refuses proxy URLs with embedded credentials by default (without leaking password) unless explicitly allowed", () => {
    const envWithCreds: NodeJS.ProcessEnv = {
      PATH: "/usr/bin",
      HTTPS_PROXY: "http://alice:super-secret-pass@proxy.corp:8080",
    };
    expect(() => buildCopilotRuntimeEnv([], envWithCreds)).toThrow(/credenciais embutidas/i);
    try {
      buildCopilotRuntimeEnv([], envWithCreds);
    } catch (err) {
      expect(String(err)).not.toContain("super-secret-pass");
    }
    const optIn = buildCopilotRuntimeEnv(["HTTPS_PROXY"], envWithCreds);
    expect(optIn.HTTPS_PROXY).toBe("http://alice:super-secret-pass@proxy.corp:8080");
  });

  it("sanitizes spawned-stdio/spawned-tcp without explicit env, omits github.token on attached tcp, and constructs real CopilotClient", () => {
    const fakeEnv: NodeJS.ProcessEnv = {
      PATH: "/usr/bin",
      JIRA_API_TOKEN: "secret-jira",
      COPILOT_GITHUB_TOKEN: "ghu_ambient",
    };

    const stdioOpts = buildCopilotClientOptions({
      clientOptions: { mode: "coding-agent", runtime: RuntimeConnection.forSpawnedStdio({ path: "/bin/copilot" }) },
      sourceEnv: fakeEnv,
    });
    expect(stdioOpts.runtime?.kind).toBe("spawned-stdio");
    if (stdioOpts.runtime?.kind === "spawned-stdio") {
      expect(stdioOpts.runtime.path).toBe("/bin/copilot");
      expect(stdioOpts.runtime.env?.JIRA_API_TOKEN).toBeUndefined();
      expect(stdioOpts.runtime.env?.PATH).toBe("/usr/bin");
    }
    expect(stdioOpts.github).toEqual({ token: "ghu_ambient" });
    expect(() => new CopilotClient(stdioOpts)).not.toThrow();

    const spawnedTcpOpts = buildCopilotClientOptions({
      clientOptions: { mode: "coding-agent", runtime: RuntimeConnection.forSpawnedTcp({ port: 0 }) },
      sourceEnv: fakeEnv,
    });
    expect(spawnedTcpOpts.runtime?.kind).toBe("spawned-tcp");
    if (spawnedTcpOpts.runtime?.kind === "spawned-tcp") {
      expect(spawnedTcpOpts.runtime.env?.JIRA_API_TOKEN).toBeUndefined();
    }
    expect(() => new CopilotClient(spawnedTcpOpts)).not.toThrow();

    // Attached TCP must NOT receive startup github.token (SDK rejects startup options on attached runtime)
    const attachedTcpOpts = buildCopilotClientOptions({
      clientOptions: { mode: "coding-agent", runtime: RuntimeConnection.forTcp("127.0.0.1", 4321) },
      sourceEnv: fakeEnv,
    });
    expect(attachedTcpOpts.github).toBeUndefined();
    expect(() => new CopilotClient(attachedTcpOpts)).not.toThrow();

    const inProcessOpts = buildCopilotClientOptions({
      clientOptions: { mode: "coding-agent", runtime: RuntimeConnection.forInProcess() },
      sourceEnv: fakeEnv,
    });
    expect(inProcessOpts.runtime?.kind).toBe("inprocess");
    expect(inProcessOpts.github).toEqual({ token: "ghu_ambient" });
    expect(() => new CopilotClient(inProcessOpts)).not.toThrow();
  });
});
