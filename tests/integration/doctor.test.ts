import { chmod, readFile, readdir, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseCliArgs, runCli } from "../../src/cli.js";
import {
  MockAgentRuntime,
  createHarness,
  formatDoctorReportCli,
  findExecutableInPath,
  runDoctor,
  type DoctorReport,
} from "../../src/index.js";

let projectDir: string;
let tmpHome: string;

beforeEach(async () => {
  projectDir = await mkdtemp(path.join(os.tmpdir(), "devx-doctor-proj-"));
  tmpHome = await mkdtemp(path.join(os.tmpdir(), "devx-doctor-home-"));
});

afterEach(async () => {
  await rm(projectDir, { recursive: true, force: true });
  await rm(tmpHome, { recursive: true, force: true });
});

describe("devx doctor preflight diagnostics", () => {
  it("parses doctor flags and rejects invalid flag combinations", () => {
    const parsed = parseCliArgs(["doctor", "-w", "feature", "--check-network", "--mock", "--json"]);
    expect(parsed.command).toBe("doctor");
    expect(parsed.workflowId).toBe("feature");
    expect(parsed.checkNetwork).toBe(true);
    expect(parsed.mock).toBe(true);
    expect(parsed.json).toBe(true);

    expect(() => parseCliArgs(["run", "tarefa", "--check-network"])).toThrow(/Opção inválida/);
    for (const command of ["run", "tui", "resume"]) {
      expect(parseCliArgs([command, "--no-project-context"]).noProjectContext).toBe(true);
      expect(() => parseCliArgs([command, "--check-network"])).toThrow();
    }
    expect(() => parseCliArgs(["doctor", "--no-project-context"])).toThrow();
    expect(() => parseCliArgs(["doctor", "-w", "a", "--workflow", "b"])).toThrow();
    expect(() => parseCliArgs(["doctor", "-w", "../a"])).toThrow();
    expect(() => parseCliArgs(["doctor", "--all"])).toThrow(/Opção inválida/);
    expect(() => parseCliArgs(["doctor", "extra"])).toThrow(/Uso: devx doctor/);
  });

  it("runs `devx doctor --mock --json` cleanly on a healthy repository with project context", async () => {
    await writeFile(path.join(projectDir, "AGENTS.md"), "Regras do repositório", "utf8");
    const logs: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((...args) => {
      logs.push(args.map(String).join(" "));
    });
    try {
      const code = await runCli(["doctor", "--mock", "--json", "--cwd", projectDir]);
      expect(code).toBe(0);
      const report = JSON.parse(logs.join("\n")) as DoctorReport;
      expect(report.ok).toBe(true);
      expect(report.summary.error).toBe(0);
      expect(report.checks.some((c) => c.id === "env.node" && c.status === "ok")).toBe(true);
      expect(report.checks.some((c) => c.id === "context.project" && c.message.includes("1 arquivo carregado"))).toBe(true);
    } finally {
      logSpy.mockRestore();
    }
  });

  it("diagnoses broken config.toml cleanly without crashing", async () => {
    await mkdir(path.join(projectDir, ".devx"), { recursive: true });
    await writeFile(path.join(projectDir, ".devx", "config.toml"), "invalid_key = 123\n", "utf8");
    const logs: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((...args) => {
      logs.push(args.map(String).join(" "));
    });
    try {
      const code = await runCli(["doctor", "--mock", "--cwd", projectDir]);
      expect(code).toBe(1);
      const output = logs.join("\n");
      expect(output).toContain("Configuração (config.toml)");
      expect(output).toContain("Problemas encontrados");
    } finally {
      logSpy.mockRestore();
    }
  });

  it("checks MCP missing env vars without leaking present secrets, missing executables, script-only workflows, and network probes", async () => {
    const workflowsDir = path.join(projectDir, "custom-workflows");
    const wfDir = path.join(workflowsDir, "mcp-check");
    await mkdir(wfDir, { recursive: true });
    await writeFile(
      path.join(wfDir, "workflow.toml"),
      `
id = "mcp-check"
name = "Check MCP e Script"
description = "Testa doctor com MCP e script"

[[stages]]
id = "check-bin"
kind = "script"
title = "Rodar binário ausente"
command = ["binario-inexistente-devx-9999"]
gate = "none"

[[stages]]
id = "agent-step"
title = "Agente com MCP"
agent = "developer"
mcp_servers = ["secret-http", "broken-stdio"]
gate = "none"
prompt_template = "{{task}}"
`,
      "utf8",
    );

    await mkdir(path.join(tmpHome, ".devx"), { recursive: true });
    await writeFile(
      path.join(tmpHome, ".devx", "config.toml"),
      `default_model = "modelo-inexistente-xyz"\n`,
      "utf8",
    );

    await mkdir(path.join(projectDir, ".devx"), { recursive: true });
    await writeFile(
      path.join(projectDir, ".devx", "config.toml"),
      `
[mcp_servers.secret-http]
type = "http"
url = "https://mcp.example.test/api"
[mcp_servers.secret-http.headers]
Authorization = "Bearer \${PRESENT_SECRET}"
X-Extra = "\${MISSING_TOKEN}"

[mcp_servers.broken-stdio]
type = "stdio"
command = "executavel-mcp-inexistente-9999"
`,
      "utf8",
    );

    const runtime = new MockAgentRuntime({ defaultDelayMs: 0 });
    const harness = createHarness({
      workingDirectory: projectDir,
      workflowDirs: [workflowsDir],
      homeDir: tmpHome,
      runtime,
    });

    const report = await runDoctor({
      workingDirectory: projectDir,
      workflowId: "mcp-check",
      homeDir: tmpHome,
      workflowRegistry: harness.workflowRegistry,
      workflowStore: harness.workflowStore,
      agentRegistry: harness.agentRegistry,
      skillRegistry: harness.skillRegistry,
      toolRegistry: harness.toolRegistry,
      mcpRegistry: harness.mcpRegistry,
      sessionStore: harness.sessionStore,
      runtime: harness.runtime,
      sourceEnv: {
        ...process.env,
        PRESENT_SECRET: "SUPER_SENSITIVE_VALUE_DO_NOT_LEAK",
      },
    });

    expect(report.ok).toBe(false);
    const serialized = JSON.stringify(report) + formatDoctorReportCli(report);
    // Secret value MUST NEVER appear anywhere in doctor output!
    expect(serialized).not.toContain("SUPER_SENSITIVE_VALUE_DO_NOT_LEAK");
    expect(report.checks.find((c) => c.id === "mcp.secret-http")).toMatchObject({
      status: "error",
      message: expect.stringContaining("MISSING_TOKEN"),
    });
    expect(report.checks.find((c) => c.id === "mcp.broken-stdio")).toMatchObject({
      status: "error",
      message: expect.stringContaining("Executável não encontrado"),
    });
    expect(report.checks.find((c) => c.id === "scripts.executables")).toMatchObject({
      status: "error",
    });
    expect(report.checks.find((c) => c.id === "runtime.auth")).toMatchObject({
      status: "warn",
      message: expect.stringContaining("modelo-inexistente-xyz"),
    });

    // When all MCP vars are present and --check-network is enabled, probes HTTP endpoint
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    const networkReport = await runDoctor({
      workingDirectory: projectDir,
      workflowId: "mcp-check",
      homeDir: tmpHome,
      workflowRegistry: harness.workflowRegistry,
      workflowStore: harness.workflowStore,
      agentRegistry: harness.agentRegistry,
      skillRegistry: harness.skillRegistry,
      toolRegistry: harness.toolRegistry,
      mcpRegistry: harness.mcpRegistry,
      runtime: harness.runtime,
      checkNetwork: true,
      fetchImpl: fetchMock as unknown as typeof fetch,
      sourceEnv: {
        ...process.env,
        PRESENT_SECRET: "SUPER_SENSITIVE_VALUE_DO_NOT_LEAK",
        MISSING_TOKEN: "ANOTHER_SECRET_VALUE",
      },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(networkReport.checks.find((c) => c.id === "mcp.secret-http")).toMatchObject({
      status: "ok",
      message: expect.stringContaining("HTTP 200"),
    });
    expect(JSON.stringify(networkReport)).not.toContain("ANOTHER_SECRET_VALUE");
  });

  it("skips Copilot SDK check when selected workflow contains only script stages", async () => {
    const workflowsDir = path.join(projectDir, "script-only-wfs");
    const wfDir = path.join(workflowsDir, "only-script");
    await mkdir(wfDir, { recursive: true });
    await writeFile(
      path.join(wfDir, "workflow.toml"),
      `
id = "only-script"
name = "Somente Script"
description = "Sem LLM"
[[stages]]
id = "echo"
kind = "script"
title = "Echo"
command = ["node", "-e", "console.log('ok')"]
gate = "none"
`,
      "utf8",
    );

    await writeFile(path.join(projectDir, "AGENTS.md"), "Ignorar");
    const listModelsSpy = vi.fn().mockRejectedValue(new Error("Should not be called"));
    const runtime = {
      name: "copilot-sdk-2.0",
      listModels: listModelsSpy,
      executeStage: vi.fn(),
    };
    const harness = createHarness({
      workingDirectory: projectDir,
      workflowDirs: [workflowsDir],
      homeDir: tmpHome,
      runtime,
    });

    const report = await runDoctor({
      workingDirectory: projectDir,
      workflowId: "only-script",
      homeDir: tmpHome,
      workflowRegistry: harness.workflowRegistry,
      workflowStore: harness.workflowStore,
      agentRegistry: harness.agentRegistry,
      skillRegistry: harness.skillRegistry,
      toolRegistry: harness.toolRegistry,
      mcpRegistry: harness.mcpRegistry,
      runtime,
    });
    expect(report.ok).toBe(true);
    expect(listModelsSpy).not.toHaveBeenCalled();
    expect(report.checks.find(c => c.id === "context.project")?.message).toContain("sem agentes");
    const result = await harness.engine.run({ permissions: { mode: "approve-all" }, task: "teste", workflowId: "only-script", workingDirectory: projectDir });
    expect(result.status).toBe("completed");
    expect(result.projectContextSources).toBeUndefined();
    expect(report.checks.find((c) => c.id === "runtime.auth")?.message).toContain(
      "não utiliza agentes LLM",
    );
  });
});

it.each([302, 401, 405, 503, 0])("protege segredos e distingue a resposta HEAD %i de falha de transporte", async status => {
  await mkdir(path.join(projectDir, ".devx"));
  await writeFile(path.join(projectDir, ".devx/config.toml"), `
[mcp_servers.remote]
type = "http"
url = "https://example.test/SEGREDO_PATH?key=\${TOKEN}"
headers = { Authorization = "Bearer SEGREDO_HEADER" }
[mcp_servers.local]
command = "\${TOKEN}"
`);
  const harness = createHarness({ workingDirectory: projectDir, homeDir: tmpHome, mock: true });
  const fetchImpl = vi.fn(async (url: string) => {
    if (!status) throw new Error(url);
    return new Response(null, { status, headers: { Location: "https://example.test/SEGREDO_DEST" } });
  });
  const report = await runDoctor({ ...harness, workingDirectory: projectDir, checkNetwork: true,
    sourceEnv: { ...process.env, TOKEN: "SEGREDO_TOKEN" }, mock: true, fetchImpl: fetchImpl as typeof fetch });
  expect(fetchImpl).toHaveBeenCalledOnce();
  expect(fetchImpl).toHaveBeenCalledWith(expect.stringContaining("SEGREDO_TOKEN"),
    { method: "HEAD", redirect: "manual", signal: expect.any(AbortSignal) });
  expect(report.checks.find(c => c.id === "mcp.remote")?.status).toBe(status ? "warn" : "error");
  expect(JSON.stringify(report) + formatDoctorReportCli(report)).not.toContain("SEGREDO");
});

it("relata índices corrompidos e erros do runtime sem sobrescrever dados nem expor mensagens", async () => {
  const harness = createHarness({ workingDirectory: projectDir, homeDir: tmpHome, mock: true });
  const sessions = harness.sessionStore!.sessionsDir;
  await mkdir(sessions, { recursive: true });
  const index = path.join(sessions, "index.jsonl");
  await writeFile(index, "SEGREDO_INDEX");
  await writeFile(harness.workflowStore.lockFilePath, "SEGREDO_STORE");
  vi.spyOn(harness.runtime, "listModels").mockRejectedValue(new Error("SEGREDO_RUNTIME"));
  const report = await runDoctor({ ...harness, workingDirectory: projectDir });
  for (const id of ["workflows.store", "workflows.discovery", "runtime.auth", "sessions.store"]) {
    expect(report.checks.find(c => c.id === id)?.status).toBe(id === "sessions.store" ? "warn" : "error");
  }
  expect(JSON.stringify(report) + formatDoctorReportCli(report)).not.toContain("SEGREDO");
  expect(await readFile(index, "utf8")).toBe("SEGREDO_INDEX");
});

it("resolve PATH relativo ao projeto, respeita permissões e PATHEXT", async () => {
  const bin = path.join(projectDir, "bin");
  await mkdir(bin);
  const exe = path.join(bin, process.platform === "win32" ? "demo.cmd" : "demo");
  const env = { PATH: "bin", PATHEXT: ".CMD" };
  await writeFile(exe, "echo ok", { mode: 0o600 });
  if (process.platform !== "win32") {
    expect(await findExecutableInPath("demo", projectDir, env)).toBeUndefined();
    await chmod(exe, 0o700);
  }
  expect(await findExecutableInPath("demo", projectDir, env)).toBe(exe);
  expect(await findExecutableInPath("./bin/demo", projectDir, env)).toBe(exe);
  expect(await findExecutableInPath("./bin", projectDir, env)).toBeUndefined();
});

it("verifica interpretadores de hooks e scripts relativos à pasta do workflow", async () => {
  const root = path.join(projectDir, "workflows");
  const dir = path.join(root, "hooks");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "workflow.toml"), `id = "hooks"
name = "Hooks"
description = "Verificar"
[[stages]]
id = "test"
title = "Executar"
kind = "script"
script = "main.mjs"
[[stages.before]]
name = "pre"
script = "pre.py"
[[stages.after]]
name = "pos"
script = "pos.sh"
[[stages.after]]
name = "ts"
script = "pos.ts"
`);
  for (const script of ["main.mjs", "pre.py", "pos.sh", "pos.ts"]) {
    await writeFile(path.join(dir, script), "", { mode: 0o600 });
  }
  const harness = createHarness({ workingDirectory: projectDir, homeDir: tmpHome, workflowDirs: [root], mock: true });
  const report = await runDoctor({ ...harness, workingDirectory: projectDir, workflowId: "hooks",
    mock: true, sourceEnv: { PATH: dir } });
  const errors = report.checks.find(c => c.id === "scripts.executables")?.details;
  expect(errors?.join(" ")).toContain("hook before:1");
  expect(errors?.join(" ")).toContain("hook after:1");
  expect(errors?.join(" ")).not.toContain("(script)");
  if (Number(process.versions.node.split(".")[0]) > 22 || Number(process.versions.node.split(".")[1]) >= 6) {
    expect(errors).toHaveLength(2);
  }
});

it("respeita PATH do servidor sem revelar o valor expandido", async () => {
  await mkdir(path.join(projectDir, ".devx"));
  await mkdir(path.join(projectDir, "SEGREDO_BIN"));
  const exe = process.platform === "win32" ? "demo.cmd" : "demo";
  await writeFile(path.join(projectDir, "SEGREDO_BIN", exe), "echo ok", { mode: 0o700 });
  await writeFile(path.join(projectDir, ".devx/config.toml"),
    '[mcp_servers.local]\ncommand="demo"\nenv={PATH="${BIN}"}');
  const harness = createHarness({ workingDirectory: projectDir, homeDir: tmpHome, mock: true });
  const report = await runDoctor({ ...harness, workingDirectory: projectDir, mock: true,
    sourceEnv: { ...process.env, BIN: "SEGREDO_BIN" } });
  expect(report.checks.find(c => c.id === "mcp.local")?.status).toBe("ok");
  expect(JSON.stringify(report)).not.toContain("SEGREDO_BIN");
});

it("emite aviso amigável quando .devx/config.toml local define modelo ou esforço", async () => {
  await mkdir(path.join(projectDir, ".devx"), { recursive: true });
  await writeFile(
    path.join(projectDir, ".devx", "config.toml"),
    `default_model = "gpt-5.4"\n[agent_efforts]\nplanner = "high"\n`,
    "utf8",
  );
  const harness = createHarness({ workingDirectory: projectDir, homeDir: tmpHome, mock: true });
  const report = await runDoctor({
    ...harness,
    workingDirectory: projectDir,
    homeDir: tmpHome,
    mock: true,
  });
  const cfgCheck = report.checks.find((c) => c.id === "config.toml");
  expect(cfgCheck?.status).toBe("warn");
  expect(cfgCheck?.message).toContain("default_model");
  expect(cfgCheck?.message).toContain("agent_efforts");
  expect(cfgCheck?.hint).toContain("~/.devx/config.toml");
});

it("nomeia os registros de sessão ilegíveis, que podem ser excluídos pela CLI", async () => {
  const harness = createHarness({ workingDirectory: projectDir, homeDir: tmpHome, mock: true });
  const { sessionsDir } = harness.sessionStore!;
  await mkdir(sessionsDir, { recursive: true });
  await writeFile(path.join(sessionsDir, "run-ruim.jsonl"), "SEGREDO {");
  await writeFile(path.join(sessionsDir, "run-legado.json"), "SEGREDO {");
  const check = async () => (await runDoctor({ ...harness, workingDirectory: projectDir })).checks.find((c) => c.id === "sessions.store")!;
  const found = await check();
  expect(found).toMatchObject({ status: "warn", details: ["run-legado", "run-ruim"], hint: expect.stringContaining("devx history delete <id>") });
  expect(JSON.stringify(found)).not.toContain("SEGREDO");
  expect((await readdir(sessionsDir)).sort()).toEqual(["run-legado.json", "run-ruim.jsonl"]);
  for (const id of found.details!) await harness.sessionStore!.delete(id);
  expect(await check()).toMatchObject({ status: "ok" });
});
