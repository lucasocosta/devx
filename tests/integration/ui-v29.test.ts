import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import http from "node:http";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildGateInboxRequest,
  buildPermissionInboxRequest,
  createHarness,
  ensureDevxUiRunning,
  GitWorktreeSandbox,
  MockAgentRuntime,
  probeUiDaemonDetailed,
  resolveLiveDir,
  SessionStore,
  startDevxUiServer,
  stopDevxUiDaemon,
  UI_ORIGIN_PROOF_HEADER,
  waitForInboxOnly,
  type DevxUiServerHandle,
  type LiveInboxContextMeta,
  type SessionRecord,
  type UiCatalogProject,
  type UiOverviewResponse,
  type UiRunDiffResponse,
  type UiSupervisedJobPublic,
} from "../../src/index.js";

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DIST_CLI = path.join(REPO_ROOT, "dist", "cli.js");
const tempDirs: string[] = [];
const openServers: DevxUiServerHandle[] = [];

async function makeTempDir(prefix = "devx-ui-v29-"): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Devx Test",
      GIT_AUTHOR_EMAIL: "test@devx.local",
      GIT_COMMITTER_NAME: "Devx Test",
      GIT_COMMITTER_EMAIL: "test@devx.local",
    },
  });
  return stdout.trim();
}

async function waitFor<T>(fn: () => Promise<T | undefined>, timeoutMs = 8_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val !== undefined) return val;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`waitFor timeout after ${timeoutMs}ms`);
}

function rawRequest(
  port: number,
  options: {
    method?: string;
    path: string;
    headers?: Record<string, string>;
    body?: string;
  },
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const bodyBuf = options.body !== undefined ? Buffer.from(options.body, "utf8") : undefined;
    const headers: Record<string, string> = {
      Host: `127.0.0.1:${port}`,
      ...(bodyBuf ? { "Content-Length": String(bodyBuf.length) } : {}),
      ...(options.headers ?? {}),
    };
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method: options.method ?? "GET",
        path: options.path,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

async function loginWebSession(ui: DevxUiServerHandle): Promise<{ cookie: string; proof: string }> {
  const authRes = await rawRequest(ui.port, {
    method: "POST",
    path: "/api/auth",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: ui.createLoginCode() }),
  });
  expect(authRes.status).toBe(200);
  const cookie = (authRes.headers["set-cookie"]?.[0] ?? "").split(";")[0]!;
  const { originProof } = JSON.parse(authRes.body) as { originProof: string };
  return { cookie, proof: originProof };
}

function writeHeaders(ui: DevxUiServerHandle, web: { cookie: string; proof: string }): Record<string, string> {
  return {
    Origin: `http://127.0.0.1:${ui.port}`,
    "Sec-Fetch-Site": "same-origin",
    "Content-Type": "application/json",
    Cookie: web.cookie,
    [UI_ORIGIN_PROOF_HEADER]: web.proof,
  };
}

afterEach(async () => {
  while (openServers.length > 0) {
    const s = openServers.pop()!;
    await s.close().catch(() => {});
  }
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    await rm(d, { recursive: true, force: true }).catch(() => {});
  }
});

describe("Torre de Controle v2.9.0 (2A web-only/supervisor + 2B worktree)", () => {
  it("2A-1: modo webOnlyInteractive sem TTY bloqueia/aborta de forma retomável em timeout sem auto-aprovar e aceita resposta Web", async () => {
    const dir = await makeTempDir("devx-webonly-");
    const liveDir = resolveLiveDir(dir);
    const ui = await startDevxUiServer({ port: 0, homeDir: dir, liveDir });
    openServers.push(ui);
    const web = await loginWebSession(ui);

    // 1. Timeout no gate em modo webOnlyInteractive → nunca auto-aprova (encerra como aborted com aviso de retomada)
    const harnessTimeout = createHarness({
      workingDirectory: REPO_ROOT,
      homeDir: dir,
      runtime: new MockAgentRuntime(),
    });
    const warnings: string[] = [];
    harnessTimeout.engine.subscribe((ev) => {
      if (ev.type === "runtime.warning") warnings.push(ev.message);
    });
    const timedOut = await harnessTimeout.engine.run({
      workflowId: "feature",
      workingDirectory: REPO_ROOT,
      task: "Testar timeout web-only",
      autoApprove: false,
      webOnlyInteractive: true,
      webOnlyPromptTimeoutMs: 120,
      webInboxAuthToken: ui.token,
    });
    expect(timedOut.status).toBe("aborted");
    expect(warnings.some((w) => w.includes("devx resume"))).toBe(true);

    // 2. Resposta pela Web UI aprova o gate e conclui em modo webOnlyInteractive sem nenhum handler de terminal!
    const harnessWeb = createHarness({
      workingDirectory: REPO_ROOT,
      homeDir: dir,
      runtime: new MockAgentRuntime(),
    });
    const runPromise = harnessWeb.engine.run({
      workflowId: "quick-fix",
      workingDirectory: REPO_ROOT,
      task: "Aprovar gate em modo web-only",
      autoApprove: false,
      webOnlyInteractive: true,
      webOnlyPromptTimeoutMs: 5_000,
      webInboxAuthToken: ui.token,
    });

    // Aprova qualquer gate que surgir na inbox até concluir
    let finished = false;
    void runPromise.finally(() => { finished = true; });
    const answered = new Set<string>();
    const deadline = Date.now() + 8_000;
    while (!finished && Date.now() < deadline) {
      const ovRes = await rawRequest(ui.port, {
        path: "/api/overview",
        headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
      });
      const ov = JSON.parse(ovRes.body) as UiOverviewResponse;
      for (const item of ov.inbox) {
        if (answered.has(item.requestId)) continue;
        answered.add(item.requestId);
        await rawRequest(ui.port, {
          method: "POST",
          path: `/api/inbox/${item.requestId}`,
          headers: writeHeaders(ui, web),
          body: JSON.stringify({ kind: item.kind, action: "approve" }),
        });
      }
      await new Promise((r) => setTimeout(r, 40));
    }

    const doneState = await runPromise;
    expect(doneState.status).toBe("completed");

    // 3. Gate obrigatório (gate_allow_skip = false) em modo webOnlyInteractive:
    //    deve aprovar via Web e gravar stageDecision com autoApproved === false!
    const wfDir = await makeTempDir("devx-mandatory-gate-");
    await writeFile(
      path.join(wfDir, "mandatory.toml"),
      [
        'id = "mandatory"',
        'name = "Gate Obrigatório"',
        'description = "Testa gate obrigatório web-only"',
        "",
        "[[stages]]",
        'id = "step1"',
        'title = "Etapa 1"',
        'agent = "developer"',
        'gate = "approval"',
        "gate_allow_skip = false",
        'prompt_template = "Execute {{task}}"',
        "",
      ].join("\n"),
      "utf8",
    );
    const harnessMandatory = createHarness({
      workingDirectory: REPO_ROOT,
      homeDir: dir,
      extraWorkflowDirs: [wfDir],
      runtime: new MockAgentRuntime(),
    });
    const mandPromise = harnessMandatory.engine.run({
      workflowId: "mandatory",
      workingDirectory: REPO_ROOT,
      task: "Gate obrigatório web-only",
      autoApprove: false,
      webOnlyInteractive: true,
      webOnlyPromptTimeoutMs: 5_000,
      webInboxAuthToken: ui.token,
    });
    let mandDone = false;
    void mandPromise.finally(() => { mandDone = true; });
    const mandAnswered = new Set<string>();
    const mandDeadline = Date.now() + 8_000;
    while (!mandDone && Date.now() < mandDeadline) {
      const ovRes = await rawRequest(ui.port, {
        path: "/api/overview",
        headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
      });
      const ov = JSON.parse(ovRes.body) as UiOverviewResponse;
      for (const item of ov.inbox) {
        if (mandAnswered.has(item.requestId)) continue;
        mandAnswered.add(item.requestId);
        await rawRequest(ui.port, {
          method: "POST",
          path: `/api/inbox/${item.requestId}`,
          headers: writeHeaders(ui, web),
          body: JSON.stringify({ kind: item.kind, action: "approve" }),
        });
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    const mandState = await mandPromise;
    expect(mandState.status).toBe("completed");
    const mandSession = await harnessMandatory.sessionStore!.getExact(mandState.runId);
    expect(mandSession?.stageDecisions?.step1?.autoApproved).toBe(false);

    // 4. managedApprovalRequired (webReplyBlocked === true) falha fechado imediatamente sem travar!
    const managedReq = buildPermissionInboxRequest(
      {
        runId: "run-managed",
        instanceId: "inst-managed",
        workflowId: "feature",
        workflowName: "Feature",
        workingDirectory: REPO_ROOT,
      },
      {
        id: "perm-1",
        workflowId: "feature",
        stageId: "build",
        stageTitle: "Build",
        agentId: "developer",
        attempt: 1,
        category: "shell",
        source: "devx",
        summary: "Executar comando gerenciado",
        target: "rm -rf /tmp/x",
        sessionRuleKey: "shell:rm",
        sessionRuleLabel: "rm",
        managedApprovalRequired: true,
      },
    );
    const blockedRes = await waitForInboxOnly({
      liveDir,
      inboxRequest: managedReq,
      authToken: ui.token,
      timeoutMs: 5_000,
      materializeWebResponse: () => ({ action: "approve_once" as const }),
    });
    expect(blockedRes.ok).toBe(false);
    if (!blockedRes.ok) expect(blockedRes.reason).toBe("web_reply_blocked");
  });

  it("2A-2: catálogo seguro, subprocesso supervisionado (__ui-worker via IPC), proteção de shutdown 409, abort e resume", async () => {
    const homeDir = await makeTempDir("devx-sup-home-");
    const repoDir = await makeTempDir("devx-sup-repo-");
    await git(repoDir, ["init", "-b", "main"]);
    await writeFile(path.join(repoDir, "README.md"), "# demo\n", "utf8");
    await git(repoDir, ["add", "README.md"]);
    await git(repoDir, ["commit", "-m", "init"]);

    const liveDir = resolveLiveDir(homeDir);
    const ui = await startDevxUiServer({
      port: 0,
      homeDir,
      liveDir,
      cliEntryPath: DIST_CLI,
      allowMockRuns: true,
      webOnlyPromptTimeoutMs: 15_000,
    });
    openServers.push(ui);
    const web = await loginWebSession(ui);

    // 1. POST /api/catalog/resolve exige escrita interativa estrita (sem Origin → 403)
    const noOrigin = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/catalog/resolve",
      headers: {
        "Content-Type": "application/json",
        Cookie: web.cookie,
        [UI_ORIGIN_PROOF_HEADER]: web.proof,
      },
      body: JSON.stringify({ cwd: repoDir }),
    });
    expect(noOrigin.status).toBe(403);

    // 2. Rejeita symlink como pasta de projeto
    if (process.platform !== "win32") {
      const symPath = path.join(homeDir, "repo-link");
      await symlink(repoDir, symPath);
      const symRes = await rawRequest(ui.port, {
        method: "POST",
        path: "/api/catalog/resolve",
        headers: writeHeaders(ui, web),
        body: JSON.stringify({ cwd: symPath }),
      });
      expect(symRes.status).toBe(400);
    }

    // 3. Resolve projeto real e devolve workflows estáticos com revisão SHA-256
    const resolveRes = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/catalog/resolve",
      headers: writeHeaders(ui, web),
      body: JSON.stringify({ cwd: repoDir }),
    });
    expect(resolveRes.status).toBe(200);
    const { project } = JSON.parse(resolveRes.body) as { ok: true; project: UiCatalogProject };
    expect(project.isGit).toBe(true);
    expect(project.isClean).toBe(true);
    const featureWf = project.workflows.find((w) => w.id === "feature")!;
    expect(featureWf).toBeDefined();
    expect(featureWf.revision).toMatch(/^[a-f0-9]{64}$/);

    // 4. Revisão divergente → 409
    const badRev = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/runs",
      headers: writeHeaders(ui, web),
      body: JSON.stringify({
        catalogId: project.catalogId,
        workflowId: featureWf.id,
        revision: "0".repeat(64),
        task: "revisão errada",
        worktree: false,
      }),
    });
    expect(badRev.status).toBe(409);

    // 5. Inicia subprocesso real __ui-worker em modo mock (fica pausado no 1º gate de feature!)
    const clientReqId = randomUUID();
    const launchRes = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/runs",
      headers: writeHeaders(ui, web),
      body: JSON.stringify({
        catalogId: project.catalogId,
        workflowId: featureWf.id,
        revision: featureWf.revision,
        task: "Execução supervisionada pela Web UI",
        worktree: false,
        clientRequestId: clientReqId,
        mock: true,
      }),
    });
    expect(launchRes.status).toBe(202);
    const { job } = JSON.parse(launchRes.body) as { ok: true; job: UiSupervisedJobPublic };
    expect(job.jobId).toBeTruthy();

    // Idempotência: mesmo clientRequestId retorna 200 com mesmo jobId; tarefa diferente → 409 conflict
    const replayLaunch = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/runs",
      headers: writeHeaders(ui, web),
      body: JSON.stringify({
        catalogId: project.catalogId,
        workflowId: featureWf.id,
        revision: featureWf.revision,
        task: "Execução supervisionada pela Web UI",
        worktree: false,
        clientRequestId: clientReqId,
        mock: true,
      }),
    });
    expect(replayLaunch.status).toBe(200);
    expect((JSON.parse(replayLaunch.body) as { job: UiSupervisedJobPublic }).job.jobId).toBe(job.jobId);

    const conflictLaunch = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/runs",
      headers: writeHeaders(ui, web),
      body: JSON.stringify({
        catalogId: project.catalogId,
        workflowId: featureWf.id,
        revision: featureWf.revision,
        task: "Tarefa diferente com mesmo clientRequestId",
        worktree: false,
        clientRequestId: clientReqId,
        mock: true,
      }),
    });
    expect(conflictLaunch.status).toBe(409);

    // Concorrência sem worktree: segundo job no mesmo projeto sem worktree → 409 project_busy_without_worktree
    const busyLaunch = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/runs",
      headers: writeHeaders(ui, web),
      body: JSON.stringify({
        catalogId: project.catalogId,
        workflowId: featureWf.id,
        revision: featureWf.revision,
        task: "Segunda execução simultânea sem worktree",
        worktree: false,
        mock: true,
      }),
    });
    expect(busyLaunch.status).toBe(409);

    // Aguarda filho iniciar e publicar runId + aparecer como supervised
    const startedJob = await waitFor(async () => {
      const res = await rawRequest(ui.port, {
        path: `/api/jobs/${job.jobId}`,
        headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
      });
      if (res.status !== 200) return undefined;
      const body = JSON.parse(res.body) as UiSupervisedJobPublic;
      return body.runId ? body : undefined;
    }, 10_000);
    const runId = startedJob.runId!;

    // 6. Enquanto há filho supervisionado ativo, POST /api/shutdown sem force retorna 409 jobs_active!
    const shutdownBusy = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/shutdown",
      headers: {
        Authorization: `Bearer ${ui.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });
    expect(shutdownBusy.status).toBe(409);

    // 7. Abortar run NÃO supervisionado retorna 409 not_supervised
    const abortUnknown = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/runs/run-terminal-nao-supervisionado/abort",
      headers: writeHeaders(ui, web),
      body: JSON.stringify({}),
    });
    expect(abortUnknown.status).toBe(409);

    // 8. Interrompe o filho supervisionado via POST /api/runs/:runId/abort → 202
    const abortRes = await rawRequest(ui.port, {
      method: "POST",
      path: `/api/runs/${encodeURIComponent(runId)}/abort`,
      headers: writeHeaders(ui, web),
      body: JSON.stringify({}),
    });
    expect(abortRes.status).toBe(202);

    // Aguarda filho encerrar limpo como aborted
    const abortedJob = await waitFor(async () => {
      const res = await rawRequest(ui.port, {
        path: `/api/jobs/${job.jobId}`,
        headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
      });
      const body = JSON.parse(res.body) as UiSupervisedJobPublic;
      return body.status === "aborted" || body.status === "failed" ? body : undefined;
    }, 10_000);
    expect(abortedJob.status).toBe("aborted");

    // 9. Retoma a sessão abortada via POST /api/runs/:runId/resume → 202 e aborta limpo em seguida
    const resumeRes = await rawRequest(ui.port, {
      method: "POST",
      path: `/api/runs/${encodeURIComponent(runId)}/resume`,
      headers: writeHeaders(ui, web),
      body: JSON.stringify({ feedback: "Seguir com cuidado", mock: true }),
    });
    expect(resumeRes.status).toBe(202);
    const { job: resumeJob } = JSON.parse(resumeRes.body) as { ok: true; job: UiSupervisedJobPublic };
    await waitFor(async () => {
      const res = await rawRequest(ui.port, {
        path: `/api/jobs/${resumeJob.jobId}`,
        headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
      });
      const body = JSON.parse(res.body) as UiSupervisedJobPublic;
      return body.status === "running" || body.status === "completed" ? body : undefined;
    }, 10_000);
    await rawRequest(ui.port, {
      method: "POST",
      path: `/api/runs/${encodeURIComponent(resumeJob.jobId)}/abort`,
      headers: writeHeaders(ui, web),
      body: JSON.stringify({}),
    });
    await waitFor(async () => {
      const res = await rawRequest(ui.port, {
        path: `/api/jobs/${resumeJob.jobId}`,
        headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
      });
      const body = JSON.parse(res.body) as UiSupervisedJobPublic;
      return !["starting", "running", "aborting"].includes(body.status) ? body : undefined;
    }, 10_000);

    // 10. Servidor real (allowMockRuns=false) recusa retomar sessão simulada (409 simulated_session_not_resumable)
    const realUi = await startDevxUiServer({ port: 0, homeDir, liveDir, allowMockRuns: false });
    openServers.push(realUi);
    const realWeb = await loginWebSession(realUi);
    const simResumeRes = await rawRequest(realUi.port, {
      method: "POST",
      path: `/api/runs/${encodeURIComponent(runId)}/resume`,
      headers: writeHeaders(realUi, realWeb),
      body: JSON.stringify({}),
    });
    expect(simResumeRes.status).toBe(409);
    expect((JSON.parse(simResumeRes.body) as { error: string }).error).toBe("simulated_session_not_resumable");

    // 11. Repositório com [include] indireto em .git/config: catálogo marca isClean=false sem executar filtros
    const incRepo = await makeTempDir("devx-inc-repo-");
    await git(incRepo, ["init", "-b", "main"]);
    await writeFile(path.join(incRepo, "a.txt"), "ok\n", "utf8");
    await git(incRepo, ["add", "a.txt"]);
    await git(incRepo, ["commit", "-m", "init"]);
    const gitCfgPath = path.join(incRepo, ".git", "config");
    const origCfg = await readFile(gitCfgPath, "utf8");
    await writeFile(gitCfgPath, `${origCfg}\n[include]\n\tpath = extra.cfg\n`, "utf8");
    const incRes = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/catalog/resolve",
      headers: writeHeaders(ui, web),
      body: JSON.stringify({ cwd: incRepo }),
    });
    expect(incRes.status).toBe(200);
    const incProj = (JSON.parse(incRes.body) as { project: UiCatalogProject }).project;
    expect(incProj.isGit).toBe(true);
    expect(incProj.isClean).toBe(false);

    // 12. Alteração no TOML local após resolver catálogo: filho rejeita pela revisão calculada sobre os bytes do parse!
    const localWfRepo = await makeTempDir("devx-localwf-repo-");
    await mkdir(path.join(localWfRepo, ".devx", "workflows"), { recursive: true });
    const localTomlPath = path.join(localWfRepo, ".devx", "workflows", "custom-rev.toml");
    await writeFile(
      localTomlPath,
      'id = "custom-rev"\nname = "Local v1"\ndescription = "Local v1"\n[[stages]]\nid = "s1"\ntitle = "S1"\nagent = "developer"\nprompt_template = "v1 {{task}}"\n',
      "utf8",
    );
    const localCatRes = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/catalog/resolve",
      headers: writeHeaders(ui, web),
      body: JSON.stringify({ cwd: localWfRepo }),
    });
    expect(localCatRes.status).toBe(200);
    const localProj = (JSON.parse(localCatRes.body) as { project: UiCatalogProject }).project;
    const customWf = localProj.workflows.find((w) => w.id === "custom-rev")!;
    expect(customWf).toBeDefined();
    // Modifica o TOML em disco após o catálogo ter sido resolvido
    await writeFile(
      localTomlPath,
      'id = "custom-rev"\nname = "Local v2 adulterado"\ndescription = "Local v2"\n[[stages]]\nid = "s1"\ntitle = "S1"\nagent = "developer"\nprompt_template = "v2 {{task}}"\n',
      "utf8",
    );
    const tamperedLaunch = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/runs",
      headers: writeHeaders(ui, web),
      body: JSON.stringify({
        catalogId: localProj.catalogId,
        workflowId: customWf.id,
        revision: customWf.revision,
        task: "Testar divergência de hash no filho",
        worktree: false,
        mock: true,
      }),
    });
    expect(tamperedLaunch.status).toBe(202);
    const { job: tamperedJob } = JSON.parse(tamperedLaunch.body) as { job: UiSupervisedJobPublic };
    const tamperedDone = await waitFor(async () => {
      const r = await rawRequest(ui.port, {
        path: `/api/jobs/${tamperedJob.jobId}`,
        headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
      });
      const b = JSON.parse(r.body) as UiSupervisedJobPublic;
      return b.status === "failed" || b.status === "completed" ? b : undefined;
    }, 8_000);
    expect(tamperedDone.status).toBe("failed");
    expect(tamperedDone.error).toContain("Revisão do workflow divergiu");

    // 13. Symlink externo em .devx/workflows é ignorado tanto no catálogo quanto no worker
    if (process.platform !== "win32") {
      const extWfDir = await makeTempDir("devx-ext-wf-");
      await writeFile(
        path.join(extWfDir, "evil-ext.toml"),
        'id = "evil-ext"\nname = "Externo"\n[[stages]]\nid = "s"\ntitle = "S"\nagent = "developer"\nprompt = "p"\n',
        "utf8",
      );
      const symRepo = await makeTempDir("devx-symwf-repo-");
      await mkdir(path.join(symRepo, ".devx"), { recursive: true });
      await symlink(extWfDir, path.join(symRepo, ".devx", "workflows"));
      const symCatRes = await rawRequest(ui.port, {
        method: "POST",
        path: "/api/catalog/resolve",
        headers: writeHeaders(ui, web),
        body: JSON.stringify({ cwd: symRepo }),
      });
      expect(symCatRes.status).toBe(200);
      const symProj = (JSON.parse(symCatRes.body) as { project: UiCatalogProject }).project;
      expect(symProj.workflows.some((w) => w.id === "evil-ext")).toBe(false);
    }
    // 14. Resume com worktree sob homeDir temporário + idempotência de replay de resume enquanto ativo!
    const wtRunLaunch = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/runs",
      headers: writeHeaders(ui, web),
      body: JSON.stringify({
        catalogId: project.catalogId,
        workflowId: featureWf.id,
        revision: featureWf.revision,
        task: "Testar resume com worktree em homeDir temporário",
        worktree: true,
        mock: true,
      }),
    });
    expect(wtRunLaunch.status).toBe(202);
    const { job: wtJob } = JSON.parse(wtRunLaunch.body) as { job: UiSupervisedJobPublic };
    const wtStarted = await waitFor(async () => {
      const r = await rawRequest(ui.port, {
        path: `/api/jobs/${wtJob.jobId}`,
        headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
      });
      const b = JSON.parse(r.body) as UiSupervisedJobPublic;
      return b.runId ? b : undefined;
    }, 10_000);
    await rawRequest(ui.port, {
      method: "POST",
      path: `/api/runs/${encodeURIComponent(wtStarted.runId!)}/abort`,
      headers: writeHeaders(ui, web),
      body: JSON.stringify({}),
    });
    await waitFor(async () => {
      const r = await rawRequest(ui.port, {
        path: `/api/jobs/${wtJob.jobId}`,
        headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
      });
      const b = JSON.parse(r.body) as UiSupervisedJobPublic;
      return !["starting", "running", "aborting"].includes(b.status) ? b : undefined;
    }, 10_000);

    const wtResumeReqId = randomUUID();
    const wtResume1 = await rawRequest(ui.port, {
      method: "POST",
      path: `/api/runs/${encodeURIComponent(wtStarted.runId!)}/resume`,
      headers: writeHeaders(ui, web),
      body: JSON.stringify({ feedback: "Continuar em homeDir isolado", clientRequestId: wtResumeReqId, mock: true }),
    });
    expect(wtResume1.status).toBe(202);
    const { job: wtResJob } = JSON.parse(wtResume1.body) as { job: UiSupervisedJobPublic };
    await waitFor(async () => {
      const r = await rawRequest(ui.port, {
        path: `/api/jobs/${wtResJob.jobId}`,
        headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
      });
      const b = JSON.parse(r.body) as UiSupervisedJobPublic;
      return b.status === "running" ? b : undefined;
    }, 10_000);
    // Replay idempotente do mesmo clientRequestId enquanto rodando retorna 200 (não 409 run_already_active!)
    const wtResumeReplay = await rawRequest(ui.port, {
      method: "POST",
      path: `/api/runs/${encodeURIComponent(wtStarted.runId!)}/resume`,
      headers: writeHeaders(ui, web),
      body: JSON.stringify({ feedback: "Continuar em homeDir isolado", clientRequestId: wtResumeReqId, mock: true }),
    });
    expect(wtResumeReplay.status).toBe(200);
    await rawRequest(ui.port, {
      method: "POST",
      path: `/api/runs/${encodeURIComponent(wtResJob.jobId)}/abort`,
      headers: writeHeaders(ui, web),
      body: JSON.stringify({}),
    });
    await waitFor(async () => {
      const r = await rawRequest(ui.port, {
        path: `/api/jobs/${wtResJob.jobId}`,
        headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
      });
      const b = JSON.parse(r.body) as UiSupervisedJobPublic;
      return !["starting", "running", "aborting"].includes(b.status) ? b : undefined;
    }, 10_000);
  }, 35_000);

  it("2B: POST /api/runs/:id/worktree valida expectedHeadCommit, detecta conflitos sob lock, aplica e descarta com confirmação de branch", async () => {
    const homeDir = await makeTempDir("devx-wt2b-home-");
    const repoDir = await makeTempDir("devx-wt2b-repo-");
    await git(repoDir, ["init", "-b", "main"]);
    await writeFile(path.join(repoDir, "app.ts"), "export const x = 1;\n", "utf8");
    await git(repoDir, ["add", "app.ts"]);
    await git(repoDir, ["commit", "-m", "init"]);

    const sessionStore = new SessionStore({ homeDir });
    const makeSession = (runId: string, wt: NonNullable<SessionRecord["worktree"]>): SessionRecord => ({
      version: 1,
      runId,
      workingDirectory: repoDir,
      task: "Testar finalização worktree 2B",
      workflowId: "feature",
      workflowName: "Feature",
      complexity: "simple",
      runtimeName: "mock",
      simulated: true,
      sandboxKind: "git-worktree",
      status: "completed",
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: 100,
      usage: {
        aiCredits: 0,
        aiCreditsReportedCalls: 0,
        aiCreditsStatus: "unavailable",
        premiumCost: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        reasoningTokens: 0,
        calls: 0,
      },
      modelsUsed: [],
      usageByModel: {},
      stages: [],
      stageRuns: [],
      timeline: [],
      loadedSkills: [],
      loadedAgents: [],
      decisions: [],
      interventions: [],
      userInputs: [],
      artifacts: {},
      artifactRecords: {},
      worktree: structuredClone(wt),
    });

    // Worktree 1: testar divergência de commit, conflito com árvore suja, e depois apply com sucesso
    const sb1 = new GitWorktreeSandbox({ homeDir });
    const ctx1 = await sb1.prepare(repoDir);
    await writeFile(path.join(ctx1.workingDirectory, "app.ts"), "export const x = 42;\n", "utf8");
    await sb1.createCheckpoint(ctx1, { stageId: "build", stageName: "Construir", attempt: 1 });
    await sessionStore.save(makeSession("run-wt-apply", ctx1.worktree!));

    const ui = await startDevxUiServer({ port: 0, homeDir, sessionStore });
    openServers.push(ui);
    const web = await loginWebSession(ui);

    const diffRes = await rawRequest(ui.port, {
      path: "/api/runs/run-wt-apply/diff?scope=total",
      headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
    });
    expect(diffRes.status).toBe(200);
    const diff = JSON.parse(diffRes.body) as UiRunDiffResponse;
    expect(diff.available).toBe(true);
    expect(diff.headCommit).toBe(ctx1.worktree!.headCommit);
    expect(diff.originalHeadCommit).toMatch(/^[a-f0-9]{40,64}$/);
    expect(diff.worktreeStatus).toBe("active");

    // 1. expectedOriginalHead ausente no apply → 400
    const missingOrigHead = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/runs/run-wt-apply/worktree",
      headers: writeHeaders(ui, web),
      body: JSON.stringify({
        action: "apply",
        expectedHeadCommit: diff.headCommit,
      }),
    });
    expect(missingOrigHead.status).toBe(400);

    // 2. expectedHeadCommit errado → 409 head_commit_mismatch
    const mismatchRes = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/runs/run-wt-apply/worktree",
      headers: writeHeaders(ui, web),
      body: JSON.stringify({
        action: "apply",
        expectedHeadCommit: "a".repeat(40),
        expectedOriginalHead: diff.originalHeadCommit,
      }),
    });
    expect(mismatchRes.status).toBe(409);

    // 3. Alteração local não commitada DENTRO da worktree → 409 worktree_dirty (bloqueia apply e discard!)
    await writeFile(path.join(ctx1.workingDirectory, "unreviewed.txt"), "nao revisado\n", "utf8");
    const dirtyWtApply = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/runs/run-wt-apply/worktree",
      headers: writeHeaders(ui, web),
      body: JSON.stringify({
        action: "apply",
        expectedHeadCommit: diff.headCommit,
        expectedOriginalHead: diff.originalHeadCommit,
      }),
    });
    expect(dirtyWtApply.status).toBe(409);
    const dirtyWtDiscard = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/runs/run-wt-apply/worktree",
      headers: writeHeaders(ui, web),
      body: JSON.stringify({
        action: "discard",
        expectedHeadCommit: diff.headCommit,
        confirmationBranch: ctx1.worktree!.branch,
      }),
    });
    expect(dirtyWtDiscard.status).toBe(409);
    await rm(path.join(ctx1.workingDirectory, "unreviewed.txt"), { force: true });

    // 4. HEAD original divergente → 409 apply_conflict (checado sob .apply.lock!)
    const origHeadDiverged = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/runs/run-wt-apply/worktree",
      headers: writeHeaders(ui, web),
      body: JSON.stringify({
        action: "apply",
        expectedHeadCommit: diff.headCommit,
        expectedOriginalHead: "b".repeat(40),
      }),
    });
    expect(origHeadDiverged.status).toBe(409);

    // 5. Repo original sujo → 409 apply_conflict (preserva worktree intacta)
    await writeFile(path.join(repoDir, "app.ts"), "export const x = 999;\n", "utf8");
    const dirtyRes = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/runs/run-wt-apply/worktree",
      headers: writeHeaders(ui, web),
      body: JSON.stringify({
        action: "apply",
        expectedHeadCommit: diff.headCommit,
        expectedOriginalHead: diff.originalHeadCommit,
      }),
    });
    expect(dirtyRes.status).toBe(409);

    // Restaura repo original limpo e aplica com sucesso → 200
    await git(repoDir, ["checkout", "--", "app.ts"]);
    const applyRes = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/runs/run-wt-apply/worktree",
      headers: writeHeaders(ui, web),
      body: JSON.stringify({
        action: "apply",
        expectedHeadCommit: diff.headCommit,
        expectedOriginalHead: diff.originalHeadCommit,
      }),
    });
    expect(applyRes.status).toBe(200);
    expect((await readFile(path.join(repoDir, "app.ts"), "utf8")).replace(/\r\n/g, "\n")).toBe(
      "export const x = 42;\n",
    );
    const updatedApplySession = await sessionStore.getExact("run-wt-apply");
    expect(updatedApplySession?.worktree?.status).toBe("applied");

    // Commit para deixar repo limpo para testar discard na Worktree 2
    await git(repoDir, ["add", "app.ts"]);
    await git(repoDir, ["commit", "-m", "apply wt1"]);

    // Worktree 2: testar discard exigindo confirmação exata do nome da branch
    const sb2 = new GitWorktreeSandbox({ homeDir });
    const ctx2 = await sb2.prepare(repoDir);
    await writeFile(path.join(ctx2.workingDirectory, "temp.ts"), "export const tmp = 1;\n", "utf8");
    await sb2.createCheckpoint(ctx2, { stageId: "build", stageName: "Construir", attempt: 1 });
    await sessionStore.save(makeSession("run-wt-discard", ctx2.worktree!));

    // Branch errada ou com espaço extra (sem trim!) → 400
    const badConfirm = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/runs/run-wt-discard/worktree",
      headers: writeHeaders(ui, web),
      body: JSON.stringify({
        action: "discard",
        expectedHeadCommit: ctx2.worktree!.headCommit,
        confirmationBranch: ` ${ctx2.worktree!.branch} `,
      }),
    });
    expect(badConfirm.status, badConfirm.body).toBe(400);

    // Sessão retomada mais recente compartilhando a mesma worktree → 409 superseded_by_resume
    const newerSession: SessionRecord = {
      ...makeSession("run-wt-discard-newer", ctx2.worktree!),
      startedAt: new Date(Date.now() + 60_000).toISOString(),
    };
    await sessionStore.save(newerSession);
    const supersededRes = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/runs/run-wt-discard/worktree",
      headers: writeHeaders(ui, web),
      body: JSON.stringify({
        action: "discard",
        expectedHeadCommit: ctx2.worktree!.headCommit,
        confirmationBranch: ctx2.worktree!.branch,
      }),
    });
    expect(supersededRes.status).toBe(409);

    // Commit direto extra na worktree (HEAD real divergiu do esperado) → 409 worktree_head_diverged, preserva branch!
    await writeFile(path.join(ctx2.workingDirectory, "extra-commit.txt"), "extra\n", "utf8");
    await git(ctx2.workingDirectory, ["add", "extra-commit.txt"]);
    await git(ctx2.workingDirectory, ["commit", "-m", "manual commit"]);
    const divergedDiscard = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/runs/run-wt-discard-newer/worktree",
      headers: writeHeaders(ui, web),
      body: JSON.stringify({
        action: "discard",
        expectedHeadCommit: ctx2.worktree!.headCommit,
        confirmationBranch: ctx2.worktree!.branch,
      }),
    });
    expect(divergedDiscard.status).toBe(409);
    // Reseta commit manual de volta para o commit revisado e descarta com sucesso → 200
    await git(ctx2.workingDirectory, ["reset", "--hard", ctx2.worktree!.headCommit]);

    // Descartando pela sessão mais recente → 200 e status === "discarded"
    // Antes disso, confirma que [include] em originalRoot bloqueia worktree-actions mesmo em modo branch-only!
    const origGitCfgPath = path.join(repoDir, ".git", "config");
    const savedOrigCfg = await readFile(origGitCfgPath, "utf8");
    await writeFile(origGitCfgPath, `${savedOrigCfg}\n[include]\n\tpath = extra.cfg\n`, "utf8");
    try {
      const blockedByFilter = await rawRequest(ui.port, {
        method: "POST",
        path: "/api/runs/run-wt-discard-newer/worktree",
        headers: writeHeaders(ui, web),
        body: JSON.stringify({
          action: "discard",
          expectedHeadCommit: ctx2.worktree!.headCommit,
          confirmationBranch: ctx2.worktree!.branch,
        }),
      });
      expect(blockedByFilter.status).toBe(409);
      expect((JSON.parse(blockedByFilter.body) as { error: string }).error).toBe("worktree_filters_unsupported");
    } finally {
      await writeFile(origGitCfgPath, savedOrigCfg, "utf8");
    }

    const okDiscard = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/runs/run-wt-discard-newer/worktree",
      headers: writeHeaders(ui, web),
      body: JSON.stringify({
        action: "discard",
        expectedHeadCommit: ctx2.worktree!.headCommit,
        confirmationBranch: ctx2.worktree!.branch,
      }),
    });
    expect(okDiscard.status).toBe(200);
    const updatedDiscardSession = await sessionStore.getExact("run-wt-discard-newer");
    expect(updatedDiscardSession?.worktree?.status).toBe("discarded");
  });

  it("v2.9.2: respeita default_model no worker Web, libera gate com saída > 16 KB e alterna Piloto automático via IPC respeitando governança", async () => {
    const tmp = await makeTempDir("devx-ui-v292-");
    const homeDir = path.join(tmp, "home");
    const repoDir = path.join(tmp, "repo");
    const liveDir = path.join(homeDir, ".devx", "live");
    await mkdir(path.join(homeDir, ".devx"), { recursive: true });
    await mkdir(repoDir, { recursive: true });
    await git(repoDir, ["init", "-b", "main"]);
    await writeFile(path.join(repoDir, "README.md"), "# demo\n", "utf8");
    await git(repoDir, ["add", "README.md"]);
    await git(repoDir, ["commit", "-m", "init"]);

    // Configura default_model e default_reasoning_effort no ~/.devx/config.toml do usuário
    await writeFile(
      path.join(homeDir, ".devx", "config.toml"),
      'default_model = "gpt-6-luna"\ndefault_reasoning_effort = "high"\n',
      "utf8",
    );

    // Workflow local simples com 1 etapa + gate para testar default_model e toggle de piloto ao vivo
    const wfDir = path.join(repoDir, ".devx", "workflows");
    await mkdir(wfDir, { recursive: true });
    await writeFile(
      path.join(wfDir, "pilot-test.toml"),
      [
        'id = "pilot-test"',
        'name = "Teste Piloto e Modelo"',
        'description = "Valida modelo padrão e piloto automático na Torre"',
        'version = "1.0.0"',
        "",
        "[[stages]]",
        'id = "plan"',
        'title = "Planejar"',
        'agent = "planner"',
        'prompt_template = "Crie um plano para {{task}}"',
        'gate = "approval"',
        "gate_allow_skip = false",
      ].join("\n"),
      "utf8",
    );
    await git(repoDir, ["add", ".devx/workflows/pilot-test.toml"]);
    await git(repoDir, ["commit", "-m", "add pilot-test workflow"]);

    const sessionStore = new SessionStore({ homeDir });
    const ui = await startDevxUiServer({
      port: 0,
      homeDir,
      liveDir,
      sessionStore,
      allowMockRuns: true,
      webOnlyPromptTimeoutMs: 15_000,
    });
    openServers.push(ui);
    const web = await loginWebSession(ui);

    // 1. Catálogo informa autopilotAllowed = true quando governança permite
    const catRes = await rawRequest(ui.port, {
      path: "/api/catalog",
      headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
    });
    expect(catRes.status).toBe(200);
    expect((JSON.parse(catRes.body) as { autopilotAllowed: boolean }).autopilotAllowed).toBe(true);

    // Resolve o projeto para obter catalogId + revision
    const resProj = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/catalog/resolve",
      headers: writeHeaders(ui, web),
      body: JSON.stringify({ cwd: repoDir }),
    });
    expect(resProj.status).toBe(200);
    const proj = (JSON.parse(resProj.body) as { project: { catalogId: string; workflows: Array<{ id: string; revision: string }> } }).project;
    const wf = proj.workflows.find((w) => w.id === "pilot-test")!;
    expect(wf).toBeDefined();

    // 2. Inicia execução supervisionada pela Web (com autopilot: false inicialmente)
    const startRes = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/runs",
      headers: writeHeaders(ui, web),
      body: JSON.stringify({
        catalogId: proj.catalogId,
        workflowId: wf.id,
        revision: wf.revision,
        task: "Validar modelo padrão e piloto",
        worktree: false,
        autopilot: false,
        mock: true,
      }),
    });
    expect(startRes.status).toBe(202);
    const { job } = JSON.parse(startRes.body) as { job: { jobId: string; autopilot: boolean } };
    expect(job.autopilot).toBe(false);

    // Aguarda o gate aparecer na inbox
    const gateItem = await waitFor(async () => {
      const ov = await rawRequest(ui.port, {
        path: "/api/overview",
        headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
      });
      if (ov.status !== 200) return undefined;
      const body = JSON.parse(ov.body) as { inbox: Array<{ requestId: string; runId: string; kind: string }> };
      return body.inbox.find((i) => i.kind === "gate");
    }, 15_000);

    // 3. Alterna Piloto automático ON e OFF via IPC (POST /api/runs/:id/autopilot)
    const onRes = await rawRequest(ui.port, {
      method: "POST",
      path: `/api/runs/${encodeURIComponent(gateItem.runId)}/autopilot`,
      headers: writeHeaders(ui, web),
      body: JSON.stringify({ enabled: true }),
    });
    expect(onRes.status).toBe(200);
    expect((JSON.parse(onRes.body) as { autopilot: boolean }).autopilot).toBe(true);

    // Overview reflete imediatamente autopilotEnabled: true e autopilotSupported: true
    const ovOn = await rawRequest(ui.port, {
      path: "/api/overview",
      headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
    });
    const activeOn = (JSON.parse(ovOn.body) as { active: Array<{ runId: string; autopilotEnabled?: boolean; autopilotSupported?: boolean }> }).active.find(
      (a) => a.runId === gateItem.runId,
    );
    expect(activeOn?.autopilotEnabled).toBe(true);
    expect(activeOn?.autopilotSupported).toBe(true);

    const offRes = await rawRequest(ui.port, {
      method: "POST",
      path: `/api/runs/${encodeURIComponent(gateItem.runId)}/autopilot`,
      headers: writeHeaders(ui, web),
      body: JSON.stringify({ enabled: false }),
    });
    expect(offRes.status).toBe(200);
    expect((JSON.parse(offRes.body) as { autopilot: boolean }).autopilot).toBe(false);

    // 4. Aprova o gate pela Web e verifica que a sessão concluiu usando default_model = "gpt-6-luna"!
    const approveRes = await rawRequest(ui.port, {
      method: "POST",
      path: `/api/inbox/${gateItem.requestId}`,
      headers: writeHeaders(ui, web),
      body: JSON.stringify({ action: "approve" }),
    });
    expect(approveRes.status).toBe(202);

    const finishedSession = await waitFor(async () => {
      const s = await sessionStore.getExact(gateItem.runId);
      return s && s.status === "completed" ? s : undefined;
    }, 15_000);
    expect(finishedSession.modelsUsed).toContain("gpt-6-luna");
    expect(finishedSession.stageRuns.some((sr) => sr.model === "gpt-6-luna")).toBe(true);

    // 5. Piloto em run não supervisionada retorna 409 not_supervised
    const notSupRes = await rawRequest(ui.port, {
      method: "POST",
      path: `/api/runs/${encodeURIComponent(gateItem.runId)}/autopilot`,
      headers: writeHeaders(ui, web),
      body: JSON.stringify({ enabled: true }),
    });
    expect(notSupRes.status).toBe(409);
    expect((JSON.parse(notSupRes.body) as { error: string }).error).toBe("not_supervised");

    // 6. waitForInboxOnly com gate de saída > 16 KB (previewTruncated) NÃO aborta e aceita aprovação Web!
    const hugeGateMeta: LiveInboxContextMeta = {
      runId: "run-huge-gate",
      instanceId: "inst-huge-gate",
      workflowId: "superpowers-devx",
      workflowName: "Superpowers",
      workingDirectory: repoDir,
    };
    const hugeGateReq = buildGateInboxRequest(hugeGateMeta, {
      workflowId: "superpowers-devx",
      stageId: "planejar",
      stageTitle: "Planejar entregas testáveis",
      agentId: "planner",
      attempt: 1,
      summary: "Revise o plano em .devx/specs/x/plan.md",
      output: "P".repeat(20_000),
      loadedSkills: [],
    });
    expect(hugeGateReq.previewTruncated).toBe(true);
    expect(hugeGateReq.webReplyBlocked).toBeUndefined();
    const waitHuge = waitForInboxOnly({
      liveDir,
      inboxRequest: hugeGateReq,
      authToken: ui.token,
      timeoutMs: 10_000,
      pollIntervalMs: 30,
      materializeWebResponse: (sub) =>
        sub.kind === "gate" ? { action: sub.action, feedback: sub.feedback } : undefined,
    });
    await waitFor(async () => {
      const ov = await rawRequest(ui.port, {
        path: "/api/overview",
        headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
      });
      const body = JSON.parse(ov.body) as { inbox: Array<{ requestId: string; previewTruncated?: boolean }> };
      return body.inbox.find((i) => i.requestId === hugeGateReq.requestId);
    }, 5_000);
    const approveHuge = await rawRequest(ui.port, {
      method: "POST",
      path: `/api/inbox/${hugeGateReq.requestId}`,
      headers: writeHeaders(ui, web),
      body: JSON.stringify({ action: "approve" }),
    });
    expect(approveHuge.status).toBe(202);
    const hugeOutcome = await waitHuge;
    expect(hugeOutcome).toEqual({ ok: true, response: { action: "approve", feedback: undefined } });

    // 7. Governança bloqueando approve-all recusa autopilot com 403 em /api/runs, /resume e /autopilot
    const govUi = await startDevxUiServer({
      port: 0,
      homeDir,
      liveDir,
      sessionStore,
      allowMockRuns: true,
      governance: { blockedPermissionModes: ["approve-all"] },
    });
    openServers.push(govUi);
    const govWeb = await loginWebSession(govUi);
    const govCat = await rawRequest(govUi.port, {
      path: "/api/catalog",
      headers: { Cookie: govWeb.cookie, [UI_ORIGIN_PROOF_HEADER]: govWeb.proof },
    });
    expect((JSON.parse(govCat.body) as { autopilotAllowed: boolean }).autopilotAllowed).toBe(false);
    const govProjRes = await rawRequest(govUi.port, {
      method: "POST",
      path: "/api/catalog/resolve",
      headers: writeHeaders(govUi, govWeb),
      body: JSON.stringify({ cwd: repoDir }),
    });
    const govProj = (JSON.parse(govProjRes.body) as { project: { catalogId: string; workflows: Array<{ id: string; revision: string }> } }).project;
    const govWf = govProj.workflows.find((w) => w.id === "pilot-test")!;
    const govRun = await rawRequest(govUi.port, {
      method: "POST",
      path: "/api/runs",
      headers: writeHeaders(govUi, govWeb),
      body: JSON.stringify({
        catalogId: govProj.catalogId,
        workflowId: govWf.id,
        revision: govWf.revision,
        task: "bloqueado",
        worktree: false,
        autopilot: true,
        mock: true,
      }),
    });
    expect(govRun.status).toBe(403);
    expect((JSON.parse(govRun.body) as { error: string }).error).toBe("autopilot_blocked_by_governance");

    const govToggle = await rawRequest(govUi.port, {
      method: "POST",
      path: `/api/runs/${encodeURIComponent(gateItem.runId)}/autopilot`,
      headers: writeHeaders(govUi, govWeb),
      body: JSON.stringify({ enabled: true }),
    });
    expect(govToggle.status).toBe(403);
    expect((JSON.parse(govToggle.body) as { error: string }).error).toBe("autopilot_blocked_by_governance");

    // 7b. POST /api/runs/:id/resume com autopilot: true sob governança também retorna 403
    const govResume = await rawRequest(govUi.port, {
      method: "POST",
      path: `/api/runs/${encodeURIComponent(gateItem.runId)}/resume`,
      headers: writeHeaders(govUi, govWeb),
      body: JSON.stringify({ autopilot: true }),
    });
    expect(govResume.status).toBe(403);
    expect((JSON.parse(govResume.body) as { error: string }).error).toBe("autopilot_blocked_by_governance");

    // 7c. POST /api/inbox/:requestId com action: "approve_autopilot" sob governança retorna 403 e GET /api/inbox omite a ação
    const govPermMeta: LiveInboxContextMeta = {
      runId: "run-gov-perm",
      instanceId: "inst-gov-perm",
      workflowId: "pilot-test",
      workflowName: "Teste",
      workingDirectory: repoDir,
    };
    const govPermReq = buildPermissionInboxRequest(
      govPermMeta,
      {
        workflowId: "pilot-test",
        stageId: "plan",
        stageTitle: "Planejar",
        agentId: "planner",
        attempt: 1,
        category: "read",
        source: "sdk",
        summary: "Ler README.md",
        target: "README.md",
        sessionRuleKey: "read:README.md",
        sessionRuleLabel: "leitura",
      },
      undefined,
      { allowAutopilot: true },
    );
    const govWaitPerm = waitForInboxOnly({
      liveDir,
      inboxRequest: govPermReq,
      authToken: govUi.token,
      timeoutMs: 10_000,
      pollIntervalMs: 30,
      materializeWebResponse: (sub) => (sub.kind === "permission" ? { action: sub.action } : undefined),
    });
    const visibleGovPerm = await waitFor(async () => {
      const inboxListRes = await rawRequest(govUi.port, {
        path: "/api/inbox",
        headers: { Cookie: govWeb.cookie, [UI_ORIGIN_PROOF_HEADER]: govWeb.proof },
      });
      const list = (JSON.parse(inboxListRes.body) as { items: Array<{ requestId: string; allowedActions?: string[] }> }).items;
      return list.find((i) => i.requestId === govPermReq.requestId);
    }, 5_000);
    expect(visibleGovPerm.allowedActions).not.toContain("approve_autopilot");

    const govInboxAutopilot = await rawRequest(govUi.port, {
      method: "POST",
      path: `/api/inbox/${govPermReq.requestId}`,
      headers: writeHeaders(govUi, govWeb),
      body: JSON.stringify({ action: "approve_autopilot" }),
    });
    expect(govInboxAutopilot.status).toBe(403);
    expect((JSON.parse(govInboxAutopilot.body) as { error: string }).error).toBe("autopilot_blocked_by_governance");

    // Aprovação comum (approve_once) continua funcionando normalmente
    const govInboxOnce = await rawRequest(govUi.port, {
      method: "POST",
      path: `/api/inbox/${govPermReq.requestId}`,
      headers: writeHeaders(govUi, govWeb),
      body: JSON.stringify({ action: "approve_once" }),
    });
    expect(govInboxOnce.status).toBe(202);
    expect(await govWaitPerm).toEqual({ ok: true, response: { action: "approve_once" } });

    // 7d. Filho real supervisionado lançado sob govUi (autopilot: false) propaga bloqueio ao engine (autopilotSupported: false)
    const govChildStart = await rawRequest(govUi.port, {
      method: "POST",
      path: "/api/runs",
      headers: writeHeaders(govUi, govWeb),
      body: JSON.stringify({
        catalogId: govProj.catalogId,
        workflowId: govWf.id,
        revision: govWf.revision,
        task: "Execucao sob governanca",
        worktree: false,
        autopilot: false,
        mock: true,
      }),
    });
    expect(govChildStart.status).toBe(202);
    const govGateItem = await waitFor(async () => {
      const ov = await rawRequest(govUi.port, {
        path: "/api/overview",
        headers: { Cookie: govWeb.cookie, [UI_ORIGIN_PROOF_HEADER]: govWeb.proof },
      });
      if (ov.status !== 200) return undefined;
      const body = JSON.parse(ov.body) as {
        active: Array<{ runId: string; autopilotSupported?: boolean; autopilotEnabled?: boolean }>;
        inbox: Array<{ requestId: string; runId: string; kind: string }>;
      };
      const g = body.inbox.find((i) => i.kind === "gate" && i.runId !== gateItem.runId);
      if (!g) return undefined;
      const act = body.active.find((a) => a.runId === g.runId);
      return act ? { gate: g, active: act } : undefined;
    }, 15_000);
    expect(govGateItem.active.autopilotSupported).toBe(false);
    expect(govGateItem.active.autopilotEnabled).toBe(false);
    await rawRequest(govUi.port, {
      method: "POST",
      path: `/api/inbox/${govGateItem.gate.requestId}`,
      headers: writeHeaders(govUi, govWeb),
      body: JSON.stringify({ action: "approve" }),
    });
    await waitFor(async () => {
      const s = await sessionStore.getExact(govGateItem.gate.runId);
      return s && s.status === "completed" ? s : undefined;
    }, 15_000);

    // 7e. Daemon em segundo plano (ensureDevxUiRunning) propaga governança (DEVX_UI_BLOCK_AUTOPILOT)
    const daemonHome = path.join(tmp, "daemon-gov-home");
    await mkdir(daemonHome, { recursive: true });
    try {
      const startedDaemon = await ensureDevxUiRunning({
        port: 0,
        homeDir: daemonHome,
        cliEntryPath: DIST_CLI,
        governance: { blockedPermissionModes: ["approve-all"] },
        waitForReady: true,
      });
      expect(startedDaemon?.started).toBe(true);
      const probed = await probeUiDaemonDetailed(daemonHome);
      expect(probed.status).toBe("live");
      if (probed.status === "live") {
        expect(probed.autopilotAllowed).toBe(false);
      }
    } finally {
      await stopDevxUiDaemon(daemonHome).catch(() => {});
    }
  }, 30_000);
});
