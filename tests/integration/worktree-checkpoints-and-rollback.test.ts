import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CopilotClient } from "@microsoft/copilot-sdk";
import {
  CopilotSdkRuntime,
  GitWorktreeSandbox,
  SessionStore,
  buildResumePlan,
  createHarness,
  type AgentRuntime,
  type StageRunRequest,
  type StageRunResponse,
} from "../../src/index.js";
import { runCli } from "../../src/cli.js";

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function git(args: string[], cwd: string): Promise<string> {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  const res = await execFileAsync("git", args, { cwd, env, encoding: "utf8" });
  return res.stdout.trim();
}

async function initGitRepo(): Promise<string> {
  const dir = await makeTempDir("devx-wt-int-repo-");
  await git(["init"], dir);
  await git(["config", "core.autocrlf", "false"], dir);
  await git(["config", "user.name", "Tester"], dir);
  await git(["config", "user.email", "tester@local"], dir);
  await git(["config", "commit.gpgsign", "false"], dir);
  await writeFile(path.join(dir, "README.md"), "# Projeto\n", "utf8");
  await git(["add", "README.md"], dir);
  await git(["commit", "-m", "commit inicial"], dir);
  return dir;
}

async function writeSimpleWorkflow(wfDir: string, content: string): Promise<void> {
  await mkdir(wfDir, { recursive: true });
  await writeFile(path.join(wfDir, "workflow.toml"), content, "utf8");
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Worktree checkpoints, rollback, parallel, resume e SDK track-changes (integration)", () => {
  it("rejeição no gate com revertChanges=true volta ao checkpoint anterior preservando etapa já aprovada", async () => {
    const homeDir = await makeTempDir("devx-wt-int-home-");
    const repo = await initGitRepo();
    const wfDir = await makeTempDir("devx-wt-wf-");

    await writeSimpleWorkflow(
      wfDir,
      `
id = "two-step"
name = "Duas Etapas"
description = "Testa checkpoint e reversão parcial"

[[stages]]
id = "step1"
title = "Etapa 1"
agent = "developer"
gate = "approval"
prompt_template = "Crie arquivo 1"

[[stages]]
id = "step2"
title = "Etapa 2"
reuse_session = true
agent = "developer"
gate = "approval"
max_attempts = 2
prompt_template = "Crie arquivo 2"
`,
    );

    const runtime: AgentRuntime = {
      name: "mock-writer",
      scriptMode: "mock",
      async executeStage(req: StageRunRequest): Promise<StageRunResponse> {
        if (req.stageId === "step1") {
          await writeFile(path.join(req.sandbox.workingDirectory, "etapa1.txt"), "aprovado\n", "utf8");
          return { status: "passed", output: "Etapa 1 pronta", invokedSkills: [] };
        }
        if (req.attempt === 1) {
          await writeFile(path.join(req.sandbox.workingDirectory, "ruim.txt"), "descartar\n", "utf8");
          await writeFile(path.join(req.sandbox.workingDirectory, "etapa2.txt"), "versao ruim\n", "utf8");
          return { status: "passed", output: "Etapa 2 tentativa 1", sdkSessionId: "revertida", sessionDetached: true, invokedSkills: [] };
        }
        expect(req.resumeSessionId).toBeUndefined();
        await writeFile(path.join(req.sandbox.workingDirectory, "etapa2.txt"), "versao boa\n", "utf8");
        return { status: "passed", output: "Etapa 2 tentativa 2", invokedSkills: [] };
      },
    };

    const sandbox = new GitWorktreeSandbox({ homeDir, runSlug: "two-step", runId: "rb01" });
    const store = new SessionStore({ homeDir });
    const harness = createHarness({
      workingDirectory: repo,
      homeDir,
      workflowDirs: [wfDir],
      runtime,
      sandbox,
      sessionStore: store,
    });

    const seenDiffs: Array<{ stageId: string; filesChanged: number; canRevert?: boolean }> = [];
    const state = await harness.engine.run({
      task: "Implementar com reversão parcial",
      workingDirectory: repo,
      workflowId: "two-step",
      worktreeFinalize: "apply",
      approvalHandler: async (req) => {
        seenDiffs.push({
          stageId: req.stageId,
          filesChanged: req.diffSummary?.filesChanged ?? 0,
          canRevert: req.canRevertStage,
        });
        if (req.stageId === "step2" && req.attempt === 1) {
          return { action: "revise", feedback: "Remova ruim.txt e refaça", revertChanges: true };
        }
        return { action: "approve" };
      },
    });

    expect(state.status).toBe("completed");
    expect(state.worktree?.status).toBe("applied");
    expect(seenDiffs[0]).toEqual({ stageId: "step1", filesChanged: 1, canRevert: true });
    expect(seenDiffs[1]).toEqual({ stageId: "step2", filesChanged: 2, canRevert: true });
    expect(seenDiffs[2]).toEqual({ stageId: "step2", filesChanged: 1, canRevert: true });

    // No repositório original: etapa1.txt e etapa2.txt (versao boa) existem; ruim.txt NÃO existe!
    expect(await readFile(path.join(repo, "etapa1.txt"), "utf8")).toBe("aprovado\n");
    expect(await readFile(path.join(repo, "etapa2.txt"), "utf8")).toBe("versao boa\n");
    await expect(access(path.join(repo, "ruim.txt"))).rejects.toThrow();

    // Sessão registrada sob o diretório ORIGINAL do projeto
    const listed = await store.list({ workingDirectory: repo });
    expect(listed.length).toBe(1);
    expect(listed[0]!.worktree?.status).toBe("applied");
  });

  it("bloco parallel aguarda todos os ramos (Promise.allSettled) antes de restaurar checkpoint em falha", async () => {
    const homeDir = await makeTempDir("devx-wt-par-home-");
    const repo = await initGitRepo();
    const wfDir = await makeTempDir("devx-wt-par-wf-");

    await writeSimpleWorkflow(
      wfDir,
      `
id = "par-rollback"
name = "Paralelo com Reversão"
description = "Valida reversão atômica do bloco parallel"

[[stages]]
id = "prep"
title = "Preparar"
agent = "developer"
gate = "none"
prompt_template = "Prep"

[[stages]]
id = "par"
title = "Análise Paralela"
kind = "parallel"
gate = "none"
max_attempts = 1

  [[stages.branches]]
  id = "b1"
  title = "Ramo 1"
  agent = "planner"
  prompt_template = "Ramo 1"

    [[stages.branches.outputs]]
    key = "b1_out"
    mode = "capture"

  [[stages.branches]]
  id = "b2"
  title = "Ramo 2"
  agent = "reviewer"
  prompt_template = "Ramo 2"

    [[stages.branches.outputs]]
    key = "b2_out"
    mode = "capture"
`,
    );

    const eventsOrder: string[] = [];
    const runtime: AgentRuntime = {
      name: "mock-par",
      scriptMode: "mock",
      async executeStage(req: StageRunRequest): Promise<StageRunResponse> {
        if (req.stageId === "prep") {
          await writeFile(path.join(req.sandbox.workingDirectory, "prep.txt"), "ok\n", "utf8");
          return { status: "passed", output: "prep ok", invokedSkills: [] };
        }
        expect(req.readOnlyStrict).toBe(true);
        if (req.stageId === "b1") {
          await writeFile(path.join(req.sandbox.workingDirectory, "par-sujo.txt"), "sujo\n", "utf8");
          await new Promise((r) => setTimeout(r, 80));
          eventsOrder.push("b1-finished");
          return { status: "passed", output: "b1 ok", invokedSkills: [] };
        }
        await new Promise((r) => setTimeout(r, 20));
        eventsOrder.push("b2-failed");
        return { status: "failed", output: "erro b2", invokedSkills: [], error: "Falha em b2" };
      },
    };

    const sandbox = new GitWorktreeSandbox({ homeDir, runSlug: "par-rb", runId: "par01" });
    const harness = createHarness({
      workingDirectory: repo,
      homeDir,
      workflowDirs: [wfDir],
      runtime,
      sandbox,
      sessionStore: null,
    });

    harness.engine.subscribe((ev) => {
      if (ev.type === "worktree.reverted") {
        eventsOrder.push("worktree-reverted");
      }
    });

    const state = await harness.engine.run({
      task: "Testar paralelo",
      workingDirectory: repo,
      workflowId: "par-rollback",
      autoApprove: true,
    });

    expect(state.status).toBe("failed");
    // Reversão só ocorreu APÓS ambos os ramos terminarem!
    expect(eventsOrder).toContain("b1-finished");
    expect(eventsOrder).toContain("b2-failed");
    expect(eventsOrder.indexOf("worktree-reverted")).toBeGreaterThan(eventsOrder.indexOf("b1-finished"));
    expect(eventsOrder.indexOf("worktree-reverted")).toBeGreaterThan(eventsOrder.indexOf("b2-failed"));

    // Worktree preservada (active), prep.txt mantido e par-sujo.txt revertido!
    expect(state.worktree?.status).toBe("active");
    expect(await readFile(path.join(state.worktree!.worktreePath, "prep.txt"), "utf8")).toBe("ok\n");
    await expect(access(path.join(state.worktree!.worktreePath, "par-sujo.txt"))).rejects.toThrow();

    // Limpeza
    await sandbox.discard({
      kind: "git-worktree",
      sandboxId: "cleanup",
      workingDirectory: state.worktree!.worktreePath,
      originalWorkingDirectory: state.worktree!.originalRoot,
      readonly: false,
      worktree: state.worktree,
    });
  });

  it("falha preserva worktree, permite devx resume na mesma worktree e depois aplica no repo original", async () => {
    const homeDir = await makeTempDir("devx-wt-res-home-");
    const repo = await initGitRepo();
    const wfDir = await makeTempDir("devx-wt-res-wf-");

    await writeSimpleWorkflow(
      wfDir,
      `
id = "resumable"
name = "Retomável"
description = "Falha na etapa 2 e retoma na mesma worktree"

[[stages]]
id = "s1"
title = "Etapa 1"
agent = "developer"
gate = "none"
prompt_template = "Passo 1"

[[stages]]
id = "s2"
title = "Etapa 2"
agent = "developer"
gate = "none"
max_attempts = 1
prompt_template = "Passo 2"
`,
    );

    let failStep2 = true;
    const runtime: AgentRuntime = {
      name: "mock-res",
      scriptMode: "mock",
      async executeStage(req: StageRunRequest): Promise<StageRunResponse> {
        if (req.stageId === "s1") {
          await writeFile(path.join(req.sandbox.workingDirectory, "s1.txt"), "feito 1\n", "utf8");
          return { status: "passed", output: "s1 ok", invokedSkills: [] };
        }
        if (failStep2) {
          await writeFile(path.join(req.sandbox.workingDirectory, "s2.txt"), "parcial");
          return { status: "failed", output: "falhou 2", invokedSkills: [], error: "Erro temporário" };
        }
        await writeFile(path.join(req.sandbox.workingDirectory, "s2.txt"), "feito 2\n", "utf8");
        return { status: "passed", output: "s2 ok", invokedSkills: [] };
      },
    };

    const store = new SessionStore({ homeDir });
    const sandbox1 = new GitWorktreeSandbox({ homeDir, runSlug: "resumable", runId: "res01" });
    const h1 = createHarness({
      workingDirectory: repo,
      homeDir,
      workflowDirs: [wfDir],
      runtime,
      sandbox: sandbox1,
      sessionStore: store,
    });

    const run1 = await h1.engine.run({
      task: "Fluxo retomável",
      workingDirectory: repo,
      workflowId: "resumable",
      autoApprove: true,
    });

    expect(run1.status).toBe("failed");
    expect(run1.worktree?.status).toBe("active");
    const wtPath = run1.worktree!.worktreePath;
    await expect(access(path.join(wtPath, "s1.txt"))).resolves.toBeUndefined();

    // Retoma via buildResumePlan (valida worktree existente!)
    const saved = await store.get(run1.runId);
    expect(saved?.worktree?.status).toBe("active");
    expect(saved?.workingDirectory).toBe(await realpath(repo));
    expect(saved?.worktree?.pendingTree).toBeTruthy();
    await writeFile(path.join(wtPath, "s2.txt"), "externo");
    await expect(buildResumePlan(saved!, { homeDir })).rejects.toThrow(/inesperadas/);
    await writeFile(path.join(wtPath, "s2.txt"), "parcial");
    const plan = await buildResumePlan(saved!, { homeDir });
    expect(plan.fromStage).toBe("s2");
    expect(plan.worktree?.worktreePath).toBe(wtPath);

    failStep2 = false;
    const sandbox2 = new GitWorktreeSandbox({ homeDir, existingWorktree: plan.worktree });
    const h2 = createHarness({
      workingDirectory: repo,
      homeDir,
      workflowDirs: [wfDir],
      runtime,

      sessionStore: store,
    });

    const run2 = await h2.engine.run({
      task: plan.task,
      sandboxOverride: sandbox2,
      workingDirectory: repo,
      workflowId: plan.workflowId,
      fromStage: plan.fromStage,
      resumedFromRunId: plan.resumedFromRunId,
      autoApprove: true,
      worktreeFinalize: "apply",
    });

    expect(run2.status).toBe("completed");
    expect(run2.worktree?.status).toBe("applied");
    expect(await readFile(path.join(repo, "s1.txt"), "utf8")).toBe("feito 1\n");
    expect(await readFile(path.join(repo, "s2.txt"), "utf8")).toBe("feito 2\n");
  });

  it("repositório aninhado não é perdido ao finalizar e a sessão segue aplicável pela CLI", async () => {
    const homeDir = os.homedir();
    const repo = await initGitRepo();
    const wfDir = await makeTempDir("devx-wt-nested-wf-");
    await writeSimpleWorkflow(wfDir, `
id = "scaffold"
name = "Scaffold"
description = "Cria um projeto com Git próprio"

[[stages]]
id = "s1"
title = "Criar"
agent = "developer"
gate = "none"
prompt_template = "Crie o projeto"

[[stages]]
id = "s2"
title = "Editar"
agent = "developer"
gate = "none"
prompt_template = "Edite o projeto"
`);
    const runtime: AgentRuntime = {
      name: "mock-scaffold",
      scriptMode: "mock",
      async executeStage(req: StageRunRequest): Promise<StageRunResponse> {
        const app = path.join(req.sandbox.workingDirectory, "novo-app");
        if (req.stageId === "s1") {
          await mkdir(app);
          await git(["init"], app);
          await git(["config", "core.autocrlf", "false"], app);
        }
        await writeFile(path.join(app, "main.ts"), `${req.stageId}\n`);
        if (req.stageId === "s1") {
          await git(["add", "-A"], app);
          await git(["-c", "user.name=T", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-m", "scaffold"], app);
        }
        return { status: "passed", output: "ok", invokedSkills: [] };
      },
    };
    const store = new SessionStore({ homeDir });
    const warnings: string[] = [];
    const run = (runId: string, options: Partial<Parameters<ReturnType<typeof createHarness>["engine"]["run"]>[0]>) => {
      const harness = createHarness({
        workingDirectory: repo, homeDir, workflowDirs: [wfDir], runtime, sessionStore: store,
        sandbox: new GitWorktreeSandbox({ homeDir, runSlug: "scaffold", runId }),
      });
      harness.engine.subscribe(event => {
        if (event.type === "runtime.warning") warnings.push(event.message);
      });
      return harness.engine.run({ task: "Criar projeto", workingDirectory: repo, workflowId: "scaffold", ...options });
    };

    const state = await run("nested1", { autoApprove: true, worktreeFinalize: "apply" });
    expect(state.status).toBe("completed");
    expect(state.worktree?.status).toBe("kept");
    expect(state.worktree?.finalDiffSummary?.statText).toMatch(/Aviso: .*novo-app/);
    expect(warnings.join("\n")).toMatch(/aninhado.*novo-app/);
    const app = path.join(state.worktree!.worktreePath, "novo-app");
    expect(await readFile(path.join(app, "main.ts"), "utf8")).toBe("s2\n");
    expect(await git(["status", "--porcelain"], repo)).toBe("");

    const seen: Array<string | undefined> = [];
    const kept = await run("nested2", {
      worktreeFinalizeHandler: request => {
        seen.push(request.lastApplyError?.reason);
        return seen.length === 1 ? { action: "keep", removeWorktreeDir: true } : { action: "discard" };
      },
    });
    expect(kept.worktree?.status).toBe("discarded");
    expect(seen).toEqual([undefined, expect.stringMatching(/aninhado.*novo-app/)]);

    const output: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation(text => { output.push(String(text)); });
    const error = vi.spyOn(console, "error").mockImplementation(text => { output.push(String(text)); });
    try {
      expect(await runCli(["worktree", "apply", state.runId])).toBe(1);
      expect(output.join("\n")).toMatch(/aninhado.*novo-app.*\.git interna/);
      expect(output.join("\n")).toContain("--include-nested");
      expect(await runCli(["worktree", "apply", state.runId, "--include-nested"])).toBe(0);
      const backup = `${state.worktree!.worktreePath}.git-internos`;
      expect(output.join("\n")).toContain(`O histórico dos repositórios internos está em ${backup}`);
      expect(await git(["--git-dir", path.join(backup, "novo-app", ".git"), "log", "--format=%s"], repo)).toBe("scaffold");
      await expect(runCli(["worktree", "diff", state.runId, "--include-nested"])).rejects.toThrow(/--include-nested/);
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
    expect(await readFile(path.join(repo, "novo-app", "main.ts"), "utf8")).toBe("s2\n");
  });

  it("CLI --mock --headless --worktree e subcomandos devx worktree list|diff|apply|discard", async () => {
    const repo = await initGitRepo();
    const logs: string[] = [];
    const spyLog = vi.spyOn(console, "log").mockImplementation((...args) => {
      logs.push(args.map(String).join(" "));
    });

    try {
      // Execução com --worktree-finalize keep (padrão seguro)
      const codeRun = await runCli([
        "run",
        "Corrigir bug simples",
        "--cwd",
        repo,
        "-w",
        "quick-fix",
        "--mock",
        "--headless",
        "-y",
        "--worktree",
        "--worktree-finalize",
        "keep",
      ]);
      expect(codeRun).toBe(0);

      // Lista worktrees em JSON
      logs.length = 0;
      const codeList = await runCli(["worktree", "list", "--cwd", repo, "--json"]);
      expect(codeList).toBe(0);
      const listJson = JSON.parse(logs.join("\n")) as Array<{ runId: string; worktree?: { status: string; worktreePath: string } }>;
      expect(listJson.length).toBeGreaterThanOrEqual(1);
      const runId = listJson[0]!.runId;
      expect(listJson[0]!.worktree?.status).toBe("kept");

      // Adiciona uma edição na worktree mantida para validar diff + discard
      await writeFile(path.join(listJson[0]!.worktree!.worktreePath, "nota.txt"), "alteração teste\n", "utf8");

      logs.length = 0;
      const codeDiff = await runCli(["worktree", "diff", runId]);
      expect(codeDiff).toBe(0);
      expect(logs.join("\n")).toContain("nota.txt");

      logs.length = 0;
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        expect(await runCli(["worktree", "discard", "../falso", "--yes"])).toBe(1);
        expect(await runCli(["worktree", "discard", runId, "extra", "--yes"])).toBe(1);
        if (!process.stdin.isTTY) expect(await runCli(["worktree", "discard", runId])).toBe(1);
      } finally {
        errors.mockRestore();
      }
      // Deixado por uma aplicação com --include-nested interrompida.
      const backup = `${listJson[0]!.worktree!.worktreePath}.git-internos`;
      await mkdir(path.join(backup, "app", ".git"), { recursive: true });
      const codeDiscard = await runCli(["worktree", "discard", runId, "--yes"]);
      expect(codeDiscard).toBe(0);
      expect(logs.join("\n")).toContain("descartadas");
      expect(logs.join("\n")).toContain(backup);
      await rm(backup, { recursive: true });

      // Verifica que devx history encontra a sessão no projeto original
      logs.length = 0;
      const codeHist = await runCli(["history", "list", "--cwd", repo, "--json"]);
      expect(codeHist).toBe(0);
      const histJson = JSON.parse(logs.join("\n")) as Array<{ runId: string; worktree?: { status: string } }>;
      expect(histJson.some((s) => s.runId === runId && s.worktree?.status === "discarded")).toBe(true);
    } finally {
      spyLog.mockRestore();
    }
  });

  it("CopilotSdkRuntime preserva filesystem.trackFileChanges em createSession e resumeSession, coleta workspaces.diff antes de disconnect() e bloqueia rewind sem confirmação", async () => {
    const repo = await initGitRepo();
    const callOrder: string[] = [];
    let capturedResumeOpts: Record<string, unknown> | undefined;

    const fakeSession = {
      sessionId: "sdk-sess-track-1",
      on: () => () => {},
      sendAndWait: async () => ({ data: { content: "Concluído" } }),
      rpc: {
        workspaces: {
          diff: async (params: { mode: string }) => {
            callOrder.push(`workspaces.diff:${params.mode}`);
            return {
              requestedMode: "session",
              mode: "session",
              isFallback: false,
              changes: [
                {
                  path: "README.md",
                  changeType: "modified",
                  diff: "--- a/README.md\n+++ b/README.md\n@@ -1 +1,2 @@\n # Projeto\n+linha nova\n",
                },
              ],
            };
          },
        },
        history: {
          listRewindPoints: async () => ({
            fileChangeTrackingEnabled: true,
            points: [{ eventId: "evt-1" }],
          }),
          previewRewind: async () => ({
            available: true,
            fileCount: 1,
            files: [{ path: "README.md", changeType: "modified" }],
          }),
          rewind: async ({ mode }: { mode: string }) => ({
            mode: callOrder.push(mode),
            outcome: "success",
            eventsRemoved: 2,
            restoredFiles: ["README.md"],
            skippedFiles: [],
          }),
        },
      },
      disconnect: async () => {
        callOrder.push("disconnect");
      },
    };

    const fakeClient = {
      start: async () => {},
      stop: async () => [],
      createSession: async () => fakeSession,
      resumeSession: async (_id: string, opts: Record<string, unknown>) => {
        capturedResumeOpts = opts;
        return fakeSession;
      },
    } as unknown as CopilotClient;

    const runtime = new CopilotSdkRuntime({
      clientFactory: () => fakeClient,
    });

    const res = await runtime.executeStage({
      workflowId: "quick",
      stageId: "implement",
      attempt: 1,
      prompt: "Editar README",
      resumeSessionId: "sdk-sess-track-1",
      trackFileChanges: true,
      agent: {
        id: "developer",
        name: "Dev",
        description: "Dev",
        prompt: "Dev",
        tools: ["edit"],
        default_skills: [],
        sourcePath: "/tmp/dev.toml",
      },
      subagents: [],
      requiredSkills: [],
      optionalSkillIds: [],
      skillProvider: { listSkills: async () => [], readSkill: async () => ({ content: "" }) },
      sandbox: {
        kind: "local",
        sandboxId: "local-1",
        workingDirectory: repo,
        originalWorkingDirectory: repo,
        readonly: false,
      },
      emit: () => {},
    });

    expect(capturedResumeOpts?.filesystem).toEqual({ trackFileChanges: true });
    expect(callOrder).toEqual(["workspaces.diff:session", "disconnect"]);
    expect(res.changePreview?.source).toBe("sdk-experimental");
    expect(res.changePreview?.filesChanged).toBe(1);
    expect(res.changePreview?.insertions).toBe(1);

    // Rewind em modo -y / não-interativo deve ser recusado sem tocar na sessão
    const blockedAuto = await runtime.experimentalRewindSession({
      sessionId: "sdk-sess-track-1",
      workingDirectory: repo,
      autoApprove: true,
    });
    expect(blockedAuto.rewound).toBe(false);
    expect(blockedAuto.reason).toMatch(/não-interativo/i);

    // Rewind com confirmação explícita funciona e exibe aviso experimental/não-atômico
    const unconfirmed = await runtime.experimentalRewindSession({
      sessionId: "sdk-sess-track-1", workingDirectory: repo, confirmRewind: () => true,
    });
    expect(unconfirmed.rewound).toBe(false);
    let warningText = "";
    const okRewind = await runtime.experimentalRewindSession({
      sessionId: "sdk-sess-track-1",
      workingDirectory: repo,
      confirmed: true,
      mode: "conversation-only",
      confirmRewind: async (preview) => {
        expect(preview.files[0]?.action).toBe("modified");
        warningText = preview.warning;
        return true;
      },
    });
    expect(callOrder).toContain("conversation");
    expect(okRewind.rewound).toBe(true);
    expect(warningText).toMatch(/EXPERIMENTAL/i);
    expect(warningText).toMatch(/NÃO ATÔMICO/i);

    // Fallback sinalizado quando SDK não expõe workspaces.diff
    await writeFile(path.join(repo, "README.md"), "# Projeto\nalterado localmente\n", "utf8");
    const fallbackClient = {
      start: async () => {},
      stop: async () => [],
      createSession: async (options: { filesystem?: unknown }) => ({
        filesystem: expect(options.filesystem).toEqual({ trackFileChanges: true }),
        sessionId: "sdk-sess-fb",
        on: () => () => {},
        sendAndWait: async () => ({ data: { content: "Ok" } }),
        disconnect: async () => {},
      }),
    } as unknown as CopilotClient;
    const fbRuntime = new CopilotSdkRuntime({ clientFactory: () => fallbackClient });
    const fbRes = await fbRuntime.executeStage({
      workflowId: "quick",
      stageId: "implement",
      attempt: 1,
      prompt: "Editar README",
      trackFileChanges: true,
      agent: {
        id: "developer",
        name: "Dev",
        description: "Dev",
        prompt: "Dev",
        tools: ["edit"],
        default_skills: [],
        sourcePath: "/tmp/dev.toml",
      },
      subagents: [],
      requiredSkills: [],
      optionalSkillIds: [],
      skillProvider: { listSkills: async () => [], readSkill: async () => ({ content: "" }) },
      sandbox: {
        kind: "local",
        sandboxId: "local-2",
        workingDirectory: repo,
        originalWorkingDirectory: repo,
        readonly: false,
      },
      emit: () => {},
    });
    expect(fbRes.status).toBe("passed");
    expect(fbRes.changePreview?.source).toBe("git-unstaged-fallback");
    expect(fbRes.changePreview?.filesChanged).toBe(1);
  });
});
