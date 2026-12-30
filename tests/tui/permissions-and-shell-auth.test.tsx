import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import React from "react";
import { Box } from "ink";
import { Header } from "../../src/tui/components/Header.js";
import { createEmptyUsageMetrics } from "../../src/core/usage.js";
import stringWidth from "string-width";
import { render } from "ink-testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createHarness,
  LocalScriptExecutor,
  SessionStore,
  type AgentRuntime,
  type WorkflowRunState,
} from "../../src/index.js";
import { HarnessApp } from "../../src/tui/App.js";
import { ShellAuthPrompt } from "../../src/tui/components/ShellAuthPrompt.js";
import { waitForFrame, waitForKeyboard } from "./wait.js";

function checkViewport(frame: string, columns: number, rows: number) {
  const lines = frame.split("\n");
  expect(lines).toHaveLength(rows - 1);
  expect(lines.filter((line) => stringWidth(line) > columns)).toEqual([]);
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

describe("comando no pedido de credencial do shell", () => {
  const show = (command: string) => {
    const app = render(<ShellAuthPrompt onResolve={() => {}} request={{ id: "a", requestId: "r", workflowId: "w", stageId: "s", stageTitle: "S",
      agentId: "a", attempt: 1, program: "sudo", prompt: "senha", inputKind: "secret", command, cwd: "/" }} />);
    const frame = app.lastFrame() ?? "";
    app.unmount();
    return frame;
  };

  it("mostra a continuação do comando e avisa quando ele não cabe", () => {
    const tail = `sudo-extra ${"x".repeat(70)}`;
    expect(show(`sudo ls; ${tail}`)).toContain("sudo-extra");
    expect(show("sudo ls")).not.toContain("cortado");
    const long = show(`sudo ls; ${"echo 123456789; ".repeat(60)}sudo-extra`);
    expect(long).not.toContain("sudo-extra");
    expect(long).toMatch(/comando cortado: mais \d+ linhas/);
  });
});

describe("Piloto automático na TUI (80x24)", () => {
  it("alterna Piloto automático com Ctrl+Y e /piloto na tela inicial exibindo badge limpo em 80x24", async () => {
    const sessionStore = new SessionStore({ homeDir: tmpHome });
    const runtime: AgentRuntime = {
      name: "fake-real",
      executeStage: async () => ({ status: "passed", output: "ok", invokedSkills: [] }),
    };
    const { engine } = createHarness({
      workingDirectory: tmpDir,
      homeDir: tmpHome,
      sessionStore,
      runtime,
    });

    const app = render(
      <HarnessApp
        engine={engine}
        sessionStore={sessionStore}
        runOptions={{
          workingDirectory: tmpDir,
          permissions: { mode: "ask" },
        }}
        runtimeName={runtime.name}
        sandboxKind="local"
        fullScreen={true}
        interactiveLoop={true}
      />,
    );
    Object.defineProperties(app.stdout, {
      rows: { value: 24, configurable: true },
      columns: { value: 80, configurable: true },
    });
    app.stdout.emit("resize");

    try {
      const initial = await waitForFrame(app.lastFrame, (f) => f.includes("[Ctrl+Y]"));
      checkViewport(initial, 80, 24);
      expect(initial).not.toContain("Piloto automático");

      // Ctrl+Y (\x19) ativa Piloto automático
      app.stdin.write("\x19");
      const onFrame = await waitForFrame(app.lastFrame, (f) => f.includes("Piloto automático"));
      checkViewport(onFrame, 80, 24);

      // /piloto off desativa sem iniciar workflow
      app.stdin.write("/piloto off");
      await waitForFrame(app.lastFrame, (f) => f.includes("/piloto off"));
      app.stdin.write("\r");
      const offFrame = await waitForFrame(
        app.lastFrame,
        (f) => f.includes("Piloto:off") && !f.includes("/piloto off"),
      );
      checkViewport(offFrame, 80, 24);
      expect(offFrame).not.toContain("Piloto:on");

      // /autopilot on reativa
      app.stdin.write("/autopilot on");
      await waitForFrame(app.lastFrame, (f) => f.includes("/autopilot on"));
      app.stdin.write("\r");
      const onAgain = await waitForFrame(app.lastFrame, (f) => f.includes("Piloto:on"));
      checkViewport(onAgain, 80, 24);
    } finally {
      app.unmount();
    }
  });

  it("ativa Piloto automático via [p] no PermissionPrompt, drena fila pendente e mantém gates, ask_user e ShellAuthPrompt protegidos", async () => {
    await writeFile(
      path.join(tmpDir, ".devx", "workflows", "autopilot-guards.toml"),
      `
id = "autopilot-guards"
name = "Fluxo Piloto Automático"
description = "Valida drenagem de permissões e proteção de gates/ask_user/ShellAuth"

[[stages]]
id = "stage1"
title = "Etapa com Permissões e Gate"
agent = "developer"
gate = "approval"
gate_allow_skip = false
ask_user = true
prompt_template = "Executar {{task}}"

[[stages]]
id = "stage2"
title = "Etapa Final"
agent = "developer"
gate = "none"
prompt_template = "Finalizar {{task}}"
`,
      "utf8",
    );

    const permResults: string[] = [];
    let askAnswer = "";
    let shellAuthResult: unknown;
    let releaseStage2: (() => void) | undefined;
    const stage2Entered = new Promise<void>((resolve) => {
      releaseStage2 = resolve;
    });
    let stage2Hold: (() => void) | undefined;

    const runtime: AgentRuntime = {
      name: "fake-real",
      executeStage: async (req) => {
        if (req.stageId === "stage1") {
          // Dispara 2 pedidos de permissão concorrentes: o primeiro abre PermissionPrompt e o segundo entra na fila
          const [r1, r2] = await Promise.all([
            req.permissionHandler!(
              { kind: "shell", fullCommandText: "npm run build" } as never,
              { sessionId: "s1" } as never,
            ),
            req.permissionHandler!(
              { kind: "write", fileName: "src/index.ts" } as never,
              { sessionId: "s1" } as never,
            ),
          ]);
          permResults.push(r1.kind, r2.kind);

          // Mesmo com Piloto automático ON, ask_user DEVE perguntar ao humano!
          const uRes = await req.onUserInputRequest!({
            question: "Confirmar ambiente?",
            choices: ["staging", "prod"],
            allowFreeform: false,
          });
          askAnswer = uRes.answer;

          // Mesmo com Piloto automático ON, ShellAuthPrompt DEVE abrir mascarado (e Ctrl+Y não vaza senha)!
          shellAuthResult = await req.onShellAuthenticationRequest!({
            requestId: "req-ap-auth",
            program: "sudo",
            prompt: "Senha sudo:",
            inputKind: "secret",
            command: "sudo deploy",
            cwd: tmpDir,
          });

          return { status: "passed", output: "STATUS: PASS\nStage 1 concluída", invokedSkills: [] };
        }

        // stage2: pausa para permitir /piloto off no meio da execução e testar que volta a pedir confirmação!
        releaseStage2?.();
        await new Promise<void>((resolve) => {
          stage2Hold = resolve;
        });
        const r3 = await req.permissionHandler!(
          { kind: "shell", fullCommandText: "npm test" } as never,
          { sessionId: "s2" } as never,
        );
        permResults.push(r3.kind);
        return { status: "passed", output: "STATUS: PASS\nStage 2 concluída", invokedSkills: [] };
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
    const interveneSpy = { count: 0 };
    const origIntervene = engine.intervene.bind(engine);
    engine.intervene = async (msg: string) => {
      interveneSpy.count++;
      return origIntervene(msg);
    };

    let completed: WorkflowRunState | undefined;
    const app = render(
      <HarnessApp
        engine={engine}
        sessionStore={sessionStore}
        runOptions={{
          task: "Testar piloto automático",
          workingDirectory: tmpDir,
          workflowId: "autopilot-guards",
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
      // 1. PermissionPrompt exibe opção [p] Piloto automático em 80x24
      const permFrame = await waitForFrame(
        app.lastFrame,
        (f) => f.includes("PERMISSÃO") && f.includes("[p] Piloto automático"),
      );
      checkViewport(permFrame, 80, 24);

      // Pressiona 'p' para ativar Piloto automático e drenar os 2 pedidos imediatamente!
      app.stdin.write("p");

      // 2. ask_user DEVE aparecer mesmo com Piloto automático ON
      const askFrame = await waitForFrame(
        app.lastFrame,
        (f) => f.includes("Confirmar ambiente?"),
      );
      checkViewport(askFrame, 80, 24);
      app.stdin.write("\x19");
      await waitForFrame(app.lastFrame, f => f.includes("Piloto:off") && f.includes("Confirmar ambiente?"));
      app.stdin.write("\x19");
      await waitForFrame(app.lastFrame, f => f.includes("Piloto:on") && f.includes("Confirmar ambiente?"));
      app.stdin.write("\r"); // escolhe "staging"

      // 3. ShellAuthPrompt DEVE aparecer mascarado mesmo com Piloto automático ON
      const authFrame = await waitForFrame(
        app.lastFrame,
        (f) => f.includes("AUTENTICAÇÃO DE SHELL (sudo)"),
      );
      checkViewport(authFrame, 80, 24);
      // Ctrl+Y dentro do ShellAuthPrompt NÃO vaza caractere nem desliga/auto-aprova
      app.stdin.write("\x19");
      app.stdin.write("minhasenha");
      await waitForFrame(app.lastFrame, (f) => f.includes("••••••••••"));
      expect(app.lastFrame()).not.toContain("minhasenha");
      app.stdin.write("\r");

      // 4. Gate obrigatório (gate = "approval", gate_allow_skip = false) DEVE parar para aprovação humana!
      const gateFrame = await waitForFrame(
        app.lastFrame,
        (f) => f.includes("APROVAÇÃO") && f.includes("Stage 1 concluída"),
      );
      checkViewport(gateFrame, 80, 24);
      app.stdin.write("a");

      // 5. Na stage2, desliga Piloto automático via /piloto off no composer (sem chamar engine.intervene!)
      await stage2Entered;
      for (const [command, state] of [
        ["/piloto", "off"], ["/piloto on", "on"], ["/autopilot off", "off"],
        ["/autopilot", "on"], ["/piloto off", "off"], ["/autopilot on", "on"],
      ]) {
        await waitForFrame(app.lastFrame, f => f.includes("[Ctrl+Y] Piloto:"));
        app.stdin.write(command);
        await waitForFrame(app.lastFrame, f => f.includes(command));
        app.stdin.write("\r");
        checkViewport(await waitForFrame(app.lastFrame, f => f.includes(`[Ctrl+Y] Piloto:${state}`) && !f.includes(command)), 80, 24);
      }
      app.stdin.write("/piloto off");
      await waitForFrame(app.lastFrame, (f) => f.includes("/piloto off"));
      app.stdin.write("\r");
      await waitForFrame(app.lastFrame, (f) => f.includes("Piloto automático desativado") && f.includes("Piloto:off"));
      expect(interveneSpy.count).toBe(0);

      // Libera stage2 -> próxima permissão DEVE voltar a abrir PermissionPrompt!
      stage2Hold?.();
      await waitForFrame(
        app.lastFrame,
        (f) => f.includes("PERMISSÃO") && f.includes("npm test"),
      );
      app.stdin.write("a");

      await waitForFrame(app.lastFrame, () => completed !== undefined);
      expect(completed?.status).toBe("completed");
      expect(permResults).toEqual(["approved", "approved", "approved"]);
      expect(askAnswer).toBe("staging");
      expect(shellAuthResult).toEqual({ action: "accept", value: "minhasenha" });

      const saved = await sessionStore.get(completed!.runId);
      expect(saved?.permissionDecisions?.some((d) => d.reason === "piloto automático")).toBe(true);
    } finally {
      app.unmount();
    }
  });

  it("inicia Piloto automático ON com approve-all, desligar com Ctrl+Y volta a pedir confirmação, Ctrl+Y no PermissionPrompt aprova e parallel continua readOnlyStrict", async () => {
    await writeFile(
      path.join(tmpDir, ".devx", "workflows", "autopilot-allow-all.toml"),
      `
id = "autopilot-allow-all"
name = "Allow-all Toggle e Parallel"
description = "Testa desligar Piloto automático após approve-all e readOnlyStrict em parallel"

[[stages]]
id = "par"
title = "Análise Paralela"
kind = "parallel"
gate = "none"

[[stages.branches]]
id = "b1"
title = "Branch 1"
agent = "reviewer"
prompt_template = "Analisar {{task}}"
[[stages.branches.outputs]]
key = "out_b1"
mode = "capture"

[[stages.branches]]
id = "b2"
title = "Branch 2"
agent = "reviewer"
prompt_template = "Verificar {{task}}"
[[stages.branches.outputs]]
key = "out_b2"
mode = "capture"

[[stages]]
id = "act"
title = "Ação"
agent = "developer"
gate = "none"
prompt_template = "Executar {{task}}"
`,
      "utf8",
    );

    let parallelReadOnlyStrict: boolean | undefined;
    let releaseAct: (() => void) | undefined;
    let failAct: ((err: Error) => void) | undefined;
    const actEntered = new Promise<void>((resolve, reject) => {
      releaseAct = resolve;
      failAct = reject;
    });
    let actHold: (() => void) | undefined;
    let actPermKind = "";

    const runtime: AgentRuntime = {
      name: "fake-real",
      executeStage: async (req) => {
        if (req.stageId === "par" || req.readOnlyStrict) {
          parallelReadOnlyStrict = req.readOnlyStrict;
          return { status: "passed", output: "STATUS: PASS\nAnálise concluída", invokedSkills: [] };
        }
        releaseAct?.();
        await new Promise<void>((resolve) => {
          actHold = resolve;
        });
        const res = await req.permissionHandler!(
          { kind: "shell", fullCommandText: "echo ok" } as never,
          { sessionId: "s-act" } as never,
        );
        actPermKind = res.kind;
        return { status: "passed", output: "STATUS: PASS\nAção concluída", invokedSkills: [] };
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

    let completed: WorkflowRunState | undefined;
    const app = render(
      <HarnessApp
        engine={engine}
        sessionStore={sessionStore}
        runOptions={{
          task: "Validar approve-all toggle",
          workingDirectory: tmpDir,
          workflowId: "autopilot-allow-all",
          permissions: { mode: "approve-all" },
        }}
        runtimeName={runtime.name}
        sandboxKind="local"
        fullScreen={true}
        onComplete={(state) => {
          completed = state;
        }}
        onError={(err) => {
          failAct?.(err);
        }}
      />,
    );
    Object.defineProperties(app.stdout, {
      rows: { value: 24, configurable: true },
      columns: { value: 80, configurable: true },
    });
    app.stdout.emit("resize");

    try {
      await actEntered;
      // Começou com approve-all -> badge Piloto automático já está ON
      const onFrame = await waitForFrame(app.lastFrame, (f) => f.includes("Piloto automático"));
      checkViewport(onFrame, 80, 24);

      // Desliga com Ctrl+Y -> deve voltar a pedir confirmação!
      app.stdin.write("\x19");
      await waitForFrame(app.lastFrame, (f) => f.includes("Piloto automático desativado") && f.includes("Piloto:off"));

      actHold?.();
      // PermissionPrompt abre para "echo ok"
      const permFrame = await waitForFrame(
        app.lastFrame,
        (f) => f.includes("PERMISSÃO") && f.includes("echo ok"),
      );
      checkViewport(permFrame, 80, 24);

      // Ctrl+Y dentro do PermissionPrompt liga Piloto automático e aprova imediatamente!
      app.stdin.write("\x19");

      await waitForFrame(app.lastFrame, () => completed !== undefined);
      expect(completed?.status).toBe("completed");
      expect(parallelReadOnlyStrict).toBe(true);
      expect(actPermKind).toBe("approved");
    } finally {
      app.unmount();
    }
  });
});

it("drena só permissões elegíveis, preserva a ordem das obrigatórias e remove pedidos cancelados", async () => {
  const { engine } = createHarness({ workingDirectory: tmpDir, homeDir: tmpHome, mock: true });
  const cancelled = new AbortController();
  const drained = new AbortController();
  const active = new AbortController();
  const results = new Map<string, string>();
  // Exercita diretamente a fila da TUI, pois o motor também serializa os prompts.
  vi.spyOn(engine, "run").mockImplementation(async options => {
    const ask = async (id: string, managed = false, signal?: AbortSignal) => {
      const answer = await options.permissionHandler!({
        id, workflowId: "teste", stageId: "s", stageTitle: "Etapa", agentId: "developer",
        attempt: 1, category: "shell", source: "sdk", summary: id, target: id,
        sessionRuleKey: id, sessionRuleLabel: id, managedApprovalRequired: managed, noSession: true,
        details: id === "avulsa" ? ["argumento ".repeat(64) + "FIM DO COMANDO"] : undefined,
      }, signal);
      results.set(id, answer.action);
    };
    await Promise.all([
      ask("avulsa", false, drained.signal), ask("obrigatória 1", true, active.signal),
      ask("cancelada", false, cancelled.signal), ask("automática"), ask("obrigatória 2", true),
      ask("obrigatória 3", true),
    ]);
    return { status: "completed" } as WorkflowRunState;
  });
  const app = render(<HarnessApp engine={engine} runtimeName="mock" sandboxKind="local"
    interactiveLoop fullScreen runOptions={{ workingDirectory: tmpDir, task: "fila" }} />);
  Object.defineProperties(app.stdout, { rows: { value: 24 }, columns: { value: 80 } });
  app.stdout.emit("resize");
  const wait = (text: string) => waitForFrame(app.lastFrame, f => f.includes(text));
  try {
    const first = await wait("avulsa");
    expect(first).toContain("[a/p/n/q]");
    expect(first).not.toContain("[s] Sempre");
    expect(first).toContain("[PgUp/PgDn]");
    checkViewport(first, 80, 24);
    app.stdin.write("\x1b[6~");
    checkViewport(await wait("FIM DO COMANDO"), 80, 24);
    cancelled.abort();
    app.stdin.write("p");
    const protectedFrame = await wait("obrigatória 1");
    checkViewport(protectedFrame, 80, 24);
    expect(protectedFrame).toContain("Piloto:on");
    expect(protectedFrame).toContain("[a/n/q]");
    expect(protectedFrame).not.toContain("[p] Piloto");
    drained.abort();
    app.stdin.write("p");
    app.stdin.write("\x19");
    await wait("Piloto:off");
    app.stdin.write("\x19");
    expect(await wait("Piloto:on")).toContain("obrigatória 1");
    active.abort();
    await wait("obrigatória 2");
    app.stdin.write("a");
    await wait("obrigatória 3");
    app.stdin.write("n");
    const done = await wait("Execução encerrada");
    checkViewport(done, 80, 24);
    expect(done).toContain("[Ctrl+Y] Piloto:on");
    expect(Object.fromEntries(results)).toEqual({
      avulsa: "approve_autopilot", automática: "approve_autopilot", cancelada: "abort",
      "obrigatória 1": "abort", "obrigatória 2": "approve_once", "obrigatória 3": "deny",
    });
  } finally {
    app.unmount();
  }
});

it("mantém o cabeçalho em duas linhas com piloto, orçamento, anexos e aprovação em 80 colunas", async () => {
  const app = render(<Box width={80}><Header workflowName="Desenvolvimento de software"
    workflowId="feature" runtimeName="copilot" sandboxKind="local" task={"tarefa ".repeat(30)}
    status="awaiting_approval" attachmentsCount={4} autopilotEnabled elapsedSeconds={123}
    usage={{ ...createEmptyUsageMetrics(), calls: 234, aiCredits: 12.345, aiCreditsStatus: "complete" }}
    budget={{ maxCalls: 1000, maxAiCredits: 100 }} /></Box>);
  try {
    Object.defineProperties(app.stdout, { rows: { value: 24 }, columns: { value: 80 } });
    app.stdout.emit("resize");
    const frame = await waitForFrame(app.lastFrame, f => f.includes("234/1000"));
    expect(frame.split("\n")).toHaveLength(2);
    for (const line of frame.split("\n")) expect(stringWidth(line)).toBeLessThanOrEqual(80);
    for (const label of ["AGUARDANDO APROVAÇÃO", "02:03", "4 anexos", "Piloto automático"]) {
      expect(frame).toContain(label);
    }
  } finally {
    app.unmount();
  }
});

describe("Governança na distribuição downstream", () => {
  it("mostra nome e versão da distribuição e recusa Ctrl+Y e /piloto on", async () => {
    const { engine } = createHarness({
      workingDirectory: tmpDir, homeDir: tmpHome, mock: true,
      governance: { blockedPermissionModes: ["approve-all"] },
    });
    const app = render(<HarnessApp engine={engine} cliName="acme" appVersion="7.2.3"
      runOptions={{ workingDirectory: tmpDir }} runtimeName="mock" sandboxKind="local" interactiveLoop />);
    try {
      await waitForKeyboard(app);
      const frame = await waitForFrame(app.lastFrame, f => f.includes("[Ctrl+Y]"));
      expect(frame).toContain("◆ acme");
      expect(frame).toContain("v7.2.3");
      app.stdin.write("\x19");
      expect(await waitForFrame(app.lastFrame, f => f.includes("blockedPermissionModes"))).toContain("Piloto:off");
      app.stdin.write("/piloto on");
      await waitForFrame(app.lastFrame, f => f.includes("/piloto on"));
      app.stdin.write("\r");
      expect(await waitForFrame(app.lastFrame, f => !f.includes("/piloto on") && f.includes("blockedPermissionModes")))
        .toContain("Piloto:off");
    } finally {
      app.unmount();
    }
  });

  it.each(["inicial", "assíncrono", "reserva"])("filtra o catálogo %s de Ctrl+P", async origem => {
    const { engine } = createHarness({
      workingDirectory: tmpDir, homeDir: tmpHome, mock: true,
      governance: { allowedModels: model => model === "aceito" },
    });
    const models = ["aceito", "negado"].map(id => ({ id, name: id }));
    const app = render(<HarnessApp engine={engine} runOptions={{ workingDirectory: tmpDir }}
      availableModels={origem === "inicial" ? models : []}
      loadModels={origem === "assíncrono" ? async () => models : undefined}
      runtimeName="mock" sandboxKind="local" interactiveLoop />);
    try {
      await waitForKeyboard(app);
      await waitForFrame(app.lastFrame, f => f.includes("escolher modelo"));
      app.stdin.write("\x10");
      const frame = await waitForFrame(app.lastFrame, f => f.includes("modelos disponíveis"));
      expect(frame).toContain(origem === "reserva" ? "0 modelos disponíveis" : "1 modelos disponíveis");
      if (origem !== "reserva") expect(frame).toContain("aceito");
      expect(frame).not.toContain("negado");
      expect(frame).not.toContain("claude-sonnet");
    } finally {
      app.unmount();
    }
  });
});
