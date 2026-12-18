import { randomUUID } from "node:crypto";
import { constants, lstat, mkdir, open, readFile, rm } from "node:fs/promises";
import path from "node:path";
const LOCK_WAIT_MS = 5_000;
const LOCK_STALE_MS = 60_000;
export function isLiveProcess(pid) {
    if (!pid || !Number.isSafeInteger(pid) || pid <= 0)
        return false;
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (err) {
        return err.code !== "ESRCH";
    }
}
export async function withFileLock(lockPath, label, operation) {
    await mkdir(path.dirname(lockPath), { recursive: true, mode: 0o700 });
    const deadline = Date.now() + LOCK_WAIT_MS;
    const owner = JSON.stringify({ pid: process.pid, token: randomUUID(), createdAt: Date.now() });
    while (true) {
        try {
            const handle = await open(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
            try {
                await handle.writeFile(owner, "utf8");
            }
            catch (err) {
                await rm(lockPath, { force: true });
                throw err;
            }
            finally {
                await handle.close();
            }
            break;
        }
        catch (err) {
            if (err.code !== "EEXIST")
                throw err;
            try {
                const st = await lstat(lockPath);
                if (!st.isFile())
                    throw new Error(`Trava de ${label} inválida.`);
                if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
                    // Only one contender may reap this particular inode.
                    const guard = `${lockPath}.${st.ino}.reap`;
                    await mkdir(guard);
                    try {
                        const current = await lstat(lockPath);
                        if (current.ino !== st.ino || current.mtimeMs !== st.mtimeMs)
                            continue;
                        const data = await readFile(lockPath, "utf8");
                        let pid;
                        try {
                            pid = JSON.parse(data)?.pid;
                        }
                        catch { /* interrupted owner write */ }
                        if (!isLiveProcess(pid)) {
                            await rm(lockPath);
                            continue;
                        }
                    }
                    finally {
                        await rm(guard, { recursive: true, force: true });
                    }
                }
            }
            catch (error) {
                const code = error.code;
                if (code === "ENOENT")
                    continue;
                if (code !== "EEXIST")
                    throw error;
            }
            if (Date.now() >= deadline) {
                throw new Error(`Outra operação de ${label} já está em andamento (trava em ${lockPath}). Tente novamente.`);
            }
            await new Promise((r) => setTimeout(r, 40));
        }
    }
    try {
        return await operation();
    }
    finally {
        if (await readFile(lockPath, "utf8").catch(() => null) === owner) {
            await rm(lockPath, { force: true }).catch(() => { });
        }
    }
}
//# sourceMappingURL=file-lock.js.map