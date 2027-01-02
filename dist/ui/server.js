import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import os from "node:os";
import { isPermissionModeBlockedByGovernance } from "../core/governance.js";
import { LiveRunReader } from "../core/live-state.js";
import { isValidInboxRequestId, LiveInboxReader, submitInboxResponse, } from "../core/live-inbox.js";
import { isValidSteerCommandId, MAX_STEER_MESSAGE_BYTES, readSteerCommandStatus, submitSteerCommand, } from "../core/live-steer.js";
import { ArtifactKeySchema } from "../core/schemas.js";
import { SessionStore } from "../core/session-store.js";
import { getDevxVersion } from "../core/version.js";
import { UiCatalogStore, validateLocalProjectDir } from "./catalog.js";
import { computeSafeUiRunDiff } from "./diff.js";
import { renderUiPage } from "./page.js";
import { isValidClientRequestId, UiRunSupervisor } from "./supervisor.js";
import { executeUiWorktreeAction } from "./worktree-actions.js";
export const DEFAULT_UI_PORT = 47321;
export const UI_ORIGIN_PROOF_HEADER = "x-devx-ui-proof";
export const UI_ADMIN_CHALLENGE_HEADER = "x-devx-ui-admin-challenge";
export const UI_ADMIN_PROOF_HEADER = "x-devx-ui-admin-proof";
const UI_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
const LOGIN_CODE_TTL_MS = 60 * 1000;
const MAX_ACTIVE_LOGIN_CODES = 16;
const ADMIN_CHALLENGE_TTL_MS = 10 * 1000;
const MAX_ACTIVE_ADMIN_CHALLENGES = 32;
const MAX_AUTH_BODY_BYTES = 4 * 1024;
const MAX_INBOX_POST_BODY_BYTES = 32 * 1024;
const MAX_STEER_POST_BODY_BYTES = 8 * 1024;
const MAX_LAUNCH_POST_BODY_BYTES = 16 * 1024;
const MAX_TASK_BYTES = 8 * 1024;
const MAX_FEEDBACK_BYTES = 4 * 1024;
const SAFE_RUN_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const SAFE_CHECKPOINT_ID_RE = /^cp-\d{1,5}$/;
const SAFE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_NONCE_RE = /^[a-zA-Z0-9_-]{8,128}$/;
const MAX_ARTIFACT_RESPONSE_BYTES = 256 * 1024;
const CLOSE_GRACE_MS = 500;
export function uiCookieNameForPort(port) {
    return `devx_ui_s_${port}`;
}
export function computeUiHealthProof(token, port, pid, nonce) {
    return createHmac("sha256", token)
        .update(`ui-health:v1:${port}:${pid}:${nonce}`)
        .digest("hex");
}
export function computeUiAdminProof(token, method, pathname, port, pid, challenge) {
    return createHmac("sha256", token)
        .update(`ui-admin:v1:${method.toUpperCase()}:${pathname}:${port}:${pid}:${challenge}`)
        .digest("hex");
}
function sha256Hex(value) {
    return createHash("sha256").update(value, "utf8").digest("hex");
}
function signSessionCookie(sessionSigningKey, port, expiresAtSec, originProof) {
    const proofHash = sha256Hex(originProof);
    const sig = createHmac("sha256", sessionSigningKey)
        .update(`ui-cookie:v2:${port}:${expiresAtSec}:${proofHash}`)
        .digest("hex");
    return `${expiresAtSec}.${proofHash}.${sig}`;
}
function verifySessionCookie(cookieValue, originProof, sessionSigningKey, port, nowSec = Math.floor(Date.now() / 1000)) {
    if (!originProof || originProof.length > 256)
        return false;
    const parts = cookieValue.split(".");
    if (parts.length !== 3)
        return false;
    const [rawExp, rawProofHash, rawSig] = parts;
    if (!/^\d{1,12}$/.test(rawExp) || !/^[a-f0-9]{64}$/.test(rawProofHash) || !/^[a-f0-9]{64}$/.test(rawSig)) {
        return false;
    }
    const expSec = Number.parseInt(rawExp, 10);
    if (!Number.isSafeInteger(expSec) || expSec <= nowSec)
        return false;
    const providedHash = sha256Hex(originProof);
    if (!constantTimeTokenMatch(providedHash, rawProofHash))
        return false;
    const expected = createHmac("sha256", sessionSigningKey)
        .update(`ui-cookie:v2:${port}:${expSec}:${rawProofHash}`)
        .digest("hex");
    return constantTimeTokenMatch(rawSig, expected);
}
function constantTimeTokenMatch(provided, expected) {
    const a = Buffer.from(provided, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length !== b.length)
        return false;
    return timingSafeEqual(a, b);
}
function isAllowedHost(hostHeader, port) {
    if (!hostHeader)
        return false;
    const normalized = hostHeader.trim().toLowerCase();
    return normalized === `127.0.0.1:${port}` || normalized === `localhost:${port}`;
}
function isAllowedOrigin(originHeader, port) {
    if (!originHeader)
        return true;
    const normalized = originHeader.trim().toLowerCase();
    return normalized === `http://127.0.0.1:${port}` || normalized === `http://localhost:${port}`;
}
function extractBearerToken(req) {
    const authHeader = req.headers.authorization;
    if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
        return authHeader.slice("Bearer ".length).trim();
    }
    return "";
}
function extractCookieValue(req, cookieName) {
    const raw = req.headers.cookie;
    if (typeof raw !== "string" || !raw.trim())
        return "";
    for (const part of raw.split(";")) {
        const eq = part.indexOf("=");
        if (eq < 0)
            continue;
        const name = part.slice(0, eq).trim();
        if (name !== cookieName)
            continue;
        const val = part.slice(eq + 1).trim();
        try {
            return decodeURIComponent(val);
        }
        catch {
            return val;
        }
    }
    return "";
}
function hasAdminBearer(req, token) {
    const bearer = extractBearerToken(req);
    return Boolean(bearer && constantTimeTokenMatch(bearer, token));
}
function extractHeaderString(req, name) {
    const raw = req.headers[name];
    if (typeof raw === "string")
        return raw.trim();
    return "";
}
function hasReadAccess(req, token, sessionSigningKey, port) {
    if (hasAdminBearer(req, token))
        return true;
    const cookieVal = extractCookieValue(req, uiCookieNameForPort(port));
    const originProof = extractHeaderString(req, UI_ORIGIN_PROOF_HEADER);
    return Boolean(cookieVal && originProof && verifySessionCookie(cookieVal, originProof, sessionSigningKey, port));
}
/**
 * Autorização estrita exclusiva para mutações interativas vindas da Web UI (`POST /api/inbox/:requestId`):
 * - Exige cabeçalho `Origin` explícito igual a `http://<Host>` (nunca aceita `Origin` ausente).
 * - Se `Sec-Fetch-Site` for enviado, exige estritamente `same-origin`.
 * - Exige `Content-Type: application/json`.
 * - Exige sessão de navegador vinculada à origem (`Cookie HttpOnly` + `X-Devx-Ui-Proof` assinados pela `instanceSessionKey`).
 */
function hasInteractiveWebWriteAccess(req, sessionSigningKey, port) {
    const host = extractHeaderString(req, "host").toLowerCase();
    const origin = extractHeaderString(req, "origin").toLowerCase();
    if (!origin || origin !== `http://${host}`) {
        return { ok: false, status: 403, error: "forbidden_origin" };
    }
    const fetchSite = extractHeaderString(req, "sec-fetch-site").toLowerCase();
    if (fetchSite && fetchSite !== "same-origin") {
        return { ok: false, status: 403, error: "forbidden_fetch_site" };
    }
    const contentType = extractHeaderString(req, "content-type").toLowerCase();
    if (!contentType.startsWith("application/json")) {
        return { ok: false, status: 415, error: "unsupported_media_type" };
    }
    const cookieVal = extractCookieValue(req, uiCookieNameForPort(port));
    const originProof = extractHeaderString(req, UI_ORIGIN_PROOF_HEADER);
    if (!cookieVal || !originProof || !verifySessionCookie(cookieVal, originProof, sessionSigningKey, port)) {
        return { ok: false, status: 401, error: "unauthorized" };
    }
    return { ok: true };
}
function readSmallJsonBody(req, maxBytes) {
    return new Promise((resolve) => {
        const chunks = [];
        let total = 0;
        let failed = false;
        req.on("data", (chunk) => {
            if (failed)
                return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            total += buf.length;
            if (total > maxBytes) {
                failed = true;
                resolve(undefined);
                return;
            }
            chunks.push(buf);
        });
        req.on("end", () => {
            if (failed)
                return;
            const raw = Buffer.concat(chunks).toString("utf8").trim();
            if (!raw) {
                resolve({});
                return;
            }
            try {
                const parsed = JSON.parse(raw);
                if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                    resolve(parsed);
                    return;
                }
            }
            catch {
                // JSON inválido
            }
            resolve(undefined);
        });
        req.on("error", () => {
            if (!failed)
                resolve(undefined);
        });
    });
}
function setSecurityHeaders(res, isHtml = false) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    if (isHtml) {
        res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; worker-src blob:; frame-ancestors 'none'");
    }
}
function sendJson(res, statusCode, payload, headOnly = false) {
    setSecurityHeaders(res, false);
    const body = JSON.stringify(payload);
    res.writeHead(statusCode, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": Buffer.byteLength(body, "utf8"),
    });
    res.end(headOnly ? undefined : body);
}
function sliceUtf8Bytes(text, maxBytes) {
    const buf = Buffer.from(text, "utf8");
    if (buf.length <= maxBytes)
        return { text, truncated: false };
    const decoded = new TextDecoder("utf-8", { ignoreBOM: false }).decode(buf.subarray(0, maxBytes), { stream: true });
    return { text: decoded, truncated: true };
}
function sanitizeCallPath(value, redact) {
    if (!value)
        return undefined;
    const opaqueItems = value.replace(/item\[[^\]]+\]/g, "item[…]");
    return redact(opaqueItems);
}
function projectSummaryForUi(summary, redact) {
    return {
        ...summary,
        modelsUsed: summary.modelsUsed.map(redact),
        ...(summary.worktree
            ? {
                worktree: {
                    ...summary.worktree,
                    branch: redact(summary.worktree.branch),
                },
            }
            : {}),
        ...(summary.blocker
            ? {
                blocker: {
                    stageId: summary.blocker.stageId,
                    ...(summary.blocker.callPath ? { callPath: sanitizeCallPath(summary.blocker.callPath, redact) } : {}),
                    source: summary.blocker.source,
                    reason: redact(summary.blocker.reason),
                },
            }
            : {}),
    };
}
function projectSessionForUi(session, redact) {
    return {
        runId: session.runId,
        resumedFromRunId: session.resumedFromRunId,
        resumeCount: session.resumeCount,
        workingDirectory: session.workingDirectory,
        task: session.task,
        workflowId: session.workflowId,
        workflowName: session.workflowName,
        complexity: session.complexity,
        runtimeName: session.runtimeName,
        sandboxKind: session.sandboxKind,
        status: session.status,
        startedAt: session.startedAt,
        finishedAt: session.finishedAt,
        durationMs: session.durationMs,
        usage: session.usage,
        usageByModel: session.usageByModel,
        stages: session.stages,
        stageRuns: session.stageRuns.map((sr, idx) => ({
            key: `sr-${idx + 1}:${sr.stageId}`,
            stageId: sr.stageId,
            stageKind: sr.stageKind,
            agentId: sr.agentId,
            childWorkflowId: sr.childWorkflowId,
            ...(sr.callPath ? { callPath: sanitizeCallPath(sr.callPath, redact) } : {}),
            status: sr.status,
            attempt: sr.attempt,
            durationMs: sr.durationMs,
            verdict: sr.verdict,
            verdictTarget: sr.verdictTarget,
            error: sr.error ? redact(sr.error) : undefined,
            model: sr.model ? redact(sr.model) : undefined,
        })),
        decisions: session.decisions.map((d) => ({
            timestamp: d.timestamp,
            stageId: d.stageId,
            ...(d.callPath ? { callPath: sanitizeCallPath(d.callPath, redact) } : {}),
            ...(d.kind ? { kind: d.kind } : {}),
            action: d.action,
            ...(d.feedback ? { feedback: redact(d.feedback) } : {}),
        })),
        userInputs: (session.userInputs ?? []).map((ui) => ({
            id: ui.id,
            timestamp: ui.timestamp,
            workflowId: ui.workflowId,
            stageId: ui.stageId,
            attempt: ui.attempt,
            ...(ui.callPath ? { callPath: sanitizeCallPath(ui.callPath, redact) } : {}),
            question: redact(ui.question),
            ...(ui.choices ? { choices: ui.choices.map(redact) } : {}),
            answer: redact(ui.answer),
            wasFreeform: ui.wasFreeform,
            ...(ui.mode ? { mode: ui.mode } : {}),
            ...(ui.action ? { action: ui.action } : {}),
        })),
        blocker: session.blocker
            ? {
                stageId: session.blocker.stageId,
                ...(session.blocker.callPath ? { callPath: sanitizeCallPath(session.blocker.callPath, redact) } : {}),
                source: session.blocker.source,
                ...(session.blocker.verdict ? { verdict: session.blocker.verdict } : {}),
                reason: redact(session.blocker.reason),
                ...(session.blocker.actionRequired ? { actionRequired: redact(session.blocker.actionRequired) } : {}),
                createdAt: session.blocker.createdAt,
            }
            : undefined,
        worktree: session.worktree
            ? {
                branch: redact(session.worktree.branch),
                status: session.worktree.status,
                worktreePath: session.worktree.worktreePath,
                originalRoot: session.worktree.originalRoot,
            }
            : undefined,
        error: session.error ? redact(session.error) : undefined,
    };
}
function buildArtifactList(live, session) {
    const map = new Map();
    for (const item of live?.artifacts ?? []) {
        map.set(item.key, {
            key: item.key,
            ...(item.relativePath ? { relativePath: item.relativePath } : {}),
            ...(item.stageId ? { stageId: item.stageId } : {}),
        });
    }
    if (session) {
        for (const [key, rec] of Object.entries(session.artifactRecords ?? {})) {
            map.set(key, {
                key,
                ...(rec.relativePath ? { relativePath: rec.relativePath } : {}),
                ...(rec.stageId ? { stageId: rec.stageId } : {}),
                source: rec.source,
            });
        }
        for (const key of Object.keys(session.artifacts ?? {})) {
            if (!map.has(key))
                map.set(key, { key });
        }
    }
    return Array.from(map.values());
}
async function getExactSession(sessionStore, runId) {
    return sessionStore.getExact(runId).catch(() => undefined);
}
async function listenWithFallback(server, requestedPort) {
    const tryListen = (port) => new Promise((resolve, reject) => {
        const onError = (err) => {
            server.off("listening", onListening);
            reject(err);
        };
        const onListening = () => {
            server.off("error", onError);
            resolve(server.address().port);
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(port, "127.0.0.1");
    });
    if (requestedPort !== undefined) {
        return tryListen(requestedPort);
    }
    try {
        return await tryListen(DEFAULT_UI_PORT);
    }
    catch (error) {
        const code = error.code;
        if (code === "EADDRINUSE" || code === "EACCES") {
            return tryListen(0);
        }
        throw error;
    }
}
export async function startDevxUiServer(options = {}) {
    const token = options.token?.trim() || randomBytes(32).toString("hex");
    // Chave efêmera por instância (nunca persistida em disco): invalida sessões de navegador se o servidor
    // for encerrado e reiniciado na mesma porta (impede replay de cookie+prova capturados após `stop`).
    const instanceSessionKey = randomBytes(32).toString("hex");
    const appVersion = options.appVersion?.trim() || getDevxVersion();
    const liveReader = new LiveRunReader({
        liveDir: options.liveDir,
        homeDir: options.homeDir,
        staleMs: options.staleMs,
        pruneStale: false,
    });
    const inboxReader = new LiveInboxReader({
        liveDir: liveReader.liveDir,
        authToken: token,
    });
    const sessionStore = options.sessionStore ?? new SessionStore({ homeDir: options.homeDir });
    const effectiveHomeDir = options.homeDir ?? os.homedir();
    const catalog = new UiCatalogStore(effectiveHomeDir);
    const autopilotAllowed = !isPermissionModeBlockedByGovernance(options.governance, "approve-all");
    const projectInboxForUi = (items) => autopilotAllowed
        ? items
        : items.map((item) => item.kind === "permission" && item.allowedActions.includes("approve_autopilot")
            ? { ...item, allowedActions: item.allowedActions.filter((a) => a !== "approve_autopilot") }
            : item);
    const supervisor = new UiRunSupervisor({
        homeDir: effectiveHomeDir,
        liveDir: liveReader.liveDir,
        authToken: token,
        cliEntryPath: options.cliEntryPath,
        allowMockRuns: options.allowMockRuns,
        autopilotAllowed,
        promptTimeoutMs: options.webOnlyPromptTimeoutMs,
    });
    const pageHtml = renderUiPage();
    const pageBytes = Buffer.byteLength(pageHtml, "utf8");
    // Códigos descartáveis de uso único (60s) para abrir o navegador sem expor o Bearer permanente.
    const loginCodes = new Map();
    // Desafios descartáveis de uso único (10s) para comandos administrativos locais sem enviar Bearer na rede.
    const adminChallenges = new Map();
    const pruneMap = (map, now = Date.now()) => {
        for (const [k, expiresAt] of map) {
            if (expiresAt <= now)
                map.delete(k);
        }
    };
    const issueLoginCode = () => {
        const now = Date.now();
        pruneMap(loginCodes, now);
        while (loginCodes.size >= MAX_ACTIVE_LOGIN_CODES) {
            const oldest = loginCodes.keys().next().value;
            if (!oldest)
                break;
            loginCodes.delete(oldest);
        }
        const code = randomBytes(24).toString("hex");
        loginCodes.set(code, now + LOGIN_CODE_TTL_MS);
        return code;
    };
    const consumeLoginCode = (provided) => {
        if (!provided)
            return false;
        const now = Date.now();
        pruneMap(loginCodes, now);
        for (const [code, expiresAt] of loginCodes) {
            if (constantTimeTokenMatch(provided, code)) {
                loginCodes.delete(code);
                return expiresAt > now;
            }
        }
        return false;
    };
    const issueAdminChallenge = () => {
        const now = Date.now();
        pruneMap(adminChallenges, now);
        while (adminChallenges.size >= MAX_ACTIVE_ADMIN_CHALLENGES) {
            const oldest = adminChallenges.keys().next().value;
            if (!oldest)
                break;
            adminChallenges.delete(oldest);
        }
        const challenge = randomBytes(16).toString("hex");
        adminChallenges.set(challenge, now + ADMIN_CHALLENGE_TTL_MS);
        return challenge;
    };
    const verifyAndConsumeAdminChallenge = (req, method, pathname) => {
        const challenge = extractHeaderString(req, UI_ADMIN_CHALLENGE_HEADER);
        const proof = extractHeaderString(req, UI_ADMIN_PROOF_HEADER);
        if (!challenge || !proof || !/^[a-f0-9]{64}$/.test(proof))
            return false;
        const now = Date.now();
        pruneMap(adminChallenges, now);
        for (const [stored, expiresAt] of adminChallenges) {
            if (constantTimeTokenMatch(challenge, stored)) {
                adminChallenges.delete(stored);
                if (expiresAt <= now)
                    return false;
                const expected = computeUiAdminProof(token, method, pathname, boundPort, process.pid, stored);
                return constantTimeTokenMatch(proof, expected);
            }
        }
        return false;
    };
    const hasAdminAccess = (req, method, pathname) => {
        return hasAdminBearer(req, token) || verifyAndConsumeAdminChallenge(req, method, pathname);
    };
    let boundPort = options.port ?? 0;
    let shuttingDown = false;
    let closePromise;
    const closeServer = () => {
        shuttingDown = true;
        if (closePromise)
            return closePromise;
        loginCodes.clear();
        adminChallenges.clear();
        closePromise = (async () => {
            await supervisor.closeAll().catch(() => { });
            await new Promise((resolve, reject) => {
                server.closeIdleConnections?.();
                const forceTimer = setTimeout(() => {
                    server.closeAllConnections?.();
                }, CLOSE_GRACE_MS);
                forceTimer.unref?.();
                server.close((err) => {
                    clearTimeout(forceTimer);
                    if (err && err.code !== "ERR_SERVER_NOT_RUNNING")
                        reject(err);
                    else
                        resolve();
                });
            });
        })();
        return closePromise;
    };
    const handleRequest = async (req, res) => {
        const method = (req.method ?? "GET").toUpperCase();
        const headOnly = method === "HEAD";
        if (!isAllowedHost(req.headers.host, boundPort) || !isAllowedOrigin(req.headers.origin, boundPort)) {
            sendJson(res, 403, { error: "forbidden_origin_or_host" }, headOnly);
            return;
        }
        const fetchSite = req.headers["sec-fetch-site"];
        if (typeof fetchSite === "string" && fetchSite.toLowerCase() === "cross-site") {
            sendJson(res, 403, { error: "forbidden_cross_site" }, headOnly);
            return;
        }
        let parsedUrl;
        try {
            parsedUrl = new URL(req.url ?? "/", `http://127.0.0.1:${boundPort}`);
        }
        catch {
            sendJson(res, 400, { error: "invalid_url" }, headOnly);
            return;
        }
        const pathname = parsedUrl.pathname;
        // POST /api/login-code: emite código descartável de uso único (60s) — exige auth admin (HMAC desafio ou Bearer)
        if (pathname === "/api/login-code") {
            if (method !== "POST") {
                setSecurityHeaders(res, false);
                res.setHeader("Allow", "POST");
                sendJson(res, 405, { error: "method_not_allowed" }, headOnly);
                return;
            }
            if (!hasAdminAccess(req, method, pathname)) {
                sendJson(res, 401, { error: "unauthorized" });
                return;
            }
            const code = issueLoginCode();
            sendJson(res, 200, { code, expiresInSec: Math.floor(LOGIN_CODE_TTL_MS / 1000) });
            return;
        }
        // POST /api/auth: troca código descartável OU Bearer admin por sessão vinculada à origem:
        // - Cookie HttpOnly assinado com porta + expiração + hash(originProof)
        // - originProof retornado para armazenamento em localStorage (isolado por origem/porta no navegador)
        // Assim, outro serviço em 127.0.0.1:<outra-porta> que receber o cookie não consegue reapresentá-lo aqui.
        if (pathname === "/api/auth") {
            if (method !== "POST") {
                setSecurityHeaders(res, false);
                res.setHeader("Allow", "POST");
                sendJson(res, 405, { error: "method_not_allowed" }, headOnly);
                return;
            }
            const body = await readSmallJsonBody(req, MAX_AUTH_BODY_BYTES);
            if (body === undefined) {
                sendJson(res, 400, { error: "invalid_body" });
                return;
            }
            const code = typeof body.code === "string" ? body.code.trim() : "";
            const authorized = hasAdminBearer(req, token) || consumeLoginCode(code);
            if (!authorized) {
                sendJson(res, 401, { error: "unauthorized" });
                return;
            }
            const originProof = randomBytes(24).toString("hex");
            const expiresAtSec = Math.floor(Date.now() / 1000) + UI_COOKIE_MAX_AGE_SECONDS;
            const cookieVal = signSessionCookie(instanceSessionKey, boundPort, expiresAtSec, originProof);
            res.setHeader("Set-Cookie", `${uiCookieNameForPort(boundPort)}=${encodeURIComponent(cookieVal)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${UI_COOKIE_MAX_AGE_SECONDS}`);
            sendJson(res, 200, { ok: true, originProof });
            return;
        }
        // POST /api/shutdown: encerramento limpo — exige auth admin (cookie de navegador nunca pode encerrar)
        // Recusa (409 jobs_active) enquanto houver filhos supervisionados ativos, salvo `force: true`.
        if (pathname === "/api/shutdown") {
            if (method !== "POST") {
                setSecurityHeaders(res, false);
                res.setHeader("Allow", "POST");
                sendJson(res, 405, { error: "method_not_allowed" }, headOnly);
                return;
            }
            if (!hasAdminAccess(req, method, pathname)) {
                sendJson(res, 401, { error: "unauthorized" });
                return;
            }
            const body = await readSmallJsonBody(req, MAX_AUTH_BODY_BYTES);
            const force = Boolean(body && body.force === true);
            if (supervisor.activeCount > 0 && !force) {
                sendJson(res, 409, {
                    ok: false,
                    error: "jobs_active",
                    activeSupervisedJobs: supervisor.activeCount,
                });
                return;
            }
            shuttingDown = true;
            sendJson(res, 200, { ok: true });
            setTimeout(() => {
                void closeServer().finally(() => options.onShutdown?.("api"));
            }, 10).unref?.();
            return;
        }
        // POST /api/catalog/resolve: valida pasta local livre e descobre workflows estaticamente (sem hooks/plugins)
        if (pathname === "/api/catalog/resolve") {
            if (method !== "POST") {
                setSecurityHeaders(res, false);
                res.setHeader("Allow", "POST");
                sendJson(res, 405, { error: "method_not_allowed" }, headOnly);
                return;
            }
            const authCheck = hasInteractiveWebWriteAccess(req, instanceSessionKey, boundPort);
            if (!authCheck.ok) {
                sendJson(res, authCheck.status, { error: authCheck.error });
                return;
            }
            const body = await readSmallJsonBody(req, MAX_AUTH_BODY_BYTES);
            if (!body || typeof body.cwd !== "string") {
                sendJson(res, 400, { error: "invalid_cwd" });
                return;
            }
            const resolved = await catalog.resolveProject(body.cwd);
            if (!resolved.ok) {
                sendJson(res, resolved.status, { ok: false, error: resolved.error });
                return;
            }
            sendJson(res, 200, { ok: true, project: resolved.project });
            return;
        }
        // POST /api/runs: inicia novo workflow supervisionado pela Web UI em modo web-only
        if (pathname === "/api/runs") {
            if (method !== "POST") {
                setSecurityHeaders(res, false);
                res.setHeader("Allow", "POST");
                sendJson(res, 405, { error: "method_not_allowed" }, headOnly);
                return;
            }
            const authCheck = hasInteractiveWebWriteAccess(req, instanceSessionKey, boundPort);
            if (!authCheck.ok) {
                sendJson(res, authCheck.status, { error: authCheck.error });
                return;
            }
            if (shuttingDown) {
                sendJson(res, 503, { ok: false, error: "server_shutting_down" });
                return;
            }
            const body = await readSmallJsonBody(req, MAX_LAUNCH_POST_BODY_BYTES);
            if (!body) {
                sendJson(res, 400, { error: "invalid_body" });
                return;
            }
            const catalogId = typeof body.catalogId === "string" ? body.catalogId.trim() : "";
            const workflowId = typeof body.workflowId === "string" ? body.workflowId.trim() : "";
            const revision = typeof body.revision === "string" ? body.revision.trim() : "";
            const task = typeof body.task === "string" ? body.task.trim() : "";
            const clientRequestId = typeof body.clientRequestId === "string" && body.clientRequestId.trim()
                ? body.clientRequestId.trim()
                : undefined;
            const requestedWorktree = body.worktree === true;
            const requestedAutopilot = body.autopilot === true;
            const requestedMock = Boolean(options.allowMockRuns && body.mock === true);
            if (requestedAutopilot && !autopilotAllowed) {
                sendJson(res, 403, { ok: false, error: "autopilot_blocked_by_governance" });
                return;
            }
            if (!SAFE_UUID_RE.test(catalogId) || !workflowId || !/^[a-f0-9]{64}$/.test(revision)) {
                sendJson(res, 400, { ok: false, error: "invalid_launch_target" });
                return;
            }
            if (!task || Buffer.byteLength(task, "utf8") > MAX_TASK_BYTES) {
                sendJson(res, 400, { ok: false, error: "invalid_task" });
                return;
            }
            if (clientRequestId && !isValidClientRequestId(clientRequestId)) {
                sendJson(res, 400, { ok: false, error: "invalid_client_request_id" });
                return;
            }
            const targetRes = catalog.getLaunchTarget(catalogId, workflowId, revision);
            if (!targetRes.ok) {
                sendJson(res, targetRes.status, { ok: false, error: targetRes.error });
                return;
            }
            if (requestedWorktree && (!targetRes.target.isGit || !targetRes.target.isClean)) {
                sendJson(res, 409, {
                    ok: false,
                    error: targetRes.target.isGit ? "git_tree_dirty" : "not_a_git_repo",
                });
                return;
            }
            // Reconfere shuttingDown imediatamente antes de iniciar filho (após await de leitura do body)
            if (shuttingDown) {
                sendJson(res, 503, { ok: false, error: "server_shutting_down" });
                return;
            }
            const started = supervisor.startJob({
                mode: "run",
                canonicalRoot: targetRes.target.canonicalRoot,
                workflowId: targetRes.target.workflowId,
                expectedRevision: targetRes.target.expectedRevision,
                task,
                worktree: requestedWorktree,
                autopilot: requestedAutopilot,
                clientRequestId,
                mock: requestedMock,
            });
            if (!started.ok) {
                sendJson(res, started.status, { ok: false, error: started.error });
                return;
            }
            sendJson(res, started.reused ? 200 : 202, { ok: true, job: started.job });
            return;
        }
        // POST /api/runs/:runId/resume: retoma sessão blocked/failed/aborted em filho supervisionado
        const resumePostMatch = /^\/api\/runs\/([^/]+)\/resume$/.exec(pathname);
        if (resumePostMatch) {
            if (method !== "POST") {
                setSecurityHeaders(res, false);
                res.setHeader("Allow", "POST");
                sendJson(res, 405, { error: "method_not_allowed" }, headOnly);
                return;
            }
            const authCheck = hasInteractiveWebWriteAccess(req, instanceSessionKey, boundPort);
            if (!authCheck.ok) {
                sendJson(res, authCheck.status, { error: authCheck.error });
                return;
            }
            if (shuttingDown) {
                sendJson(res, 503, { ok: false, error: "server_shutting_down" });
                return;
            }
            let runId;
            try {
                runId = decodeURIComponent(resumePostMatch[1]);
            }
            catch {
                sendJson(res, 400, { error: "invalid_run_id" });
                return;
            }
            if (!SAFE_RUN_ID_RE.test(runId) || runId.includes("..")) {
                sendJson(res, 400, { error: "invalid_run_id" });
                return;
            }
            const body = await readSmallJsonBody(req, MAX_LAUNCH_POST_BODY_BYTES);
            if (body === undefined) {
                sendJson(res, 400, { error: "invalid_body" });
                return;
            }
            const feedback = typeof body.feedback === "string" && body.feedback.trim() ? body.feedback.trim() : undefined;
            if (feedback && Buffer.byteLength(feedback, "utf8") > MAX_FEEDBACK_BYTES) {
                sendJson(res, 400, { ok: false, error: "feedback_too_large" });
                return;
            }
            const clientRequestId = typeof body.clientRequestId === "string" && body.clientRequestId.trim()
                ? body.clientRequestId.trim()
                : undefined;
            if (clientRequestId && !isValidClientRequestId(clientRequestId)) {
                sendJson(res, 400, { ok: false, error: "invalid_client_request_id" });
                return;
            }
            const requestedAutopilot = body.autopilot === true;
            if (requestedAutopilot && !autopilotAllowed) {
                sendJson(res, 403, { ok: false, error: "autopilot_blocked_by_governance" });
                return;
            }
            const isKnownIdempotentReplay = Boolean(clientRequestId && supervisor.hasClientRequest(clientRequestId));
            const activeLive = await liveReader.getActive(runId);
            if (!isKnownIdempotentReplay &&
                activeLive &&
                (activeLive.status === "running" || activeLive.status === "awaiting_approval")) {
                sendJson(res, 409, { ok: false, error: "run_already_active" });
                return;
            }
            const session = await getExactSession(sessionStore, runId);
            if (!session) {
                sendJson(res, 404, { ok: false, error: "run_not_found" });
                return;
            }
            if (!isKnownIdempotentReplay && !["blocked", "failed", "aborted"].includes(session.status)) {
                sendJson(res, 409, { ok: false, error: "run_not_resumable" });
                return;
            }
            if (session.simulated && !options.allowMockRuns) {
                sendJson(res, 409, { ok: false, error: "simulated_session_not_resumable" });
                return;
            }
            const dirValid = await validateLocalProjectDir(session.workingDirectory);
            if (!dirValid.ok) {
                sendJson(res, 409, { ok: false, error: dirValid.error });
                return;
            }
            if (shuttingDown) {
                sendJson(res, 503, { ok: false, error: "server_shutting_down" });
                return;
            }
            const started = supervisor.startJob({
                mode: "resume",
                canonicalRoot: dirValid.canonicalRoot,
                workflowId: session.workflowId,
                worktree: Boolean(session.worktree?.enabled),
                autopilot: requestedAutopilot,
                resumeRunId: runId,
                feedback,
                clientRequestId,
                mock: Boolean(options.allowMockRuns && (body.mock === true || session.simulated)),
            });
            if (!started.ok) {
                sendJson(res, started.status, { ok: false, error: started.error });
                return;
            }
            sendJson(res, started.reused ? 200 : 202, { ok: true, job: started.job });
            return;
        }
        // POST /api/runs/:runId/abort: interrompe exclusivamente filho supervisionado por este servidor
        const abortPostMatch = /^\/api\/runs\/([^/]+)\/abort$/.exec(pathname);
        if (abortPostMatch) {
            if (method !== "POST") {
                setSecurityHeaders(res, false);
                res.setHeader("Allow", "POST");
                sendJson(res, 405, { error: "method_not_allowed" }, headOnly);
                return;
            }
            const authCheck = hasInteractiveWebWriteAccess(req, instanceSessionKey, boundPort);
            if (!authCheck.ok) {
                sendJson(res, authCheck.status, { error: authCheck.error });
                return;
            }
            let runId;
            try {
                runId = decodeURIComponent(abortPostMatch[1]);
            }
            catch {
                sendJson(res, 400, { error: "invalid_run_id" });
                return;
            }
            if (!SAFE_RUN_ID_RE.test(runId) || runId.includes("..")) {
                sendJson(res, 400, { error: "invalid_run_id" });
                return;
            }
            const aborted = supervisor.abortByRunOrJobId(runId);
            if (!aborted.ok) {
                sendJson(res, aborted.status, { ok: false, error: aborted.error });
                return;
            }
            sendJson(res, 202, { ok: true, job: aborted.job });
            return;
        }
        // POST /api/runs/:runId/autopilot: liga ou desliga Piloto automático ao vivo em filho supervisionado
        const autopilotPostMatch = /^\/api\/runs\/([^/]+)\/autopilot$/.exec(pathname);
        if (autopilotPostMatch) {
            if (method !== "POST") {
                setSecurityHeaders(res, false);
                res.setHeader("Allow", "POST");
                sendJson(res, 405, { error: "method_not_allowed" }, headOnly);
                return;
            }
            const authCheck = hasInteractiveWebWriteAccess(req, instanceSessionKey, boundPort);
            if (!authCheck.ok) {
                sendJson(res, authCheck.status, { error: authCheck.error });
                return;
            }
            if (shuttingDown) {
                sendJson(res, 503, { ok: false, error: "server_shutting_down" });
                return;
            }
            let runId;
            try {
                runId = decodeURIComponent(autopilotPostMatch[1]);
            }
            catch {
                sendJson(res, 400, { error: "invalid_run_id" });
                return;
            }
            if (!SAFE_RUN_ID_RE.test(runId) || runId.includes("..")) {
                sendJson(res, 400, { error: "invalid_run_id" });
                return;
            }
            const body = await readSmallJsonBody(req, MAX_AUTH_BODY_BYTES);
            if (!body || typeof body.enabled !== "boolean") {
                sendJson(res, 400, { ok: false, error: "invalid_autopilot_payload" });
                return;
            }
            if (body.enabled && !autopilotAllowed) {
                sendJson(res, 403, { ok: false, error: "autopilot_blocked_by_governance" });
                return;
            }
            const updated = supervisor.setAutopilotByRunOrJobId(runId, body.enabled);
            if (!updated.ok) {
                sendJson(res, updated.status, { ok: false, error: updated.error });
                return;
            }
            sendJson(res, 200, { ok: true, job: updated.job, autopilot: updated.job.autopilot });
            return;
        }
        // POST /api/runs/:runId/worktree: aplica ou descarta worktree após término sob trava da sessão
        const wtPostMatch = /^\/api\/runs\/([^/]+)\/worktree$/.exec(pathname);
        if (wtPostMatch) {
            if (method !== "POST") {
                setSecurityHeaders(res, false);
                res.setHeader("Allow", "POST");
                sendJson(res, 405, { error: "method_not_allowed" }, headOnly);
                return;
            }
            const authCheck = hasInteractiveWebWriteAccess(req, instanceSessionKey, boundPort);
            if (!authCheck.ok) {
                sendJson(res, authCheck.status, { error: authCheck.error });
                return;
            }
            if (shuttingDown) {
                sendJson(res, 503, { ok: false, error: "server_shutting_down" });
                return;
            }
            let runId;
            try {
                runId = decodeURIComponent(wtPostMatch[1]);
            }
            catch {
                sendJson(res, 400, { error: "invalid_run_id" });
                return;
            }
            if (!SAFE_RUN_ID_RE.test(runId) || runId.includes("..")) {
                sendJson(res, 400, { error: "invalid_run_id" });
                return;
            }
            const body = await readSmallJsonBody(req, MAX_AUTH_BODY_BYTES);
            if (!body || (body.action !== "apply" && body.action !== "discard")) {
                sendJson(res, 400, { ok: false, error: "invalid_worktree_action" });
                return;
            }
            const expectedHeadCommit = typeof body.expectedHeadCommit === "string" ? body.expectedHeadCommit.trim() : "";
            const expectedOriginalHead = typeof body.expectedOriginalHead === "string" && body.expectedOriginalHead.trim()
                ? body.expectedOriginalHead.trim()
                : undefined;
            const confirmationBranch = typeof body.confirmationBranch === "string" ? body.confirmationBranch : undefined;
            if (shuttingDown) {
                sendJson(res, 503, { ok: false, error: "server_shutting_down" });
                return;
            }
            const result = await executeUiWorktreeAction({
                runId,
                action: body.action,
                expectedHeadCommit,
                expectedOriginalHead,
                confirmationBranch,
                homeDir: effectiveHomeDir,
                sessionStore,
                liveReader,
            });
            if (!result.ok) {
                sendJson(res, result.status, {
                    ok: false,
                    error: result.error,
                    ...(result.reason ? { reason: result.reason } : {}),
                    ...(result.conflicts ? { conflicts: result.conflicts } : {}),
                });
                return;
            }
            sendJson(res, 200, {
                ok: true,
                action: result.action,
                worktreeStatus: result.worktreeStatus,
                branch: result.branch,
                message: result.message,
            });
            return;
        }
        // POST /api/inbox/:requestId: responde a um pedido HITL interativo (gate, ask_user, elicitation, permission)
        const inboxPostMatch = /^\/api\/inbox\/([^/]+)$/.exec(pathname);
        if (inboxPostMatch) {
            if (method !== "POST") {
                setSecurityHeaders(res, false);
                res.setHeader("Allow", "POST");
                sendJson(res, 405, { error: "method_not_allowed" }, headOnly);
                return;
            }
            const authCheck = hasInteractiveWebWriteAccess(req, instanceSessionKey, boundPort);
            if (!authCheck.ok) {
                sendJson(res, authCheck.status, { error: authCheck.error });
                return;
            }
            let requestId;
            try {
                requestId = decodeURIComponent(inboxPostMatch[1]);
            }
            catch {
                sendJson(res, 400, { error: "invalid_request_id" });
                return;
            }
            if (!isValidInboxRequestId(requestId)) {
                sendJson(res, 400, { error: "invalid_request_id" });
                return;
            }
            const body = await readSmallJsonBody(req, MAX_INBOX_POST_BODY_BYTES);
            if (body === undefined) {
                sendJson(res, 400, { error: "invalid_body" });
                return;
            }
            if (!autopilotAllowed && typeof body.action === "string" && body.action.trim() === "approve_autopilot") {
                sendJson(res, 403, { ok: false, error: "autopilot_blocked_by_governance" });
                return;
            }
            const submitted = await submitInboxResponse({
                liveDir: liveReader.liveDir,
                requestId,
                body,
                authToken: token,
            });
            sendJson(res, submitted.status, {
                ok: submitted.ok,
                ...(submitted.requestId ? { requestId: submitted.requestId } : {}),
                ...(submitted.error ? { error: submitted.error } : {}),
            });
            return;
        }
        // POST /api/runs/:runId/steer: envia orientação ao vivo para uma execução ativa (mesma fila do TUI)
        const steerPostMatch = /^\/api\/runs\/([^/]+)\/steer$/.exec(pathname);
        if (steerPostMatch) {
            if (method !== "POST") {
                setSecurityHeaders(res, false);
                res.setHeader("Allow", "POST");
                sendJson(res, 405, { error: "method_not_allowed" }, headOnly);
                return;
            }
            const authCheck = hasInteractiveWebWriteAccess(req, instanceSessionKey, boundPort);
            if (!authCheck.ok) {
                sendJson(res, authCheck.status, { error: authCheck.error });
                return;
            }
            let runId;
            try {
                runId = decodeURIComponent(steerPostMatch[1]);
            }
            catch {
                sendJson(res, 400, { error: "invalid_run_id" });
                return;
            }
            if (!SAFE_RUN_ID_RE.test(runId) || runId.includes("..")) {
                sendJson(res, 400, { error: "invalid_run_id" });
                return;
            }
            const body = await readSmallJsonBody(req, MAX_STEER_POST_BODY_BYTES);
            if (body === undefined) {
                sendJson(res, 400, { error: "invalid_body" });
                return;
            }
            const instanceId = typeof body.instanceId === "string" ? body.instanceId.trim() : "";
            const message = typeof body.message === "string" ? body.message.trim() : "";
            const commandId = typeof body.commandId === "string" && body.commandId.trim() ? body.commandId.trim() : undefined;
            if (!instanceId || !message || Buffer.byteLength(message, "utf8") > MAX_STEER_MESSAGE_BYTES) {
                sendJson(res, 400, { error: "invalid_steer_payload" });
                return;
            }
            if (commandId && !isValidSteerCommandId(commandId)) {
                sendJson(res, 400, { error: "invalid_command_id" });
                return;
            }
            const live = await liveReader.getActive(runId);
            if (!live || live.instanceId !== instanceId || live.status !== "running") {
                sendJson(res, 409, { ok: false, error: "run_not_active" });
                return;
            }
            if (!live.steeringEnabled) {
                sendJson(res, 409, { ok: false, error: "steering_unavailable" });
                return;
            }
            if (live.pendingHuman || (live.pendingHumans && live.pendingHumans.length > 0)) {
                sendJson(res, 409, { ok: false, error: "human_prompt_active" });
                return;
            }
            const submitted = await submitSteerCommand({
                liveDir: liveReader.liveDir,
                authToken: token,
                runId,
                instanceId,
                message,
                commandId,
            });
            if (!submitted.ok) {
                sendJson(res, submitted.status, { ok: false, error: submitted.error });
                return;
            }
            sendJson(res, submitted.status === "pending" ? 202 : 200, {
                ok: true,
                commandId: submitted.commandId,
                status: submitted.status,
                ...(submitted.ack ? { ack: submitted.ack } : {}),
            });
            return;
        }
        if (method !== "GET" && !headOnly) {
            setSecurityHeaders(res, false);
            res.setHeader("Allow", "GET, HEAD");
            sendJson(res, 405, { error: "method_not_allowed" });
            return;
        }
        if (pathname === "/" || pathname === "/index.html") {
            setSecurityHeaders(res, true);
            res.writeHead(200, {
                "Content-Type": "text/html; charset=utf-8",
                "Content-Length": pageBytes,
            });
            res.end(headOnly ? undefined : pageHtml);
            return;
        }
        // GET /api/health?nonce=... : desafio HMAC autenticado sem exigir que o cliente envie o Bearer antes de confirmar o servidor!
        // Também emite um desafio único curto (10s) para que o mesmo socket possa autenticar POST /api/login-code ou /api/shutdown sem enviar Bearer.
        if (pathname === "/api/health") {
            const nonce = parsedUrl.searchParams.get("nonce") ?? "";
            if (!SAFE_NONCE_RE.test(nonce)) {
                sendJson(res, 400, { error: "invalid_nonce" }, headOnly);
                return;
            }
            const proof = computeUiHealthProof(token, boundPort, process.pid, nonce);
            const challenge = headOnly ? undefined : issueAdminChallenge();
            sendJson(res, 200, {
                ok: true,
                pid: process.pid,
                port: boundPort,
                version: 1,
                appVersion,
                activeSupervisedJobs: supervisor.activeCount,
                autopilotAllowed,
                proof,
                ...(challenge ? { challenge } : {}),
            }, headOnly);
            return;
        }
        if (!pathname.startsWith("/api/")) {
            sendJson(res, 404, { error: "not_found" }, headOnly);
            return;
        }
        if (!hasReadAccess(req, token, instanceSessionKey, boundPort)) {
            sendJson(res, 401, { error: "unauthorized" }, headOnly);
            return;
        }
        if (pathname === "/api/catalog") {
            const projects = await catalog.listSuggestedProjects(sessionStore, liveReader);
            sendJson(res, 200, { version: 1, projects, autopilotAllowed }, headOnly);
            return;
        }
        const jobMatch = /^\/api\/jobs\/([^/]+)$/.exec(pathname);
        if (jobMatch) {
            let jobId;
            try {
                jobId = decodeURIComponent(jobMatch[1]);
            }
            catch {
                sendJson(res, 400, { error: "invalid_job_id" }, headOnly);
                return;
            }
            if (!SAFE_UUID_RE.test(jobId)) {
                sendJson(res, 400, { error: "invalid_job_id" }, headOnly);
                return;
            }
            const job = supervisor.getJob(jobId);
            if (!job) {
                sendJson(res, 404, { error: "job_not_found" }, headOnly);
                return;
            }
            sendJson(res, 200, job, headOnly);
            return;
        }
        if (pathname === "/api/inbox") {
            const items = projectInboxForUi(await inboxReader.listActive());
            sendJson(res, 200, { version: 1, items }, headOnly);
            return;
        }
        if (pathname === "/api/overview") {
            const rawLimit = parsedUrl.searchParams.get("limit");
            const parsedLimit = rawLimit && /^\d+$/.test(rawLimit) ? Number.parseInt(rawLimit, 10) : 40;
            const limit = Math.min(100, Math.max(1, parsedLimit));
            const [active, summaries, inbox] = await Promise.all([
                liveReader.listActive(),
                sessionStore.list({ all: true, limit, readOnly: true }).catch(() => []),
                inboxReader.listActive(),
            ]);
            const activeIds = new Set(active.map((item) => item.runId));
            const redact = (text) => sessionStore.redactText(text);
            const recent = summaries.filter((s) => !activeIds.has(s.runId)).map((s) => projectSummaryForUi(s, redact));
            const waitingIds = new Set();
            for (const item of active) {
                if (item.pendingHuman)
                    waitingIds.add(item.runId);
            }
            for (const item of inbox) {
                waitingIds.add(item.runId);
            }
            const activeForOverview = active.map(({ activity: _omit, ...rest }) => {
                const supJob = supervisor.getActiveJobForRun(rest.runId);
                const isSup = Boolean(rest.supervised || supJob);
                const effectiveAutopilot = supJob
                    ? Boolean(autopilotAllowed && supJob.autopilot)
                    : Boolean(rest.autopilotEnabled);
                const effectiveAutopilotSupported = Boolean(supJob && autopilotAllowed);
                return {
                    ...rest,
                    ...(isSup ? { supervised: true } : {}),
                    autopilotEnabled: effectiveAutopilot,
                    autopilotSupported: effectiveAutopilotSupported,
                };
            });
            const response = {
                version: 1,
                generatedAt: new Date().toISOString(),
                active: activeForOverview,
                recent,
                inbox: projectInboxForUi(inbox),
                jobs: supervisor.listActiveJobs(),
                autopilotAllowed,
                totals: {
                    activeCount: active.length,
                    waitingHumanCount: waitingIds.size,
                    blockedCount: active.filter((item) => item.status === "blocked").length +
                        recent.filter((item) => item.status === "blocked").length,
                    recentCount: recent.length,
                },
            };
            sendJson(res, 200, response, headOnly);
            return;
        }
        const commandMatch = /^\/api\/commands\/([^/]+)$/.exec(pathname);
        if (commandMatch) {
            let commandId;
            try {
                commandId = decodeURIComponent(commandMatch[1]);
            }
            catch {
                sendJson(res, 400, { error: "invalid_command_id" }, headOnly);
                return;
            }
            if (!isValidSteerCommandId(commandId)) {
                sendJson(res, 400, { error: "invalid_command_id" }, headOnly);
                return;
            }
            const status = await readSteerCommandStatus({
                liveDir: liveReader.liveDir,
                authToken: token,
                commandId,
            });
            if (!status) {
                sendJson(res, 404, { error: "command_not_found" }, headOnly);
                return;
            }
            sendJson(res, 200, status, headOnly);
            return;
        }
        const diffMatch = /^\/api\/runs\/([^/]+)\/diff$/.exec(pathname);
        if (diffMatch) {
            let runId;
            try {
                runId = decodeURIComponent(diffMatch[1]);
            }
            catch {
                sendJson(res, 400, { error: "invalid_run_id" }, headOnly);
                return;
            }
            if (!SAFE_RUN_ID_RE.test(runId) || runId.includes("..")) {
                sendJson(res, 400, { error: "invalid_run_id" }, headOnly);
                return;
            }
            const rawScope = parsedUrl.searchParams.get("scope") ?? "total";
            if (rawScope !== "total" && rawScope !== "checkpoint") {
                sendJson(res, 400, { error: "invalid_scope" }, headOnly);
                return;
            }
            const rawCheckpointId = parsedUrl.searchParams.get("checkpointId") ?? undefined;
            if (rawCheckpointId !== undefined && !SAFE_CHECKPOINT_ID_RE.test(rawCheckpointId)) {
                sendJson(res, 400, { error: "invalid_checkpoint_id" }, headOnly);
                return;
            }
            const [live, session] = await Promise.all([
                liveReader.getActive(runId),
                getExactSession(sessionStore, runId),
            ]);
            if (!live && !session) {
                sendJson(res, 404, { error: "run_not_found" }, headOnly);
                return;
            }
            if (!session) {
                sendJson(res, 200, {
                    available: false,
                    scope: rawScope,
                    reason: "Aguardando o primeiro checkpoint persistido desta execução.",
                    checkpoints: [],
                    summary: { filesChanged: 0, insertions: 0, deletions: 0 },
                    files: [],
                    truncated: false,
                }, headOnly);
                return;
            }
            const diffResult = await computeSafeUiRunDiff({
                session,
                scope: rawScope,
                checkpointId: rawScope === "checkpoint" ? rawCheckpointId : undefined,
                redact: (text) => sessionStore.redactText(text),
            });
            sendJson(res, 200, diffResult, headOnly);
            return;
        }
        const artifactMatch = /^\/api\/runs\/([^/]+)\/artifacts\/([^/]+)$/.exec(pathname);
        if (artifactMatch) {
            let runId;
            let key;
            try {
                runId = decodeURIComponent(artifactMatch[1]);
                key = decodeURIComponent(artifactMatch[2]);
            }
            catch {
                sendJson(res, 400, { error: "invalid_parameter" }, headOnly);
                return;
            }
            if (!SAFE_RUN_ID_RE.test(runId) || runId.includes("..") || !ArtifactKeySchema.safeParse(key).success) {
                sendJson(res, 400, { error: "invalid_parameter" }, headOnly);
                return;
            }
            const session = await getExactSession(sessionStore, runId);
            const hasArtifact = Boolean(session) &&
                (Object.hasOwn(session.artifacts, key) || Object.hasOwn(session.artifactRecords ?? {}, key));
            if (!session || !hasArtifact) {
                sendJson(res, 404, { error: "artifact_not_found" }, headOnly);
                return;
            }
            const record = session.artifactRecords?.[key];
            const content = Object.hasOwn(session.artifacts, key)
                ? (session.artifacts[key] ?? "")
                : (record?.content ?? "");
            const sliced = sliceUtf8Bytes(content, MAX_ARTIFACT_RESPONSE_BYTES);
            sendJson(res, 200, {
                runId,
                key,
                ...(record?.relativePath ? { relativePath: record.relativePath } : {}),
                ...(record?.stageId ? { stageId: record.stageId } : {}),
                ...(record?.source ? { source: record.source } : {}),
                content: sliced.text,
                truncated: sliced.truncated,
            }, headOnly);
            return;
        }
        const runMatch = /^\/api\/runs\/([^/]+)$/.exec(pathname);
        if (runMatch) {
            let runId;
            try {
                runId = decodeURIComponent(runMatch[1]);
            }
            catch {
                sendJson(res, 400, { error: "invalid_run_id" }, headOnly);
                return;
            }
            if (!SAFE_RUN_ID_RE.test(runId) || runId.includes("..")) {
                sendJson(res, 400, { error: "invalid_run_id" }, headOnly);
                return;
            }
            const [live, session, inboxAll] = await Promise.all([
                liveReader.getActive(runId),
                getExactSession(sessionStore, runId),
                inboxReader.listActive(),
            ]);
            if (!live && !session) {
                sendJson(res, 404, { error: "run_not_found" }, headOnly);
                return;
            }
            const redact = (text) => sessionStore.redactText(text);
            const supJob = live ? supervisor.getActiveJobForRun(live.runId) : undefined;
            const liveForDetail = live
                ? {
                    ...live,
                    ...(live.supervised || supJob ? { supervised: true } : {}),
                    autopilotEnabled: supJob ? Boolean(autopilotAllowed && supJob.autopilot) : Boolean(live.autopilotEnabled),
                    autopilotSupported: Boolean(supJob && autopilotAllowed),
                }
                : null;
            sendJson(res, 200, {
                runId,
                live: liveForDetail,
                session: session ? projectSessionForUi(session, redact) : null,
                inbox: projectInboxForUi(inboxAll.filter((i) => i.runId === runId)),
                artifacts: buildArtifactList(live, session),
            }, headOnly);
            return;
        }
        sendJson(res, 404, { error: "not_found" }, headOnly);
    };
    const server = http.createServer((req, res) => {
        void handleRequest(req, res).catch(() => {
            if (!res.headersSent) {
                sendJson(res, 500, { error: "internal_error" });
            }
            else {
                res.end();
            }
        });
    });
    boundPort = await listenWithFallback(server, options.port);
    const url = `http://127.0.0.1:${boundPort}`;
    return {
        url,
        createLoginCode: issueLoginCode,
        createLoginUrl: () => `${url}/#code=${encodeURIComponent(issueLoginCode())}`,
        port: boundPort,
        token,
        server,
        close: closeServer,
    };
}
//# sourceMappingURL=server.js.map