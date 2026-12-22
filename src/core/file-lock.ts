import { randomUUID } from "node:crypto";
import { constants, lstat, mkdir, open, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const LOCK_WAIT_MS = 5_000;
const LOCK_STALE_MS = 60_000;

export function isLiveProcess(pid: number | undefined): boolean {
  if (!pid || !Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

interface LockSnapshot { ino: number; mtimeMs: number; data: string }

const errorCode = (error: unknown) => (error as NodeJS.ErrnoException).code;

/** Trava de outro usuário ou, no Windows, em exclusão ou aberta por outro processo. */
const isBusy = (error: unknown) => ["EPERM", "EACCES", "EBUSY"].includes(errorCode(error) ?? "");

/** Falha com EEXIST se a trava já tiver dono. */
async function claim(lockPath: string, owner: string): Promise<void> {
  const handle = await open(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
  try {
    await handle.writeFile(owner, "utf8");
  } catch (err) {
    await rm(lockPath, { force: true });
    throw err;
  } finally {
    await handle.close();
  }
}

/** Remove a trava só se ainda for deste dono. */
async function release(lockPath: string, owner: string): Promise<void> {
  if (await readFile(lockPath, "utf8").catch(() => null) === owner) {
    await rm(lockPath, { force: true }).catch(() => {});
  }
}

async function inspect(lockPath: string): Promise<LockSnapshot | undefined> {
  const stat = await lstat(lockPath);
  if (!stat.isFile()) return undefined;
  return { ino: stat.ino, mtimeMs: stat.mtimeMs, data: await readFile(lockPath, "utf8") };
}

function isAbandoned({ data, mtimeMs }: LockSnapshot): boolean {
  let owner: { pid?: number; host?: string } | undefined;
  try { owner = JSON.parse(data); } catch { /* o dono pode estar no meio da escrita */ }
  if (isLiveProcess(owner?.pid)) return false;
  // Sem um PID que possa ser consultado nesta máquina, só o tempo indica o abandono.
  const known = Number.isSafeInteger(owner?.pid) && owner!.pid! > 0 && (owner!.host ?? os.hostname()) === os.hostname();
  return known || Date.now() - mtimeMs > LOCK_STALE_MS;
}

/**
 * Remove a trava de um processo encerrado. Só um processo por vez pode remover cada trava, e ele
 * confere de novo o conteúdo antes: outro pode ter assumido a trava desde a primeira leitura.
 * A guarda é uma trava como as outras e também é recuperada se quem a criou for encerrado.
 */
async function reap(lockPath: string, owner: string, seen: LockSnapshot): Promise<boolean> {
  const guard = `${lockPath}.${seen.ino}.reap`;
  try {
    await claim(guard, owner);
  } catch (err) {
    if (errorCode(err) !== "EEXIST") throw err;
    const other = await inspect(guard);
    return !!other && isAbandoned(other) && reap(guard, owner, other);
  }
  try {
    const current = await inspect(lockPath);
    if (current?.ino === seen.ino && current.mtimeMs === seen.mtimeMs && current.data === seen.data) await rm(lockPath);
    return true;
  } finally {
    await release(guard, owner);
  }
}

export async function withFileLock<T>(lockPath: string, label: string, operation: () => Promise<T>): Promise<T> {
  await mkdir(path.dirname(lockPath), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + LOCK_WAIT_MS;
  const owner = JSON.stringify({ pid: process.pid, host: os.hostname(), token: randomUUID(), createdAt: Date.now() });
  while (true) {
    try {
      await claim(lockPath, owner);
      break;
    } catch (err) {
      const transient = process.platform === "win32" && isBusy(err) && Date.now() < deadline;
      if (errorCode(err) !== "EEXIST" && !transient) throw err;
    }
    try {
      const seen = await inspect(lockPath);
      if (!seen) throw new Error(`Trava de ${label} inválida.`);
      if (isAbandoned(seen) && await reap(lockPath, owner, seen)) continue;
    } catch (err) {
      if (errorCode(err) === "ENOENT") continue;
      if (!isBusy(err)) throw err;
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `Outra operação de ${label} já está em andamento (trava em ${lockPath}). Tente novamente.`,
      );
    }
    await new Promise((r) => setTimeout(r, 40));
  }

  try {
    return await operation();
  } finally {
    await release(lockPath, owner);
  }
}
