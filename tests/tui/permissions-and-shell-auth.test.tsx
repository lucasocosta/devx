import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import React from "react";
import stringWidth from "string-width";
import { render } from "ink-testing-library";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createHarness,
  LocalScriptExecutor,
  SessionStore,
  type AgentRuntime,
  type WorkflowRunState,
} from "../../src/index.js";
import { HarnessApp } from "../../src/tui/App.js";

function checkViewport(frame: string, columns: number, rows: number) {
  const lines = frame.split("\n");
  expect(lines).toHaveLength(rows - 1);
  expect(lines.filter((line) => stringWidth(line) > columns)).toEqual([]);
}

async function waitForFrame(
  getFrame: () => string | undefined,
  predicate: (frame: string) => boolean,
  timeoutMs = 4000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const frame = getFrame() ?? "";
    if (predicate(frame)) return frame;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Tempo esgotado aguardando frame da TUI. Último frame:\n${getFrame() ?? "(vazio)"}`);
}

let tmpDir: string;
let tmpHome: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), "devx-tui-perm-"));
  tmpHome = await mkdtemp(path.join(os.tmpdir(), "devx-tui-perm-home-"));
  await mkdir(path.join(tmpDir, ".devx", "workflows"), { recursive: true });
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
  await rm(tmpHome, { recursive: true, force: true });
});

describe("Pacote 2 (TUI 80x24): PermissionPrompt e ShellAuthPrompt mascarado", () => {
  it("renderiza PermissionPrompt em 80x24, aprova na sessão com 's' e conclui o workflow", async () => {
    await writeFile(
      path.join(tmpDir, ".devx", "workflows", "perm-ui.toml"),
      `
id = "perm-ui"
name = "Fluxo Permissão TUI"
description = "Testa modal de permissão na TUI"

[[stages]]
id = "lint"
title = "Lint local"
kind = "script"
command = ["node", "-e", "console.log('lint ok')"]
gate = "none"
`,
      "utf8",
    );

    const sessionStore = new SessionStore({ homeDir: tmpHome });
    const runtime: AgentRuntime = {
      name: "fake-real",
      executeStage: async () => ({ status: "passed", output: "ok", invokedSkills: [] }),
    };
    const { engine } = createHarness({
      workingDirectory: tmpDir,
      workflowDirs: [path.join(tmpDir, ".devx", "workflows")],
      homeDir: tmpHome,
      sessionStore,
      runtime,
      scriptExecutor: new LocalScriptExecutor(),
    });

    let completed: WorkflowRunState | undefined;
    const app = render(
      <HarnessApp
        engine={engine}
        sessionStore={sessionStore}
        runOptions={{
          task: "Validar permissão",
          workingDirectory: tmpDir,
          workflowId: "perm-ui",
          permissions: { mode: "ask" },
        }}
        runtimeName={runtime.name}
        sandboxKind="local"
        fullScreen={true}
        onComplete={(state) => {
          completed = state;
        }}
      />,
    );
    Object.defineProperties(app.stdout, {
      rows: { value: 24, configurable: true },
      columns: { value: 80, configurable: true },
    });
    app.stdout.emit("resize");

    try {
      const permFrame = await waitForFrame(
        app.lastFrame,
        (f) => f.includes("PERMISSÃO") && f.includes("[a] Aprovar uma vez") && f.includes("[s] Sempre nesta sessão"),
      );
      checkViewport(permFrame, 80, 24);

      app.stdin.write("s");

      await waitForFrame(app.lastFrame, () => completed !== undefined);
      expect(completed?.status).toBe("completed");

      const saved = await sessionStore.get(completed!.runId);
      expect(saved?.permissionDecisions?.[0]?.decision).toBe("approved_session");
    } finally {
      app.unmount();
    }
  });

  it("renderiza ShellAuthPrompt em 80x24 com entrada 100% mascarada (sem senha no frame nem no histórico) e suporta Esc para cancelar", async () => {
    await writeFile(
      path.join(tmpDir, ".devx", "workflows", "auth-ui.toml"),
      `
id = "auth-ui"
name = "Fluxo Auth TUI"
description = "Testa modal de autenticação de shell"

[[stages]]
id = "deploy"
title = "Deploy"
agent = "developer"
gate = "none"
prompt_template = "Deploy {{task}}"
`,
      "utf8",
    );

    const receivedAuth: Array<unknown> = [];
    const runtime: AgentRuntime = {
      name: "fake-real",
      executeStage: async (req) => {
        const first = await req.onShellAuthenticationRequest!({
          requestId: "req-secret",
          program: "sudo",
          prompt: "[sudo] password for lucas:",
          inputKind: "secret",
          command: "sudo systemctl restart api",
          cwd: tmpDir,
        });
        receivedAuth.push(first);

        const second = await req.onShellAuthenticationRequest!({
          requestId: "req-cancel",
          program: "ssh",
          prompt: "Enter passphrase for key:",
          inputKind: "secret",
          command: "git push origin main",
          cwd: tmpDir,
        });
        receivedAuth.push(second);
        receivedAuth.push(await req.onShellAuthenticationRequest!({
          requestId: "req-interrupt", program: "git", prompt: "User", inputKind: "text",
          command: "git fetch", cwd: tmpDir,
        }));

        return { status: "passed", output: "STATUS: PASS\nDeploy ok", invokedSkills: [] };
      },
    };

    const sessionStore = new SessionStore({ homeDir: tmpHome });
    const { engine } = createHarness({
      workingDirectory: tmpDir,
      workflowDirs: [path.join(tmpDir, ".devx", "workflows")],
      homeDir: tmpHome,
      sessionStore,
      runtime,
    });

    const secretPassword = "SegredoTui987!";
    let completed: WorkflowRunState | undefined;
    const app = render(
      <HarnessApp
        engine={engine}
        sessionStore={sessionStore}
        runOptions={{
          task: "Rodar deploy",
          workingDirectory: tmpDir,
          workflowId: "auth-ui",
          permissions: { mode: "approve-all" },
        }}
        runtimeName={runtime.name}
        sandboxKind="local"
        fullScreen={true}
        onComplete={(state) => {
          completed = state;
        }}
      />,
    );
    Object.defineProperties(app.stdout, {
      rows: { value: 24, configurable: true },
      columns: { value: 80, configurable: true },
    });
    app.stdout.emit("resize");

    try {
      const authFrame = await waitForFrame(
        app.lastFrame,
        (f) => f.includes("AUTENTICAÇÃO DE SHELL (sudo)") && f.includes("entrada oculta"),
      );
      checkViewport(authFrame, 80, 24);

      app.stdin.write(secretPassword + "x");
      await waitForFrame(app.lastFrame, f => f.includes("•".repeat(secretPassword.length + 1)));
      app.stdin.write("\u007f");

      const maskedFrame = await waitForFrame(
        app.lastFrame,
        (f) => f.includes("•".repeat(secretPassword.length)) && !f.includes("•".repeat(secretPassword.length + 1)),
      );
      checkViewport(maskedFrame, 80, 24);
      // Garantia absoluta: a senha NUNCA aparece em texto aberto na tela!
      expect(maskedFrame).not.toContain(secretPassword);
      expect(maskedFrame).not.toContain("SegredoTui");

      app.stdin.write("\r");

      // Segunda solicitação: cancelar com Esc
      await waitForFrame(
        app.lastFrame,
        (f) => f.includes("AUTENTICAÇÃO DE SHELL (ssh)"),
      );
      app.stdin.write("\u001b");
      await waitForFrame(app.lastFrame, f => f.includes("AUTENTICAÇÃO DE SHELL (git)"));
      app.stdin.write("hidden");
      await waitForFrame(app.lastFrame, f => f.includes("••••••"));
      expect(app.lastFrame()).not.toContain("hidden");
      app.stdin.write("\u0003");

      await waitForFrame(app.lastFrame, () => completed !== undefined);
      expect(completed?.status).toBe("completed");
      expect(receivedAuth).toEqual([
        { action: "accept", value: secretPassword },
        { action: "cancel" },
        { action: "cancel" },
      ]);

      const saved = await sessionStore.get(completed!.runId);
      expect(JSON.stringify(saved)).not.toContain(secretPassword);
    } finally {
      app.unmount();
    }
  });
});
