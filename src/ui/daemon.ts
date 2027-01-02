import { spawn } from "node:child_process";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, rename, rm } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { isLiveProcess, withFileLock } from "../core/file-lock.js";
import { isPermissionModeBlockedByGovernance, type GovernancePolicy } from "../core/governance.js";
import {
  isProcessFromDeadMachineOrBoot,
  LOCAL_BOOT_ID,
  LOCAL_MACHINE_ID,
  LOCAL_PID_SPACE,
} from "../core/live-state.js";
import { SessionStore } from "../core/session-store.js";
import { getDevxVersion } from "../core/version.js";
import {
  computeUiAdminProof,
  computeUiHealthProof,
  DEFAULT_UI_PORT,
  startDevxUiServer,
  UI_ADMIN_CHALLENGE_HEADER,
  UI_ADMIN_PROOF_HEADER,
  type DevxUiServerHandle,
} from "./server.js";

const UI_STATE_VERSION = 1 as const;
const MAX_STATE_BYTES = 16 * 1024;
const MAX_HTTP_RESPONSE_BYTES = 64 * 1024;
const PROBE_TIMEOUT_MS = 600;
const STARTUP_WAIT_MS = 4_000;
const STOP_WAIT_MS = 2_000;

export interface UiDaemonState {
  version: typeof UI_STATE_VERSION;
  appVersion?: string;
  pid: number;
  pidSpace?: string;
  /** Identidade estável da máquina entre reboots (para distinguir reinício local de outro host). */
  machineId?: string;
  /** Identidade do boot atual do kernel (ex.: /proc/sys/kernel/random/boot_id no Linux). */
  bootId?: string;
  host: string;
  port: number;
  startedAt: string;
}

export { LOCAL_BOOT_ID, LOCAL_MACHINE_ID };

export interface EnsureUiRunningResult {
  url: string;
  port: number;
  pid: number;
  started: boolean;
  appVersion?: string;
}

export type ProbeUiDaemonResult =
  | { status: "none" }
  | {
      status: "live";
      state: UiDaemonState;
      url: string;
      token: string;
      appVersion?: string;
      autopilotAllowed?: boolean;
    }
  | {
      status: "unhealthy";
      reason:
        | "token_insecure_or_missing"
        | "timeout_or_unreachable"
        | "protocol_or_auth_mismatch"
        | "invalid_state";
      state?: UiDaemonState;
      pidAlive: boolean;
      detail: string;
    };

export interface StopUiDaemonResult {
  stopped: boolean;
  status: "stopped" | "not_running" | "error";
  port?: number;
  error?: string;
}

type LoopbackResponse =
  | { ok: true; status: number; body: string }
  | { ok: false; kind: "refused" | "timeout" | "aborted" | "overflow" | "error"; code?: string };

export function resolveUiDir(homeDir = os.homedir()): string {
  return path.join(path.resolve(homeDir), ".devx");
}

export function resolveUiTokenPath(homeDir = os.homedir()): string {
  return path.join(resolveUiDir(homeDir), "ui.token");
}

export function resolveUiStatePath(homeDir = os.homedir()): string {
  return path.join(resolveUiDir(homeDir), "ui.json");
}

function resolveUiLockPath(homeDir = os.homedir()): string {
  return path.join(resolveUiDir(homeDir), ".ui.lock");
}

function resolveUiTokenLockPath(homeDir = os.homedir()): string {
  return path.join(resolveUiDir(homeDir), ".ui-token.lock");
}

function urlForPort(port: number): string {
  return `http://127.0.0.1:${port}`;
}

export function isUiDaemonStateFromDeadProcess(
  state: UiDaemonState,
  env: {
    host?: string;
    pidSpace?: string;
    machineId?: string;
    bootId?: string;
    isPidLive?: (pid: number) => boolean;
  } = {},
): boolean {
  return isProcessFromDeadMachineOrBoot(state, env);
}

function isLocalPidProvenDead(state: UiDaemonState): boolean {
  return isUiDaemonStateFromDeadProcess(state);
}

function isSafePosixOwner(stat: { isSymbolicLink(): boolean; uid: number; mode: number }, strictOwnerOnly = false): boolean {
  if (stat.isSymbolicLink()) return false;
  if (process.platform !== "win32") {
    const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
    if (uid !== undefined && stat.uid !== uid) return false;
    const forbiddenMask = strictOwnerOnly ? 0o077 : 0o022;
    if ((stat.mode & forbiddenMask) !== 0) return false;
  }
  return true;
}

async function ensureSafeDevxDir(homeDir = os.homedir()): Promise<string> {
  const dir = resolveUiDir(homeDir);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const stat = await lstat(dir);
  if (!stat.isDirectory() || !isSafePosixOwner(stat, false)) {
    throw new Error(`Diretório inseguro para estado da UI: ${dir}`);
  }
  return dir;
}

type ReadFileDetailed =
  | { kind: "missing" }
  | { kind: "ok"; content: string }
  | { kind: "invalid"; reason: string };

async function readRegularSmallFileDetailed(
  filePath: string,
  maxBytes: number,
  options: { strictOwnerOnly?: boolean } = {},
): Promise<ReadFileDetailed> {
  try {
    const pre = await lstat(filePath);
    if (pre.isSymbolicLink()) return { kind: "invalid", reason: "symlink não permitido" };
    if (!pre.isFile()) return { kind: "invalid", reason: "não é arquivo regular" };
    if (pre.size > maxBytes) return { kind: "invalid", reason: "arquivo excede tamanho máximo" };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "missing" };
    return { kind: "invalid", reason: "falha ao inspecionar arquivo" };
  }
  const flags =
    constants.O_RDONLY |
    (constants.O_NOFOLLOW ?? 0) |
    (process.platform !== "win32" ? (constants.O_NONBLOCK ?? 0) : 0);
  let handle;
  try {
    handle = await open(filePath, flags);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "missing" };
    return { kind: "invalid", reason: "falha ao abrir arquivo com segurança" };
  }
  try {
    const st = await handle.stat();
    if (!st.isFile() || st.size > maxBytes) return { kind: "invalid", reason: "tipo ou tamanho inválido" };
    if (process.platform !== "win32") {
      if (st.nlink !== 1) return { kind: "invalid", reason: "múltiplos hardlinks não permitidos" };
      if (!isSafePosixOwner({ isSymbolicLink: () => false, uid: st.uid, mode: st.mode }, options.strictOwnerOnly)) {
        return { kind: "invalid", reason: "proprietário ou permissões POSIX inseguras" };
      }
    }
    return { kind: "ok", content: await handle.readFile({ encoding: "utf8" }) };
  } finally {
    await handle.close();
  }
}

async function readRegularSmallFile(
  filePath: string,
  maxBytes: number,
  options: { strictOwnerOnly?: boolean } = {},
): Promise<string | undefined> {
  const res = await readRegularSmallFileDetailed(filePath, maxBytes, options);
  return res.kind === "ok" ? res.content : undefined;
}

async function atomicWritePrivateFile(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath);
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${randomUUID().slice(0, 12)}.tmp`);
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
  let created = false;
  try {
    const handle = await open(tmpPath, flags, 0o600);
    created = true;
    try {
      await handle.writeFile(content, "utf8");
    } finally {
      await handle.close();
    }
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        await rename(tmpPath, filePath);
        created = false;
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (process.platform === "win32" && (code === "EPERM" || code === "EACCES") && attempt < 3) {
          await new Promise((r) => setTimeout(r, 20 * (attempt + 1)));
          continue;
        }
        throw error;
      }
    }
  } finally {
    if (created) await rm(tmpPath, { force: true }).catch(() => {});
  }
}

function parseUiDaemonState(raw: string): UiDaemonState | undefined {
  try {
    const parsed = JSON.parse(raw) as Partial<UiDaemonState>;
    if (
      parsed.version === UI_STATE_VERSION &&
      typeof parsed.pid === "number" &&
      Number.isSafeInteger(parsed.pid) &&
      parsed.pid > 0 &&
      typeof parsed.port === "number" &&
      Number.isSafeInteger(parsed.port) &&
      parsed.port > 0 &&
      parsed.port <= 65535 &&
      typeof parsed.host === "string" &&
      typeof parsed.startedAt === "string"
    ) {
      return {
        version: UI_STATE_VERSION,
        ...(typeof parsed.appVersion === "string" ? { appVersion: parsed.appVersion } : {}),
        pid: parsed.pid,
        ...(typeof parsed.pidSpace === "string" ? { pidSpace: parsed.pidSpace } : {}),
        ...(typeof parsed.machineId === "string" ? { machineId: parsed.machineId } : {}),
        ...(typeof parsed.bootId === "string" ? { bootId: parsed.bootId } : {}),
        host: parsed.host,
        port: parsed.port,
        startedAt: parsed.startedAt,
      };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

async function inspectUiDaemonState(
  homeDir = os.homedir(),
): Promise<{ kind: "missing" } | { kind: "valid"; state: UiDaemonState } | { kind: "invalid"; detail: string }> {
  const res = await readRegularSmallFileDetailed(resolveUiStatePath(homeDir), MAX_STATE_BYTES);
  if (res.kind === "missing") return { kind: "missing" };
  if (res.kind === "invalid") return { kind: "invalid", detail: `ui.json inválido (${res.reason})` };
  const parsed = parseUiDaemonState(res.content);
  if (!parsed) return { kind: "invalid", detail: "ui.json corrompido ou com esquema incompatível" };
  return { kind: "valid", state: parsed };
}

/**
 * Lê ou cria atomicamente o token administrativo em `~/.devx/ui.token` (modo estrito `0600`).
 * Serializado via trava dedicada e publicado via `rename`, nunca expondo arquivo vazio nem aceitando `0644`.
 * Se um arquivo existente tiver permissões abertas (`0644`) ou conteúdo inválido:
 * - Quando NÃO há daemon ativo, rotaciona atomicamente para um novo segredo `0600`.
 * - Quando HÁ um daemon com PID ativo em `ui.json`, recusa rotacionar silenciosamente (evita deixar
 *   o processo antigo vivo com segredo exposto ou órfão).
 */
export async function loadOrCreateUiToken(homeDir = os.homedir()): Promise<string> {
  await ensureSafeDevxDir(homeDir);
  const tokenPath = resolveUiTokenPath(homeDir);
  const fast = (await readRegularSmallFile(tokenPath, 1024, { strictOwnerOnly: true }))?.trim();
  if (fast && /^[a-fA-F0-9]{64}$/.test(fast)) {
    return fast;
  }

  return withFileLock(resolveUiTokenLockPath(homeDir), "token da UI", async () => {
    const existing = (await readRegularSmallFile(tokenPath, 1024, { strictOwnerOnly: true }))?.trim();
    if (existing && /^[a-fA-F0-9]{64}$/.test(existing)) {
      return existing;
    }
    const inspected = await inspectUiDaemonState(homeDir);
    if (inspected.kind === "invalid") {
      throw new Error(
        `Não é seguro rotacionar ui.token enquanto o estado da UI está inválido (${inspected.detail}). Verifique e encerre instâncias pendentes antes de continuar.`,
      );
    }
    if (inspected.kind === "valid" && !isLocalPidProvenDead(inspected.state)) {
      throw new Error(
        `Token da UI ausente ou com permissões inseguras enquanto uma instância registrada na porta ${inspected.state.port} ainda não foi confirmada como encerrada. Confirme e encerre a instância anterior da UI antes de rotacionar o token.`,
      );
    }
    const candidate = randomBytes(32).toString("hex");
    await atomicWritePrivateFile(tokenPath, `${candidate}\n`);
    return candidate;
  });
}

export async function readUiDaemonState(homeDir = os.homedir()): Promise<UiDaemonState | undefined> {
  const inspected = await inspectUiDaemonState(homeDir);
  return inspected.kind === "valid" ? inspected.state : undefined;
}

export async function writeUiDaemonState(state: UiDaemonState, homeDir = os.homedir()): Promise<void> {
  await ensureSafeDevxDir(homeDir);
  await atomicWritePrivateFile(resolveUiStatePath(homeDir), JSON.stringify(state) + "\n");
}

export async function removeUiDaemonStateIfOwned(pid: number, port: number, homeDir = os.homedir()): Promise<void> {
  const current = await readUiDaemonState(homeDir);
  if (current && current.pid === pid && current.port === port) {
    await rm(resolveUiStatePath(homeDir), { force: true }).catch(() => {});
  }
}

function loopbackRequest(
  port: number,
  method: "GET" | "POST",
  reqPath: string,
  options: {
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    agent?: http.Agent | false;
  } = {},
): Promise<LoopbackResponse> {
  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS;
  const headers: Record<string, string> = {
    Host: `127.0.0.1:${port}`,
    ...(options.headers ?? {}),
  };
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json; charset=utf-8";
    headers["Content-Length"] = String(Buffer.byteLength(options.body, "utf8"));
  }
  return new Promise((resolve) => {
    let settled = false;
    let req: http.ClientRequest | undefined;
    const finish = (result: LoopbackResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      resolve(result);
    };
    const deadlineTimer = setTimeout(() => {
      req?.destroy();
      finish({ ok: false, kind: "timeout" });
    }, timeoutMs);
    deadlineTimer.unref?.();

    try {
      req = http.request(
        {
          host: "127.0.0.1",
          port,
          method,
          path: reqPath,
          agent: options.agent ?? false,
          headers,
        },
        (res) => {
          const chunks: Buffer[] = [];
          let total = 0;
          let ended = false;
          res.on("data", (chunk) => {
            if (settled) return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            total += buf.length;
            if (total > MAX_HTTP_RESPONSE_BYTES) {
              req?.destroy();
              finish({ ok: false, kind: "overflow" });
              return;
            }
            chunks.push(buf);
          });
          res.on("aborted", () => finish({ ok: false, kind: "aborted" }));
          res.on("error", (err) => finish({ ok: false, kind: "error", code: (err as NodeJS.ErrnoException).code }));
          res.on("end", () => {
            ended = true;
            finish({
              ok: true,
              status: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString("utf8"),
            });
          });
          res.on("close", () => {
            if (!ended) finish({ ok: false, kind: "aborted" });
          });
        },
      );
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      finish({ ok: false, kind: code === "ECONNREFUSED" ? "refused" : "error", code });
      return;
    }

    req.on("error", (err) => {
      const code = (err as NodeJS.ErrnoException).code;
      finish({ ok: false, kind: code === "ECONNREFUSED" ? "refused" : "error", code });
    });
    req.on("close", () => {
      if (!settled) finish({ ok: false, kind: "aborted" });
    });
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

function constantTimeHexMatch(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

function connectSingleSocket(port: number, timeoutMs: number): Promise<net.Socket | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    const socket = net.createConnection({ host: "127.0.0.1", port });
    socket.setNoDelay(true);
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(undefined);
    }, timeoutMs);
    timer.unref?.();
    socket.once("connect", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once("error", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(undefined);
    });
  });
}

/**
 * Executa um comando administrativo (`POST /api/login-code` ou `POST /api/shutdown`)
 * reutilizando EXATAMENTE o mesmo socket TCP já autenticado por desafio HMAC (`GET /api/health?nonce=...`):
 * - Proíbe reconexão (impede troca de listener entre a prova e o POST).
 * - Usa desafio descartável HMAC (`X-Devx-Ui-Admin-Challenge` + `X-Devx-Ui-Admin-Proof`),
 *   sem NUNCA transmitir o Bearer permanente na rede.
 */
async function authenticatedSingleSocketAdminPost(
  state: UiDaemonState,
  token: string,
  reqPath: string,
  timeoutMs = 1_500,
): Promise<LoopbackResponse> {
  const deadline = Date.now() + timeoutMs;
  const socket = await connectSingleSocket(state.port, Math.min(timeoutMs, PROBE_TIMEOUT_MS));
  if (!socket) {
    return { ok: false, kind: "error" };
  }
  const conn = socket;

  let handedOut = false;
  class SingleSocketAgent extends http.Agent {
    override createConnection(): net.Socket {
      if (handedOut || conn.destroyed) {
        throw new Error("reconnect_forbidden");
      }
      handedOut = true;
      return conn;
    }
  }
  const agent = new SingleSocketAgent({ keepAlive: true, maxSockets: 1, maxFreeSockets: 1 });

  try {
    const nonce = randomBytes(16).toString("hex");
    const healthTimeout = Math.max(100, Math.min(PROBE_TIMEOUT_MS, deadline - Date.now()));
    const healthRes = await loopbackRequest(state.port, "GET", `/api/health?nonce=${nonce}`, {
      headers: { Connection: "keep-alive" },
      timeoutMs: healthTimeout,
      agent,
    });
    if (!healthRes.ok || healthRes.status !== 200) {
      return healthRes.ok ? { ok: false, kind: "error" } : healthRes;
    }
    let challenge = "";
    try {
      const body = JSON.parse(healthRes.body) as {
        ok?: boolean;
        pid?: number;
        port?: number;
        proof?: string;
        challenge?: string;
      };
      if (
        body.ok !== true ||
        body.port !== state.port ||
        body.pid !== state.pid ||
        typeof body.proof !== "string" ||
        typeof body.challenge !== "string" ||
        !body.challenge
      ) {
        return { ok: false, kind: "error" };
      }
      const expected = computeUiHealthProof(token, state.port, state.pid, nonce);
      if (!constantTimeHexMatch(body.proof, expected)) {
        return { ok: false, kind: "error" };
      }
      challenge = body.challenge;
    } catch {
      return { ok: false, kind: "error" };
    }

    if (socket.destroyed || !socket.writable) {
      return { ok: false, kind: "aborted" };
    }

    const adminProof = computeUiAdminProof(token, "POST", reqPath, state.port, state.pid, challenge);
    const postTimeout = Math.max(100, deadline - Date.now());
    return await loopbackRequest(state.port, "POST", reqPath, {
      headers: {
        Connection: "close",
        [UI_ADMIN_CHALLENGE_HEADER]: challenge,
        [UI_ADMIN_PROOF_HEADER]: adminProof,
      },
      timeoutMs: postTimeout,
      agent,
    });
  } finally {
    agent.destroy();
    socket.destroy();
  }
}

/**
 * Inspeciona o estado do daemon distinguindo claramente:
 * - `"none"`: sem `ui.json` ou PID local comprovadamente morto.
 * - `"live"`: daemon autenticado criptograficamente via desafio HMAC (`GET /api/health?nonce=...`).
 * - `"unhealthy"`: `ui.json` presente com processo não comprovadamente morto, mas token inseguro (`0644`),
 *   timeout, porta inalcançável ou protocolo/prova incompatível.
 */
export async function probeUiDaemonDetailed(homeDir = os.homedir()): Promise<ProbeUiDaemonResult> {
  const inspected = await inspectUiDaemonState(homeDir);
  if (inspected.kind === "missing") return { status: "none" };
  if (inspected.kind === "invalid") {
    return {
      status: "unhealthy",
      reason: "invalid_state",
      pidAlive: true,
      detail: inspected.detail,
    };
  }
  const state = inspected.state;
  if (isLocalPidProvenDead(state)) {
    return { status: "none" };
  }

  const tokenRead = await readRegularSmallFileDetailed(resolveUiTokenPath(homeDir), 1024, { strictOwnerOnly: true });
  const token = tokenRead.kind === "ok" ? tokenRead.content.trim() : "";
  if (!token || !/^[a-fA-F0-9]{64}$/.test(token)) {
    const why = tokenRead.kind === "invalid" ? tokenRead.reason : "ausente ou formato inválido";
    return {
      status: "unhealthy",
      reason: "token_insecure_or_missing",
      state,
      pidAlive: true,
      detail: `ui.token indisponível ou inseguro (${why}) enquanto PID ${state.pid} (porta ${state.port}) está ativo.`,
    };
  }

  const nonce = randomBytes(16).toString("hex");
  const res = await loopbackRequest(state.port, "GET", `/api/health?nonce=${nonce}`);
  if (!res.ok) {
    return {
      status: "unhealthy",
      reason: "timeout_or_unreachable",
      state,
      pidAlive: true,
      detail: `Instância da UI em 127.0.0.1:${state.port} (PID ${state.pid}) não respondeu (${res.kind}).`,
    };
  }
  if (res.status !== 200) {
    return {
      status: "unhealthy",
      reason: "protocol_or_auth_mismatch",
      state,
      pidAlive: true,
      detail: `Instância na porta ${state.port} (PID ${state.pid}) retornou HTTP ${res.status} em /api/health.`,
    };
  }
  try {
    const body = JSON.parse(res.body) as {
      ok?: boolean;
      pid?: number;
      port?: number;
      appVersion?: string;
      autopilotAllowed?: boolean;
      proof?: string;
      challenge?: string;
    };
    if (
      body.ok !== true ||
      body.port !== state.port ||
      body.pid !== state.pid ||
      typeof body.proof !== "string" ||
      typeof body.challenge !== "string"
    ) {
      return {
        status: "unhealthy",
        reason: "protocol_or_auth_mismatch",
        state,
        pidAlive: true,
        detail: `Resposta de /api/health na porta ${state.port} não corresponde ao protocolo esperado ou ao PID ${state.pid}.`,
      };
    }
    const expected = computeUiHealthProof(token, state.port, state.pid, nonce);
    if (!constantTimeHexMatch(body.proof, expected)) {
      return {
        status: "unhealthy",
        reason: "protocol_or_auth_mismatch",
        state,
        pidAlive: true,
        detail: `Falha na prova HMAC do servidor na porta ${state.port} (PID ${state.pid}).`,
      };
    }
    return {
      status: "live",
      state,
      url: urlForPort(state.port),
      token,
      appVersion: body.appVersion ?? state.appVersion,
      autopilotAllowed: body.autopilotAllowed !== false,
    };
  } catch {
    return {
      status: "unhealthy",
      reason: "protocol_or_auth_mismatch",
      state,
      pidAlive: true,
      detail: `Resposta JSON inválida em /api/health na porta ${state.port} (PID ${state.pid}).`,
    };
  }
}

/**
 * Autentica o daemon em `state.port` via desafio HMAC (`GET /api/health?nonce=...`)
 * SEM enviar o Bearer antes de provar criptograficamente que o processo na porta é o nosso `devx ui`.
 */
export async function probeUiDaemon(
  homeDir = os.homedir(),
): Promise<{ state: UiDaemonState; url: string; token: string; appVersion?: string } | undefined> {
  const probe = await probeUiDaemonDetailed(homeDir);
  return probe.status === "live" ? probe : undefined;
}

/**
 * Solicita ao daemon já verificado um código descartável de uso único (60s) no MESMO socket autenticado
 * (sem reconexão e sem enviar o Bearer permanente na rede).
 */
export async function createDaemonLoginUrl(homeDir = os.homedir()): Promise<{ url: string; loginUrl: string } | undefined> {
  const probe = await probeUiDaemonDetailed(homeDir);
  if (probe.status !== "live") return undefined;
  const res = await authenticatedSingleSocketAdminPost(probe.state, probe.token, "/api/login-code");
  if (!res.ok || res.status !== 200) return undefined;
  try {
    const parsed = JSON.parse(res.body) as { code?: string };
    if (typeof parsed.code === "string" && parsed.code.length > 0) {
      return {
        url: probe.url,
        loginUrl: `${probe.url}/#code=${encodeURIComponent(parsed.code)}`,
      };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

async function stopDevxUiDaemonUnlocked(homeDir: string): Promise<StopUiDaemonResult> {
  const probe = await probeUiDaemonDetailed(homeDir);
  if (probe.status === "none") {
    // Limpa estado obsoleto apenas quando o PID local está comprovadamente morto.
    const state = await readUiDaemonState(homeDir);
    if (state && isLocalPidProvenDead(state)) {
      await removeUiDaemonStateIfOwned(state.pid, state.port, homeDir);
    }
    return { stopped: false, status: "not_running" };
  }
  if (probe.status === "unhealthy") {
    return {
      stopped: false,
      status: "error",
      port: probe.state?.port,
      error: `${probe.detail} Verifique se a instância anterior da UI ainda está em execução antes de iniciar outra.`,
    };
  }

  const res = await authenticatedSingleSocketAdminPost(probe.state, probe.token, "/api/shutdown", 1_500);
  if (!res.ok || res.status !== 200) {
    if (res.ok && res.status === 409) {
      return {
        stopped: false,
        status: "error",
        port: probe.state.port,
        error: `A Torre de Controle na porta ${probe.state.port} possui execuções supervisionadas ativas. Encerre-as pela Web UI antes de parar ou atualizar.`,
      };
    }
    return {
      stopped: false,
      status: "error",
      port: probe.state.port,
      error: `Falha ao enviar comando de encerramento para a porta ${probe.state.port} (PID ${probe.state.pid}).`,
    };
  }

  const isLocalSubprocess =
    probe.state.pid !== process.pid &&
    probe.state.host === os.hostname() &&
    probe.state.pidSpace === LOCAL_PID_SPACE;

  const deadline = Date.now() + STOP_WAIT_MS;
  let confirmedDown = false;
  while (Date.now() < deadline) {
    if (isLocalSubprocess) {
      if (!isLiveProcess(probe.state.pid)) {
        confirmedDown = true;
        break;
      }
    } else {
      const nonce = randomBytes(8).toString("hex");
      const check = await loopbackRequest(probe.state.port, "GET", `/api/health?nonce=${nonce}`, { timeoutMs: 200 });
      // Só confirma queda com ECONNREFUSED explícito (nunca confundir timeout com encerramento!)
      if (!check.ok && check.kind === "refused") {
        confirmedDown = true;
        break;
      }
    }
    await new Promise((r) => setTimeout(r, 40));
  }

  if (!confirmedDown) {
    return {
      stopped: false,
      status: "error",
      port: probe.state.port,
      error: `A instância da UI na porta ${probe.state.port} (PID ${probe.state.pid}) não confirmou encerramento dentro do prazo.`,
    };
  }
  await removeUiDaemonStateIfOwned(probe.state.pid, probe.state.port, homeDir);
  return { stopped: true, status: "stopped", port: probe.state.port };
}

export async function stopDevxUiDaemon(homeDir = os.homedir()): Promise<StopUiDaemonResult> {
  await ensureSafeDevxDir(homeDir);
  return withFileLock(resolveUiLockPath(homeDir), "devx ui", () => stopDevxUiDaemonUnlocked(homeDir));
}

/**
 * Executa o servidor da UI em modo daemon (serializado por `~/.devx/.ui.lock`,
 * token estrito `0600` em `~/.devx/ui.token` e estado em `~/.devx/ui.json`).
 * Fica ativo em segundo plano até `devx ui stop` (ou até ser substituído em um upgrade de versão).
 * Retorna `undefined` se outra instância saudável da mesma versão já estiver no ar.
 * Recusa iniciar uma segunda instância se houver processo anterior vivo porém não autenticável/responsivo.
 */
export async function runDevxUiBackgroundServer(options: {
  port?: number;
  homeDir?: string;
  appVersion?: string;
  extraRedactPatterns?: readonly RegExp[];
  governance?: GovernancePolicy;
  onShutdown?: (reason: "api") => void;
} = {}): Promise<DevxUiServerHandle | undefined> {
  const homeDir = options.homeDir ?? os.homedir();
  const desiredVersion = options.appVersion?.trim() || getDevxVersion();
  const desiredAutopilotAllowed = !isPermissionModeBlockedByGovernance(options.governance, "approve-all");
  await ensureSafeDevxDir(homeDir);
  const lockPath = resolveUiLockPath(homeDir);

  return withFileLock(lockPath, "devx ui", async () => {
    const existing = await probeUiDaemonDetailed(homeDir);
    if (existing.status === "unhealthy") {
      throw new Error(
        `Recusando iniciar outra instância da UI para evitar duplicação: ${existing.detail}`,
      );
    }
    if (existing.status === "live") {
      const samePort = !options.port || existing.state.port === options.port;
      const sameVersion = existing.appVersion === desiredVersion;
      const samePolicy = desiredAutopilotAllowed || existing.autopilotAllowed === false;
      if (samePort && sameVersion && samePolicy) {
        return undefined;
      }
      // Versão diferente (upgrade do devx) ou porta explícita diferente: só substitui se o antigo encerrar de fato.
      // Se houver filhos supervisionados ativos (409), adia o upgrade silenciosamente preservando as execuções em curso.
      const stopRes = await stopDevxUiDaemonUnlocked(homeDir);
      if (!stopRes.stopped) {
        if (!options.port && stopRes.error?.includes("execuções supervisionadas ativas")) {
          return undefined;
        }
        throw new Error(
          stopRes.error ?? `Não foi possível encerrar a instância anterior da UI na porta ${existing.state.port}.`,
        );
      }
    } else {
      // Estado "none": limpa ui.json de PID comprovadamente morto antes de recriar token/estado.
      const stale = await readUiDaemonState(homeDir);
      if (stale && isLocalPidProvenDead(stale)) {
        await removeUiDaemonStateIfOwned(stale.pid, stale.port, homeDir);
      }
    }

    const token = await loadOrCreateUiToken(homeDir);
    const sessionStore = new SessionStore({
      homeDir,
      extraRedactPatterns: options.extraRedactPatterns,
    });
    let boundPort = 0;

    const handle = await startDevxUiServer({
      port: options.port,
      homeDir,
      sessionStore,
      token,
      appVersion: desiredVersion,
      ...(options.governance ? { governance: options.governance } : {}),
      onShutdown: (reason) => {
        void removeUiDaemonStateIfOwned(process.pid, boundPort, homeDir).finally(() => {
          options.onShutdown?.(reason);
        });
      },
    });
    boundPort = handle.port;

    try {
      await writeUiDaemonState(
        {
          version: UI_STATE_VERSION,
          appVersion: desiredVersion,
          pid: process.pid,
          pidSpace: LOCAL_PID_SPACE,
          machineId: LOCAL_MACHINE_ID,
          ...(LOCAL_BOOT_ID ? { bootId: LOCAL_BOOT_ID } : {}),
          host: os.hostname(),
          port: handle.port,
          startedAt: new Date().toISOString(),
        },
        homeDir,
      );
    } catch (error) {
      await handle.close().catch(() => {});
      throw error;
    }

    const origClose = handle.close;
    handle.close = async () => {
      try {
        await origClose();
      } finally {
        await removeUiDaemonStateIfOwned(process.pid, handle.port, homeDir);
      }
    };

    return handle;
  });
}

export function safeForwardExecArgv(execArgv: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < execArgv.length; i++) {
    const arg = execArgv[i]!;
    if (
      arg === "--import" ||
      arg === "--loader" ||
      arg === "--experimental-loader" ||
      arg === "-r" ||
      arg === "--require"
    ) {
      const next = execArgv[i + 1];
      if (next) {
        out.push(arg, next);
        i += 1;
      }
      continue;
    }
    if (
      arg.startsWith("--import=") ||
      arg.startsWith("--loader=") ||
      arg.startsWith("--experimental-loader=") ||
      arg === "--experimental-strip-types" ||
      arg === "--no-warnings"
    ) {
      out.push(arg);
    }
  }
  return out;
}

export function shouldAutoStartUi(options: {
  mock?: boolean;
  replay?: boolean;
  nonInteractive?: boolean;
  interactive?: boolean;
  inCI?: boolean;
  env?: NodeJS.ProcessEnv;
}): boolean {
  const env = options.env ?? process.env;
  if (options.mock || options.replay || options.nonInteractive || options.inCI) return false;
  if (options.interactive === false) return false;
  if (env.DEVX_NO_UI === "1" || env.DEVX_NO_UI === "true" || env.DEVX_UI_DAEMON === "1") return false;
  if (env.VITEST || env.NODE_ENV === "test") return false;
  return true;
}

/**
 * Garante que o servidor da Torre de Controle está ativo em segundo plano.
 * - Se já houver instância viva da mesma versão, retorna imediatamente.
 * - Se houver instância anterior viva em estado inconsistente, recusa duplicar.
 * - Caso contrário, dispara um processo `detached` (`devx ui --serve-background`) preservando
 *   loaders necessários (ex.: tsx), propagando `homeDir`/`appVersion` e sem expor tokens em `argv`.
 */
export async function ensureDevxUiRunning(options: {
  port?: number;
  homeDir?: string;
  appVersion?: string;
  cliEntryPath?: string;
  governance?: GovernancePolicy;
  waitForReady?: boolean;
} = {}): Promise<EnsureUiRunningResult | undefined> {
  const homeDir = options.homeDir ?? os.homedir();
  const desiredVersion = options.appVersion?.trim() || getDevxVersion();
  const desiredAutopilotAllowed = !isPermissionModeBlockedByGovernance(options.governance, "approve-all");
  const existing = await probeUiDaemonDetailed(homeDir);
  if (existing.status === "unhealthy") {
    return undefined;
  }
  if (
    existing.status === "live" &&
    (!options.port || existing.state.port === options.port) &&
    existing.appVersion === desiredVersion &&
    (desiredAutopilotAllowed || existing.autopilotAllowed === false)
  ) {
    return {
      url: existing.url,
      port: existing.state.port,
      pid: existing.state.pid,
      started: false,
      appVersion: existing.appVersion,
    };
  }

  const entry = options.cliEntryPath ?? process.argv[1];
  if (!entry) return undefined;

  const execArgs = options.cliEntryPath ? [] : safeForwardExecArgv(process.execArgv);
  const args = [...execArgs, entry, "ui", "--serve-background"];
  if (options.port !== undefined) {
    args.push("--port", String(options.port));
  }

  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    DEVX_UI_DAEMON: "1",
    ...(options.homeDir ? { DEVX_UI_HOME_DIR: path.resolve(options.homeDir) } : {}),
    ...(options.appVersion ? { DEVX_UI_APP_VERSION: desiredVersion } : {}),
    ...(desiredAutopilotAllowed ? {} : { DEVX_UI_BLOCK_AUTOPILOT: "1" }),
  };

  try {
    const child = spawn(process.execPath, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: childEnv,
    });
    child.on("error", () => {});
    child.unref();
  } catch {
    return undefined;
  }

  if (options.waitForReady === false) {
    const port = options.port ?? DEFAULT_UI_PORT;
    return {
      url: urlForPort(port),
      port,
      pid: 0,
      started: true,
      appVersion: desiredVersion,
    };
  }

  const deadline = Date.now() + STARTUP_WAIT_MS;
  while (Date.now() < deadline) {
    const live = await probeUiDaemonDetailed(homeDir);
    if (
      live.status === "live" &&
      (!options.port || live.state.port === options.port) &&
      live.appVersion === desiredVersion &&
      (desiredAutopilotAllowed || live.autopilotAllowed === false)
    ) {
      return {
        url: live.url,
        port: live.state.port,
        pid: live.state.pid,
        started: true,
        appVersion: live.appVersion,
      };
    }
    await new Promise((r) => setTimeout(r, 60));
  }
  return undefined;
}
