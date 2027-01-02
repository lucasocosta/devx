import http from "node:http";
import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, readdir, rm, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildAskUserInboxRequest,
  buildElicitationInboxRequest,
  buildGateInboxRequest,
  buildPermissionInboxRequest,
  createHarness,
  createPermissionHandler,
  LiveInboxReader,
  loadOrCreateUiToken,
  LOCAL_MACHINE_ID,
  materializeElicitationResponse,
  materializeGateDecision,
  materializePermissionResponse,
  materializeUserInputResponse,
  MockAgentRuntime,
  PermissionSessionMemory,
  pruneDeadInboxEntries,
  raceHandlerWithInbox,
  resolveInboxDir,
  resolveLiveDir,
  resolvePermissionPolicy,
  resolveUiTokenPath,
  startDevxUiServer,
  submitInboxResponse,
  UI_ORIGIN_PROOF_HEADER,
  type DevxUiServerHandle,
  type LiveInboxRequest,
  type UiOverviewResponse,
} from "../../src/index.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const tempDirs: string[] = [];
const openServers: DevxUiServerHandle[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "devx-ui-inbox-"));
  tempDirs.push(dir);
  return dir;
}

async function waitFor<T>(fn: () => Promise<T | undefined>, timeoutMs = 4_000): Promise<T> {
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

describe("Fase 2 — Inbox HITL na Web UI e política de escalonamento", () => {
  it("exige autorização estrita de escrita web (Origin, Sec-Fetch-Site, Content-Type, Cookie + Proof) e arbitra vencedor único (gate revise -> approve + 409)", async () => {
    const homeDir = await makeTempDir();
    const projectDir = await makeTempDir();
    const token = await loadOrCreateUiToken(homeDir);
    const ui = await startDevxUiServer({ homeDir, port: 0, token });
    openServers.push(ui);

    // Valida sintaxe do script SPA atualizado com cards interativos de Inbox
    const htmlRes = await rawRequest(ui.port, { path: "/" });
    expect(htmlRes.status).toBe(200);
    const scriptMatch = htmlRes.body.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch?.[1]).toBeTruthy();
    expect(() => new Function(scriptMatch![1]!)).not.toThrow();

    const session = await loginWebSession(ui);

    const runtime = new MockAgentRuntime({
      scripts: {
        "plan#1": { output: "Plano v1 com pendência." },
        "plan#2": { output: "Plano v2 revisado com feedback da Web UI." },
        implement: { output: "Implementação concluída." },
        test: { output: "Testes verdes." },
        review: { output: "Revisão aprovada." },
      },
    });
    const harness = createHarness({
      workingDirectory: projectDir,
      homeDir,
      runtime,
    });

    // Handler de terminal que fica pendente até ser abortado pelo vencedor da Web UI
    let terminalAborts = 0;
    const runPromise = harness.engine.run({
      task: "Implementar fluxo de aprovação via Web UI",
      workingDirectory: projectDir,
      workflowId: "feature",
      enableWebInbox: true,
      approvalHandler: (_req, signal) =>
        new Promise((resolve) => {
          const onAbort = () => {
            terminalAborts += 1;
            resolve({ action: "abort" });
          };
          if (signal?.aborted) {
            onAbort();
            return;
          }
          signal?.addEventListener("abort", onAbort, { once: true });
        }),
    });

    // Aguarda o gate #1 aparecer em /api/overview -> inbox
    const firstItem = await waitFor(async () => {
      const ovRes = await rawRequest(ui.port, {
        path: "/api/overview",
        headers: { Cookie: session.cookie, [UI_ORIGIN_PROOF_HEADER]: session.proof },
      });
      const ov = JSON.parse(ovRes.body) as UiOverviewResponse;
      return ov.inbox.find((i) => i.kind === "gate" && i.attempt === 1);
    });
    expect(firstItem.kind).toBe("gate");

    const postHeaders = {
      Origin: `http://127.0.0.1:${ui.port}`,
      "Sec-Fetch-Site": "same-origin",
      "Content-Type": "application/json",
      Cookie: session.cookie,
      [UI_ORIGIN_PROOF_HEADER]: session.proof,
    };

    // 1. Checagens de segurança estritas em POST /api/inbox/:requestId
    // Sem Origin -> 403
    const noOrigin = await rawRequest(ui.port, {
      method: "POST",
      path: `/api/inbox/${firstItem.requestId}`,
      headers: {
        "Content-Type": "application/json",
        Cookie: session.cookie,
        [UI_ORIGIN_PROOF_HEADER]: session.proof,
      },
      body: JSON.stringify({ action: "approve" }),
    });
    expect(noOrigin.status).toBe(403);

    // Sec-Fetch-Site inválido -> 403
    const badFetchSite = await rawRequest(ui.port, {
      method: "POST",
      path: `/api/inbox/${firstItem.requestId}`,
      headers: { ...postHeaders, "Sec-Fetch-Site": "same-site" },
      body: JSON.stringify({ action: "approve" }),
    });
    expect(badFetchSite.status).toBe(403);

    // Content-Type não JSON -> 415
    const badType = await rawRequest(ui.port, {
      method: "POST",
      path: `/api/inbox/${firstItem.requestId}`,
      headers: { ...postHeaders, "Content-Type": "text/plain" },
      body: JSON.stringify({ action: "approve" }),
    });
    expect(badType.status).toBe(415);

    // Bearer puro sem cookie+prova de navegador -> 401
    const bearerOnly = await rawRequest(ui.port, {
      method: "POST",
      path: `/api/inbox/${firstItem.requestId}`,
      headers: {
        Origin: `http://127.0.0.1:${ui.port}`,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
        Authorization: `Bearer ${ui.token}`,
      },
      body: JSON.stringify({ action: "approve" }),
    });
    expect(bearerOnly.status).toBe(401);

    // 2. Validações de contrato de gate: revertChanges proibido (400), revise sem feedback proibido (400)
    const badRevert = await rawRequest(ui.port, {
      method: "POST",
      path: `/api/inbox/${firstItem.requestId}`,
      headers: postHeaders,
      body: JSON.stringify({ action: "revise", feedback: "reverter", revertChanges: true }),
    });
    expect(badRevert.status).toBe(400);

    const emptyRevise = await rawRequest(ui.port, {
      method: "POST",
      path: `/api/inbox/${firstItem.requestId}`,
      headers: postHeaders,
      body: JSON.stringify({ action: "revise", feedback: "   " }),
    });
    expect(emptyRevise.status).toBe(400);

    // 3. Duas abas disputando o mesmo gate #1: uma vence com 202 (revise com feedback), outra recebe 409 ou 410
    const [tabA, tabB] = await Promise.all([
      rawRequest(ui.port, {
        method: "POST",
        path: `/api/inbox/${firstItem.requestId}`,
        headers: postHeaders,
        body: JSON.stringify({ action: "revise", feedback: "Adicionar teste de regressão" }),
      }),
      rawRequest(ui.port, {
        method: "POST",
        path: `/api/inbox/${firstItem.requestId}`,
        headers: postHeaders,
        body: JSON.stringify({ action: "revise", feedback: "Adicionar teste de regressão" }),
      }),
    ]);
    const statuses = [tabA.status, tabB.status].sort((a, b) => a - b);
    expect(statuses[0]).toBe(202);
    expect([409, 410]).toContain(statuses[1]);

    // 4. A etapa reexecuta (tentativa 2) e abre novo gate com UUID diferente -> aprovar pela Web UI
    const secondItem = await waitFor(async () => {
      const ovRes = await rawRequest(ui.port, {
        path: "/api/overview",
        headers: { Cookie: session.cookie, [UI_ORIGIN_PROOF_HEADER]: session.proof },
      });
      const ov = JSON.parse(ovRes.body) as UiOverviewResponse;
      return ov.inbox.find((i) => i.kind === "gate" && i.requestId !== firstItem.requestId);
    });
    expect(secondItem.attempt).toBe(2);

    const approveRes = await rawRequest(ui.port, {
      method: "POST",
      path: `/api/inbox/${secondItem.requestId}`,
      headers: postHeaders,
      body: JSON.stringify({ action: "approve" }),
    });
    expect(approveRes.status).toBe(202);

    // 5. Workflow `feature` também tem gate final na etapa `review` -> aprovar pela Web UI
    const reviewItem = await waitFor(async () => {
      const ovRes = await rawRequest(ui.port, {
        path: "/api/overview",
        headers: { Cookie: session.cookie, [UI_ORIGIN_PROOF_HEADER]: session.proof },
      });
      const ov = JSON.parse(ovRes.body) as UiOverviewResponse;
      return ov.inbox.find((i) => i.kind === "gate" && i.stageId === "review");
    });
    const approveReview = await rawRequest(ui.port, {
      method: "POST",
      path: `/api/inbox/${reviewItem.requestId}`,
      headers: postHeaders,
      body: JSON.stringify({ action: "approve" }),
    });
    expect(approveReview.status).toBe(202);

    const finalState = await runPromise;
    expect(finalState.status).toBe("completed");
    // O aborto do handler perdedor do terminal NÃO derrubou o workflow!
    expect(terminalAborts).toBe(3);
    const saved = await harness.sessionStore!.getExact(finalState.runId);
    expect(saved?.decisions.some((d) => d.action === "revise" && d.feedback === "Adicionar teste de regressão")).toBe(true);
  });

  it("respeita fronteiras de opt-in, managedApprovalRequired, noSession, sessionRuleKey oculto, ask_user opaco/defer e elicitation", async () => {
    const homeDir = await makeTempDir();
    const liveDir = resolveLiveDir(homeDir);
    const inboxToken = await loadOrCreateUiToken(homeDir);
    const meta = {
      runId: "run-inbox-contract",
      instanceId: randomUUID(),
      workflowId: "software-factory",
      workflowName: "Fábrica",
      workingDirectory: homeDir,
      redactText: (t: string) => t.replace(/SECRET_VAL/g, "[REDACTED]"),
    };

    // 1. Permission com managedApprovalRequired -> bloqueada para web e sem sessionRuleKey
    const managedReq = buildPermissionInboxRequest(meta, {
      id: "perm-1",
      workflowId: "software-factory",
      stageId: "construir",
      stageTitle: "Construir",
      agentId: "construtor",
      attempt: 1,
      category: "shell",
      source: "sdk",
      summary: "Executar deploy SECRET_VAL",
      target: "deploy.sh",
      sessionRuleKey: "internal:secret-rule-key",
      sessionRuleLabel: "deploy.sh",
      managedApprovalRequired: true,
    });
    expect(managedReq.webReplyBlocked).toBe(true);
    expect(managedReq.allowedActions).toEqual([]);
    expect(JSON.stringify(managedReq)).not.toContain("internal:secret-rule-key");
    expect(JSON.stringify(managedReq)).not.toContain("SECRET_VAL");

    // 2. Permission com noSession -> recusa approve_session e approve_autopilot, aceita approve_once
    const onceOrig = {
      id: "perm-2",
      workflowId: "software-factory",
      stageId: "construir",
      stageTitle: "Construir",
      agentId: "construtor",
      attempt: 1,
      category: "shell" as const,
      source: "sdk" as const,
      summary: "Rodar migração",
      target: "migrate.sh",
      sessionRuleKey: "internal:never-expose",
      sessionRuleLabel: "migrate.sh",
      noSession: true,
    };
    const onceReq = buildPermissionInboxRequest(meta, onceOrig);
    expect(onceReq.allowedActions).toEqual(["approve_once", "deny", "abort"]);
    expect(JSON.stringify(onceReq)).not.toContain("internal:never-expose");

    const racedPerm = raceHandlerWithInbox({
      liveDir,
      inboxRequest: onceReq,
      authToken: inboxToken,
      pollIntervalMs: 30,
      terminalHandler: (sig) => new Promise((res) => sig.addEventListener("abort", () => res({ action: "abort" }), { once: true })),
      materializeWebResponse: (sub) => materializePermissionResponse(onceOrig, sub),
    });

    await waitFor(async () => {
      const items = await new LiveInboxReader({ liveDir, authToken: inboxToken }).listActive();
      return items.find((i) => i.requestId === onceReq.requestId);
    });

    // Tentativas inválidas (approve_session e approve_autopilot) -> 400; válida em seguida -> 202
    expect((await submitInboxResponse({ liveDir, authToken: inboxToken, requestId: onceReq.requestId, body: { action: "approve_session" } })).status).toBe(400);
    expect((await submitInboxResponse({ liveDir, authToken: inboxToken, requestId: onceReq.requestId, body: { action: "approve_autopilot" } })).status).toBe(400);
    expect((await submitInboxResponse({ liveDir, authToken: inboxToken, requestId: onceReq.requestId, body: { action: "approve_once" } })).status).toBe(202);
    expect(await racedPerm).toEqual({ source: "web", response: { action: "approve_once" } });

    // 3. ask_user com escolhas opacas (c0/c1) e defer distinto de cancel
    const askOrig = {
      id: "ui-1",
      workflowId: "software-factory",
      stageId: "construir",
      stageTitle: "Construir",
      agentId: "construtor",
      attempt: 1,
      question: "Qual estratégia de retry usar?",
      choices: ["Exponencial (Recomendado)", "Linear fixa"],
      allowFreeform: false,
    };
    const askReq = buildAskUserInboxRequest(meta, askOrig);
    expect(askReq.choices).toEqual([
      { id: "c0", label: "Exponencial (Recomendado)" },
      { id: "c1", label: "Linear fixa" },
    ]);
    const racedAsk = raceHandlerWithInbox({
      liveDir,
      inboxRequest: askReq,
      authToken: inboxToken,
      pollIntervalMs: 30,
      terminalHandler: (sig) => new Promise((res) => sig.addEventListener("abort", () => res({ answer: "", wasFreeform: true, cancelled: true }), { once: true })),
      materializeWebResponse: (sub) => materializeUserInputResponse(askOrig, sub),
    });
    await waitFor(async () => (await new LiveInboxReader({ liveDir, authToken: inboxToken }).listActive()).find((i) => i.requestId === askReq.requestId));
    expect((await submitInboxResponse({ liveDir, authToken: inboxToken, requestId: askReq.requestId, body: { mode: "freeform", answer: "qualquer" } })).status).toBe(400);
    expect((await submitInboxResponse({ liveDir, authToken: inboxToken, requestId: askReq.requestId, body: { mode: "choice", choiceId: "c1" } })).status).toBe(202);
    expect(await racedAsk).toEqual({ source: "web", response: { answer: "Linear fixa", wasFreeform: false } });

    // defer via ask_user
    const deferReq = buildAskUserInboxRequest(meta, askOrig);
    const racedDefer = raceHandlerWithInbox({
      liveDir,
      inboxRequest: deferReq,
      authToken: inboxToken,
      pollIntervalMs: 30,
      terminalHandler: (sig) => new Promise((res) => sig.addEventListener("abort", () => res({ answer: "", wasFreeform: true, cancelled: true }), { once: true })),
      materializeWebResponse: (sub) => materializeUserInputResponse(askOrig, sub),
    });
    await waitFor(async () => (await new LiveInboxReader({ liveDir, authToken: inboxToken }).listActive()).find((i) => i.requestId === deferReq.requestId));
    expect((await submitInboxResponse({ liveDir, authToken: inboxToken, requestId: deferReq.requestId, body: { mode: "defer" } })).status).toBe(202);
    expect(await racedDefer).toEqual({ source: "web", response: { answer: "", wasFreeform: false, deferred: true } });

    // 4. Elicitation com opções opacas (o0/o1) validado por validateElicitationResponse + remapeamento original
    const elOrig = {
      id: "el-1",
      workflowId: "software-factory",
      stageId: "pedido",
      stageTitle: "Pedido",
      agentId: "especificador",
      attempt: 1,
      message: "Informe ambiente alvo",
      requestedSchema: {
        type: "object" as const,
        properties: {
          env: { type: "string" as const, enum: ["staging", "prod"], title: "Ambiente" },
        },
        required: ["env"],
      },
    };
    const elReq = buildElicitationInboxRequest(meta, elOrig);
    expect(JSON.stringify(elReq.requestedSchema)).toContain('"const":"o0"');
    const racedEl = raceHandlerWithInbox({
      liveDir,
      inboxRequest: elReq,
      authToken: inboxToken,
      pollIntervalMs: 30,
      terminalHandler: (sig) => new Promise((res) => sig.addEventListener("abort", () => res({ action: "cancel" }), { once: true })),
      materializeWebResponse: (sub) => materializeElicitationResponse(elOrig, sub),
    });
    await waitFor(async () => (await new LiveInboxReader({ liveDir, authToken: inboxToken }).listActive()).find((i) => i.requestId === elReq.requestId));
    expect((await submitInboxResponse({ liveDir, authToken: inboxToken, requestId: elReq.requestId, body: { action: "accept", content: { env: "invalid" } } })).status).toBe(400);
    expect((await submitInboxResponse({ liveDir, authToken: inboxToken, requestId: elReq.requestId, body: { action: "accept", content: { env: "o0" } } })).status).toBe(202);
    expect(await racedEl).toEqual({ source: "web", response: { action: "accept", content: { env: "staging" } } });

    // 4b. Elicitation com segredo em enum/default OU em nome de propriedade -> omite schema em disco/HTTP e exige terminal
    const elSecret = buildElicitationInboxRequest(meta, {
      ...elOrig,
      id: "el-sec",
      requestedSchema: {
        type: "object",
        properties: {
          env: { type: "string", enum: ["SECRET_VAL", "prod"], default: "SECRET_VAL", title: "Segredo" },
        },
        required: ["env"],
      },
    });
    expect(elSecret.webReplyBlocked).toBe(true);
    expect(elSecret.requestedSchema.properties).toEqual({});
    expect(JSON.stringify(elSecret)).not.toContain("SECRET_VAL");

    const elSecretKey = buildElicitationInboxRequest(meta, {
      ...elOrig,
      id: "el-seckey",
      requestedSchema: {
        type: "object",
        properties: {
          SECRET_VAL: { type: "string", title: "Campo" },
        },
        required: ["SECRET_VAL"],
      },
    });
    expect(elSecretKey.webReplyBlocked).toBe(true);
    expect(elSecretKey.requestedSchema.properties).toEqual({});
    expect(JSON.stringify(elSecretKey)).not.toContain("SECRET_VAL");

    // 4c. Gate com resumo essencial truncado -> webReplyBlocked = true; prévia longa (output > 16 KB) -> previewTruncated sem bloquear Web
    const longSummaryGate = buildGateInboxRequest(meta, {
      workflowId: "feature",
      stageId: "plan",
      stageTitle: "Planejar",
      agentId: "planner",
      attempt: 1,
      summary: "S".repeat(5_000),
      output: "ok",
      loadedSkills: [],
    });
    expect(longSummaryGate.essentialTruncated).toBe(true);
    expect(longSummaryGate.webReplyBlocked).toBe(true);
    expect(longSummaryGate.allowedActions).toEqual([]);

    const longOutputGate = buildGateInboxRequest(meta, {
      workflowId: "feature",
      stageId: "plan",
      stageTitle: "Planejar",
      agentId: "planner",
      attempt: 1,
      summary: "Revise o plano completo na aba Artefatos",
      output: "X".repeat(20_000),
      loadedSkills: [],
    });
    expect(longOutputGate.previewTruncated).toBe(true);
    expect(longOutputGate.essentialTruncated).toBeUndefined();
    expect(longOutputGate.webReplyBlocked).toBeUndefined();
    expect(longOutputGate.allowedActions).toContain("approve");

    // 4d. Resposta em disco adulterada (sem payload / approve_autopilot / assinatura inválida) é descartada
    // sem travar novos POSTs válidos; e .req.json adulterado em disco é rejeitado pelo Reader e por submitInboxResponse!
    const inboxDir = resolveInboxDir(liveDir);
    const authToken = "a".repeat(64);
    const forgedPermReq = buildPermissionInboxRequest(meta, onceOrig);
    const racedForged = raceHandlerWithInbox({
      liveDir,
      inboxRequest: forgedPermReq,
      authToken,
      pollIntervalMs: 30,
      terminalHandler: (sig) => new Promise((res) => sig.addEventListener("abort", () => res({ action: "abort" }), { once: true })),
      materializeWebResponse: (sub) => materializePermissionResponse(onceOrig, sub),
    });
    await waitFor(async () => (await new LiveInboxReader({ liveDir, authToken }).listActive()).find((i) => i.requestId === forgedPermReq.requestId));
    // Escreve .res.json adulterado com approve_autopilot sem assinatura -> deve ser descartado
    await writeFile(
      path.join(inboxDir, `${forgedPermReq.requestId}.res.json`),
      JSON.stringify({
        version: 1,
        requestId: forgedPermReq.requestId,
        runId: forgedPermReq.runId,
        instanceId: forgedPermReq.instanceId,
        attempt: forgedPermReq.attempt,
        kind: "permission",
        submittedAt: new Date().toISOString(),
        source: "web",
        payload: { kind: "permission", action: "approve_autopilot" },
      }),
      { mode: 0o600 },
    );
    // Aguarda o engine descartar a resposta adulterada e liberar para POST assinado válido
    await waitFor(async () => {
      const r = await submitInboxResponse({
        liveDir,
        requestId: forgedPermReq.requestId,
        body: { action: "approve_once" },
        authToken,
      });
      return r.status === 202 ? true : undefined;
    });
    expect(await racedForged).toEqual({ source: "web", response: { action: "approve_once" } });

    // .req.json adulterado sem assinatura válida é rejeitado pelo Reader e retorna 410 em submitInboxResponse
    const tamperedId = randomUUID();
    const tamperedReq = buildGateInboxRequest(meta, {
      workflowId: "feature",
      stageId: "plan",
      stageTitle: "Planejar",
      agentId: "planner",
      attempt: 1,
      summary: "Resumo adulterado",
      output: "ok",
      loadedSkills: [],
    }, tamperedId);
    await writeFile(path.join(inboxDir, `${tamperedId}.req.json`), JSON.stringify(tamperedReq), { mode: 0o600 });
    expect((await new LiveInboxReader({ liveDir, authToken: inboxToken }).listActive()).some((i) => i.requestId === tamperedId)).toBe(false);
    expect((await submitInboxResponse({ liveDir, authToken: inboxToken, requestId: tamperedId, body: { action: "approve" } })).status).toBe(410);

    // 4e. Disputa Web deny vs Terminal approve_autopilot: se Web já respondeu deny, Web vence e piloto NÃO liga!
    const permRaceOrig = { ...onceOrig, id: "perm-race", noSession: false };
    const permRaceReq = buildPermissionInboxRequest(meta, permRaceOrig);
    let resolveTermRace!: (v: { action: "approve_autopilot" }) => void;
    const racedAutopilot = raceHandlerWithInbox({
      liveDir,
      inboxRequest: permRaceReq,
      authToken: inboxToken,
      pollIntervalMs: 500, // janela longa para simular terminal resolvendo antes do poll
      terminalHandler: () => new Promise<{ action: "approve_autopilot" }>((r) => { resolveTermRace = r; }),
      materializeWebResponse: (sub) => materializePermissionResponse(permRaceOrig, sub),
    });
    await waitFor(async () => (await new LiveInboxReader({ liveDir, authToken: inboxToken }).listActive()).find((i) => i.requestId === permRaceReq.requestId));
    expect((await submitInboxResponse({ liveDir, authToken: inboxToken, requestId: permRaceReq.requestId, body: { action: "deny" } })).status).toBe(202);
    // Terminal tenta escolher approve_autopilot durante a janela de polling -> Web deny já gravado vence!
    resolveTermRace({ action: "approve_autopilot" });
    expect(await racedAutopilot).toEqual({ source: "web", response: { action: "deny" } });

    // 4f. Agente NÃO pode escrever em live/inbox, ler ui.token nem rodar shell tocando ui.token mesmo em approve-all
    const tokenPath = path.join(path.dirname(liveDir), "ui.token");
    const sdkPerm = createPermissionHandler({
      protectedDirs: [liveDir],
      protectedSecretFiles: [tokenPath],
      policy: resolvePermissionPolicy({ mode: "approve-all" }, homeDir),
      memory: new PermissionSessionMemory(),
      context: { workflowId: "feature", stageId: "implement", stageTitle: "Implementar", agentId: "dev", attempt: 1 },
      interactive: false,
    });
    const writeInboxDenied = await sdkPerm(
      { kind: "write", fileName: path.join(inboxDir, "forged.res.json") },
      { sessionId: "s1" },
    );
    expect(writeInboxDenied.kind).toBe("denied-by-rules");
    const readTokenDenied = await sdkPerm(
      { kind: "read", path: tokenPath },
      { sessionId: "s1" },
    );
    expect(readTokenDenied.kind).toBe("denied-by-rules");
    const shellTokenDenied = await sdkPerm(
      { kind: "shell", fullCommandText: `cat ${tokenPath}` },
      { sessionId: "s1" },
    );
    expect(shellTokenDenied.kind).toBe("denied-by-rules");

    // 5. Terminal vence primeiro -> Web tardia recebe 410
    const gateOrig = {
      workflowId: "feature",
      stageId: "plan",
      stageTitle: "Planejar",
      agentId: "planner",
      attempt: 1,
      summary: "Revisar plano",
      output: "ok",
      loadedSkills: [],
      allowSkip: false,
    };
    const gateReq = buildGateInboxRequest(meta, gateOrig);
    expect(gateReq.allowedActions).toEqual(["approve", "revise", "abort"]);
    const termWins = await raceHandlerWithInbox({
      liveDir,
      inboxRequest: gateReq,
      authToken: inboxToken,
      pollIntervalMs: 30,
      terminalHandler: async () => ({ action: "approve" }),
      materializeWebResponse: (sub) => materializeGateDecision(gateOrig, sub),
    });
    expect(termWins).toEqual({ source: "terminal", response: { action: "approve" } });
    expect((await submitInboxResponse({ liveDir, authToken: inboxToken, requestId: gateReq.requestId, body: { action: "approve" } })).status).toBe(410);

    // 6. Recuperação pós-crash: pedido órfão e resposta órfã de boot anterior são limpos sob trava
    await mkdir(inboxDir, { recursive: true, mode: 0o700 });
    const deadId = randomUUID();
    const deadReq: LiveInboxRequest = {
      ...buildGateInboxRequest(meta, gateOrig, deadId),
      machineId: LOCAL_MACHINE_ID,
      bootId: "dead-previous-boot-id",
      pidSpace: "dead-previous-boot-id/pid:[1]",
    };
    const orphanResId = randomUUID();
    await writeFile(path.join(inboxDir, `${deadId}.req.json`), JSON.stringify(deadReq), { mode: 0o600 });
    await writeFile(path.join(inboxDir, `${orphanResId}.res.json`), JSON.stringify({ version: 1 }), { mode: 0o600 });
    const afterCrash = await new LiveInboxReader({ liveDir, authToken: inboxToken }).listActive();
    expect(afterCrash.some((i) => i.requestId === deadId)).toBe(false);
    expect((await submitInboxResponse({ liveDir, authToken: inboxToken, requestId: deadId, body: { action: "approve" } })).status).toBe(410);
    await pruneDeadInboxEntries(liveDir);
    const { existsSync } = await import("node:fs");
    expect(existsSync(path.join(inboxDir, `${orphanResId}.res.json`))).toBe(false);

    // 7. Fail-closed: sem ui.token OU com ui.token 0644, WorkflowEngine NÃO publica nenhum .req.json em disco (usa só terminal)
    const countReqFiles = async (dir: string): Promise<number> => {
      try {
        const entries = await readdir(resolveInboxDir(dir));
        return entries.filter((name) => name.endsWith(".req.json")).length;
      } catch {
        return 0;
      }
    };

    const noTokenHome = await makeTempDir();
    const projectDir = await makeTempDir();
    const hNoToken = createHarness({
      workingDirectory: projectDir,
      homeDir: noTokenHome,
      runtime: new MockAgentRuntime(),
    });
    let noTokenGateCalls = 0;
    let noTokenReqFiles = 0;
    await hNoToken.engine.run({
      task: "Teste fail-closed sem ui.token",
      workingDirectory: projectDir,
      workflowId: "quick-fix",
      enableWebInbox: true,
      approvalHandler: async () => {
        noTokenGateCalls += 1;
        noTokenReqFiles += await countReqFiles(resolveLiveDir(noTokenHome));
        return { action: "approve" };
      },
    });
    expect(noTokenGateCalls).toBeGreaterThan(0);
    expect(noTokenReqFiles).toBe(0);

    if (process.platform !== "win32") {
      const insecureHome = await makeTempDir();
      await loadOrCreateUiToken(insecureHome);
      await chmod(resolveUiTokenPath(insecureHome), 0o644);
      const hInsecure = createHarness({
        workingDirectory: projectDir,
        homeDir: insecureHome,
        runtime: new MockAgentRuntime(),
      });
      let insecureGateCalls = 0;
      let insecureReqFiles = 0;
      await hInsecure.engine.run({
        task: "Teste fail-closed com ui.token 0644",
        workingDirectory: projectDir,
        workflowId: "quick-fix",
        enableWebInbox: true,
        approvalHandler: async () => {
          insecureGateCalls += 1;
          insecureReqFiles += await countReqFiles(resolveLiveDir(insecureHome));
          return { action: "approve" };
        },
      });
      expect(insecureGateCalls).toBeGreaterThan(0);
      expect(insecureReqFiles).toBe(0);
    }

    // 8. Sem opt-in (`enableWebInbox` omitido), WorkflowEngine NÃO publica nenhum .req.json em disco
    const noOptInHome = await makeTempDir();
    await loadOrCreateUiToken(noOptInHome);
    const hNoOptIn = createHarness({
      workingDirectory: projectDir,
      homeDir: noOptInHome,
      runtime: new MockAgentRuntime(),
    });
    let noOptInGateCalls = 0;
    let noOptInReqFiles = 0;
    await hNoOptIn.engine.run({
      task: "Teste sem opt-in de inbox",
      workingDirectory: projectDir,
      workflowId: "feature",
      approvalHandler: async () => {
        noOptInGateCalls += 1;
        noOptInReqFiles += await countReqFiles(resolveLiveDir(noOptInHome));
        return { action: "approve" };
      },
    });
    expect(noOptInGateCalls).toBeGreaterThan(0);
    expect(noOptInReqFiles).toBe(0);
  });

  it("valida examples/software-factory com skill pedir-decisao-humana e ask_user em construir", async () => {
    const homeDir = await makeTempDir();
    const sfDir = path.join(REPO_ROOT, "examples", "software-factory");
    const harness = createHarness({
      workingDirectory: REPO_ROOT,
      homeDir,
      mock: true,
    });
    const installed = await harness.workflowStore.add(sfDir);
    expect(installed.id).toBe("software-factory");
    await harness.workflowRegistry.discover();
    await harness.agentRegistry.discover();
    await harness.skillRegistry.discover();
    await harness.toolRegistry.discover();

    const wf = harness.workflowRegistry.get("software-factory");
    expect(wf).toBeDefined();
    const check = await harness.workflowRegistry.validateReferences(
      wf!,
      harness.agentRegistry,
      harness.skillRegistry,
      harness.toolRegistry,
    );
    expect(check.errors).toEqual([]);
    expect(check.valid).toBe(true);
    const construir = wf!.stages.find((s) => s.id === "construir");
    expect(construir?.ask_user).toBe(true);
    expect(construir?.skills).toContain("pedir-decisao-humana");
  });
});
