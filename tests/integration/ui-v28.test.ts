import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import http from "node:http";
import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  createHarness,
  GitWorktreeSandbox,
  LiveRunPublisher,
  LiveSteerWatcher,
  MockAgentRuntime,
  resolveLiveDir,
  SessionStore,
  startDevxUiServer,
  submitSteerCommand,
  UI_ORIGIN_PROOF_HEADER,
  type DevxUiServerHandle,
  type SessionRecord,
  type UiOverviewResponse,
  type UiRunDiffResponse,
} from "../../src/index.js";

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const tempDirs: string[] = [];
const openServers: DevxUiServerHandle[] = [];

async function makeTempDir(prefix = "devx-ui-v28-"): Promise<string> {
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

async function waitFor<T>(fn: () => Promise<T | undefined>, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val !== undefined) return val;
    await new Promise((r) => setTimeout(r, 30));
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

async function countGitObjects(repoDir: string): Promise<number> {
  const out = await git(repoDir, ["count-objects", "-v"]);
  let total = 0;
  for (const line of out.split(/\r?\n/)) {
    const m = /^(?:count|in-pack):\s+(\d+)$/.exec(line.trim());
    if (m) total += Number.parseInt(m[1]!, 10);
  }
  return total;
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

describe("Torre de Controle v2.8.0 (1A atividade, 1B diff, 1C steering)", () => {
  it("1A: /api/overview omite array activity preservando activitySeq, e /api/runs/:id entrega activity completo", async () => {
    const dir = await makeTempDir();
    const liveDir = resolveLiveDir(dir);
    const ui = await startDevxUiServer({ port: 0, homeDir: dir, liveDir });
    openServers.push(ui);
    const web = await loginWebSession(ui);

    const pub = new LiveRunPublisher({ liveDir, workingDirectory: dir, debounceMs: 5, heartbeatMs: 0 });
    const now = new Date().toISOString();
    pub.onEvent({
      type: "workflow.started",
      timestamp: now,
      runId: "run-act-http",
      workflowId: "feature",
      workflowName: "Feature",
      complexity: "simple",
      task: "Atividade HTTP",
      stages: [{ id: "build", title: "Construir", agent: "developer", gate: "none" }],
    });
    pub.onEvent({
      type: "stage.started",
      timestamp: now,
      stageId: "build",
      stageTitle: "Construir",
      agentId: "developer",
      attempt: 1,
      requiredSkills: [],
      optionalSkills: [],
      subagents: [],
    });
    pub.onEvent({
      type: "tool.started",
      timestamp: now,
      stageId: "build",
      toolCallId: "tc-1",
      toolName: "edit",
      args: { path: "src/app.ts" },
    });
    await pub.flush();

    const ovRes = await rawRequest(ui.port, {
      path: "/api/overview",
      headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
    });
    expect(ovRes.status).toBe(200);
    const ov = JSON.parse(ovRes.body) as UiOverviewResponse;
    expect(ov.active).toHaveLength(1);
    expect(ov.active[0]!.activitySeq).toBeGreaterThanOrEqual(2);
    expect(ov.active[0]!.activity).toBeUndefined();

    const detailRes = await rawRequest(ui.port, {
      path: "/api/runs/run-act-http",
      headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
    });
    expect(detailRes.status).toBe(200);
    const detail = JSON.parse(detailRes.body) as { live: { activity?: Array<{ tool: string; label?: string }> } };
    expect(detail.live.activity?.length).toBeGreaterThanOrEqual(2);
    expect(detail.live.activity?.some((a) => a.tool === "edit" && a.label === "src/app.ts")).toBe(true);

    await pub.close();
  });

  it("1B: GET /api/runs/:id/diff lê commits imutáveis sem gravar objetos Git, omite .env e redige segredos", async () => {
    const homeDir = await makeTempDir("devx-diff-home-");
    const repoDir = await makeTempDir("devx-diff-repo-");
    await git(repoDir, ["init", "-b", "main"]);
    await writeFile(path.join(repoDir, "app.ts"), "export function demoFn() {\n  return 1;\n}\n", "utf8");
    const pemLinesInit = [
      "-----BEGIN PRIVATE KEY-----",
      "LINE01AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      "LINE02BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
      "LINE03CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC",
      "LINE04DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD",
      "LINE05EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE",
      "LINE06FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF",
      "LINE07GGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGG",
      "LINE08HHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHH",
      "LINE09IIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIII",
      "LINE10JJJJJJJJJJJJJJJJJJJJJJJJJJJJJJJJJJ",
      "-----END PRIVATE KEY-----",
      "",
    ];
    await writeFile(path.join(repoDir, "pem-middle.txt"), pemLinesInit.join("\n"), "utf8");
    const hasPosixSpecialNames = process.platform !== "win32";
    if (hasPosixSpecialNames) {
      await writeFile(path.join(repoDir, "cert\\part.txt"), pemLinesInit.join("\n"), "utf8");
      await writeFile(path.join(repoDir, "pem-trailing.txt "), pemLinesInit.join("\n"), "utf8");
    }
    await git(repoDir, [
      "add",
      "app.ts",
      "pem-middle.txt",
      ...(hasPosixSpecialNames ? ["cert\\part.txt", "pem-trailing.txt "] : []),
    ]);
    await git(repoDir, ["commit", "-m", "init"]);

    const sandbox = new GitWorktreeSandbox({ worktreesDir: path.join(homeDir, "worktrees") });
    const ctx = await sandbox.prepare(repoDir);
    const wtPath = ctx.workingDirectory;

    const secretToken = "ghp_1234567890abcdef1234567890abcdef1234";
    const pemBodySecret = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC9SUPERSECRET";
    // Checkpoint 0: altera app.ts (com segredo + linha ++ literal), altera o MIOLO de pem-middle.txt (>3 linhas dos delimitadores),
    // e adiciona .env + "client cert.key" (extensão sensível com espaço e SEM a palavra secret)
    await writeFile(
      path.join(wtPath, "app.ts"),
      [
        "export function demoFn() {",
        "  const v = 2;",
        `  const tok = "${secretToken}";`,
        "++ heading literal",
        "  return v + tok.length;",
        "}",
        "",
      ].join("\n"),
      "utf8",
    );
    const pemLinesEdited = [...pemLinesInit];
    pemLinesEdited[5] = pemBodySecret;
    await writeFile(path.join(wtPath, "pem-middle.txt"), pemLinesEdited.join("\n"), "utf8");
    if (hasPosixSpecialNames) {
      await writeFile(path.join(wtPath, "cert\\part.txt"), pemLinesEdited.join("\n"), "utf8");
      await writeFile(path.join(wtPath, "pem-trailing.txt "), pemLinesEdited.join("\n"), "utf8");
    }
    await writeFile(path.join(wtPath, ".env"), "DATABASE_URL=postgres://user:pass@localhost/db\n", "utf8");
    await writeFile(path.join(wtPath, "client cert.key"), "TOP_SECRET_CLIENT_KEY\n", "utf8");
    const cp0 = await sandbox.createCheckpoint(ctx, { stageId: "stage-1", stageName: "Etapa 1", attempt: 1 });
    expect(cp0).toBeTruthy();

    // Checkpoint 1: adiciona arquivo extra.ts
    await writeFile(path.join(wtPath, "extra.ts"), "export const extra = true;\n", "utf8");
    const cp1 = await sandbox.createCheckpoint(ctx, { stageId: "stage-2", stageName: "Etapa 2", attempt: 1 });
    expect(cp1).toBeTruthy();

    // Também cria arquivo sujo NÃO commitado para garantir que diff não altera objetos Git
    await writeFile(path.join(wtPath, "dirty-uncommitted.txt"), "nao deve virar objeto git\n", "utf8");

    const sessionStore = new SessionStore({ homeDir });
    const session: SessionRecord = {
      version: 1,
      runId: "run-diff-1",
      workingDirectory: repoDir,
      task: "Testar diff seguro",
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
      worktree: structuredClone(ctx.worktree!),
    };
    await sessionStore.save(session);

    const ui = await startDevxUiServer({ port: 0, homeDir, sessionStore });
    openServers.push(ui);
    const web = await loginWebSession(ui);

    const objectsBefore = await countGitObjects(repoDir);

    // 1. Scope total
    const totalRes = await rawRequest(ui.port, {
      path: "/api/runs/run-diff-1/diff?scope=total",
      headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
    });
    expect(totalRes.status).toBe(200);
    expect(totalRes.body).not.toContain(secretToken);
    expect(totalRes.body).not.toContain(pemBodySecret);
    expect(totalRes.body).not.toContain("LINE05EEEE");
    expect(totalRes.body).not.toContain("DATABASE_URL");
    expect(totalRes.body).not.toContain("TOP_SECRET_CLIENT_KEY");
    expect(totalRes.body).not.toContain("client cert.key");
    const totalDiff = JSON.parse(totalRes.body) as UiRunDiffResponse;
    expect(totalDiff.available).toBe(true);
    expect(totalDiff.checkpoints).toHaveLength(2);
    // .env, client cert.key, pem-middle.txt (e cert\part.txt + "pem-trailing.txt " no POSIX) todos omitidos
    const sensitiveFiles = totalDiff.files.filter((f) => f.sensitive);
    expect(sensitiveFiles).toHaveLength(hasPosixSpecialNames ? 5 : 3);
    for (const sf of sensitiveFiles) {
      expect(sf.lines).toEqual([]);
      expect(sf.path).toMatch(/^Arquivo sensível #\d+ \(omitido\)$/);
    }
    expect(totalDiff.files.filter((f) => !f.sensitive).map((f) => f.path).sort()).toEqual(["app.ts", "extra.ts"]);
    const appFile = totalDiff.files.find((f) => f.path === "app.ts")!;
    expect(appFile.lines.some((l) => l.kind === "hunk" && /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@$/.test(l.text))).toBe(true);
    expect(appFile.lines.some((l) => l.kind === "add" && l.text.includes("[REDACTED]"))).toBe(true);
    expect(appFile.lines.some((l) => l.kind === "add" && l.text === "+++ heading literal")).toBe(true);
    expect(appFile.lines.some((l) => l.kind === "del" && l.text.includes("return 1;"))).toBe(true);

    // 2. Scope checkpoint específico (cp-1 = só extra.ts)
    const cpRes = await rawRequest(ui.port, {
      path: "/api/runs/run-diff-1/diff?scope=checkpoint&checkpointId=cp-1",
      headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
    });
    expect(cpRes.status).toBe(200);
    const cpDiff = JSON.parse(cpRes.body) as UiRunDiffResponse;
    expect(cpDiff.available).toBe(true);
    expect(cpDiff.files.map((f) => f.path)).toEqual(["extra.ts"]);

    // 3. Parâmetros inválidos
    const badScope = await rawRequest(ui.port, {
      path: "/api/runs/run-diff-1/diff?scope=dirty",
      headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
    });
    expect(badScope.status).toBe(400);

    const badCp = await rawRequest(ui.port, {
      path: "/api/runs/run-diff-1/diff?scope=checkpoint&checkpointId=HEAD~1",
      headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
    });
    expect(badCp.status).toBe(400);

    // 4. Garantia read-only: nenhum novo objeto Git foi criado (dirty-uncommitted.txt não foi snapshotado)
    const objectsAfter = await countGitObjects(repoDir);
    expect(objectsAfter).toBe(objectsBefore);

    // 5. Nome POSIX com byte UTF-8 inválido (0xFF) falha fechado (fail-closed) e nunca vaza miolo PEM
    if (process.platform !== "win32") {
      const badRepoDir = await makeTempDir("devx-diff-utf8-");
      await git(badRepoDir, ["init", "-b", "main"]);
      const badName = Buffer.concat([Buffer.from(badRepoDir, "utf8"), Buffer.from([0x2f, 0x70, 0x65, 0x6d, 0xff])]);
      await writeFile(badName, pemLinesInit.join("\n"), "utf8");
      await git(badRepoDir, ["add", "."]);
      await git(badRepoDir, ["commit", "-m", "init"]);
      const badSb = new GitWorktreeSandbox({ worktreesDir: path.join(homeDir, "worktrees-utf8") });
      const badCtx = await badSb.prepare(badRepoDir);
      const badWtName = Buffer.concat([Buffer.from(badCtx.workingDirectory, "utf8"), Buffer.from([0x2f, 0x70, 0x65, 0x6d, 0xff])]);
      await writeFile(badWtName, pemLinesEdited.join("\n"), "utf8");
      await badSb.createCheckpoint(badCtx, { stageId: "s1", stageName: "S1", attempt: 1 });
      await sessionStore.save({
        ...session,
        runId: "run-diff-utf8",
        workingDirectory: badRepoDir,
        worktree: structuredClone(badCtx.worktree!),
      });
      const utf8Res = await rawRequest(ui.port, {
        path: "/api/runs/run-diff-utf8/diff?scope=total",
        headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
      });
      expect(utf8Res.status).toBe(200);
      expect(utf8Res.body).not.toContain(pemBodySecret);
      const utf8Diff = JSON.parse(utf8Res.body) as UiRunDiffResponse;
      expect(utf8Diff.available).toBe(false);
      expect(utf8Diff.files).toEqual([]);
      await badSb.dispose(badCtx);
    }

    await sandbox.dispose(ctx);
  });

  it("1C: POST /api/runs/:id/steer aplica auth estrita, rejeita durante HITL e entrega ao vivo ao WorkflowEngine", async () => {
    const dir = await makeTempDir("devx-steer-");
    const liveDir = resolveLiveDir(dir);
    const ui = await startDevxUiServer({ port: 0, homeDir: dir, liveDir });
    openServers.push(ui);
    const web = await loginWebSession(ui);

    // 1. Testa rejeição de escrita sem Origin / Content-Type / sessão de navegador
    const noOrigin = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/runs/run-1/steer",
      headers: {
        "Content-Type": "application/json",
        Cookie: web.cookie,
        [UI_ORIGIN_PROOF_HEADER]: web.proof,
      },
      body: JSON.stringify({ instanceId: "inst-1", message: "oi" }),
    });
    expect(noOrigin.status).toBe(403);

    const bearerOnly = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/runs/run-1/steer",
      headers: {
        Origin: `http://127.0.0.1:${ui.port}`,
        "Content-Type": "application/json",
        Authorization: `Bearer ${ui.token}`,
      },
      body: JSON.stringify({ instanceId: "inst-1", message: "oi" }),
    });
    expect(bearerOnly.status).toBe(401);

    // 2. Testa fluxo real com WorkflowEngine + LiveSteerWatcher + HTTP POST/GET ACK
    let releaseStage!: () => void;
    const stageBlocked = new Promise<void>((r) => { releaseStage = r; });
    let steeredMessages: string[] = [];
    let stageStartedResolve!: () => void;
    const stageStarted = new Promise<void>((r) => { stageStartedResolve = r; });

    const baseMock = new MockAgentRuntime();
    const runtime = {
      name: "mock-steer",
      scriptMode: "mock" as const,
      async executeStage(req: Parameters<MockAgentRuntime["executeStage"]>[0]) {
        stageStartedResolve();
        await stageBlocked;
        return baseMock.executeStage(req);
      },
      async steer(_key: string, message: string) {
        steeredMessages.push(message);
        return true;
      },
    };

    const harness = createHarness({
      workingDirectory: REPO_ROOT,
      homeDir: dir,
      runtime,
    });

    const runPromise = harness.engine.run({
      workflowId: "feature",
      workingDirectory: REPO_ROOT,
      task: "Validar steering pela Web UI",
      enableWebInbox: true,
      webInboxAuthToken: ui.token,
      approvalHandler: async () => ({ action: "approve" }),
    });

    await stageStarted;
    const liveSnap = await waitFor(async () => {
      const ovRes = await rawRequest(ui.port, {
        path: "/api/overview",
        headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
      });
      const ov = JSON.parse(ovRes.body) as UiOverviewResponse;
      return ov.active.find((a) => a.steeringEnabled);
    });

    // InstanceId errado → 409
    const wrongInst = await rawRequest(ui.port, {
      method: "POST",
      path: `/api/runs/${encodeURIComponent(liveSnap.runId)}/steer`,
      headers: {
        Origin: `http://127.0.0.1:${ui.port}`,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
        Cookie: web.cookie,
        [UI_ORIGIN_PROOF_HEADER]: web.proof,
      },
      body: JSON.stringify({ instanceId: "wrong-inst", message: "teste" }),
    });
    expect(wrongInst.status).toBe(409);

    // Envio válido com UUID v4
    const commandId = randomUUID();
    const postRes = await rawRequest(ui.port, {
      method: "POST",
      path: `/api/runs/${encodeURIComponent(liveSnap.runId)}/steer`,
      headers: {
        Origin: `http://127.0.0.1:${ui.port}`,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
        Cookie: web.cookie,
        [UI_ORIGIN_PROOF_HEADER]: web.proof,
      },
      body: JSON.stringify({
        instanceId: liveSnap.instanceId,
        commandId,
        message: "Priorize validação de entrada",
      }),
    });
    expect(postRes.status).toBe(202);

    // Aguarda ACK assinado via GET /api/commands/:commandId
    const ack = await waitFor(async () => {
      const res = await rawRequest(ui.port, {
        path: `/api/commands/${commandId}`,
        headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
      });
      if (res.status !== 200) return undefined;
      const body = JSON.parse(res.body) as { status: string; stageId?: string };
      return body.status !== "pending" ? body : undefined;
    });
    expect(["immediate", "queued"]).toContain(ack.status);
    expect(steeredMessages).toContain("Priorize validação de entrada");

    // Reenvio idempotente do mesmo commandId retorna 200 com o ACK sem duplicar entrega
    const replayRes = await rawRequest(ui.port, {
      method: "POST",
      path: `/api/runs/${encodeURIComponent(liveSnap.runId)}/steer`,
      headers: {
        Origin: `http://127.0.0.1:${ui.port}`,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
        Cookie: web.cookie,
        [UI_ORIGIN_PROOF_HEADER]: web.proof,
      },
      body: JSON.stringify({
        instanceId: liveSnap.instanceId,
        commandId,
        message: "Priorize validação de entrada",
      }),
    });
    expect(replayRes.status).toBe(200);
    expect(steeredMessages).toHaveLength(1);

    // Reenvio com o MESMO commandId mas MENSAGEM DIFERENTE após ACK retorna 409 command_id_conflict
    const diffMsgAfterAck = await rawRequest(ui.port, {
      method: "POST",
      path: `/api/runs/${encodeURIComponent(liveSnap.runId)}/steer`,
      headers: {
        Origin: `http://127.0.0.1:${ui.port}`,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
        Cookie: web.cookie,
        [UI_ORIGIN_PROOF_HEADER]: web.proof,
      },
      body: JSON.stringify({
        instanceId: liveSnap.instanceId,
        commandId,
        message: "Mensagem adulterada com mesmo commandId",
      }),
    });
    expect(diffMsgAfterAck.status).toBe(409);

    // Injeta campo extra não assinado no .ack.json e verifica que GET /api/commands/:id o descarta
    const ackDiskPath = path.join(liveDir, "steer", `${commandId}.ack.json`);
    const rawAckObj = JSON.parse(await readFile(ackDiskPath, "utf8")) as Record<string, unknown>;
    rawAckObj.injectedUnsignedField = "malicious";
    await writeFile(ackDiskPath, JSON.stringify(rawAckObj), { encoding: "utf8", mode: 0o600 });
    const sanitizedAckRes = await rawRequest(ui.port, {
      path: `/api/commands/${commandId}`,
      headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
    });
    expect(sanitizedAckRes.status).toBe(200);
    const sanitizedAckBody = JSON.parse(sanitizedAckRes.body) as Record<string, unknown>;
    expect(sanitizedAckBody.injectedUnsignedField).toBeUndefined();
    expect(sanitizedAckBody.messageHash).toBeUndefined();

    // Libera execução
    releaseStage();
    await runPromise;

    // 3. POSTs concorrentes com mesmo commandId e mensagens distintas: exatamente 1 aceito e 1 conflito 409
    const raceCmdId = randomUUID();
    const [raceA, raceB] = await Promise.all([
      submitSteerCommand({
        liveDir,
        authToken: ui.token,
        runId: "run-race",
        instanceId: "inst-race",
        message: "mensagem A",
        commandId: raceCmdId,
      }),
      submitSteerCommand({
        liveDir,
        authToken: ui.token,
        runId: "run-race",
        instanceId: "inst-race",
        message: "mensagem B",
        commandId: raceCmdId,
      }),
    ]);
    expect([raceA.ok, raceB.ok].sort()).toEqual([false, true]);
    const loser = raceA.ok ? raceB : raceA;
    if (!loser.ok) expect(loser.status).toBe(409);
    await rm(path.join(liveDir, "steer", `${raceCmdId}.cmd.json`), { force: true });

    // 4. Falha ao gravar ACK (diretório somente leitura no POSIX) mantém .cmd.json e preserva entrega mesmo após passar o TTL
    if (process.platform !== "win32") {
      const failAckId = randomUUID();
      let steerCount = 0;
      const failSub = await submitSteerCommand({
        liveDir,
        authToken: ui.token,
        runId: "run-ack-fail",
        instanceId: "inst-ack-fail",
        message: "nao duplicar",
        commandId: failAckId,
        ttlMs: 120,
      });
      expect(failSub.ok).toBe(true);
      const steerDirPath = path.join(liveDir, "steer");
      const retryWatcher = new LiveSteerWatcher({
        liveDir,
        runId: "run-ack-fail",
        instanceId: "inst-ack-fail",
        resolveAuthToken: async () => ui.token,
        isHumanPromptActive: () => false,
        onSteer: async () => {
          steerCount += 1;
          return { delivery: "queued", stageId: "build" };
        },
      });
      await chmod(steerDirPath, 0o500);
      try {
        await retryWatcher.pollOnce();
        expect(steerCount).toBe(1);
        // .cmd.json permanece em disco enquanto ACK não pôde ser gravado
        expect(await readdir(steerDirPath)).toContain(`${failAckId}.cmd.json`);
        // Aguarda passar o TTL de 120ms antes de restaurar escrita e verifica que status segue "pending" (nunca "expired" falso!)
        await new Promise((r) => setTimeout(r, 160));
        const duringOutage = await rawRequest(ui.port, {
          path: `/api/commands/${failAckId}`,
          headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
        });
        expect(duringOutage.status).toBe(200);
        expect((JSON.parse(duringOutage.body) as { status: string }).status).toBe("pending");
      } finally {
        await chmod(steerDirPath, 0o700);
      }
      // Mesmo após o TTL expirar, grava o ACK real (queued) sem reexecutar onSteer nem sobrescrever com expired!
      await retryWatcher.pollOnce();
      await retryWatcher.stop();
      expect(steerCount).toBe(1);
      expect(await readdir(steerDirPath)).not.toContain(`${failAckId}.cmd.json`);
      const recoveredAck = await rawRequest(ui.port, {
        path: `/api/commands/${failAckId}`,
        headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
      });
      expect(recoveredAck.status).toBe(200);
      expect((JSON.parse(recoveredAck.body) as { status: string }).status).toBe("queued");

      // 4b. Se um .cmd.json sobreviver em disco mesmo após o ACK válido existir (ex.: falha anterior de rm),
      // o watcher preserva o ACK original ("queued") e apenas remove o .cmd.json sem sobrescrever com rejected/expired!
      const leftoverCmd = await submitSteerCommand({
        liveDir,
        authToken: ui.token,
        runId: "run-ack-fail",
        instanceId: "inst-ack-fail",
        message: "nao duplicar",
        commandId: failAckId,
      });
      expect(leftoverCmd.ok).toBe(true);
      // Simula arquivo .cmd.json residual ao lado do .ack.json válido já gravado
      const leftoverWatcher = new LiveSteerWatcher({
        liveDir,
        runId: "run-ack-fail",
        instanceId: "inst-ack-fail",
        resolveAuthToken: async () => ui.token,
        isHumanPromptActive: () => false,
        onSteer: async () => {
          steerCount += 1;
          return { delivery: "immediate" };
        },
      });
      const fakeCmdPayload = await readFile(path.join(steerDirPath, `${failAckId}.ack.json`), "utf8");
      // Cria um .cmd.json assinado de forma válida com o mesmo commandId (simulando falha de rm após ACK)
      const tempSteerDir = await makeTempDir("devx-cmd-gen-");
      await submitSteerCommand({
        liveDir: tempSteerDir,
        authToken: ui.token,
        runId: "run-ack-fail",
        instanceId: "inst-ack-fail",
        message: "nao duplicar",
        commandId: failAckId,
        ttlMs: 1,
      });
      const signedCmdRaw = await readFile(path.join(tempSteerDir, "steer", `${failAckId}.cmd.json`), "utf8");
      await writeFile(path.join(steerDirPath, `${failAckId}.cmd.json`), signedCmdRaw, { encoding: "utf8", mode: 0o600 });
      await new Promise((r) => setTimeout(r, 15));
      await leftoverWatcher.pollOnce();
      await leftoverWatcher.stop();
      expect(steerCount).toBe(1);
      expect(await readdir(steerDirPath)).not.toContain(`${failAckId}.cmd.json`);
      expect(await readFile(path.join(steerDirPath, `${failAckId}.ack.json`), "utf8")).toBe(fakeCmdPayload);
    }

    // 5. Confirma que LiveSteerWatcher rejeita quando há HITL ativo
    const watcherSteerCalls: string[] = [];
    const hitlWatcher = new LiveSteerWatcher({
      liveDir,
      runId: "run-hitl-reject",
      instanceId: "inst-hitl",
      resolveAuthToken: async () => ui.token,
      isHumanPromptActive: () => true,
      onSteer: async (msg) => {
        watcherSteerCalls.push(msg);
        return { delivery: "queued" };
      },
      pollIntervalMs: 50,
    });
    const cmdHitl = randomUUID();
    const sub = await submitSteerCommand({
      liveDir,
      authToken: ui.token,
      runId: "run-hitl-reject",
      instanceId: "inst-hitl",
      message: "nao deve entrar durante HITL",
      commandId: cmdHitl,
    });
    expect(sub.ok).toBe(true);
    await hitlWatcher.pollOnce();
    await hitlWatcher.stop();
    expect(watcherSteerCalls).toHaveLength(0);

    const hitlAckRes = await rawRequest(ui.port, {
      path: `/api/commands/${cmdHitl}`,
      headers: { Cookie: web.cookie, [UI_ORIGIN_PROOF_HEADER]: web.proof },
    });
    expect(hitlAckRes.status).toBe(200);
    expect((JSON.parse(hitlAckRes.body) as { status: string }).status).toBe("rejected");

    // 4. Reutilizar commandId em outra run/instância retorna 409 command_id_conflict
    const conflict = await submitSteerCommand({
      liveDir,
      authToken: ui.token,
      runId: "other-run",
      instanceId: "other-inst",
      message: "conflito",
      commandId: cmdHitl,
    });
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.status).toBe(409);

    // Sem .cmd.json órfão após entrega
    const steerEntries = await readdir(path.join(liveDir, "steer"));
    expect(steerEntries.filter((f) => f.endsWith(".cmd.json"))).toHaveLength(0);
  });
});
