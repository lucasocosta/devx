import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createHarness,
  formatSessionDetailCli,
  LocalScriptExecutor,
  RecordReplayRuntime,
  SessionStore,
  type AgentRuntime,
  type StageRunRequest,
  type StageRunResponse,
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

describe("Pacote 2 (Integração): Confiança local, histórico, reuse_session e shell auth sem vazamento", () => {
  it("valida script e hooks sob política ask: nega em -y sem approve-all, aprova com memória de sessão e grava no histórico", async () => {
    const root = await makeTempDir("devx-trust-script-");
    const homeDir = path.join(root, "home");
    const projectDir = path.join(root, "proj");
    await mkdir(path.join(projectDir, ".devx", "workflows"), { recursive: true });

    await writeFile(
      path.join(projectDir, ".devx", "workflows", "script-trust.toml"),
      `
id = "script-trust"
name = "Script Trust"
description = "Testa confiança de script e hook"

[[stages]]
id = "check"
title = "Verificação"
kind = "script"
command = ["node", "-e", "console.log('ok')"]
gate = "none"
[[stages.before]]
name = "pre"
command = ["node", "-e", "console.log('pre-ok')"]
`,
      "utf8",
    );

    const sessionStore = new SessionStore({ homeDir });
    const runtime: AgentRuntime = {
      name: "fake-real",
      executeStage: async () => ({ status: "passed", output: "ok", invokedSkills: [] }),
    };

    const { engine } = createHarness({
      workingDirectory: projectDir,
      workflowDirs: [path.join(projectDir, ".devx", "workflows")],
      homeDir,
      sessionStore,
      runtime,
      scriptExecutor: new LocalScriptExecutor(),
    });

    // 1. Modo ask + autoApprove:true (equivalente a -y sem --allow-all) -> nega explicitamente!
    const deniedState = await engine.run({
      task: "Rodar script",
      workingDirectory: projectDir,
      workflowId: "script-trust",
      autoApprove: true,
    });
    expect(deniedState.status).toBe("failed");
    expect(deniedState.stageResults[0]?.error).toMatch(/modo não interativo/i);

    // 2. Modo ask + permissionHandler -> aprova na sessão e registra no histórico
    const prompts: string[] = [];
    const approvedState = await engine.run({
      task: "Rodar script aprovado",
      workingDirectory: projectDir,
      workflowId: "script-trust",
      permissions: { mode: "ask" },
      permissionHandler: async (req) => {
        prompts.push(`${req.category}:${req.target}`);
        return { action: "approve_session" };
      },
    });
    expect(approvedState.status).toBe("completed");
    expect(prompts.length).toBe(2); // hook before + script stage

    const record = await sessionStore.get(approvedState.runId);
    expect(record?.permissionDecisions?.length).toBe(2);
    const cliDetail = formatSessionDetailCli(record!);
    expect(cliDetail).toContain("Decisões de permissão (2):");
    expect(cliDetail).toContain("aprovada nesta sessão");

    const automatic = await engine.run({
      task: "Autorizar apenas os recursos locais",
      workingDirectory: projectDir,
      workflowId: "script-trust",
      permissions: { mode: "ask" },
      isAutopilotEnabled: () => true,
      permissionHandler: () => ({ action: "abort" }),
    });
    expect(automatic.status).toBe("completed");
    expect((await sessionStore.get(automatic.runId))?.permissionDecisions).toMatchObject([
      { category: "hook", reason: "piloto automático" },
      { category: "script", reason: "piloto automático" },
    ]);

    // 3. Abort no prompt de permissão aborta execução imediatamente
    const abortedState = await engine.run({
      task: "Abortar no prompt",
      workingDirectory: projectDir,
      workflowId: "script-trust",
      permissions: { mode: "ask" },
      permissionHandler: async () => ({ action: "abort" }),
    });
    expect(abortedState.status).toBe("aborted");

    await writeFile(path.join(projectDir, ".devx", "workflows", "abort-after.toml"), `
id = "abort-after"
name = "Abort after"
description = "Abort after hook without retry"
[[stages]]
id = "check"
title = "Check"
kind = "script"
command = ["node", "-e", "console.log('ok')"]
max_attempts = 3
gate = "none"
[[stages.after]]
name = "verify"
command = ["node", "-e", "console.log('after')"]
`);
    const fresh = createHarness({ workingDirectory: projectDir, homeDir, runtime,
      workflowDirs: [path.join(projectDir, ".devx", "workflows")] });
    const result = await fresh.engine.run({
      workingDirectory: projectDir, workflowId: "abort-after", task: "Check",
      permissions: { mode: "rules", allow_scripts: ["check"] },
      permissionHandler: () => ({ action: "abort" }),
    });
    expect(result.status).toBe("aborted");
    expect(result.stageResults).toHaveLength(1);
  });

  it("verifica a confiança do filho mesmo com o pai confiável", async () => {
    const root = await makeTempDir("devx-trust-child-");
    const dir = path.join(root, "workflows");
    await mkdir(dir);
    await writeFile(path.join(dir, "child.toml"), `
id = "child"
name = "Filho"
description = "Executa script"
[[stages]]
id = "check"
title = "Check"
kind = "script"
command = ["node", "-e", "console.log('ok')"]
gate = "none"
`);
    await writeFile(path.join(dir, "parent.toml"), `
id = "parent"
name = "Pai"
description = "Invoca filho"
[[stages]]
id = "child-stage"
title = "Child"
kind = "workflow"
workflow = "child"
gate = "none"
`);
    const { engine } = createHarness({ workingDirectory: root, homeDir: root, workflowDirs: [dir] });
    const run = (trusted_workflows: string[]) => engine.run({
      task: "test", workingDirectory: root, workflowId: "parent", autoApprove: true,
      permissions: { mode: "rules", trusted_workflows },
    });
    const denied = await run(["parent"]);
    expect(denied.status).toBe("failed");
    expect(denied.permissionDecisions?.[0]).toMatchObject({
      workflowId: "child", category: "script", decision: "denied_non_interactive",
    });
    expect((await run(["child"])).status).toBe("completed");
  });

  it("valida MCP sem vazar segredos de env no prompt nem no histórico, e invalida reuse_session ao mudar sandbox", async () => {
    const root = await makeTempDir("devx-trust-mcp-");
    const homeDir = path.join(root, "home");
    const projectDir = path.join(root, "proj");
    await mkdir(path.join(projectDir, ".devx", "workflows"), { recursive: true });
    await mkdir(path.join(projectDir, ".devx", "mcp"), { recursive: true });

    const secretValue = "ghp_SEGREDO_SUPER_CONFIDENCIAL_999";
    process.env.DEVX_TEST_MCP_TOKEN = secretValue;

    try {
      await writeFile(
        path.join(projectDir, ".devx", "mcp", "secure-mcp.toml"),
        `
id = "secure-mcp"
type = "http"
url = "https://mcp.example.com"
[headers]
Authorization = "Bearer \${DEVX_TEST_MCP_TOKEN}"
`,
        "utf8",
      );

      await writeFile(
        path.join(projectDir, ".devx", "workflows", "mcp-reuse.toml"),
        `
id = "mcp-reuse"
name = "MCP Reuse"
description = "Testa MCP e reuse_session"

[[stages]]
id = "work"
title = "Trabalho"
agent = "developer"
mcp_servers = ["secure-mcp"]
reuse_session = true
gate = "none"
prompt_template = "Execute: {{task}}"
`,
        "utf8",
      );

      const seenResumeIds: Array<string | undefined> = [];
      const seenSandboxModes: Array<string | undefined> = [];
      const runtime: AgentRuntime = {
        name: "fake-real",
        executeStage: async (req: StageRunRequest): Promise<StageRunResponse> => {
          await req.permissionHandler!({
            kind: "shell", fullCommandText: "echo " + secretValue, commands: [],
            hasWriteFileRedirection: false, canOfferSessionApproval: true,
            possiblePaths: [], possibleUrls: [], intention: secretValue,
          }, { sessionId: "s" });
          seenResumeIds.push(req.resumeSessionId);
          seenSandboxModes.push(req.sandboxConfig?.mode);
          return {
            status: "passed",
            output: "STATUS: PASS\nFeito",
            invokedSkills: [],
            sdkSessionId: `sdk-sess-${seenResumeIds.length}`,
            sessionDetached: true,
          };
        },
      };

      const sessionStore = new SessionStore({ homeDir });
      const { engine } = createHarness({
        workingDirectory: projectDir,
        workflowDirs: [path.join(projectDir, ".devx", "workflows")],
        mcpDirs: [path.join(projectDir, ".devx", "mcp")],
        homeDir,
        sessionStore,
        runtime,
      });

      const seenPromptText: string[] = [];
      const firstRun = await engine.run({
        task: "Primeira execução",
        workingDirectory: projectDir,
        workflowId: "mcp-reuse",
        permissions: { mode: "ask" },
        sandboxConfig: { mode: "off", sandboxMcpServers: true },
        permissionHandler: async (req) => {
          seenPromptText.push(JSON.stringify(req));
          return { action: "approve_once" };
        },
      });
      expect(firstRun.status).toBe("completed");
      expect(seenPromptText.join("\n")).not.toContain(secretValue);

      const firstRecord = await sessionStore.get(firstRun.runId);
      expect(JSON.stringify(firstRecord)).not.toContain(secretValue);

      // Reexecução com sandboxConfig diferente ("required") NÃO pode reaproveitar a sessão anterior!
      const secondRun = await engine.run({
        task: "Segunda execução com sandbox",
        workingDirectory: projectDir,
        workflowId: "mcp-reuse",
        permissions: { mode: "ask" },
        permissionHandler: () => ({ action: "approve_once" }),
        sandboxConfig: { mode: "required", sandboxMcpServers: true },
        initialReusableSessions: firstRun.reusableSessions,
      });
      expect(secondRun.status).toBe("completed");
      expect(seenResumeIds).toEqual([undefined, undefined]);
      expect(seenSandboxModes).toEqual(["off", "required"]);
    } finally {
      delete process.env.DEVX_TEST_MCP_TOKEN;
    }
  });

  it("serializa permissão, autenticação e ask_user na ordem de chegada e aborta o SDK", async () => {
    const root = await makeTempDir("devx-fifo-");
    const dir = path.join(root, ".devx", "workflows");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "fifo.toml"), `
id = "fifo"
name = "FIFO"
description = "Concurrent requests"
[[stages]]
id = "deploy"
title = "Deploy"
agent = "developer"
ask_user = true
gate = "none"
max_attempts = 3
prompt_template = "Deploy {{task}}"
`);
    const order: string[] = [];
    const runtime: AgentRuntime = {
      name: "fake-real",
      async executeStage(req) {
        const permission = () => req.permissionHandler!(
          { kind: "url", url: "https://example.org", intention: "" }, { sessionId: "s" });
        await Promise.all([
          permission(),
          req.onShellAuthenticationRequest!({ requestId: "1", program: "sudo", prompt: "Password",
            inputKind: "secret", command: "sudo test", cwd: root }),
          req.onUserInputRequest!({ question: "Test?", allowFreeform: true }),
        ]);
        await permission();
        req.signal!.throwIfAborted();
        throw new Error("expected abort");
      },
    };
    const { engine } = createHarness({ workingDirectory: root, homeDir: root, workflowDirs: [dir], runtime });
    const state = await engine.run({
      workingDirectory: root, task: "test", workflowId: "fifo",
      permissionHandler: async () => {
        if (order.length) return { action: "abort" };
        order.push("permission");
        await new Promise(resolve => setTimeout(resolve, 10));
        order.push("resolved");
        return { action: "approve_once" };
      },
      shellAuthHandler: () => { order.push("auth"); return { action: "cancel" }; },
      userInputHandler: () => { order.push("ask"); return { answer: "yes", wasFreeform: true }; },
    });
    expect(order).toEqual(["permission", "resolved", "auth", "ask"]);
    expect(state.status).toBe("aborted");
    expect(state.stageResults).toHaveLength(1);
  });

  it("abre um login MCP por vez e recusa o que ainda estava na fila quando a execução é abortada", async () => {
    const root = await makeTempDir("devx-login-queue-");
    const dir = path.join(root, ".devx", "workflows");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "logins.toml"), `
id = "logins"
name = "Logins"
description = "Concurrent MCP logins"
[[stages]]
id = "deploy"
title = "Deploy"
agent = "developer"
gate = "none"
prompt_template = "Deploy {{task}}"
`);
    const opened: string[] = [];
    const answers: boolean[][] = [];
    const run = new AbortController();
    const login = (request: Parameters<AgentRuntime["executeStage"]>[0], id: string) =>
      request.onMcpLogin!(id, "https://auth.example.org", request.signal!);
    const runtime: AgentRuntime = {
      name: "fake-real",
      async executeStage(request) {
        answers.push(await Promise.all([login(request, "a"), login(request, "b")]));
        answers.push(await Promise.all([login(request, "trava"), login(request, "fila")]));
        return { status: "passed", output: "ok", invokedSkills: [] };
      },
    };
    const { engine } = createHarness({ workingDirectory: root, homeDir: root, workflowDirs: [dir], runtime });
    const running = engine.run({
      workingDirectory: root, task: "test", workflowId: "logins", signal: run.signal,
      mcpLoginHandler: async (id, _origin, signal) => {
        opened.push(`+${id}`);
        if (id === "trava") {
          setTimeout(() => run.abort(), 5);
          return new Promise((resolve) => signal.addEventListener("abort", () => resolve(false), { once: true }));
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
        opened.push(`-${id}`);
        return true;
      },
    });
    await expect(running).rejects.toThrow(/abort/i);
    expect(opened).toEqual(["+a", "-a", "+b", "-b", "+trava"]);
    expect(answers).toEqual([[true, true], [false, false]]);
  });

  it("onShellAuthenticationRequest cancela em -y e NUNCA grava senha em SessionRecord nem em cassette --record", async () => {
    const root = await makeTempDir("devx-shell-auth-rec-");
    const homeDir = path.join(root, "home");
    const projectDir = path.join(root, "proj");
    const cassettePath = path.join(root, "cassette.jsonl");
    await mkdir(path.join(projectDir, ".devx", "workflows"), { recursive: true });

    await writeFile(
      path.join(projectDir, ".devx", "workflows", "auth-flow.toml"),
      `
id = "auth-flow"
name = "Auth Flow"
description = "Testa shell auth"

[[stages]]
id = "deploy"
title = "Deploy"
agent = "developer"
gate = "none"
prompt_template = "Deploy {{task}}"
`,
      "utf8",
    );

    const authResponses: Array<unknown> = [];
    const innerRuntime: AgentRuntime = {
      name: "fake-real",
      executeStage: async (req) => {
        const resp = await req.onShellAuthenticationRequest!({
          requestId: "auth-1",
          program: "sudo",
          prompt: "[sudo] password for lucas:",
          inputKind: "secret",
          command: "sudo systemctl restart app",
          cwd: projectDir,
        });
        authResponses.push(resp);
        const echo = resp.action === "accept" ? resp.value : "";
        req.emit({ type: "agent.message", stageId: req.stageId, agentId: req.agent.id,
          content: echo, timestamp: new Date().toISOString() });
        return {
          status: "passed",
          output: "STATUS: PASS\nDeploy concluído " + echo,
          invokedSkills: [],
        };
      },
    };

    const recordRuntime = new RecordReplayRuntime({
      mode: "record",
      cassettePath,
      innerRuntime,
    });
    const sessionStore = new SessionStore({ homeDir });
    const { engine } = createHarness({
      workingDirectory: projectDir,
      workflowDirs: [path.join(projectDir, ".devx", "workflows")],
      homeDir,
      sessionStore,
      runtime: recordRuntime,
    });

    // 1. Em autoApprove (-y): cancela explicitamente
    const autoRun = await engine.run({
      task: "Deploy CI",
      workingDirectory: projectDir,
      workflowId: "auth-flow",
      autoApprove: true,
      permissions: { mode: "approve-all" },
    });
    expect(autoRun.status).toBe("completed");
    expect(authResponses[0]).toEqual({ action: "cancel" });

    // 2. Com shellAuthHandler retornando senha secreta: nunca gravada no SessionRecord nem no cassette!
    const secretPassword = "SenhaUltraSecreta!@#42";
    const authSpy = vi.fn().mockResolvedValue({ action: "accept", value: secretPassword });
    const interactiveRun = await engine.run({
      task: "Deploy interativo",
      workingDirectory: projectDir,
      workflowId: "auth-flow",
      permissions: { mode: "approve-all" },
      shellAuthHandler: authSpy,
    });
    await recordRuntime.stop();

    expect(interactiveRun.status).toBe("completed");
    expect(authSpy).toHaveBeenCalledTimes(1);
    expect(authResponses[1]).toEqual({ action: "accept", value: secretPassword });

    const savedSession = await sessionStore.get(interactiveRun.runId);
    expect(JSON.stringify(savedSession)).not.toContain(secretPassword);

    const rawCassette = await readFile(cassettePath, "utf8");
    expect(rawCassette).not.toContain(secretPassword);
  });
});
