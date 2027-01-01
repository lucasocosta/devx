import http from "node:http";
import vm from "node:vm";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  createDaemonLoginUrl,
  createHarness,
  ensureDevxUiRunning,
  isUiDaemonStateFromDeadProcess,
  loadOrCreateUiToken,
  LOCAL_BOOT_ID,
  LOCAL_MACHINE_ID,
  LOCAL_PID_SPACE,
  LiveRunPublisher,
  parseCliArgs,
  probeUiDaemon,
  probeUiDaemonDetailed,
  readUiDaemonState,
  resolveLiveDir,
  resolveUiTokenPath,
  runDevxUiBackgroundServer,
  SessionStore,
  shouldAutoStartUi,
  startDevxUiServer,
  stopDevxUiDaemon,
  UI_ORIGIN_PROOF_HEADER,
  uiCookieNameForPort,
  writeUiDaemonState,
  type DevxUiServerHandle,
  type UiOverviewResponse,
} from "../../src/index.js";

const CLI_DIST_ENTRY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/cli.js");

const tempDirs: string[] = [];
const openServers: DevxUiServerHandle[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "devx-ui-test-"));
  tempDirs.push(dir);
  return dir;
}

async function waitFor<T>(fn: () => Promise<T | undefined>, timeoutMs = 4_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val !== undefined) return val;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("Tempo limite excedido aguardando condição no teste.");
}

afterEach(async () => {
  await Promise.all(openServers.splice(0).map((s) => s.close().catch(() => {})));
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function rawRequest(
  port: number,
  options: { method?: string; path: string; headers?: Record<string, string>; body?: string; agent?: http.Agent | false },
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    if (options.body !== undefined) {
      headers["Content-Type"] ??= "application/json; charset=utf-8";
      headers["Content-Length"] = String(Buffer.byteLength(options.body, "utf8"));
    }
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method: options.method ?? "GET",
        path: options.path,
        headers,
        agent: options.agent ?? false,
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
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

describe("devx ui CLI parsing", () => {
  it("aceita devx ui com --port e --no-open e rejeita flags inválidas", () => {
    const basic = parseCliArgs(["ui"]);
    expect(basic.command).toBe("ui");
    expect(basic.uiPort).toBeUndefined();
    expect(basic.noOpen).toBeUndefined();

    const configured = parseCliArgs(["ui", "--port", "4321", "--no-open", "--foreground"]);
    expect(configured.command).toBe("ui");
    expect(configured.uiPort).toBe(4321);
    expect(configured.noOpen).toBe(true);
    expect(configured.uiForeground).toBe(true);

    expect(parseCliArgs(["ui", "status"])).toMatchObject({ command: "ui", subArgs: ["status"] });
    expect(parseCliArgs(["ui", "stop"])).toMatchObject({ command: "ui", subArgs: ["stop"] });

    expect(() => parseCliArgs(["ui", "--port", "70000"])).toThrow(/--port/);
    expect(() => parseCliArgs(["ui", "extra"])).toThrow(/Uso: devx ui/);
    expect(() => parseCliArgs(["ui", "stop", "--port", "4321"])).toThrow(/Opção inválida/);
    expect(() => parseCliArgs(["ui", "--cwd", "/tmp"])).toThrow(/Opção inválida/);
  });
});

describe("devx ui HTTP server & integração live com WorkflowEngine", () => {
  it("aplica segurança de Host, Origin, Sec-Fetch-Site, método, Bearer e token customizado codificado no fragmento", async () => {
    const homeDir = await makeTempDir();
    const customToken = "tok+special/with=chars&123";
    const ui = await startDevxUiServer({ homeDir, port: 0, token: customToken });
    openServers.push(ui);

    // URL de login usa código descartável (#code=...), NUNCA o Bearer permanente
    const loginUrl = ui.createLoginUrl();
    expect(loginUrl.startsWith(`${ui.url}/#code=`)).toBe(true);
    expect(loginUrl).not.toContain(customToken);

    // HTML raiz
    const root = await rawRequest(ui.port, { path: "/" });
    expect(root.status).toBe(200);
    expect(root.headers["x-frame-options"]).toBe("DENY");
    expect(root.headers["cache-control"]).toBe("no-store");
    expect(root.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(root.headers["content-security-policy"]).toContain("worker-src blob:");
    expect(root.body).toContain("devx · Torre de Controle");
    expect(root.body).toContain("URLSearchParams");

    // HEAD na raiz
    const head = await rawRequest(ui.port, { method: "HEAD", path: "/" });
    expect(head.status).toBe(200);
    expect(head.body).toBe("");

    // Método não permitido
    const post = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/overview",
      headers: { Authorization: `Bearer ${ui.token}` },
    });
    expect(post.status).toBe(405);

    // Host inválido (DNS rebinding)
    const badHost = await rawRequest(ui.port, {
      path: "/api/overview",
      headers: { Host: "evil.example:80", Authorization: `Bearer ${ui.token}` },
    });
    expect(badHost.status).toBe(403);

    // Origin externo
    const badOrigin = await rawRequest(ui.port, {
      path: "/api/overview",
      headers: { Origin: "http://evil.example", Authorization: `Bearer ${ui.token}` },
    });
    expect(badOrigin.status).toBe(403);

    // Sec-Fetch-Site cross-site
    const crossSite = await rawRequest(ui.port, {
      path: "/api/overview",
      headers: { "Sec-Fetch-Site": "cross-site", Authorization: `Bearer ${ui.token}` },
    });
    expect(crossSite.status).toBe(403);

    // API sem token / token errado
    const noAuth = await rawRequest(ui.port, { path: "/api/overview" });
    expect(noAuth.status).toBe(401);
    const wrongAuth = await rawRequest(ui.port, {
      path: "/api/overview",
      headers: { Authorization: "Bearer deadbeef" },
    });
    expect(wrongAuth.status).toBe(401);

    // GET /api/overview, /api/runs/:inexistente e /api/runs/:id/artifacts/:k não escrevem index.jsonl em disco
    const indexPath = path.join(homeDir, ".devx", "sessions", "index.jsonl");
    const okRes = await rawRequest(ui.port, {
      path: "/api/overview",
      headers: { Authorization: `Bearer ${ui.token}` },
    });
    expect(okRes.status).toBe(200);
    const missRun = await rawRequest(ui.port, {
      path: "/api/runs/run-missing1",
      headers: { Authorization: `Bearer ${ui.token}` },
    });
    expect(missRun.status).toBe(404);
    const missArt = await rawRequest(ui.port, {
      path: "/api/runs/run-missing1/artifacts/_custom_key",
      headers: { Authorization: `Bearer ${ui.token}` },
    });
    expect(missArt.status).toBe(404);
    expect(existsSync(indexPath)).toBe(false);

    // Parâmetro inválido
    const badRun = await rawRequest(ui.port, {
      path: "/api/runs/..%2Fetc",
      headers: { Authorization: `Bearer ${ui.token}` },
    });
    expect(badRun.status).toBe(400);

    // Encerramento rápido mesmo com conexão keep-alive aberta
    const keepAliveAgent = new http.Agent({ keepAlive: true });
    await rawRequest(ui.port, {
      path: "/api/overview",
      headers: { Authorization: `Bearer ${ui.token}` },
      agent: keepAliveAgent,
    });
    const t0 = Date.now();
    await ui.close();
    keepAliveAgent.destroy();
    expect(Date.now() - t0).toBeLessThan(2_000);
  });

  it("exibe execução ativa pausada em gate, rejeita prefixo de runId, lê artefatos e limpa liveDir ao concluir", async () => {
    const homeDir = await makeTempDir();
    const projectDir = await makeTempDir();
    const liveDir = resolveLiveDir(homeDir);
    const sessionStore = new SessionStore({ homeDir });
    const ui = await startDevxUiServer({ homeDir, port: 0, liveDir, sessionStore });
    openServers.push(ui);

    const { engine } = createHarness({
      workingDirectory: projectDir,
      homeDir,
      sessionStore,
      mock: true,
    });

    let releaseGate!: () => void;
    let gateOpened!: () => void;
    const gateOpenedPromise = new Promise<void>((r) => { gateOpened = r; });

    const runPromise = engine.run({
      task: "Adicionar endpoint de saúde",
      workingDirectory: projectDir,
      workflowId: "feature",
      autoApprove: false,
      approvalHandler: async (req) => {
        if (req.stageId === "plan") {
          gateOpened();
          await new Promise<void>((r) => { releaseGate = r; });
        }
        return { action: "approve" };
      },
    });

    await gateOpenedPromise;

    const overviewLive = await waitFor(async () => {
      const res = await rawRequest(ui.port, {
        path: "/api/overview",
        headers: { Authorization: `Bearer ${ui.token}` },
      });
      if (res.status !== 200) return undefined;
      const body = JSON.parse(res.body) as UiOverviewResponse;
      if (body.active.length === 1 && body.active[0]!.pendingHuman?.kind === "gate") return body;
      return undefined;
    });

    const activeRun = overviewLive.active[0]!;
    expect(activeRun.workflowId).toBe("feature");
    expect(activeRun.status).toBe("awaiting_approval");
    expect(activeRun.pendingHuman?.stageId).toBe("plan");
    expect(overviewLive.totals.waitingHumanCount).toBe(1);

    // Libera o gate e conclui o workflow
    releaseGate();
    const finalState = await runPromise;
    expect(finalState.status).toBe("completed");

    // Arquivo live deve ter sido removido do disco
    expect(await readdir(liveDir)).toEqual([]);

    const afterRes = await rawRequest(ui.port, {
      path: "/api/overview",
      headers: { Authorization: `Bearer ${ui.token}` },
    });
    expect(afterRes.status).toBe(200);
    const overviewAfter = JSON.parse(afterRes.body) as UiOverviewResponse;
    expect(overviewAfter.active).toHaveLength(0);
    expect(overviewAfter.recent.some((s) => s.runId === finalState.runId)).toBe(true);

    // Prefixo de runId NÃO é aceito (exige ID exato)
    const prefixRes = await rawRequest(ui.port, {
      path: `/api/runs/${encodeURIComponent(finalState.runId.slice(0, 6))}`,
      headers: { Authorization: `Bearer ${ui.token}` },
    });
    expect(prefixRes.status).toBe(404);

    // Detalhe do run exato e leitura de artefato
    const detailRes = await rawRequest(ui.port, {
      path: `/api/runs/${encodeURIComponent(finalState.runId)}`,
      headers: { Authorization: `Bearer ${ui.token}` },
    });
    expect(detailRes.status).toBe(200);
    const detail = JSON.parse(detailRes.body) as {
      runId: string;
      live: null;
      session: { status: string; workflowId: string };
      artifacts: Array<{ key: string }>;
    };
    expect(detail.live).toBeNull();
    expect(detail.session.status).toBe("completed");
    expect(detail.artifacts.length).toBeGreaterThan(0);

    const firstKey = detail.artifacts[0]!.key;
    const artRes = await rawRequest(ui.port, {
      path: `/api/runs/${encodeURIComponent(finalState.runId)}/artifacts/${encodeURIComponent(firstKey)}`,
      headers: { Authorization: `Bearer ${ui.token}` },
    });
    expect(artRes.status).toBe(200);
    const artBody = JSON.parse(artRes.body) as { key: string; content: string };
    expect(artBody.key).toBe(firstKey);
    expect(artBody.content.length).toBeGreaterThan(0);
  });

  it("nunca vaza segredo ghp_, worktree.branch nem padrão de governança item[...] em overview e run detail", async () => {
    const homeDir = await makeTempDir();
    const projectDir = await makeTempDir();
    const sessionStore = new SessionStore({
      homeDir,
      extraRedactPatterns: [/CLIENTE-INTERNO-\d+/g],
    });
    const secretItemId = "ghp_123456789012345678901234567890";
    const govSecret = "CLIENTE-INTERNO-983";
    const cp = `batch#1/item[${govSecret}]/${secretItemId}/step#1`;
    const now = new Date().toISOString();

    await sessionStore.save({
      version: 1,
      runId: "run-blksec",
      workingDirectory: projectDir,
      task: "Lote bloqueado",
      workflowId: "batch",
      workflowName: "Batch",
      complexity: "standard",
      runtimeName: "mock",
      simulated: true,
      sandboxKind: "git-worktree",
      status: "blocked",
      startedAt: now,
      finishedAt: now,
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
      modelsUsed: [`model-${govSecret}`],
      usageByModel: {},
      stages: [{ id: "batch", title: "Batch", agent: "developer", gate: "none", status: "blocked", attempts: 1 }],
      stageRuns: [
        {
          key: cp,
          stageId: "step",
          stageTitle: "Step",
          agentId: "developer",
          attempt: 1,
          gate: "none",
          callPath: cp,
          parentStageKey: `batch#1/${secretItemId}`,
          status: "blocked",
          startedAt: now,
          startedAtMs: Date.now(),
          finishedAt: now,
          durationMs: 50,
          requiredSkills: [],
          optionalSkills: [],
          loadedSkills: [],
          invokedSkills: [],
          subagents: [],
          tools: [],
          toolCounts: { total: 0, error: 0 },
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
        },
      ],
      timeline: [],
      artifacts: {},
      artifactRecords: { "_empty_note": { key: "_empty_note", source: "stage-capture", content: "" } },
      interventions: [],
      userInputs: [
        {
          id: "ui-1",
          timestamp: now,
          workflowId: "batch",
          stageId: "step",
          attempt: 1,
          callPath: cp,
          parentStageKey: `batch#1/${secretItemId}`,
          question: "Pergunta?",
          answer: "Resposta",
          wasFreeform: true,
        },
      ],
      permissionDecisions: [],
      decisions: [
        {
          timestamp: now,
          stageId: "step",
          callPath: cp,
          parentStageKey: `batch#1/${secretItemId}`,
          action: "approve",
        },
      ],
      blocker: {
        stageId: "step",
        callPath: cp,
        itemId: secretItemId,
        source: "verdict",
        reason: "Item bloqueado",
        createdAt: now,
      },
      loadedAgents: [],
      loadedSkills: [],
    });

    // Segunda sessão concluída SEM blocker, mas com segredo em worktree.branch
    await sessionStore.save({
      version: 1,
      runId: "run-wtsec1",
      workingDirectory: projectDir,
      task: "Worktree com segredo na branch",
      workflowId: "feature",
      workflowName: "Feature",
      complexity: "simple",
      runtimeName: "mock",
      simulated: true,
      sandboxKind: "git-worktree",
      status: "completed",
      startedAt: now,
      finishedAt: now,
      durationMs: 50,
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
      artifacts: {},
      artifactRecords: {},
      interventions: [],
      userInputs: [],
      permissionDecisions: [],
      decisions: [],
      worktree: {
        enabled: true,
        branch: `devx/${secretItemId}-${govSecret}`,
        baseCommit: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        headCommit: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        worktreePath: path.join(homeDir, "wt"),
        originalRoot: projectDir,
        status: "kept",
        checkpoints: [],
      },
      loadedAgents: [],
      loadedSkills: [],
    });

    const ui = await startDevxUiServer({ homeDir, port: 0, sessionStore });
    openServers.push(ui);

    const ov = await rawRequest(ui.port, {
      path: "/api/overview",
      headers: { Authorization: `Bearer ${ui.token}` },
    });
    expect(ov.status).toBe(200);
    expect(ov.body).not.toContain(secretItemId);
    expect(ov.body).not.toContain("ghp_1234567890");
    expect(ov.body).not.toContain(govSecret);

    const det = await rawRequest(ui.port, {
      path: "/api/runs/run-blksec",
      headers: { Authorization: `Bearer ${ui.token}` },
    });
    expect(det.status).toBe(200);
    expect(det.body).not.toContain(secretItemId);
    expect(det.body).not.toContain("ghp_1234567890");
    expect(det.body).not.toContain(govSecret);

    const wtDet = await rawRequest(ui.port, {
      path: "/api/runs/run-wtsec1",
      headers: { Authorization: `Bearer ${ui.token}` },
    });
    expect(wtDet.status).toBe(200);
    expect(wtDet.body).not.toContain(secretItemId);
    expect(wtDet.body).not.toContain(govSecret);

    // Artefato vazio presente apenas em artifactRecords com chave iniciada por "_"
    const emptyArt = await rawRequest(ui.port, {
      path: "/api/runs/run-blksec/artifacts/_empty_note",
      headers: { Authorization: `Bearer ${ui.token}` },
    });
    expect(emptyArt.status).toBe(200);
    expect(JSON.parse(emptyArt.body)).toMatchObject({ key: "_empty_note", content: "", truncated: false });
  });

  it("usa código descartável + cookie isolado por porta (sem Bearer no cookie), rotaciona 0644, autentica /api/health por desafio e testa subprocesso real", async () => {
    const homeDir = await makeTempDir();

    // Token persistido é estável entre chamadas concorrentes e criado com 0600
    const [t1, t2] = await Promise.all([loadOrCreateUiToken(homeDir), loadOrCreateUiToken(homeDir)]);
    expect(t1).toBe(t2);
    expect(t1).toMatch(/^[a-f0-9]{64}$/);

    // No POSIX, token com 0644 deve ser recusado e rotacionado atomicamente para 0600
    if (process.platform !== "win32") {
      const tokenPath = resolveUiTokenPath(homeDir);
      await chmod(tokenPath, 0o644);
      const rotated = await loadOrCreateUiToken(homeDir);
      expect(rotated).not.toBe(t1);
      const st = await stat(tokenPath);
      expect(st.mode & 0o077).toBe(0);
    }

    const token = await loadOrCreateUiToken(homeDir);

    // Sobe daemon v2.6.0 em porta efêmera (port: 0)
    const handle = await runDevxUiBackgroundServer({ homeDir, port: 0, appVersion: "2.6.0" });
    expect(handle).toBeDefined();
    openServers.push(handle!);

    // Segunda tentativa com a mesma versão reconhece instância viva e retorna undefined
    const second = await runDevxUiBackgroundServer({ homeDir, port: 0, appVersion: "2.6.0" });
    expect(second).toBeUndefined();

    // /api/health exige nonce válido e prova posse do token via HMAC (sem enviar Bearer)
    const badHealth = await rawRequest(handle!.port, { path: "/api/health" });
    expect(badHealth.status).toBe(400);
    const probed = await probeUiDaemon(homeDir);
    expect(probed?.state.port).toBe(handle!.port);
    expect(probed?.appVersion).toBe("2.6.0");

    // Código descartável de uso único (POST /api/login-code -> POST /api/auth)
    const codeRes = await rawRequest(handle!.port, {
      method: "POST",
      path: "/api/login-code",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(codeRes.status).toBe(200);
    const { code } = JSON.parse(codeRes.body) as { code: string };
    expect(code).not.toBe(token);

    const authRes = await rawRequest(handle!.port, {
      method: "POST",
      path: "/api/auth",
      body: JSON.stringify({ code }),
    });
    expect(authRes.status).toBe(200);
    const { originProof } = JSON.parse(authRes.body) as { ok: boolean; originProof: string };
    expect(originProof).toBeTruthy();
    expect(originProof).not.toBe(token);
    const setCookie = authRes.headers["set-cookie"]?.[0] ?? "";
    expect(setCookie).toContain(`${uiCookieNameForPort(handle!.port)}=`);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
    // Cookie NUNCA contém o Bearer permanente
    expect(setCookie).not.toContain(token);
    const cookiePair = setCookie.split(";")[0]!;

    // Reuso do mesmo código descartável falha com 401
    const replayCode = await rawRequest(handle!.port, {
      method: "POST",
      path: "/api/auth",
      body: JSON.stringify({ code }),
    });
    expect(replayCode.status).toBe(401);

    // Cookie SOZINHO (simulando outro serviço em 127.0.0.1:<outra-porta> reapresentando o cookie) é RECUSADO (401)
    const cookieOnlyReplay = await rawRequest(handle!.port, {
      path: "/api/overview",
      headers: { Cookie: cookiePair },
    });
    expect(cookieOnlyReplay.status).toBe(401);

    // Cookie + X-Devx-Ui-Proof (prova vinculada à origem em localStorage) acessa /api/overview sem Authorization
    const viaOriginBoundSession = await rawRequest(handle!.port, {
      path: "/api/overview",
      headers: { Cookie: cookiePair, [UI_ORIGIN_PROOF_HEADER]: originProof },
    });
    expect(viaOriginBoundSession.status).toBe(200);

    // Cookie + originProof NÃO autorizam /api/shutdown nem /api/login-code
    const shutdownCookieOnly = await rawRequest(handle!.port, {
      method: "POST",
      path: "/api/shutdown",
      headers: { Cookie: cookiePair, [UI_ORIGIN_PROOF_HEADER]: originProof },
    });
    expect(shutdownCookieOnly.status).toBe(401);
    const loginCodeCookieOnly = await rawRequest(handle!.port, {
      method: "POST",
      path: "/api/login-code",
      headers: { Cookie: cookiePair, [UI_ORIGIN_PROOF_HEADER]: originProof },
    });
    expect(loginCodeCookieOnly.status).toBe(401);

    // Dois listeners SIMULTÂNEOS (portas distintas garantidas): sessão da porta A não funciona na porta B
    const peerServer = await startDevxUiServer({ homeDir, port: 0, token });
    openServers.push(peerServer);
    expect(peerServer.port).not.toBe(handle!.port);
    const crossPortReplay = await rawRequest(peerServer.port, {
      path: "/api/overview",
      headers: { Cookie: cookiePair, [UI_ORIGIN_PROOF_HEADER]: originProof },
    });
    expect(crossPortReplay.status).toBe(401);
    await peerServer.close();

    // No POSIX: se ui.token virar 0644 enquanto o daemon está ATIVO, NÃO permite rotacionar nem subir duplicata
    if (process.platform !== "win32") {
      const tokenPath = resolveUiTokenPath(homeDir);
      await chmod(tokenPath, 0o644);
      const unhealthy = await probeUiDaemonDetailed(homeDir);
      expect(unhealthy.status).toBe("unhealthy");
      if (unhealthy.status === "unhealthy") {
        expect(unhealthy.reason).toBe("token_insecure_or_missing");
      }
      await expect(loadOrCreateUiToken(homeDir)).rejects.toThrow();
      await expect(runDevxUiBackgroundServer({ homeDir, port: 0, appVersion: "2.6.0" })).rejects.toThrow();
      expect(await ensureDevxUiRunning({ homeDir, port: 0, appVersion: "2.6.0", cliEntryPath: CLI_DIST_ENTRY })).toBeUndefined();
      // stopDevxUiDaemon retorna status "error" (não "not_running") e preserva ui.json
      const badStop = await stopDevxUiDaemon(homeDir);
      expect(badStop.stopped).toBe(false);
      expect(badStop.status).toBe("error");
      expect((await readUiDaemonState(homeDir))?.port).toBe(handle!.port);
      // Restaura 0600 para continuar o teste
      await chmod(tokenPath, 0o600);
    }

    // Upgrade automático: versão nova substitui daemon antigo via socket único autenticado (sem Bearer na rede)
    const upgraded = await runDevxUiBackgroundServer({ homeDir, port: 0, appVersion: "2.7.0" });
    expect(upgraded).toBeDefined();
    openServers.push(upgraded!);
    const probedNew = await probeUiDaemon(homeDir);
    expect(probedNew?.appVersion).toBe("2.7.0");
    expect(probedNew?.state.port).toBe(upgraded!.port);

    // stopDevxUiDaemon encerra via POST /api/shutdown no mesmo socket autenticado e limpa ui.json
    const stopped = await stopDevxUiDaemon(homeDir);
    expect(stopped).toEqual({ stopped: true, status: "stopped", port: upgraded!.port });
    expect(await probeUiDaemon(homeDir)).toBeUndefined();

    // Segundo stop quando já está parado retorna "not_running" (não erro)
    const stoppedAgain = await stopDevxUiDaemon(homeDir);
    expect(stoppedAgain).toEqual({ stopped: false, status: "not_running" });

    // Protocolo legado/incompatível com PID vivo: probe marca "unhealthy" e impede sobrescrever ui.json
    const legacyHome = await makeTempDir();
    await loadOrCreateUiToken(legacyHome);
    const legacyServer = http.createServer((_req, res) => {
      const body = JSON.stringify({ ok: true });
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
      res.end(body);
    });
    await new Promise<void>((resolve) => legacyServer.listen(0, "127.0.0.1", () => resolve()));
    const legacyPort = (legacyServer.address() as { port: number }).port;
    try {
      await writeUiDaemonState(
        {
          version: 1,
          appVersion: "2.0.0",
          pid: process.pid,
          pidSpace: LOCAL_PID_SPACE,
          host: os.hostname(),
          port: legacyPort,
          startedAt: new Date().toISOString(),
        },
        legacyHome,
      );
      const legacyProbe = await probeUiDaemonDetailed(legacyHome);
      expect(legacyProbe.status).toBe("unhealthy");
      if (legacyProbe.status === "unhealthy") {
        expect(legacyProbe.reason).toBe("protocol_or_auth_mismatch");
      }
      await expect(runDevxUiBackgroundServer({ homeDir: legacyHome, port: 0, appVersion: "2.7.0" })).rejects.toThrow();
      const legacyStop = await stopDevxUiDaemon(legacyHome);
      expect(legacyStop.stopped).toBe(false);
      expect(legacyStop.status).toBe("error");
      expect((await readUiDaemonState(legacyHome))?.port).toBe(legacyPort);
    } finally {
      await new Promise<void>((resolve) => legacyServer.close(() => resolve()));
    }

    // Teste real de subprocesso detached (ensureDevxUiRunning -> createDaemonLoginUrl -> stopDevxUiDaemon)
    if (existsSync(CLI_DIST_ENTRY)) {
      try {
        const spawned = await ensureDevxUiRunning({
          homeDir,
          port: 0,
          appVersion: "9.0.0",
          cliEntryPath: CLI_DIST_ENTRY,
          waitForReady: true,
        });
        expect(spawned).toBeDefined();
        expect(spawned!.started).toBe(true);
        expect(spawned!.pid).toBeGreaterThan(0);
        expect(spawned!.pid).not.toBe(process.pid);

        const login = await createDaemonLoginUrl(homeDir);
        expect(login?.loginUrl.startsWith(`${spawned!.url}/#code=`)).toBe(true);
        expect(login?.loginUrl).not.toContain(token);
        const subCode = new URLSearchParams(login!.loginUrl.split("#")[1] ?? "").get("code");
        expect(subCode).toBeTruthy();
        const subAuth = await rawRequest(spawned!.port, {
          method: "POST",
          path: "/api/auth",
          body: JSON.stringify({ code: subCode }),
        });
        expect(subAuth.status).toBe(200);
        const subBody = JSON.parse(subAuth.body) as { originProof: string };
        const subCookie = (subAuth.headers["set-cookie"]?.[0] ?? "").split(";")[0]!;
        // Cookie sozinho falha
        const subCookieOnly = await rawRequest(spawned!.port, {
          path: "/api/overview",
          headers: { Cookie: subCookie },
        });
        expect(subCookieOnly.status).toBe(401);
        // Cookie + prova da origem passa
        const subOv = await rawRequest(spawned!.port, {
          path: "/api/overview",
          headers: { Cookie: subCookie, [UI_ORIGIN_PROOF_HEADER]: subBody.originProof },
        });
        expect(subOv.status).toBe(200);
      } finally {
        const subStop = await stopDevxUiDaemon(homeDir);
        expect(subStop.stopped).toBe(true);
        expect(subStop.status).toBe("stopped");
      }
      expect(await probeUiDaemon(homeDir)).toBeUndefined();
    }

    // Política de shouldAutoStartUi
    expect(shouldAutoStartUi({ env: {}, interactive: true })).toBe(true);
    expect(shouldAutoStartUi({ env: {}, interactive: false })).toBe(false);
    expect(shouldAutoStartUi({ mock: true, env: {}, interactive: true })).toBe(false);
    expect(shouldAutoStartUi({ inCI: true, env: {}, interactive: true })).toBe(false);
    expect(shouldAutoStartUi({ nonInteractive: true, env: {}, interactive: true })).toBe(false);
    expect(shouldAutoStartUi({ env: { DEVX_NO_UI: "1" }, interactive: true })).toBe(false);
    expect(shouldAutoStartUi({ env: { VITEST: "true" }, interactive: true })).toBe(false);
  });

  it("executa o script da SPA contra o servidor real: troca #code por cookie + prova de origem, preserva favorito e bloqueia replay sem localStorage", async () => {
    const homeDir = await makeTempDir();
    const ui = await startDevxUiServer({ homeDir, port: 0, token: "spa-secret-bearer-token-99999999" });
    openServers.push(ui);

    const htmlRes = await rawRequest(ui.port, { path: "/" });
    expect(htmlRes.status).toBe(200);
    const scriptMatch = htmlRes.body.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch?.[1]).toBeTruthy();
    const scriptSource = scriptMatch![1]!;
    // Garante que o JS embutido é sintaticamente válido
    expect(() => new Function(scriptSource)).not.toThrow();

    async function runSpaBoot(options: {
      initialHash: string;
      initialCookie?: string;
      initialStorage?: Record<string, string>;
      initialHidden?: boolean;
      enableNotifications?: boolean;
      failWorkerAsync?: boolean;
      onBeforeFetch?: (ctx: {
        urlPath: string;
        callIndex: number;
        setCookieJar: (val: string) => void;
        setHidden: (val: boolean) => void;
        storage: Map<string, string>;
      }) => void | Promise<void>;
      waitUntil: (state: {
        requests: Array<{
          path: string;
          method: string;
          hasAuthHeader: boolean;
          hasCookie: boolean;
          hasOriginProof: boolean;
          status: number;
        }>;
        authDisplay: string;
        title: string;
        titleHistory: string[];
        faviconHref: string | null;
        kpiChildren: number;
        notifications: Array<{ title: string; body?: string; tag?: string }>;
      }) => boolean;
      waitTimeoutMs?: number;
    }) {
      const elements = new Map<string, any>();
      const makeNode = (tag: string, id?: string) => {
        const attrs = new Map<string, string>();
        const node: any = {
          tagName: tag.toUpperCase(),
          id: id ?? "",
          style: {} as Record<string, string>,
          className: "",
          textContent: "",
          value: "",
          children: [] as any[],
          options: [] as any[],
          scrollTop: 0,
          setAttribute(k: string, v: string) {
            attrs.set(k, String(v));
            if (k === "id") {
              this.id = v;
              elements.set(v, this);
            }
          },
          getAttribute(k: string) {
            return attrs.get(k) ?? null;
          },
          addEventListener(type: string, fn: (...args: any[]) => void) {
            if (!this._listeners) this._listeners = new Map();
            const list = this._listeners.get(type) ?? [];
            list.push(fn);
            this._listeners.set(type, list);
          },
          trigger(type: string, ev: any = {}) {
            for (const fn of (this._listeners?.get(type) ?? [])) fn(ev);
          },
          appendChild(child: any) {
            this.children.push(child);
            return child;
          },
          replaceChildren(...kids: any[]) {
            this.children = kids;
          },
          querySelector() { return null; },
          contains() { return false; },
        };
        if (id) elements.set(id, node);
        return node;
      };

      for (const id of [
        "favicon", "kpis", "attention-slot", "runs-slot", "toggle-notify",
        "auth-container", "layout", "main", "drawer", "status-dot",
        "last-updated", "repo-filter", "status-filter", "search-input",
        "refresh-now", "toggle-poll", "summary-count", "summary-live",
        "summary-human", "summary-cost",
      ]) {
        makeNode("div", id);
      }
      elements.get("auth-container").style.display = "none";

      let currentHash = options.initialHash;
      let replacedUrl: string | null = null;
      let cookieJar = options.initialCookie ?? "";
      const storage = new Map<string, string>(Object.entries(options.initialStorage ?? {}));
      const requests: Array<{
        path: string;
        method: string;
        hasAuthHeader: boolean;
        hasCookie: boolean;
        hasOriginProof: boolean;
        status: number;
      }> = [];
      const timers: ReturnType<typeof setInterval>[] = [];
      const notifications: Array<{ title: string; body?: string; tag?: string; requireInteraction?: boolean }> = [];
      let workerTerminatedCount = 0;
      let revokedBlobUrls = 0;
      class FailingAsyncWorker {
        onmessage: (() => void) | null = null;
        onerror: (() => void) | null = null;
        constructor() {
          setTimeout(() => {
            this.onerror?.();
          }, 15);
        }
        terminate() {
          workerTerminatedCount += 1;
        }
      }
      let docTitle = "devx · Torre de Controle";
      const titleHistory: string[] = [docTitle];
      class FakeNotification {
        static permission = options.enableNotifications ? "granted" : "default";
        static async requestPermission() { return FakeNotification.permission; }
        onclick: (() => void) | null = null;
        constructor(title: string, init?: { body?: string; tag?: string; requireInteraction?: boolean }) {
          notifications.push({ title, body: init?.body, tag: init?.tag, requireInteraction: init?.requireInteraction });
        }
        close() {}
      }
      const headChildren: any[] = [];
      const fakeHead = {
        children: headChildren,
        appendChild(child: any) {
          child.parentNode = fakeHead;
          headChildren.push(child);
          if (child.id) elements.set(child.id, child);
          return child;
        },
        removeChild(child: any) {
          const i = headChildren.indexOf(child);
          if (i >= 0) headChildren.splice(i, 1);
          child.parentNode = null;
          return child;
        },
      };
      const initialFav = elements.get("favicon");
      if (initialFav) fakeHead.appendChild(initialFav);

      const sandbox: Record<string, unknown> = {
        URLSearchParams,
        Date,
        Math,
        Number,
        String,
        Object,
        Array,
        Map,
        Set,
        Promise,
        Error,
        JSON,
        encodeURIComponent,
        setTimeout,
        clearTimeout,
        setInterval: (fn: () => void, ms: number) => {
          const t = setInterval(fn, ms);
          timers.push(t);
          return t;
        },
        clearInterval,
        ...(options.failWorkerAsync
          ? {
              Worker: FailingAsyncWorker,
              Blob: class FakeBlob { constructor(public parts: unknown[]) {} },
              URL: class FakeURL {
                static createObjectURL() { return "blob:http://127.0.0.1/fake-ticker"; }
                static revokeObjectURL() { revokedBlobUrls += 1; }
              },
            }
          : {}),
        ...(options.enableNotifications ? { Notification: FakeNotification } : {}),
        window: {
          focus: () => {},
          location: { pathname: "/", search: "", get hash() { return currentHash; } },
          history: {
            replaceState: (_s: unknown, _t: string, nextUrl: string) => {
              replacedUrl = nextUrl;
              currentHash = "";
            },
          },
          localStorage: {
            getItem: (k: string) => storage.get(k) ?? null,
            setItem: (k: string, v: string) => { storage.set(k, String(v)); },
            removeItem: (k: string) => { storage.delete(k); },
          },
          getSelection: () => null,
        },
        document: {
          head: fakeHead,
          get title() { return docTitle; },
          set title(v: string) {
            docTitle = String(v);
            if (titleHistory[titleHistory.length - 1] !== docTitle) titleHistory.push(docTitle);
          },
          hidden: Boolean(options.initialHidden),
          getElementById: (id: string) => elements.get(id) ?? null,
          createElement: (tag: string) => makeNode(tag),
          createTextNode: (txt: string) => ({ textContent: txt }),
          addEventListener: () => {},
        },
        navigator: { clipboard: { writeText: async () => {} } },
        fetch: async (urlPath: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
          const method = init?.method ?? "GET";
          const headers: Record<string, string> = { ...(init?.headers ?? {}) };
          if (cookieJar) headers.Cookie = cookieJar;
          const res = await rawRequest(ui.port, { method, path: urlPath, headers, body: init?.body });
          const sc = res.headers["set-cookie"]?.[0];
          if (sc) cookieJar = sc.split(";")[0]!;
          if (options.onBeforeFetch) {
            await options.onBeforeFetch({
              urlPath,
              callIndex: requests.length,
              setCookieJar: (val: string) => { cookieJar = val; },
              setHidden: (val: boolean) => { (sandbox.document as { hidden: boolean }).hidden = val; },
              storage,
            });
          }
          requests.push({
            path: urlPath,
            method,
            hasAuthHeader: Boolean(headers.Authorization),
            hasCookie: Boolean(headers.Cookie),
            hasOriginProof: Boolean(headers["X-Devx-Ui-Proof"] || headers[UI_ORIGIN_PROOF_HEADER]),
            status: res.status,
          });
          return {
            ok: res.status >= 200 && res.status < 300,
            status: res.status,
            json: async () => JSON.parse(res.body),
          };
        },
      };

      try {
        vm.runInNewContext(scriptSource, sandbox);
        await waitFor(
          async () =>
            options.waitUntil({
              requests,
              authDisplay: elements.get("auth-container").style.display,
              title: docTitle,
              titleHistory,
              faviconHref: elements.get("favicon").getAttribute("href"),
              kpiChildren: elements.get("kpis").children.length,
              notifications,
            })
              ? true
              : undefined,
          options.waitTimeoutMs ?? 5_000,
        );
      } finally {
        for (const t of timers) clearInterval(t);
      }

      return {
        replacedUrl,
        cookieJar,
        storage: Object.fromEntries(storage.entries()),
        requests,
        title: docTitle,
        titleHistory,
        faviconHref: elements.get("favicon").getAttribute("href"),
        statusDotClass: elements.get("status-dot").className,
        kpiChildren: elements.get("kpis").children.length,
        workerTerminatedCount,
        revokedBlobUrls,
        notifications,
        authDisplay: elements.get("auth-container").style.display,
        layoutDisplay: elements.get("layout").style.display,
      };
    }

    // 1) Código descartável válido: limpa hash, troca em /api/auth, salva prova de origem (sem Bearer) e busca /api/overview
    const loginUrl = ui.createLoginUrl();
    const validHash = "#" + (loginUrl.split("#")[1] ?? "");
    const okBoot = await runSpaBoot({
      initialHash: validHash,
      waitUntil: ({ requests }) => requests.some((r) => r.path.startsWith("/api/overview") && r.status === 200),
    });
    expect(okBoot.replacedUrl).toBe("/");
    expect(okBoot.cookieJar).toContain(`${uiCookieNameForPort(ui.port)}=`);
    expect(okBoot.cookieJar).not.toContain(ui.token);
    expect(okBoot.storage.devx_ui_origin_proof).toBeTruthy();
    expect(okBoot.storage.devx_ui_origin_proof).not.toContain(ui.token);
    expect(okBoot.requests[0]).toMatchObject({ path: "/api/auth", method: "POST", status: 200 });
    expect(
      okBoot.requests.some(
        (r) => r.path.startsWith("/api/overview") && r.status === 200 && r.hasCookie && r.hasOriginProof && !r.hasAuthHeader,
      ),
    ).toBe(true);
    expect(okBoot.authDisplay).toBe("none");

    // 2) Favorito na mesma origem (cookie + localStorage, sem hash): carrega /api/overview direto sem pedir login
    const bookmarkBoot = await runSpaBoot({
      initialHash: "",
      initialCookie: okBoot.cookieJar,
      initialStorage: okBoot.storage,
      waitUntil: ({ requests }) => requests.some((r) => r.path.startsWith("/api/overview") && r.status === 200),
    });
    expect(bookmarkBoot.authDisplay).toBe("none");

    // 3) Replay do cookie sem localStorage da origem: recebe 401 e abre auth-gate
    const cookieOnlyBoot = await runSpaBoot({
      initialHash: "",
      initialCookie: okBoot.cookieJar,
      initialStorage: {},
      waitUntil: ({ authDisplay }) => authDisplay === "block",
    });
    expect(cookieOnlyBoot.requests[0]).toMatchObject({ path: "/api/overview?limit=40", status: 401, hasCookie: true, hasOriginProof: false });
    expect(cookieOnlyBoot.authDisplay).toBe("block");

    // 4) Código expirado/inválido: falha em /api/auth e exibe auth-gate imediatamente (sem mascarar falha)
    const badBoot = await runSpaBoot({
      initialHash: "#code=codigo-invalido-expirado",
      waitUntil: ({ authDisplay }) => authDisplay === "block",
    });
    expect(badBoot.replacedUrl).toBe("/");
    expect(badBoot.requests).toHaveLength(1);
    expect(badBoot.requests[0]).toMatchObject({ path: "/api/auth", method: "POST", status: 401 });
    expect(badBoot.authDisplay).toBe("block");
    expect(badBoot.layoutDisplay).toBe("none");

    // 5) Corrida entre duas abas: 401 atrasado da Aba A NÃO apaga a prova recém-gravada pela Aba B e repete com sucesso
    const freshAuth = await rawRequest(ui.port, {
      method: "POST",
      path: "/api/auth",
      body: JSON.stringify({ code: ui.createLoginCode() }),
    });
    expect(freshAuth.status).toBe(200);
    const freshCookie = (freshAuth.headers["set-cookie"]?.[0] ?? "").split(";")[0]!;
    const freshProof = (JSON.parse(freshAuth.body) as { originProof: string }).originProof;

    const twoTabBoot = await runSpaBoot({
      initialHash: "",
      initialCookie: freshCookie,
      initialStorage: { devx_ui_origin_proof: "prova-antiga-da-aba-a" },
      onBeforeFetch: ({ callIndex, storage }) => {
        // Enquanto o primeiro /api/overview da Aba A retorna 401 com prova antiga, Aba B já gravou freshProof
        if (callIndex === 0) {
          storage.set("devx_ui_origin_proof", freshProof);
        }
      },
      waitUntil: ({ requests }) => requests.some((r) => r.path.startsWith("/api/overview") && r.status === 200),
    });
    expect(twoTabBoot.requests[0]).toMatchObject({ path: "/api/overview?limit=40", status: 401 });
    expect(twoTabBoot.requests[1]).toMatchObject({ path: "/api/overview?limit=40", status: 200 });
    expect(twoTabBoot.storage.devx_ui_origin_proof).toBe(freshProof);
    expect(twoTabBoot.authDisplay).toBe("none");

    // 6) Na MESMA instância da SPA: surge pendência com aba oculta -> pisca duas fases (🔴 e ⏸),
    // dispara Notification genérica (sem texto livre) uma única vez -> limpa ao encerrar -> e 401 zera KPIs/título/pisca.
    const livePub = new LiveRunPublisher({
      homeDir,
      workingDirectory: homeDir,
      runtimeName: "mock",
      sandboxKind: "local",
    });
    livePub.onEvent({
      type: "workflow.started",
      runId: "run-blink-alert",
      timestamp: new Date().toISOString(),
      workingDirectory: homeDir,
      workflowId: "feature",
      workflowName: "Feature",
      task: "Decidir integração de pagamento",
      complexity: "standard",
      stages: [{ id: "plan", title: "Planejar", kind: "agent" }],
    });
    await livePub.flush();
    try {
      let triggeredPending = false;
      let clearedPending = false;
      let observedBothBlinkPhases = false;
      const alertBoot = await runSpaBoot({
        initialHash: "",
        initialCookie: freshCookie,
        initialStorage: { devx_ui_origin_proof: freshProof, devx_ui_notify: "1" },
        initialHidden: true,
        enableNotifications: true,
        failWorkerAsync: true,
        waitTimeoutMs: 11_000,
        onBeforeFetch: async ({ callIndex, setHidden }) => {
          // 1ª resposta: baseline sem pendência; publica gate.requested com aba oculta (poll 3s)
          if (callIndex === 0 && !triggeredPending) {
            triggeredPending = true;
            livePub.onEvent({
              type: "gate.requested",
              runId: "run-blink-alert",
              timestamp: new Date().toISOString(),
              request: {
                stageId: "plan",
                stageTitle: "Planejar",
                attempt: 1,
                output: "SEGREDO_TEXTO_LIVRE_NAO_EXPOR",
                allowSkip: false,
                workflowId: "feature",
                summary: "SEGREDO_TEXTO_LIVRE_NAO_EXPOR",
              },
            });
            await livePub.flush();
          }
          // Assim que o poll em segundo plano (hidden=true) detectar o alerta, volta a aba a visível (poll 1s)
          // para validar 2ª checagem sem duplicar Notification e limpeza rápida na mesma instância.
          if (callIndex === 1) {
            setHidden(false);
          }
          // Após observar as duas fases do pisca e um poll adicional sem duplicar Notification, encerra a pendência
          if (observedBothBlinkPhases && !clearedPending && callIndex >= 2) {
            clearedPending = true;
            await livePub.close();
          }
        },
        waitUntil: ({ title, titleHistory, faviconHref, notifications }) => {
          const sawRed = titleHistory.some((t) => t.startsWith("🔴 (1)"));
          const sawPause = titleHistory.some((t) => t.startsWith("⏸ (1)"));
          if (sawRed && sawPause) observedBothBlinkPhases = true;
          return (
            clearedPending &&
            title === "devx · Torre de Controle" &&
            Boolean(faviconHref?.includes("%2358a6ff")) &&
            notifications.length === 1
          );
        },
      });
      expect(alertBoot.titleHistory.some((t) => t.startsWith("🔴 (1)"))).toBe(true);
      expect(alertBoot.titleHistory.some((t) => t.startsWith("⏸ (1)"))).toBe(true);
      expect(alertBoot.title).toBe("devx · Torre de Controle");
      expect(alertBoot.faviconHref).toContain("%2358a6ff");
      expect(alertBoot.notifications).toHaveLength(1);
      expect(alertBoot.notifications[0]?.title).toContain("Aguardando você");
      expect(alertBoot.notifications[0]?.body).toContain("plan");
      expect(alertBoot.notifications[0]?.body).not.toContain("SEGREDO_TEXTO_LIVRE_NAO_EXPOR");
      expect(alertBoot.notifications[0]?.requireInteraction).toBe(true);
      // Worker que falha assincronamente via onerror faz fallback automático para setInterval sem congelar polling/pisca
      expect(alertBoot.workerTerminatedCount).toBeGreaterThanOrEqual(2);
      expect(alertBoot.revokedBlobUrls).toBeGreaterThanOrEqual(2);

      // 7) 401 durante estado piscante interrompe o pisca, limpa KPIs fora do layout e exibe auth-gate
      const livePub401 = new LiveRunPublisher({
        homeDir,
        workingDirectory: homeDir,
        runtimeName: "mock",
        sandboxKind: "local",
      });
      livePub401.onEvent({
        type: "workflow.started",
        runId: "run-blink-401",
        timestamp: new Date().toISOString(),
        workingDirectory: homeDir,
        workflowId: "feature",
        workflowName: "Feature",
        task: "Teste 401",
        complexity: "standard",
        stages: [{ id: "plan", title: "Planejar", kind: "agent" }],
      });
      livePub401.onEvent({
        type: "gate.requested",
        runId: "run-blink-401",
        timestamp: new Date().toISOString(),
        request: {
          stageId: "plan",
          stageTitle: "Planejar",
          attempt: 1,
          output: "ok",
          allowSkip: false,
          workflowId: "feature",
          summary: "Aprovar",
        },
      });
      await livePub401.flush();
      try {
        let sawBlinkBefore401 = false;
        const boot401 = await runSpaBoot({
          initialHash: "",
          initialCookie: freshCookie,
          initialStorage: { devx_ui_origin_proof: freshProof },
          onBeforeFetch: ({ callIndex, setCookieJar }) => {
            if (callIndex === 0) {
              // Revoga cookie para que o próximo poll receba 401
              setCookieJar("");
            }
          },
          waitUntil: ({ title, titleHistory, authDisplay, kpiChildren, faviconHref }) => {
            if (titleHistory.some((t) => t.startsWith("🔴 (1)"))) sawBlinkBefore401 = true;
            return (
              sawBlinkBefore401 &&
              authDisplay === "block" &&
              title === "devx · Torre de Controle" &&
              kpiChildren === 0 &&
              Boolean(faviconHref?.includes("%2358a6ff"))
            );
          },
        });
        expect(boot401.authDisplay).toBe("block");
        expect(boot401.title).toBe("devx · Torre de Controle");
        expect(boot401.kpiChildren).toBe(0);
      } finally {
        await livePub401.close().catch(() => {});
      }

      // 8) POST tardio que recebe 401 após reautenticação em nova geração NÃO pode reenviar a decisão na nova sessão
      const postAttempts: Array<{ url: string; proof: string | undefined }> = [];
      let releaseFirstPost!: () => void;
      const firstPostGate = new Promise<void>((resolve) => { releaseFirstPost = resolve; });
      const inboxFakeItems = [
        {
          version: 1,
          requestId: "11111111-1111-4111-8111-111111111111",
          runId: "run-post-race",
          instanceId: "inst-1",
          pid: process.pid,
          kind: "gate",
          stageId: "plan",
          stageTitle: "Planejar",
          repoName: "repo",
          workflowId: "feature",
          summary: "Aprovar plano",
          allowSkip: false,
          createdAt: new Date().toISOString(),
        },
      ];
      let firstPostSent = false;
      let secondSessionCookie = "";
      let secondSessionProof = "";
      const postRaceElements = new Map<string, any>();
      const makeRaceNode = (tag: string, id?: string) => {
        const attrs = new Map<string, string>();
        const listeners = new Map<string, Array<(...args: any[]) => void>>();
        const node: any = {
          tagName: tag.toUpperCase(),
          id: id ?? "",
          style: {} as Record<string, string>,
          className: "",
          textContent: "",
          value: "",
          children: [] as any[],
          options: [] as any[],
          scrollTop: 0,
          setAttribute(k: string, v: string) {
            attrs.set(k, String(v));
            if (k === "id") { this.id = v; postRaceElements.set(v, this); }
          },
          getAttribute(k: string) { return attrs.get(k) ?? null; },
          addEventListener(type: string, fn: (...args: any[]) => void) {
            const list = listeners.get(type) ?? [];
            list.push(fn);
            listeners.set(type, list);
          },
          click() { for (const fn of (listeners.get("click") ?? [])) fn({ stopPropagation() {} }); },
          appendChild(child: any) { this.children.push(child); return child; },
          replaceChildren(...kids: any[]) { this.children = kids; },
          querySelector() { return null; },
          contains() { return false; },
        };
        if (id) postRaceElements.set(id, node);
        return node;
      };
      for (const id of [
        "favicon", "kpis", "attention-slot", "runs-slot", "toggle-notify",
        "auth-container", "layout", "main", "drawer", "status-dot",
        "last-updated", "repo-filter", "status-filter", "search-input",
        "refresh-now", "toggle-poll", "summary-count", "summary-live",
        "summary-human", "summary-cost",
      ]) makeRaceNode("div", id);
      postRaceElements.get("auth-container").style.display = "none";

      const raceStorage = new Map<string, string>([["devx_ui_origin_proof", freshProof]]);
      const raceTimers: ReturnType<typeof setInterval>[] = [];
      let overviewCount = 0;
      const raceSandbox: Record<string, unknown> = {
        URLSearchParams, Date, Math, Number, String, Object, Array, Map, Set, Promise, Error, JSON,
        encodeURIComponent, setTimeout, clearTimeout, clearInterval,
        setInterval: (fn: () => void, ms: number) => { const t = setInterval(fn, ms); raceTimers.push(t); return t; },
        window: {
          focus: () => {},
          location: { pathname: "/", search: "", hash: "" },
          history: { replaceState: () => {} },
          localStorage: {
            getItem: (k: string) => raceStorage.get(k) ?? null,
            setItem: (k: string, v: string) => { raceStorage.set(k, String(v)); },
            removeItem: (k: string) => { raceStorage.delete(k); },
          },
          getSelection: () => null,
        },
        document: {
          title: "devx · Torre de Controle",
          hidden: false,
          getElementById: (id: string) => postRaceElements.get(id) ?? null,
          createElement: (tag: string) => makeRaceNode(tag),
          createTextNode: (txt: string) => ({ textContent: txt }),
          addEventListener: () => {},
        },
        navigator: { clipboard: { writeText: async () => {} } },
        fetch: async (urlPath: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
          const method = init?.method ?? "GET";
          const proof = init?.headers?.["X-Devx-Ui-Proof"];
          if (urlPath.startsWith("/api/overview")) {
            overviewCount += 1;
            if (overviewCount === 1) {
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  version: 1,
                  generatedAt: new Date().toISOString(),
                  active: [],
                  recent: [],
                  inbox: inboxFakeItems,
                  totals: { activeCount: 0, waitingHumanCount: 1, blockedCount: 0, recentCount: 0 },
                }),
              };
            }
            if (overviewCount === 2) {
              // Força expiração de sessão (401) enquanto o POST antigo está em voo
              return { ok: false, status: 401, json: async () => ({ error: "unauthorized" }) };
            }
            return {
              ok: true,
              status: 200,
              json: async () => ({
                version: 1,
                generatedAt: new Date().toISOString(),
                active: [],
                recent: [],
                inbox: [],
                totals: { activeCount: 0, waitingHumanCount: 0, blockedCount: 0, recentCount: 0 },
              }),
            };
          }
          if (urlPath === "/api/auth" && method === "POST") {
            secondSessionCookie = "sid-new";
            secondSessionProof = "proof-new-session";
            return { ok: true, status: 200, json: async () => ({ originProof: secondSessionProof }) };
          }
          if (urlPath.startsWith("/api/inbox/") && method === "POST") {
            postAttempts.push({ url: urlPath, proof });
            if (!firstPostSent) {
              firstPostSent = true;
              await firstPostGate;
              return { ok: false, status: 401, json: async () => ({ error: "unauthorized" }) };
            }
            return { ok: true, status: 202, json: async () => ({ ok: true }) };
          }
          return { ok: true, status: 200, json: async () => ({}) };
        },
      };
      const findButtonByText = (root: any, label: string): any => {
        if (!root) return null;
        if (root.tagName === "BUTTON") {
          const txt = (root.children ?? []).map((c: any) => c.textContent ?? "").join("");
          if (txt.includes(label)) return root;
        }
        for (const ch of (root.children ?? [])) {
          const hit = findButtonByText(ch, label);
          if (hit) return hit;
        }
        return null;
      };
      const findInput = (root: any): any => {
        if (!root) return null;
        if (root.tagName === "INPUT") return root;
        for (const ch of (root.children ?? [])) {
          const hit = findInput(ch);
          if (hit) return hit;
        }
        return null;
      };
      try {
        vm.runInNewContext(scriptSource, raceSandbox);
        // 1. Aguarda o botão "Aprovar" renderizar na inbox e dispara POST antigo (fica retido em firstPostGate)
        const approveBtn = await waitFor(async () => findButtonByText(postRaceElements.get("attention-slot"), "Aprovar") ?? undefined, 2_000);
        approveBtn.click();
        await waitFor(async () => (firstPostSent ? true : undefined), 2_000);

        // 2. Próximo poll (/api/overview #2) retorna 401 -> abre auth-gate e avança authGeneration
        await waitFor(async () => (postRaceElements.get("auth-container").style.display === "block" ? true : undefined), 3_000);

        // 3. Usuário faz novo login no auth-gate -> grava secondSessionProof em localStorage e avança authGeneration
        const tokenInput = findInput(postRaceElements.get("auth-container"));
        const connectBtn = findButtonByText(postRaceElements.get("auth-container"), "Conectar");
        expect(tokenInput).toBeTruthy();
        expect(connectBtn).toBeTruthy();
        tokenInput.value = "novo-token-sessao-2";
        connectBtn.click();
        await waitFor(async () => (secondSessionProof && postRaceElements.get("auth-container").style.display === "none" ? true : undefined), 2_000);

        // 4. Libera o 401 tardio do POST da sessão anterior: NÃO pode reenviar o POST com a prova da nova sessão!
        releaseFirstPost();
        await new Promise((r) => setTimeout(r, 150));
        expect(secondSessionCookie).toBe("sid-new");
        expect(postAttempts).toHaveLength(1);
        expect(postAttempts[0]?.proof).toBe(freshProof);
      } finally {
        for (const t of raceTimers) clearInterval(t);
      }
    } finally {
      await livePub.close().catch(() => {});
    }
  }, 20_000);

  it("invalida cookie+prova ao reiniciar servidor na mesma porta e recupera ui.json de boot anterior pós-reboot", async () => {
    const homeDir = await makeTempDir();
    const persistentToken = await loadOrCreateUiToken(homeDir);

    // 1) Reinício na MESMA porta com o MESMO ui.token: sessão antiga (cookie + originProof) deve receber 401
    const first = await startDevxUiServer({ homeDir, port: 0, token: persistentToken });
    openServers.push(first);
    const sharedPort = first.port;
    const auth1 = await rawRequest(sharedPort, {
      method: "POST",
      path: "/api/auth",
      body: JSON.stringify({ code: first.createLoginCode() }),
    });
    expect(auth1.status).toBe(200);
    const oldCookie = (auth1.headers["set-cookie"]?.[0] ?? "").split(";")[0]!;
    const oldProof = (JSON.parse(auth1.body) as { originProof: string }).originProof;

    const beforeStop = await rawRequest(sharedPort, {
      path: "/api/overview",
      headers: { Cookie: oldCookie, [UI_ORIGIN_PROOF_HEADER]: oldProof },
    });
    expect(beforeStop.status).toBe(200);

    await first.close();

    // Reabre na mesma porta com o mesmo token persistente (como após `devx ui stop` + restart)
    const restarted = await startDevxUiServer({ homeDir, port: sharedPort, token: persistentToken });
    openServers.push(restarted);
    const replayedAfterRestart = await rawRequest(sharedPort, {
      path: "/api/overview",
      headers: { Cookie: oldCookie, [UI_ORIGIN_PROOF_HEADER]: oldProof },
    });
    expect(replayedAfterRestart.status).toBe(401);
    await restarted.close();

    // 2) Identidade de máquina vs boot_id pós-reboot (evita travamento permanente após reinício Linux/WSL)
    const preRebootState = {
      version: 1 as const,
      appVersion: "2.6.0",
      pid: process.pid, // mesmo que o PID tenha sido reutilizado por outro processo após o reboot
      pidSpace: "old-boot-uuid/pid:[4026531836]",
      machineId: "linux:machine-stable-1234",
      bootId: "old-boot-uuid",
      host: os.hostname(),
      port: 47321,
      startedAt: new Date().toISOString(),
    };
    expect(
      isUiDaemonStateFromDeadProcess(preRebootState, {
        machineId: "linux:machine-stable-1234",
        bootId: "new-boot-uuid",
        pidSpace: "new-boot-uuid/pid:[4026531836]",
        isPidLive: () => true,
      }),
    ).toBe(true);
    // Outra máquina (ex.: home compartilhado via NFS): NÃO assume que o processo morreu mesmo se host e pidSpace coincidirem
    expect(
      isUiDaemonStateFromDeadProcess(preRebootState, {
        machineId: "linux:other-machine-9999",
        bootId: "old-boot-uuid",
        pidSpace: preRebootState.pidSpace,
        host: preRebootState.host,
        isPidLive: () => false,
      }),
    ).toBe(false);

    // Quando estamos em Linux/WSL com /proc/sys/kernel/random/boot_id, valida recuperação real de ui.json pós-reboot
    if (LOCAL_BOOT_ID) {
      const rebootHome = await makeTempDir();
      await loadOrCreateUiToken(rebootHome);
      await writeUiDaemonState(
        {
          version: 1,
          appVersion: "2.6.0",
          pid: process.pid, // PID vivo, porém de boot anterior
          pidSpace: "stale-previous-boot/pid:[1]",
          machineId: LOCAL_MACHINE_ID,
          bootId: "stale-previous-boot",
          host: os.hostname(),
          port: 1,
          startedAt: new Date().toISOString(),
        },
        rebootHome,
      );
      expect(await probeUiDaemonDetailed(rebootHome)).toEqual({ status: "none" });
      const recovered = await runDevxUiBackgroundServer({ homeDir: rebootHome, port: 0, appVersion: "2.6.0" });
      expect(recovered).toBeDefined();
      openServers.push(recovered!);
      const stopRecovered = await stopDevxUiDaemon(rebootHome);
      expect(stopRecovered.status).toBe("stopped");
    }
  });
});
