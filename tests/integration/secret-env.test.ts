import type { CopilotClient } from "@microsoft/copilot-sdk";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  CopilotSdkRuntime, createCopilotScriptTool, createHarness, LocalScriptExecutor, RecordReplayRuntime, SessionStore,
} from "../../src/index.js";

const PASSWORD = "cavalo";
let root: string;

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

const run = async (secret_env?: string[]) => {
  root = await mkdtemp(path.join(os.tmpdir(), "devx-secret-env-"));
  vi.stubEnv("DEVX_T_LOGIN", PASSWORD);
  const workflows = path.join(root, "workflows");
  await mkdir(workflows);
  await writeFile(path.join(root, "x.mjs"), "console.log('entrou com ' + process.env.DEVX_T_LOGIN)");
  await writeFile(path.join(workflows, "w.toml"), `id = "w"
name = "W"
description = "d"
[[stages]]
id = "entrar"
kind = "script"
title = "Entrar"
command = ["node", "x.mjs"]
env = ["DEVX_T_LOGIN"]
gate = "none"
[[stages]]
id = "usar"
title = "Usar"
agent = "developer"
gate = "none"
prompt_template = "x"
`);
  const client = {
    start: async () => {},
    stop: async () => [],
    createSession: async (options: any) => ({
      sessionId: "s1",
      on: () => () => {},
      disconnect: async () => {},
      sendAndWait: async () => {
        await options.permissions.onRequest(
          { kind: "shell", fullCommandText: `echo ${PASSWORD} | sort`, intention: `usar ${PASSWORD}`, commands: [] },
          { sessionId: "s1" },
        );
        return { type: "assistant.message", data: { content: `eco ${PASSWORD}` } };
      },
    }),
  } as unknown as CopilotClient;
  const cassettePath = path.join(root, "cassette.jsonl");
  const runtime = new RecordReplayRuntime({
    mode: "record", cassettePath, innerRuntime: new CopilotSdkRuntime({ clientFactory: () => client }),
  });
  const { engine } = createHarness({
    workingDirectory: root, homeDir: root, workflowDirs: [workflows], runtime,
    sessionStore: new SessionStore({ homeDir: root }), scriptExecutor: new LocalScriptExecutor(),
  });
  const published: unknown[] = [];
  engine.subscribe((event) => { published.push(event); });
  const state = await engine.run({
    task: "t", workingDirectory: root, workflowId: "w", permissions: { mode: "ask", ...(secret_env ? { secret_env } : {}) },
    permissionHandler: async (request) => { published.push(request); return { action: "approve_once" }; },
  });
  await runtime.stop();
  expect(state.status).toBe("completed");
  return JSON.stringify([published, state]) +
    await readFile(path.join(root, ".devx", "sessions", `${state.runId}.jsonl`), "utf8") + await readFile(cassettePath, "utf8");
};

it("secret_env oculta uma senha comum em pedidos, saídas, eventos, histórico e gravação", async () => {
  const text = await run(["DEVX_T_LOGIN", "DEVX_T_AUSENTE"]);
  expect(text).not.toContain(PASSWORD);
  for (const shown of ["entrou com [oculto]", "echo [oculto] | sort", "eco [oculto]"]) expect(text).toContain(shown);
});

it("sem secret_env, um valor comum continua visível", async () => {
  expect(await run()).toContain(`echo ${PASSWORD} | sort`);
});

it("a ferramenta customizada não devolve ao agente o valor de secret_env", async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "devx-secret-env-"));
  vi.stubEnv("DEVX_T_LOGIN", PASSWORD);
  const tool = createCopilotScriptTool({
    id: "entrar", description: "d", command: ["node", "-e", "0"], args: [], timeout_ms: 5_000, env: [], read_only: true, parameters: {},
  }, {
    workingDirectory: root, workflowId: "w", stageId: "s", agentId: "a", exposure: "automatic", secretEnv: ["DEVX_T_LOGIN"],
    scriptExecutor: { execute: async () => ({ exitCode: 0, stdout: `ok ${PASSWORD}`, stderr: "", durationMs: 1, timedOut: false, aborted: false }) },
  });
  expect(await tool.handler!({}, { sessionId: "s", toolCallId: "t", toolName: "entrar", arguments: {} } as never)).toBe("ok [oculto]");
});
