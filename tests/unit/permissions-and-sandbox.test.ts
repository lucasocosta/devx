import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CopilotClient, PermissionRequest } from "@microsoft/copilot-sdk";
import {
  buildCopilotSessionOptions,
  CopilotSdkRuntime,
  createHarness,
  createSdkPermissionHandler,
  evaluatePermissionRequest,
  loadDevxConfig,
  LocalSandbox,
  MockAgentRuntime,
  PermissionSessionMemory,
  resolvePermissionPolicy,
  resolveSandboxConfig,
  serializeDevxConfigToml,
  type AgentDefinition,
  type HarnessEvent,
  type PermissionPromptRequest,
  type StageRunRequest,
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

const baseAgent: AgentDefinition = {
  id: "developer",
  name: "Desenvolvedor",
  description: "Implementa alterações",
  prompt: "Você é o desenvolvedor.",
  tools: ["view", "grep", "glob", "edit", "bash"],
  default_skills: [],
  sourcePath: "/tmp/developer.toml",
};

function makeStageRequest(overrides: Partial<StageRunRequest> = {}): StageRunRequest {
  return {
    workflowId: "feature",
    stageId: "implement",
    attempt: 1,
    prompt: "Implementar recurso",
    agent: baseAgent,
    subagents: [],
    requiredSkills: [],
    optionalSkillIds: [],
    skillProvider: {
      listSkills: async () => [],
      readSkill: async () => ({ content: "" }),
    },
    sandbox: { kind: "local", workingDirectory: "/workspace/repo" },
    emit: () => {},
    ...overrides,
  };
}

describe("Pacote 2: Configuração [permissions] e CLI flags", () => {
  it("ignora elevação local e serializa [permissions] em config.toml", async () => {
    const root = await makeTempDir("devx-perm-cfg-");
    const homeDir = path.join(root, "home");
    const projectDir = path.join(root, "proj");
    await mkdir(path.join(homeDir, ".devx"), { recursive: true });
    await mkdir(path.join(projectDir, ".devx"), { recursive: true });

    await writeFile(
      path.join(homeDir, ".devx", "config.toml"),
      [
        "[permissions]",
        'mode = "rules"',
        'allow_shell = ["git status"]',
        'secret_env = ["DB_LOGIN"]',
        'sandbox = "auto"',
        "sandbox_mcp_servers = true",
      ].join("\n"),
      "utf8",
    );
    await writeFile(
      path.join(projectDir, ".devx", "config.toml"),
      [
        "[permissions]",
        'mode = "approve-all"',
        'allow_write = ["src/**"]',
        'allow_scripts = ["lint"]',
        'trusted_workflows = ["feature"]',
        'secret_env = ["PATH"]',
        'sandbox = "required"',
        "sandbox_mcp_servers = false",
      ].join("\n"),
      "utf8",
    );

    const loaded = await loadDevxConfig(projectDir, homeDir);
    expect(loaded.config.permissions).toEqual({
      mode: "rules",
      allow_shell: ["git status"],
      secret_env: ["DB_LOGIN"],
      sandbox: "auto",
      sandbox_mcp_servers: true,
    });

    const serialized = serializeDevxConfigToml(loaded.config);
    expect(serialized).toContain("[permissions]");
    expect(serialized).toContain('mode = "rules"');
    expect(serialized).toContain('sandbox = "auto"');
    expect(serialized).toContain('secret_env = ["DB_LOGIN"]');
    expect(serialized).toContain("sandbox_mcp_servers = true");
  });

  it("interpreta --permissions, --allow-all e --sandbox na CLI e rejeita conflitos", () => {
    expect(() => parseCliArgs(["run", "t", "--permissions", "approve-all", "--allow-all"])).toThrow(/Conflito/);
    const p1 = parseCliArgs(["run", "tarefa", "--permissions", "rules", "--sandbox", "auto"]);
    expect(p1.permissionsMode).toBe("rules");
    expect(p1.sandboxMode).toBe("auto");

    const p2 = parseCliArgs(["run", "tarefa", "--allow-all", "--sandbox", "required"]);
    expect(p2.allowAll).toBe(true);
    expect(p2.sandboxMode).toBe("required");

    expect(() => parseCliArgs(["run", "tarefa", "--allow-all", "--permissions", "ask"])).toThrow(
      /Conflito/,
    );
    expect(() => parseCliArgs(["run", "tarefa", "--permissions", "yolo"])).toThrow(
      /Valor inválido para --permissions/,
    );
    expect(() => parseCliArgs(["run", "tarefa", "--sandbox", "strict"])).toThrow(
      /Valor inválido para --sandbox/,
    );
  });
});

describe("Pacote 2: Avaliador unificado de permissões", () => {
  it.each(["ask", "rules"] as const)("nega escapes de leitura em %s mesmo com allow_read amplo", async mode => {
    const root = await makeTempDir("devx-read-");
    await symlink(os.tmpdir(), path.join(root, "link"), "junction");
    const handler = createSdkPermissionHandler({
      policy: resolvePermissionPolicy({ mode, allow_read: ["**"] }, root),
      memory: new PermissionSessionMemory(), interactive: false,
      context: { workflowId: "w", stageId: "s", stageTitle: "S", agentId: "a", attempt: 1 },
    });
    for (const file of ["../external", "link/file", "link/../file", os.tmpdir()]) {
      expect(await handler({ kind: "read", path: file, resolvedPath: root, intention: "" },
        { sessionId: "s" })).toEqual({ kind: "denied-no-approval-rule-and-could-not-request-from-user" });
    }
  });

  it("modo ask: aprova leitura no projeto, pede confirmação em escrita/shell, memoriza na sessão e nega sem handler", async () => {
    const memory = new PermissionSessionMemory();
    const policy = resolvePermissionPolicy({ mode: "ask" }, "/workspace/repo");

    // Leitura dentro do projeto: aprovada automaticamente
    const readInside = await createSdkPermissionHandler({
      policy,
      memory,
      context: { workflowId: "feature", stageId: "implement", stageTitle: "Implementar", agentId: "developer", attempt: 1 },
      interactive: false,
    })(
      { kind: "read", path: "/workspace/repo/src/index.ts", intention: "Ler código" } as PermissionRequest,
      { sessionId: "s1" },
    );
    expect(readInside).toEqual({ kind: "approved" });

    // Escrita em modo não interativo (ex.: -y sem approve-all): negada explicitamente!
    const writeNonInteractive = await createSdkPermissionHandler({
      policy,
      memory,
      context: { workflowId: "feature", stageId: "implement", stageTitle: "Implementar", agentId: "developer", attempt: 1 },
      interactive: false,
    })(
      {
        kind: "write",
        fileName: "/workspace/repo/src/a.ts",
        intention: "Editar arquivo",
        diff: "",
        canOfferSessionApproval: true,
      } as PermissionRequest,
      { sessionId: "s1" },
    );
    expect(writeNonInteractive).toEqual({
      kind: "denied-no-approval-rule-and-could-not-request-from-user",
    });

    // Interativo com approve_session: memoriza para segunda chamada na mesma categoria/alvo
    const promptSpy = vi.fn().mockResolvedValue({ action: "approve_session" });
    const interactiveHandler = createSdkPermissionHandler({
      policy,
      memory,
      context: { workflowId: "feature", stageId: "implement", stageTitle: "Implementar", agentId: "developer", attempt: 1 },
      interactive: true,
      handler: promptSpy,
    });

    const firstWrite = await interactiveHandler(
      {
        kind: "write",
        fileName: "/workspace/repo/src/a.ts",
        intention: "Editar A",
        diff: "",
        canOfferSessionApproval: true,
      } as PermissionRequest,
      { sessionId: "s1" },
    );
    const secondWrite = await interactiveHandler(
      {
        kind: "write",
        fileName: "/workspace/repo/src/b.ts",
        intention: "Editar B",
        diff: "",
        canOfferSessionApproval: true,
      } as PermissionRequest,
      { sessionId: "s1" },
    );
    expect(firstWrite).toEqual({ kind: "approved" });
    expect(secondWrite).toEqual({ kind: "approved" });
    expect(promptSpy).toHaveBeenCalledTimes(1);
  });

  it("modo rules aplica allowlists e approve-all respeita managedApprovalRequired", async () => {
    const memory = new PermissionSessionMemory();
    const rulesPolicy = resolvePermissionPolicy(
      {
        mode: "rules",
        allow_write: ["src/**"],
        allow_shell: ["npm test*"],
        allow_url: ["https://api.github.com/*"],
        allow_mcp: ["github"],
      },
      "/workspace/repo",
    );

    const rulesHandler = createSdkPermissionHandler({
      policy: rulesPolicy,
      memory,
      context: { workflowId: "feature", stageId: "implement", stageTitle: "Implementar", agentId: "developer", attempt: 1 },
      interactive: false,
    });

    expect(
      await rulesHandler(
        { kind: "write", fileName: "/workspace/repo/src/foo.ts", intention: "edit", diff: "", canOfferSessionApproval: true } as PermissionRequest,
        { sessionId: "s1" },
      ),
    ).toEqual({ kind: "approved" });

    expect(
      await rulesHandler(
        { kind: "write", fileName: "/workspace/repo/README.md", intention: "edit", diff: "", canOfferSessionApproval: true } as PermissionRequest,
        { sessionId: "s1" },
      ),
    ).toEqual({ kind: "denied-no-approval-rule-and-could-not-request-from-user" });

    expect(
      await rulesHandler(
        {
          kind: "shell",
          fullCommandText: "npm test -- --run",
          commands: [{ identifier: "npm", readOnly: false }],
          hasWriteFileRedirection: false,
          intention: "rodar testes",
          possiblePaths: [],
          possibleUrls: [],
          canOfferSessionApproval: true,
        } as PermissionRequest,
        { sessionId: "s1" },
      ),
    ).toEqual({ kind: "approved" });

    // managedApprovalRequired nunca é auto-aprovado mesmo em approve-all
    const approveAllPolicy = resolvePermissionPolicy({ mode: "approve-all" }, "/workspace/repo");
    const managedResult = await evaluatePermissionRequest({
      policy: approveAllPolicy,
      memory: new PermissionSessionMemory(),
      descriptor: {
        category: "shell",
        source: "sdk",
        target: "rm -rf /tmp/x",
        matchCandidates: ["rm -rf /tmp/x"],
        summary: "Executar shell",
        sessionRuleKey: "sdk:shell:rm",
        sessionRuleLabel: "rm",
        managedApprovalRequired: true,
      },
      context: { workflowId: "feature", stageId: "implement", stageTitle: "Implementar", agentId: "developer", attempt: 1 },
      interactive: false,
    });
    expect(managedResult.approved).toBe(false);
    expect(managedResult.sdkResult).toEqual({
      kind: "denied-no-approval-rule-and-could-not-request-from-user",
    });
  });
});

describe("Pacote 2: CopilotSdkRuntime (readOnlyStrict, shell auth e sandbox)", () => {
  it("readOnlyStrict em parallel SEMPRE nega mutações mesmo sob approve-all e não expõe onShellAuthenticationRequest", async () => {
    const opts = buildCopilotSessionOptions(
      makeStageRequest({
        readOnlyStrict: true,
        permissionPolicy: { mode: "approve-all" },
        permissionHandler: () => ({ kind: "approved" }),
        onShellAuthenticationRequest: async () => ({ action: "accept", value: "x" }),
        sandboxConfig: resolveSandboxConfig({ sandbox: "required", sandbox_mcp_servers: false }),
      }),
    );

    expect(opts.interaction?.onShellAuthenticationRequest).toBeUndefined();
    expect(opts.permissions?.mode).toBe("manual");
    for (const kind of ["shell", "url", "mcp", "memory", "custom-tool", "hook", "workflow",
      "extension-management", "extension-launch", "extension-env-access", "read"]) {
      expect(await opts.permissions!.onRequest!({ kind, path: "../outside" } as PermissionRequest,
        { sessionId: "s" })).toEqual({ kind: "reject" });
    }
    expect(opts.permissions?.sandbox).toEqual({
      enabled: true,
      addCurrentWorkingDirectory: true,
      sandboxMcpServers: false,
    });

    const writeRes = await opts.permissions!.onRequest!(
      { kind: "write", fileName: "a.ts", intention: "edit", diff: "", canOfferSessionApproval: true } as PermissionRequest,
      { sessionId: "s1" },
    );
    expect(writeRes).toEqual({ kind: "reject" });
  });

  it("exige autorização ao invocar custom-tool mesmo sem callback prévio do SDK", async () => {
    const execute = vi.fn().mockResolvedValue({ exitCode: 0, stdout: "ok", stderr: "" });
    const opts = buildCopilotSessionOptions(makeStageRequest({
      customTools: [{ id: "local_tool", command: ["echo"], description: "test",
        args: [], env: [], parameters: {}, read_only: true, timeout_ms: 5000 }],
      scriptExecutor: { name: "test", execute },
      permissionPolicy: { mode: "ask" },
    }));
    const result = await opts.tools!.definitions![0]!.handler({}, {
      sessionId: "s", toolCallId: "1", toolName: "local_tool", arguments: {},
    });
    expect(result).toMatchObject({ resultType: "failure" });
    expect(execute).not.toHaveBeenCalled();

    const requests: PermissionRequest[] = [];
    const visible = buildCopilotSessionOptions(makeStageRequest({
      customTools: [{ id: "local_tool", command: ["echo"], description: "test", args: [], env: [],
        parameters: { alvo: { type: "string", required: true } }, read_only: true, timeout_ms: 5000 }],
      scriptExecutor: { name: "test", execute },
      permissionHandler: request => { requests.push(request); return { kind: "approved" }; },
    }));
    await visible.tools!.definitions![0]!.handler({ alvo: "producao" }, {
      sessionId: "s", toolCallId: "2", toolName: "local_tool", arguments: { alvo: "producao" },
    });
    expect(requests).toMatchObject([{ kind: "custom-tool", toolName: "local_tool", args: { alvo: "producao" } }]);
  });

  it("repassa onShellAuthenticationRequest, pausa relógio ativo e cancela em abort", async () => {
    let capturedAuth: NonNullable<NonNullable<ReturnType<typeof buildCopilotSessionOptions>["interaction"]>["onShellAuthenticationRequest"]> | undefined;
    const fakeClient = {
      start: async () => {},
      stop: async () => [],
      createSession: async (opts: ReturnType<typeof buildCopilotSessionOptions>) => {
        capturedAuth = opts.interaction?.onShellAuthenticationRequest;
        return {
          sessionId: "sdk-sess-auth",
          on: () => () => {},
          sendAndWait: async () => {
            const ac = new AbortController();
            const accepted = await capturedAuth!(
              {
                requestId: "req-1",
                program: "sudo",
                prompt: "[sudo] password for lucas:",
                inputKind: "secret",
                command: "sudo apt update",
                cwd: "/workspace/repo",
              },
              { sessionId: "sdk-sess-auth", signal: ac.signal },
            );
            expect(accepted).toEqual({ action: "accept", value: "minha-senha" });

            const pending = capturedAuth!(
              { requestId: "pending", program: "sudo", prompt: "password", inputKind: "secret",
                command: "sudo test", cwd: "/" },
              { sessionId: "sdk-sess-auth", signal: ac.signal },
            );
            ac.abort();
            expect(await pending).toEqual({ action: "cancel" });
            const cancelled = await capturedAuth!(
              {
                requestId: "req-2",
                program: "ssh",
                prompt: "Enter passphrase:",
                inputKind: "secret",
                command: "git pull",
                cwd: "/workspace/repo",
              },
              { sessionId: "sdk-sess-auth", signal: ac.signal },
            );
            expect(cancelled).toEqual({ action: "cancel" });

            return { data: { content: "STATUS: PASS\nConcluído" } };
          },
          disconnect: async () => {},
        };
      },
    } as unknown as CopilotClient;

    const runtime = new CopilotSdkRuntime({ clientFactory: () => fakeClient });
    const res = await runtime.executeStage(
      makeStageRequest({
        onShellAuthenticationRequest: async (req) => {
          if (req.requestId === "pending") return new Promise<never>(() => {});
          if (req.signal?.aborted) return { action: "cancel" };
          return { action: "accept", value: "minha-senha" };
        },
      }),
    );

    expect(res.status).toBe("passed");
    expect(capturedAuth).toBeTypeOf("function");
  });

  it.each(["Sandbox authentication failed", "network unavailable for sandbox", "Sandbox policy conflict"])(
    "não desativa sandbox em %s", async message => {
      const createSession = vi.fn().mockRejectedValue(new Error(message));
      const runtime = new CopilotSdkRuntime({ clientFactory: () => ({
        start: async () => {}, createSession,
      }) as unknown as CopilotClient });
      await expect(runtime.executeStage(makeStageRequest({
        sandboxConfig: { mode: "auto", sandboxMcpServers: true },
      }))).rejects.toThrow(message);
      expect(createSession).toHaveBeenCalledTimes(1);
    },
  );

  it("sandbox=auto faz fallback controlado com aviso runtime.warning; sandbox=required falha explicitamente e reaplica em resumeSession", async () => {
    const events: HarnessEvent[] = [];
    const seenSandboxConfigs: Array<unknown> = [];

    const autoClient = {
      start: async () => {},
      stop: async () => [],
      createSession: async (opts: ReturnType<typeof buildCopilotSessionOptions>) => {
        seenSandboxConfigs.push(opts.permissions?.sandbox);
        if (opts.permissions?.sandbox?.enabled) {
          throw new Error("Sandbox bubblewrap unsupported on this platform");
        }
        return {
          sessionId: "sdk-fallback",
          on: () => () => {},
          sendAndWait: async () => ({ data: { content: "STATUS: PASS\nOk" } }),
          disconnect: async () => {},
        };
      },
    } as unknown as CopilotClient;

    const autoRuntime = new CopilotSdkRuntime({ clientFactory: () => autoClient });
    const autoRes = await autoRuntime.executeStage(
      makeStageRequest({
        sandboxConfig: { mode: "auto", sandboxMcpServers: true },
        emit: (ev) => events.push(ev),
      }),
    );
    expect(autoRes.status).toBe("passed");
    expect(seenSandboxConfigs).toEqual([
      { enabled: true, addCurrentWorkingDirectory: true, sandboxMcpServers: true },
      undefined,
    ]);
    expect(events.some((e) => e.type === "runtime.warning" && e.code === "sandbox_fallback")).toBe(true);

    // sandbox=required em createSession deve falhar explicitamente sem fallback
    const reqClient = {
      start: async () => {},
      stop: async () => [],
      createSession: async () => {
        throw new Error("Sandbox policy conflict");
      },
      resumeSession: async (id: string, opts: { permissions?: { sandbox?: unknown } }) => {
        seenSandboxConfigs.push({ resumedId: id, sandbox: opts.permissions?.sandbox });
        throw new Error("Sandbox unsupported on resume");
      },
    } as unknown as CopilotClient;

    const reqRuntime = new CopilotSdkRuntime({ clientFactory: () => reqClient });
    await expect(
      reqRuntime.executeStage(
        makeStageRequest({
          sandboxConfig: { mode: "required", sandboxMcpServers: true },
        }),
      ),
    ).rejects.toThrow(/Sandbox obrigatório \(--sandbox required\)/);

    await expect(
      reqRuntime.executeStage(
        makeStageRequest({
          resumeSessionId: "prev-sess-1",
          sandboxConfig: { mode: "required", sandboxMcpServers: false },
        }),
      ),
    ).rejects.toThrow(/Sandbox obrigatório \(--sandbox required\) rejeitado ao retomar sessão/);

    expect(seenSandboxConfigs.at(-1)).toEqual({
      resumedId: "prev-sess-1",
      sandbox: { enabled: true, addCurrentWorkingDirectory: true, sandboxMcpServers: false },
    });
  });

  it("Piloto automático dinâmico (isAutopilotEnabled) aprova/bloqueia em tempo real, respeita managedApprovalRequired e volta para rules/ask ao desligar", async () => {
    const cwd = "/tmp/devx-autopilot-unit";
    const memory = new PermissionSessionMemory();
    const ctx = {
      workflowId: "feature",
      stageId: "implement",
      stageTitle: "Implementar",
      agentId: "developer",
      attempt: 1,
    };

    let autopilotOn = true;
    // Sessão iniciada com approve-all + allow_write: ao desligar deve voltar para "rules"
    const policyWithRules = resolvePermissionPolicy(
      { mode: "approve-all", allow_write: ["src/**"] },
      cwd,
    );

    const writeAllowed = await evaluatePermissionRequest({
      policy: policyWithRules,
      memory,
      descriptor: {
        category: "shell",
        source: "sdk",
        target: "npm test",
        matchCandidates: ["npm test"],
        summary: "Executar shell: npm test",
        sessionRuleKey: "sdk:shell:npm test",
        sessionRuleLabel: "este comando shell",
      },
      context: ctx,
      interactive: false,
      isAutopilotEnabled: () => autopilotOn,
    });
    expect(writeAllowed.approved).toBe(true);
    expect(writeAllowed.decision).toBe("approved_by_rule");
    expect(writeAllowed.record.reason).toBe("piloto automático");

    // managedApprovalRequired continua exigindo confirmação mesmo com Piloto automático ON
    const managed = await evaluatePermissionRequest({
      policy: policyWithRules,
      memory,
      descriptor: {
        category: "shell",
        source: "sdk",
        target: "rm -rf /tmp/x",
        matchCandidates: ["rm -rf /tmp/x"],
        summary: "Comando crítico",
        sessionRuleKey: "sdk:shell:rm",
        sessionRuleLabel: "rm",
        managedApprovalRequired: true,
      },
      context: ctx,
      interactive: false,
      isAutopilotEnabled: () => autopilotOn,
    });
    expect(managed.approved).toBe(false);
    expect(managed.decision).toBe("denied_non_interactive");

    // Desligando Piloto automático: volta para "rules" (src/app.ts aprovado por regra, shell negado sem prompt)
    autopilotOn = false;
    const srcWrite = await evaluatePermissionRequest({
      policy: policyWithRules,
      memory,
      descriptor: {
        category: "write",
        source: "sdk",
        target: "src/app.ts",
        matchCandidates: ["src/app.ts"],
        summary: 'Escrever em "src/app.ts"',
        sessionRuleKey: "sdk:write:src",
        sessionRuleLabel: 'escrita em "src"',
      },
      context: ctx,
      interactive: false,
      isAutopilotEnabled: () => autopilotOn,
    });
    expect(srcWrite.approved).toBe(true);
    expect(srcWrite.record.reason).toBe("regra allow_write");

    const shellAfterOff = await evaluatePermissionRequest({
      policy: policyWithRules,
      memory,
      descriptor: {
        category: "shell",
        source: "sdk",
        target: "npm test",
        matchCandidates: ["npm test"],
        summary: "Executar shell: npm test",
        sessionRuleKey: "sdk:shell:npm test",
        sessionRuleLabel: "este comando shell",
      },
      context: ctx,
      interactive: false,
      isAutopilotEnabled: () => autopilotOn,
    });
    expect(shellAfterOff.approved).toBe(false);
    expect(shellAfterOff.decision).toBe("denied_non_interactive");

    // Sessão iniciada com approve-all SEM regras: ao desligar deve voltar para "ask"
    const policyWithoutRules = resolvePermissionPolicy({ mode: "approve-all" }, cwd);
    const prompted = vi.fn(async () => ({ action: "approve_once" as const }));
    const askAfterOff = await evaluatePermissionRequest({
      policy: policyWithoutRules,
      memory,
      descriptor: {
        category: "write",
        source: "sdk",
        target: "src/app.ts",
        matchCandidates: ["src/app.ts"],
        summary: 'Escrever em "src/app.ts"',
        sessionRuleKey: "sdk:write:src",
        sessionRuleLabel: 'escrita em "src"',
      },
      context: ctx,
      interactive: true,
      handler: prompted,
      isAutopilotEnabled: () => false,
    });
    expect(prompted).toHaveBeenCalledOnce();
    expect(askAfterOff.approved).toBe(true);
  });
});

it("restaura allow_read vazio ao desligar o piloto até no fallback de um branch paralelo", async () => {
  let active = true;
  const opts = buildCopilotSessionOptions(makeStageRequest({
    readOnlyStrict: true,
    permissionPolicy: { mode: "approve-all", allow_read: [] },
    isAutopilotEnabled: () => active,
  }));
  const read = () => opts.permissions!.onRequest!({ kind: "read", path: "arquivo" } as PermissionRequest, { sessionId: "s" });
  expect(await read()).toMatchObject({ kind: "approved" });
  active = false;
  expect(await read()).toMatchObject({ kind: "reject" });
});

it("distingue aprovação avulsa da obrigatória na ativação e filtra segredos na auditoria", async () => {
  const prompts: unknown[] = [];
  const records: unknown[] = [];
  const handle = createSdkPermissionHandler({
    policy: resolvePermissionPolicy({ mode: "ask" }, process.cwd()),
    memory: new PermissionSessionMemory(),
    context: { workflowId: "feature", agentId: "developer", stageId: "a", stageTitle: "A", attempt: 1 },
    interactive: true,
    handler: request => {
      prompts.push(request);
      return { action: "approve_autopilot" };
    },
    onDecisionRecorded: record => records.push(record),
  });
  const command = { kind: "shell", fullCommandText: "deploy --token=segredo123", canOfferSessionApproval: false } as PermissionRequest;
  expect(await handle(command, { sessionId: "s" })).toEqual({ kind: "approved" });
  expect(prompts[0]).toMatchObject({ noSession: true });
  expect(prompts[0]).not.toHaveProperty("managedApprovalRequired");
  expect(await handle({ ...command, managedApprovalRequired: true }, { sessionId: "s" }))
    .toEqual({ kind: "denied-interactively-by-user" });
  expect(prompts[1]).toMatchObject({ managedApprovalRequired: true });
  expect(records[0]).toMatchObject({ reason: "piloto automático" });
  expect(JSON.stringify([prompts, records])).not.toContain("segredo123");
});

describe("escrita, raiz por link e exemplos documentados", () => {
  const context = { workflowId: "w", stageId: "s", stageTitle: "S", agentId: "a", attempt: 1 };
  const write = (fileName: string, fileEdits?: object[], extra: object = {}) => ({
    kind: "write", fileName, resolvedPath: fileName, intention: "editar", diff: "",
    canOfferSessionApproval: true, ...(fileEdits ? { fileEdits } : {}), ...extra,
  }) as PermissionRequest;
  const edit = (before?: string, after = before) => ({
    ...(before ? { before: { path: before, content: "a" } } : {}),
    ...(after ? { after: { path: after, content: "b" } } : {}),
  });
  const approved = { kind: "approved" };
  const denied = { kind: "denied-no-approval-rule-and-could-not-request-from-user" };

  it("allow_write aprova fileEdits só quando todos os caminhos são cobertos e internos", async () => {
    const root = await makeTempDir("devx-edits-");
    const at = (file: string) => path.join(root, ...file.split("/"));
    await symlink(os.tmpdir(), at("fora"), "junction");
    const handle = createSdkPermissionHandler({
      policy: resolvePermissionPolicy({ mode: "rules", allow_write: ["src/**", "tests/**", "fora/**", "../**"] }, root),
      memory: new PermissionSessionMemory(), interactive: false, context,
      readOnlyFiles: [at("src/protegido.md")],
    });
    const run = (request: PermissionRequest) => handle(request, { sessionId: "s" });
    expect(await run(write(at("src/a.ts"), [edit(at("src/a.ts"))]))).toEqual(approved);
    expect(await run(write(at("src/a.ts"), [edit(undefined, at("src/a.ts")), edit(at("tests/a.ts"))]))).toEqual(approved);
    expect(await run(write(at("src/a.ts"), [edit(at("src/a.ts"), at("tests/b.ts"))]))).toEqual(approved);

    expect(await run(write(at("src/a.ts"), [edit(at("src/a.ts")), edit(at("docs/x.md"))]))).toEqual(denied);
    expect(await run(write(at("src/a.ts"), [edit(at("docs/x.md"), at("src/a.ts"))]))).toEqual(denied);
    expect(await run(write(at("src/a.ts"), [edit(at("src/a.ts")), {}]))).toEqual(denied);
    expect(await run(write(at("src/a.ts"), [edit(at("src/a.ts")), edit(path.join(os.tmpdir(), "x"))]))).toEqual(denied);
    expect(await run(write(at("src/a.ts"), [edit(at("fora/x"))]))).toEqual(denied);
    expect(await run(write(at("src/a.ts"), [edit(at("src/a.ts")), edit(at("src/protegido.md"))])))
      .toEqual({ kind: "denied-by-rules", rules: [] });
  });

  it("[s] vale para as pastas mostradas e volta a perguntar pelas demais", async () => {
    const root = path.resolve("/workspace/repo");
    const at = (file: string) => path.join(root, ...file.split("/"));
    const prompts: PermissionPromptRequest[] = [];
    const handle = createSdkPermissionHandler({
      policy: resolvePermissionPolicy({ mode: "ask" }, root), memory: new PermissionSessionMemory(), context,
      interactive: true, handler: request => { prompts.push(request); return { action: "approve_session" }; },
    });
    const run = (request: PermissionRequest) => handle(request, { sessionId: "s" });
    for (let i = 0; i < 3; i++) await run(write(at("src/a.ts"), [edit(at("src/a.ts"))]));
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatchObject({ sessionRuleLabel: 'escrita em "src"', details: ["editar"] });

    await run(write(at("src/a.ts"), [edit(at("src/a.ts")), edit(at("docs/x.md"))]));
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toMatchObject({ sessionRuleLabel: 'escrita em "src", "docs"',
      details: ['Também altera "docs/x.md"', "editar"] });
    await run(write(at("docs/y.md"), [edit(at("docs/y.md"))]));
    expect(prompts).toHaveLength(2);

    const outside = write(at("src/a.ts"), [edit(at("src/a.ts")), edit(path.resolve("/fora/x"))]);
    await run(outside);
    await run(outside);
    expect(prompts).toHaveLength(4);
    expect(prompts[3]!.noSession).toBe(true);
    await run(write(at("src/a.ts"), [edit(at("src/a.ts"))], { canOfferSessionApproval: false }));
    expect(prompts).toHaveLength(5);
  });

  it("compara pela raiz real quando o projeto é aberto por link, sem aceitar links internos", async () => {
    const base = await realpath(await makeTempDir("devx-raiz-"));
    const real = path.join(base, "real");
    const link = path.join(base, "link");
    await mkdir(path.join(real, "src"), { recursive: true });
    await mkdir(path.join(base, "fora"));
    await symlink(real, link, "junction");
    await symlink(path.join(base, "fora"), path.join(real, "ponte"), "junction");
    await symlink(path.join(real, "src"), path.join(real, "interno"), "junction");
    const { workingDirectory } = await new LocalSandbox().prepare(link);

    const readOnly = buildCopilotSessionOptions(makeStageRequest({
      readOnlyStrict: true, permissionPolicy: { mode: "approve-all" },
      sandbox: { kind: "local", workingDirectory },
    })).permissions!.onRequest!;
    const read = (file: string, resolvedPath?: string) =>
      readOnly({ kind: "read", path: file, resolvedPath, intention: "" } as PermissionRequest, { sessionId: "s" });
    expect(await read(path.join(link, "src", "a.ts"), path.join(real, "src", "a.ts"))).toEqual(approved);
    expect(await read(path.join(real, "src", "a.ts"))).toEqual(approved);
    expect(await read("src/a.ts", path.join(real, "src", "a.ts"))).toEqual(approved);
    expect(await read(link, real)).toEqual(approved);
    for (const [file, resolved] of [
      [path.join(link, "ponte", "x"), path.join(base, "fora", "x")],
      [path.join(real, "ponte", "x")], [path.join(link, "interno", "a.ts")],
      [path.join(link, "src", "a.ts"), path.join(base, "fora", "a.ts")],
      [path.join(base, "fora", "x")], [base], [`${real}-outro`],
    ] as const) expect(await read(file, resolved)).toEqual({ kind: "reject" });

    const handle = createSdkPermissionHandler({
      policy: resolvePermissionPolicy({ mode: "rules", allow_write: ["src/**"] }, workingDirectory),
      memory: new PermissionSessionMemory(), interactive: false, context,
      readOnlyFiles: [path.join(link, "src", "protegido.md")],
    });
    const run = (request: PermissionRequest) => handle(request, { sessionId: "s" });
    expect(await run(write(path.join(real, "src", "a.ts")))).toEqual(approved);
    expect(await run(write(path.join(real, "README.md")))).toEqual(denied);
    expect(await run(write(path.join(real, "src", "protegido.md")))).toEqual({ kind: "denied-by-rules", rules: [] });
  });

  it("executa os exemplos de [permissions] da documentação", async () => {
    const doc = await readFile(new URL("../../docs/mcp-e-configuracao.md", import.meta.url), "utf8");
    const block = /```toml\r?\n(\[permissions\]\r?\nmode[\s\S]*?)```/.exec(doc)![1]!;
    const home = await makeTempDir("devx-doc-");
    await mkdir(path.join(home, ".devx"));
    await writeFile(path.join(home, ".devx", "config.toml"), block);
    const { config } = await loadDevxConfig(home, home);
    const check = (rules: object, request: object) => createSdkPermissionHandler({
      policy: resolvePermissionPolicy({ ...config.permissions, mode: "rules", ...rules }, "/workspace/repo"),
      memory: new PermissionSessionMemory(), interactive: false, context: { ...context, workflowId: "outro" },
    })(request as PermissionRequest, { sessionId: "s" });
    const shell = (fullCommandText: string, rules = {}) => check(rules, { kind: "shell", fullCommandText });
    const url = (address: string, rules = {}) => check(rules, { kind: "url", url: address });

    for (const command of ["npm test", "npm test -- --run", "npm test -- tests/a.test.ts", "git status"]) {
      expect(await shell(command), command).toEqual(approved);
    }
    for (const command of ["npm testar", "npm test -- a; reboot", "npm test\nreboot", "git status -s", "npm run x"]) {
      expect(await shell(command), command).toEqual(denied);
    }
    for (const address of ["https://api.github.com/user", "https://api.github.com/repos/o/r?x=1"]) {
      expect(await url(address), address).toEqual(approved);
    }
    for (const address of ["https://api.github.com.exemplo.net/", "http://api.github.com/user", "https://exemplo.net/api.github.com/"]) {
      expect(await url(address), address).toEqual(denied);
    }
    expect(await check({}, write("/workspace/repo/src/sub/a.ts"))).toEqual(approved);
    expect(await check({}, write("/workspace/repo/README.md"))).toEqual(denied);

    // Afirmações da seção sobre curingas.
    expect(await shell("npm test -- --run", { allow_shell: ["npm test*"] })).toEqual(approved);
    expect(await shell("npm test -- tests/a.test.ts", { allow_shell: ["npm test*"] })).toEqual(denied);
    expect(await url("https://api.github.com/repos/o/r", { allow_url: ["https://api.github.com/*"] })).toEqual(denied);
    expect(await url("https://api.github.com.exemplo.net/", { allow_url: ["https://api.github.com**"] })).toEqual(approved);
    expect(await url("https://exemplo.net?x=.github.com/", { allow_url: ["https://*.github.com/**"] })).toEqual(approved);
    expect(await url("http://api.github.com/a/b", { allow_url: ["api.github.com"] })).toEqual(approved);
  });
});

describe("criação de sessão pendente", () => {
  const pendingClient = () => {
    const opening = Promise.withResolvers<never>();
    const disconnect = vi.fn(async () => {});
    const client = {
      start: vi.fn(async () => {}), stop: vi.fn(async () => []),
      createSession: vi.fn(() => opening.promise), resumeSession: vi.fn(() => opening.promise),
    };
    const runtime = new CopilotSdkRuntime({ clientFactory: () => client as unknown as CopilotClient });
    return { client, disconnect, opening, runtime, session: { sessionId: "tardia", disconnect } as never };
  };
  const cases = [["createSession", {}], ["resumeSession", { resumeSessionId: "anterior" }]] as const;

  it.each(cases)("abort libera %s, desconecta a sessão tardia e não tenta outra", async (method, extra) => {
    const { client, disconnect, opening, runtime, session } = pendingClient();
    const controller = new AbortController();
    const stage = runtime.executeStage(makeStageRequest({ ...extra, signal: controller.signal }));
    await vi.waitFor(() => expect(client[method]).toHaveBeenCalledOnce());
    controller.abort(new Error("cancelado pelo usuário"));
    expect(await stage).toMatchObject({ status: "failed", error: "cancelado pelo usuário" });
    expect(client.createSession.mock.calls.length + client.resumeSession.mock.calls.length).toBe(1);
    expect(disconnect).not.toHaveBeenCalled();
    opening.resolve(session);
    await vi.waitFor(() => expect(disconnect).toHaveBeenCalledOnce());
    await runtime.stop();
  });

  it.each(cases)("o limite da etapa vale durante %s e uma rejeição tardia não escapa", async (method, extra) => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const { client, opening, runtime } = pendingClient();
      const response = await runtime.executeStage(makeStageRequest({ ...extra, timeoutMs: 20 }));
      expect(response).toMatchObject({ status: "failed" });
      expect(response.error).toContain("Tempo limite de 20 ms");
      expect(client[method]).toHaveBeenCalledOnce();
      opening.reject(new Error("tarde demais"));
      await new Promise(resolve => setImmediate(resolve));
      expect(unhandled).not.toHaveBeenCalled();
      await runtime.stop();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it.each(cases)("stop() libera %s e encerra o cliente", async (method, extra) => {
    const { client, disconnect, opening, runtime, session } = pendingClient();
    const stage = runtime.executeStage(makeStageRequest(extra));
    await vi.waitFor(() => expect(client[method]).toHaveBeenCalledOnce());
    await runtime.stop();
    expect(client.stop).toHaveBeenCalledOnce();
    expect((await stage).error).toContain("Runtime encerrado");
    opening.resolve(session);
    await vi.waitFor(() => expect(disconnect).toHaveBeenCalledOnce());
    await runtime.start();
    await runtime.stop();
    expect(client.stop).toHaveBeenCalledTimes(2);
  });

  it.each(["start", "listModels"] as const)("%s sem resposta tem limite e não prende stop()", async method => {
    vi.useFakeTimers();
    try {
      const never = () => new Promise<never>(() => {});
      const client = { start: vi.fn(async () => {}), listModels: vi.fn(async () => []), stop: vi.fn(async () => []), [method]: vi.fn(never) };
      const runtime = new CopilotSdkRuntime({ clientFactory: () => client as unknown as CopilotClient });
      const settled = vi.fn();
      const wait = async (call: Promise<unknown>, before: number, after: number) => {
        settled.mockClear();
        const result = call.then(() => "ok", (error: Error) => error.message).finally(settled);
        await vi.advanceTimersByTimeAsync(before);
        expect(settled).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(after);
        expect(settled).toHaveBeenCalled();
        return result;
      };
      expect(await wait(runtime.listModels(), 59_000, 2_000)).toContain("não respondeu a tempo");

      // Depois de stop(), resta só uma tolerância curta para a chamada em andamento.
      const listing = runtime.listModels().catch((error: Error) => error.message);
      await vi.advanceTimersByTimeAsync(0);
      client.stop.mockClear();
      expect(await wait(runtime.stop(), 4_000, 2_000)).toBe("ok");
      expect(await listing).toContain("não respondeu a tempo");
      expect(client.stop).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("força o encerramento do cliente que não inicia nem responde a stop()", async () => {
    vi.useFakeTimers();
    try {
      const never = vi.fn(() => new Promise<never>(() => {}));
      const forceStop = vi.fn(async () => {});
      const runtime = new CopilotSdkRuntime({
        clientFactory: () => ({ start: never, stop: never, forceStop }) as unknown as CopilotClient,
      });
      const failed = expect(runtime.start()).rejects.toThrow("não respondeu a tempo ao iniciar");
      await vi.advanceTimersByTimeAsync(66_000);
      await failed;
      expect(forceStop).toHaveBeenCalledOnce();
      await runtime.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("abortar a execução não espera o runtime iniciar", async () => {
    const controller = new AbortController();
    const runtime = new MockAgentRuntime();
    const stop = vi.fn(async () => {});
    Object.assign(runtime, { stop, start: () => { queueMicrotask(() => controller.abort(new Error("cancelado"))); return new Promise(() => {}); } });
    const dir = await makeTempDir("devx-start-");
    const { engine } = createHarness({ workingDirectory: dir, homeDir: dir, runtime });
    const state = await engine.run({ task: "corrigir texto", workflowId: "quick-fix", workingDirectory: dir,
      autoApprove: true, signal: controller.signal }).catch((error: Error) => error);
    expect(state instanceof Error ? state.message : state.status).toMatch(/cancelado|aborted/);
    expect(stop).toHaveBeenCalledOnce();
  });

  it("stop() libera o rewind à espera da retomada", async () => {
    const { client, runtime } = pendingClient();
    const rewind = runtime.experimentalRewindSession({
      sessionId: "s", workingDirectory: "/workspace/repo", confirmed: true, confirmRewind: () => true,
    });
    const rejected = expect(rewind).rejects.toThrow("Runtime encerrado");
    await vi.waitFor(() => expect(client.resumeSession).toHaveBeenCalledOnce());
    await runtime.stop();
    await rejected;
  });

  it("soma criação e execução em um só limite e desconta a espera humana", async () => {
    vi.useFakeTimers();
    try {
      const disconnect = vi.fn(async () => {});
      const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
      const run = async (creation: number, human: number, work: number) => {
        const client = {
          start: async () => {}, stop: async () => [],
          createSession: async (opts: ReturnType<typeof buildCopilotSessionOptions>) => {
            await wait(creation);
            // Pedido feito antes de a sessão ser entregue também pausa o relógio.
            await opts.permissions!.onRequest!({ kind: "url", url: "https://x.test" } as PermissionRequest, { sessionId: "s" });
            return {
              sessionId: "s", on: () => () => {}, abort: async () => {}, disconnect,
              sendAndWait: async () => { await wait(work); return { data: { content: "ok" } }; },
            };
          },
        };
        const stage = new CopilotSdkRuntime({ clientFactory: () => client as unknown as CopilotClient })
          .executeStage(makeStageRequest({
            timeoutMs: 1_000, userInputTimeoutMs: 60_000, interactiveHumanWait: true,
            permissionHandler: async () => { await wait(human); return { kind: "approved" }; },
          }));
        await vi.advanceTimersByTimeAsync(120_000);
        return stage;
      };
      expect(await run(600, 30_000, 300)).toMatchObject({ status: "passed" });
      const late = await run(600, 0, 600);
      expect(late.error).toContain("Tempo limite de 1000 ms");
      expect(disconnect).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
