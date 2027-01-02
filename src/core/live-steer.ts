import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, readdir, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { resolveLiveDir } from "./live-state.js";

export const LIVE_STEER_VERSION = 1 as const;
const MAX_STEER_FILE_BYTES = 8 * 1024;
export const MAX_STEER_MESSAGE_BYTES = 2 * 1024;
const DEFAULT_STEER_TTL_MS = 60_000;
const DEFAULT_STEER_POLL_MS = 250;
const ACK_RETENTION_MS = 120_000;
const ACK_DISK_GRACE_MS = 30_000;
const STEER_LOCK_TIMEOUT_MS = 2_000;
const STEER_LOCK_STALE_MS = 10_000;
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export interface LiveSteerCommand {
  version: typeof LIVE_STEER_VERSION;
  commandId: string;
  runId: string;
  instanceId: string;
  message: string;
  createdAt: string;
  expiresAt: string;
  signature: string;
}

export type LiveSteerAckStatus = "immediate" | "queued" | "rejected" | "expired";

export interface LiveSteerAck {
  version: typeof LIVE_STEER_VERSION;
  commandId: string;
  runId: string;
  instanceId: string;
  status: LiveSteerAckStatus;
  messageHash?: string;
  stageId?: string;
  reason?: string;
  processedAt: string;
  signature: string;
}

export interface PublicSteerAck {
  version: typeof LIVE_STEER_VERSION;
  commandId: string;
  runId: string;
  instanceId: string;
  status: LiveSteerAckStatus;
  stageId?: string;
  reason?: string;
  processedAt: string;
}

function hashSteerMessage(message: string): string {
  return createHash("sha256").update(message, "utf8").digest("hex");
}

function toPublicAck(ack: LiveSteerAck): PublicSteerAck {
  return {
    version: ack.version,
    commandId: ack.commandId,
    runId: ack.runId,
    instanceId: ack.instanceId,
    status: ack.status,
    ...(typeof ack.stageId === "string" && ack.stageId ? { stageId: ack.stageId } : {}),
    ...(typeof ack.reason === "string" && ack.reason ? { reason: ack.reason } : {}),
    processedAt: ack.processedAt,
  };
}

export function isValidSteerCommandId(id: string): boolean {
  return UUID_V4_RE.test(id);
}

export function resolveSteerDir(liveDir?: string, homeDir = os.homedir()): string {
  return path.join(path.resolve(liveDir ?? resolveLiveDir(homeDir)), "steer");
}

function isSafePosixOwner(st: { isSymbolicLink(): boolean; uid?: number; mode?: number }, requirePrivate: boolean): boolean {
  if (st.isSymbolicLink()) return false;
  if (process.platform === "win32") return true;
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
  if (uid !== undefined && st.uid !== undefined && st.uid !== uid) return false;
  if (requirePrivate && st.mode !== undefined && (st.mode & 0o077) !== 0) return false;
  return true;
}

async function ensureSafeSteerDir(steerDir: string): Promise<void> {
  const parent = path.dirname(steerDir);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  await mkdir(steerDir, { recursive: true, mode: 0o700 });
  const st = await lstat(steerDir);
  if (!st.isDirectory() || st.isSymbolicLink()) {
    throw new Error("Diretório de steer inválido ou symlink.");
  }
  if (process.platform !== "win32") {
    const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
    if (uid !== undefined && st.uid !== uid) {
      throw new Error("Diretório de steer pertence a outro usuário.");
    }
    if ((st.mode & 0o077) !== 0) {
      await chmod(steerDir, 0o700);
    }
  }
}

function safeHexEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

function signSteerCommand(authToken: string, cmd: Omit<LiveSteerCommand, "signature">): string {
  const canonical = JSON.stringify([
    "live-steer-cmd:v1",
    cmd.version,
    cmd.commandId,
    cmd.runId,
    cmd.instanceId,
    cmd.createdAt,
    cmd.expiresAt,
    cmd.message,
  ]);
  return createHmac("sha256", authToken).update(canonical, "utf8").digest("hex");
}

function verifySteerCommand(authToken: string, cmd: LiveSteerCommand): boolean {
  if (
    !cmd ||
    cmd.version !== LIVE_STEER_VERSION ||
    typeof cmd.signature !== "string" ||
    !/^[a-f0-9]{64}$/.test(cmd.signature) ||
    !isValidSteerCommandId(cmd.commandId) ||
    !SAFE_ID_RE.test(cmd.runId) ||
    !SAFE_ID_RE.test(cmd.instanceId) ||
    typeof cmd.message !== "string" ||
    typeof cmd.createdAt !== "string" ||
    typeof cmd.expiresAt !== "string"
  ) {
    return false;
  }
  const { signature, ...rest } = cmd;
  return safeHexEqual(signature, signSteerCommand(authToken, rest));
}

function signSteerAck(authToken: string, ack: Omit<LiveSteerAck, "signature">): string {
  const canonical = JSON.stringify([
    "live-steer-ack:v1",
    ack.version,
    ack.commandId,
    ack.runId,
    ack.instanceId,
    ack.status,
    ack.messageHash ?? "",
    ack.stageId ?? "",
    ack.reason ?? "",
    ack.processedAt,
  ]);
  return createHmac("sha256", authToken).update(canonical, "utf8").digest("hex");
}

function verifySteerAck(authToken: string, ack: LiveSteerAck): boolean {
  if (
    !ack ||
    ack.version !== LIVE_STEER_VERSION ||
    typeof ack.signature !== "string" ||
    !/^[a-f0-9]{64}$/.test(ack.signature) ||
    !isValidSteerCommandId(ack.commandId) ||
    !SAFE_ID_RE.test(ack.runId) ||
    !SAFE_ID_RE.test(ack.instanceId) ||
    !["immediate", "queued", "rejected", "expired"].includes(ack.status) ||
    (ack.messageHash !== undefined && (typeof ack.messageHash !== "string" || !/^[a-f0-9]{64}$/.test(ack.messageHash))) ||
    (ack.stageId !== undefined && typeof ack.stageId !== "string") ||
    (ack.reason !== undefined && typeof ack.reason !== "string") ||
    typeof ack.processedAt !== "string"
  ) {
    return false;
  }
  const { signature, ...rest } = ack;
  return safeHexEqual(signature, signSteerAck(authToken, rest));
}

async function readSafeSteerJson<T>(filePath: string): Promise<T | undefined> {
  try {
    const pre = await lstat(filePath);
    if (pre.isSymbolicLink() || !pre.isFile() || pre.size > MAX_STEER_FILE_BYTES) return undefined;
  } catch {
    return undefined;
  }
  const flags =
    constants.O_RDONLY |
    (constants.O_NOFOLLOW ?? 0) |
    (process.platform !== "win32" ? (constants.O_NONBLOCK ?? 0) : 0);
  let handle;
  try {
    handle = await open(filePath, flags);
  } catch {
    return undefined;
  }
  try {
    const st = await handle.stat();
    if (!st.isFile() || st.size > MAX_STEER_FILE_BYTES) return undefined;
    if (process.platform !== "win32") {
      if (st.nlink !== 1 || !isSafePosixOwner({ isSymbolicLink: () => false, uid: st.uid, mode: st.mode }, true)) {
        return undefined;
      }
    }
    const raw = await handle.readFile({ encoding: "utf8" });
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  } finally {
    await handle.close();
  }
}

async function atomicWriteSteerJson(filePath: string, data: unknown): Promise<void> {
  const dir = path.dirname(filePath);
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${randomUUID().slice(0, 12)}.tmp`);
  const content = JSON.stringify(data) + "\n";
  if (Buffer.byteLength(content, "utf8") > MAX_STEER_FILE_BYTES) {
    throw new Error("Payload de steer excede o limite.");
  }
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

function cmdFilePath(steerDir: string, commandId: string): string {
  return path.join(steerDir, `${commandId}.cmd.json`);
}

function ackFilePath(steerDir: string, commandId: string): string {
  return path.join(steerDir, `${commandId}.ack.json`);
}

function lockFilePath(steerDir: string, commandId: string): string {
  return path.join(steerDir, `${commandId}.lock`);
}

async function withSteerCommandLock<T>(steerDir: string, commandId: string, fn: () => Promise<T>): Promise<T> {
  const lockPath = lockFilePath(steerDir, commandId);
  const deadline = Date.now() + STEER_LOCK_TIMEOUT_MS;
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
  let acquired = false;
  while (!acquired) {
    try {
      const handle = await open(lockPath, flags, 0o600);
      await handle.close();
      acquired = true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") throw error;
      const st = await lstat(lockPath).catch(() => undefined);
      if (st && Date.now() - st.mtimeMs > STEER_LOCK_STALE_MS) {
        await rm(lockPath, { force: true }).catch(() => {});
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error("Timeout aguardando trava de comando steer.");
      }
      await new Promise((r) => setTimeout(r, 15));
    }
  }
  try {
    return await fn();
  } finally {
    await rm(lockPath, { force: true }).catch(() => {});
  }
}

export async function submitSteerCommand(options: {
  liveDir?: string;
  homeDir?: string;
  authToken: string;
  runId: string;
  instanceId: string;
  message: string;
  commandId?: string;
  ttlMs?: number;
}): Promise<{ ok: true; commandId: string; status: "pending" | LiveSteerAckStatus; ack?: PublicSteerAck } | { ok: false; status: 400 | 401 | 409; error: string }> {
  const { authToken, runId, instanceId } = options;
  if (!authToken?.trim()) {
    return { ok: false, status: 401, error: "Canal de steer indisponível sem autenticação local." };
  }
  if (!SAFE_ID_RE.test(runId) || !SAFE_ID_RE.test(instanceId)) {
    return { ok: false, status: 400, error: "Identificador de execução inválido." };
  }
  const message = options.message.trim();
  if (!message) {
    return { ok: false, status: 400, error: "Mensagem de orientação vazia." };
  }
  if (Buffer.byteLength(message, "utf8") > MAX_STEER_MESSAGE_BYTES) {
    return { ok: false, status: 400, error: "Mensagem excede o limite de 2 KiB." };
  }
  const commandId = options.commandId ? options.commandId.trim() : randomUUID();
  if (!isValidSteerCommandId(commandId)) {
    return { ok: false, status: 400, error: "commandId inválido (esperado UUID v4)." };
  }

  const steerDir = resolveSteerDir(options.liveDir, options.homeDir);
  await ensureSafeSteerDir(steerDir);
  const msgHash = hashSteerMessage(message);

  // Serializa POSTs concorrentes com o mesmo commandId sob trava por UUID.
  return withSteerCommandLock(steerDir, commandId, async () => {
    const existingAck = await readSafeSteerJson<LiveSteerAck>(ackFilePath(steerDir, commandId));
    if (existingAck && existingAck.commandId === commandId && verifySteerAck(authToken, existingAck)) {
      if (
        existingAck.runId !== runId ||
        existingAck.instanceId !== instanceId ||
        (existingAck.messageHash && existingAck.messageHash !== msgHash)
      ) {
        return { ok: false, status: 409, error: "command_id_conflict" };
      }
      return { ok: true, commandId, status: existingAck.status, ack: toPublicAck(existingAck) };
    }

    const existingCmd = await readSafeSteerJson<LiveSteerCommand>(cmdFilePath(steerDir, commandId));
    if (existingCmd && existingCmd.commandId === commandId && verifySteerCommand(authToken, existingCmd)) {
      if (existingCmd.runId !== runId || existingCmd.instanceId !== instanceId || existingCmd.message !== message) {
        return { ok: false, status: 409, error: "command_id_conflict" };
      }
      return { ok: true, commandId, status: "pending" };
    }

    // Reconfere ACK após verificar ausência de CMD para evitar recriação caso o watcher tenha
    // finalizado entre as leituras (belt-and-suspenders junto com a trava no watcher).
    const recheckedAck = await readSafeSteerJson<LiveSteerAck>(ackFilePath(steerDir, commandId));
    if (recheckedAck && recheckedAck.commandId === commandId && verifySteerAck(authToken, recheckedAck)) {
      if (
        recheckedAck.runId !== runId ||
        recheckedAck.instanceId !== instanceId ||
        (recheckedAck.messageHash && recheckedAck.messageHash !== msgHash)
      ) {
        return { ok: false, status: 409, error: "command_id_conflict" };
      }
      return { ok: true, commandId, status: recheckedAck.status, ack: toPublicAck(recheckedAck) };
    }

    const now = Date.now();
    const base: Omit<LiveSteerCommand, "signature"> = {
      version: LIVE_STEER_VERSION,
      commandId,
      runId,
      instanceId,
      message,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + (options.ttlMs ?? DEFAULT_STEER_TTL_MS)).toISOString(),
    };
    const signed: LiveSteerCommand = {
      ...base,
      signature: signSteerCommand(authToken, base),
    };
    await atomicWriteSteerJson(cmdFilePath(steerDir, commandId), signed);
    return { ok: true, commandId, status: "pending" };
  });
}

export async function readSteerCommandStatus(options: {
  liveDir?: string;
  homeDir?: string;
  authToken: string;
  commandId: string;
}): Promise<
  | ({ commandId: string; status: "pending" })
  | PublicSteerAck
  | undefined
> {
  if (!options.authToken?.trim() || !isValidSteerCommandId(options.commandId)) return undefined;
  const steerDir = resolveSteerDir(options.liveDir, options.homeDir);

  const readValidAck = async (): Promise<PublicSteerAck | undefined> => {
    const ack = await readSafeSteerJson<LiveSteerAck>(ackFilePath(steerDir, options.commandId));
    if (ack && ack.commandId === options.commandId && verifySteerAck(options.authToken, ack)) {
      return toPublicAck(ack);
    }
    return undefined;
  };

  const firstAck = await readValidAck();
  if (firstAck) return firstAck;

  const cmd = await readSafeSteerJson<LiveSteerCommand>(cmdFilePath(steerDir, options.commandId));
  if (cmd && cmd.commandId === options.commandId && verifySteerCommand(options.authToken, cmd)) {
    // Enquanto .cmd.json existir sem .ack.json, a entrega é incerta (ex.: watcher recuperando escrita de ACK),
    // portanto reporta sempre "pending" e deixa o watcher emitir o ACK assinado final ("expired", "queued", etc.).
    return { commandId: cmd.commandId, status: "pending" };
  }

  // Releitura final do ACK para eliminar janela de 404 caso o watcher tenha gravado .ack.json
  // e removido .cmd.json exatamente entre as duas leituras.
  return readValidAck();
}

export interface LiveSteerWatcherOptions {
  liveDir: string;
  runId: string;
  instanceId: string;
  resolveAuthToken: () => Promise<string | undefined>;
  isHumanPromptActive: () => boolean;
  onSteer: (message: string) => Promise<{ delivery: "immediate" | "queued"; stageId?: string } | undefined>;
  pollIntervalMs?: number;
}

/**
 * Observa `~/.devx/live/steer/` durante uma execução ativa com opt-in web,
 * validando assinatura HMAC, instância, expiração e deduplicação de `commandId`.
 */
export class LiveSteerWatcher {
  private readonly steerDir: string;
  private readonly runId: string;
  private readonly instanceId: string;
  private readonly resolveAuthToken: () => Promise<string | undefined>;
  private readonly isHumanPromptActive: () => boolean;
  private readonly onSteer: LiveSteerWatcherOptions["onSteer"];
  private readonly pollIntervalMs: number;
  private readonly processed = new Map<string, number>();
  private readonly pendingAcks = new Map<
    string,
    { status: LiveSteerAckStatus; messageHash: string; stageId?: string; reason?: string; retainUntilMs: number }
  >();
  private timer?: ReturnType<typeof setInterval>;
  private polling?: Promise<void>;
  private stopped = false;

  constructor(options: LiveSteerWatcherOptions) {
    this.steerDir = resolveSteerDir(options.liveDir);
    this.runId = options.runId;
    this.instanceId = options.instanceId;
    this.resolveAuthToken = options.resolveAuthToken;
    this.isHumanPromptActive = options.isHumanPromptActive;
    this.onSteer = options.onSteer;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_STEER_POLL_MS;
  }

  start(): void {
    if (this.stopped || this.timer) return;
    this.timer = setInterval(() => {
      void this.pollOnce();
    }, this.pollIntervalMs);
    this.timer.unref?.();
    void this.pollOnce();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    if (this.polling) {
      await this.polling.catch(() => {});
    }
  }

  private async commitAckAndRemoveCmd(
    authToken: string,
    commandId: string,
    cmdPath: string,
    status: LiveSteerAckStatus,
    extra: { messageHash?: string; stageId?: string; reason?: string } = {},
  ): Promise<boolean> {
    try {
      return await withSteerCommandLock(this.steerDir, commandId, async () => {
        // Nunca sobrescreve um ACK válido já persistido (ex.: quando uma remoção anterior de .cmd.json falhou).
        const existingAck = await readSafeSteerJson<LiveSteerAck>(ackFilePath(this.steerDir, commandId));
        if (existingAck && existingAck.commandId === commandId && verifySteerAck(authToken, existingAck)) {
          await rm(cmdPath, { force: true }).catch(() => {});
          return true;
        }
        const wrote = await this.writeAck(authToken, commandId, status, extra);
        if (wrote) {
          await rm(cmdPath, { force: true }).catch(() => {});
        }
        return wrote;
      });
    } catch {
      return false;
    }
  }

  private async writeAck(
    authToken: string,
    commandId: string,
    status: LiveSteerAckStatus,
    extra: { messageHash?: string; stageId?: string; reason?: string } = {},
  ): Promise<boolean> {
    const base: Omit<LiveSteerAck, "signature"> = {
      version: LIVE_STEER_VERSION,
      commandId,
      runId: this.runId,
      instanceId: this.instanceId,
      status,
      ...(extra.messageHash ? { messageHash: extra.messageHash } : {}),
      ...(extra.stageId ? { stageId: extra.stageId } : {}),
      ...(extra.reason ? { reason: extra.reason } : {}),
      processedAt: new Date().toISOString(),
    };
    const signed: LiveSteerAck = {
      ...base,
      signature: signSteerAck(authToken, base),
    };
    try {
      await ensureSafeSteerDir(this.steerDir);
      await atomicWriteSteerJson(ackFilePath(this.steerDir, commandId), signed);
      return true;
    } catch {
      return false;
    }
  }

  async pollOnce(): Promise<void> {
    if (this.stopped || this.polling) return;
    const run = this.pollOnceInternal();
    this.polling = run;
    try {
      await run;
    } finally {
      if (this.polling === run) this.polling = undefined;
    }
  }

  private async pollOnceInternal(): Promise<void> {
    const authToken = await this.resolveAuthToken();
    if (!authToken || this.stopped) return;
    let entries;
    try {
      const st = await lstat(this.steerDir);
      if (!st.isDirectory() || !isSafePosixOwner(st, true)) return;
      entries = await readdir(this.steerDir, { withFileTypes: true });
    } catch {
      return;
    }

      if (this.stopped) return;
      const now = Date.now();
      for (const [id, pending] of this.pendingAcks) {
        if (pending.retainUntilMs <= now) {
          this.pendingAcks.delete(id);
        }
      }
      for (const [id, exp] of this.processed) {
        // Nunca descarta processed enquanto houver ACK pendente aguardando recuperação de disco!
        if (exp <= now && !this.pendingAcks.has(id)) {
          this.processed.delete(id);
        }
      }

      for (const entry of entries) {
        if (this.stopped || !entry.isFile()) continue;

        // Limpa ACKs vencidos somente após ACK_RETENTION_MS + ACK_DISK_GRACE_MS (> retenção de processed)
        if (entry.name.endsWith(".ack.json")) {
          const ackPath = path.join(this.steerDir, entry.name);
          const ack = await readSafeSteerJson<LiveSteerAck>(ackPath);
          if (ack && Date.parse(ack.processedAt) + ACK_RETENTION_MS + ACK_DISK_GRACE_MS < now) {
            await rm(ackPath, { force: true }).catch(() => {});
          }
          continue;
        }

        if (!entry.name.endsWith(".cmd.json")) continue;
        const commandId = entry.name.slice(0, -".cmd.json".length);
        if (!isValidSteerCommandId(commandId)) continue;

        const filePath = path.join(this.steerDir, entry.name);
        const cmd = await readSafeSteerJson<LiveSteerCommand>(filePath);
        if (this.stopped) return;
        if (!cmd || cmd.commandId !== commandId || !verifySteerCommand(authToken, cmd)) continue;

        const expiresAtMs = Date.parse(cmd.expiresAt);
        if (cmd.runId !== this.runId || cmd.instanceId !== this.instanceId) {
          // Limpa comandos órfãos muito vencidos de outras execuções para evitar acúmulo em disco.
          if (Number.isFinite(expiresAtMs) && expiresAtMs + ACK_RETENTION_MS < Date.now()) {
            await rm(filePath, { force: true }).catch(() => {});
          }
          continue;
        }

        const msgHash = hashSteerMessage(cmd.message);

        // Se um ACK válido já existe em disco (ex.: remoção anterior de .cmd.json falhou),
        // preserva o ACK original e apenas repete a remoção de .cmd.json sob trava.
        const alreadyAck = await readSafeSteerJson<LiveSteerAck>(ackFilePath(this.steerDir, commandId));
        if (alreadyAck && alreadyAck.commandId === commandId && verifySteerAck(authToken, alreadyAck)) {
          await withSteerCommandLock(this.steerDir, commandId, async () => {
            await rm(filePath, { force: true }).catch(() => {});
          }).catch(() => {});
          this.pendingAcks.delete(commandId);
          continue;
        }

        // Se já processamos antes mas a gravação do ACK falhou, tenta gravar o ACK real mesmo após o TTL
        // (sem nunca reexecutar onSteer nem sobrescrever com expired).
        const deferredAck = this.pendingAcks.get(commandId);
        if (deferredAck) {
          const wrote = await this.commitAckAndRemoveCmd(authToken, commandId, filePath, deferredAck.status, {
            messageHash: deferredAck.messageHash,
            stageId: deferredAck.stageId,
            reason: deferredAck.reason,
          });
          if (wrote) {
            this.pendingAcks.delete(commandId);
          }
          continue;
        }

        // Revalida stop e TTL imediatamente após I/O antes de executar.
        if (this.stopped) return;
        if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
          await this.commitAckAndRemoveCmd(authToken, commandId, filePath, "expired", {
            messageHash: msgHash,
            reason: "Comando expirou antes de ser entregue.",
          });
          continue;
        }

        if (this.processed.has(commandId)) {
          // Caso raro de .ack.json removido externamente enquanto processed ainda está ativo:
          // grava ACK de rejeição em vez de apagar silenciosamente e gerar 404.
          await this.commitAckAndRemoveCmd(authToken, commandId, filePath, "rejected", {
            messageHash: msgHash,
            reason: "Comando já processado anteriormente.",
          });
          continue;
        }

        const retainUntilMs = Date.now() + ACK_RETENTION_MS;
        this.processed.set(commandId, retainUntilMs);

        let outcome: { status: LiveSteerAckStatus; stageId?: string; reason?: string };
        if (this.isHumanPromptActive()) {
          outcome = {
            status: "rejected",
            reason: "Há um pedido humano (gate/pergunta/permissão) aguardando resposta antes de enviar orientação.",
          };
        } else {
          try {
            const res = await this.onSteer(cmd.message);
            if (!res) {
              outcome = {
                status: "rejected",
                reason: "Mensagem vazia ou execução não aceita orientações neste momento.",
              };
            } else {
              outcome = {
                status: res.delivery,
                ...(res.stageId ? { stageId: res.stageId } : {}),
              };
            }
          } catch {
            outcome = {
              status: "rejected",
              reason: "Falha ao entregar orientação ao motor.",
            };
          }
        }

        const wrote = await this.commitAckAndRemoveCmd(authToken, commandId, filePath, outcome.status, {
          messageHash: msgHash,
          ...(outcome.stageId ? { stageId: outcome.stageId } : {}),
          ...(outcome.reason ? { reason: outcome.reason } : {}),
        });
        if (!wrote) {
          this.pendingAcks.set(commandId, {
            ...outcome,
            messageHash: msgHash,
            retainUntilMs,
          });
        }
      }
  }
}
