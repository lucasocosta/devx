import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { readFileSync, readlinkSync } from "node:fs";
import { constants, link, lstat, mkdir, open, readdir, readFile, rm, rmdir, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
const LOCK_WAIT_MS = 5_000;
const LOCK_STALE_MS = 60_000;
/** O dono renova a data da trava: quem não pode consultar o PID dele só a descarta sem renovação. */
const LOCK_RENEW_MS = 15_000;
/** O primeiro da fila consulta a trava sem folga: versões até a 1.2.1 não conhecem a fila e a retomam em seguida. */
const FIRST_POLL_MS = 2;
/** Depois de LOCK_WAIT_MS, só espera quem pediu um prazo maior: o dono demora, e a pressa só gastaria CPU. */
const LONG_WAIT_POLL_MS = 50;
/** Quem está mais atrás consulta menos: com muitos processos, só as consultas já ocupariam a máquina. */
const QUEUE_POLL_MS = 5;
const QUEUE_POLL_MAX_MS = 100;
const INSPECT_MS = 40;
/** Quem espera renova a própria senha. Parada por TICKET_STALL_MS, ela deixa de segurar a fila. */
const TICKET_RENEW_MS = 200;
const TICKET_STALL_MS = 1_000;
/**
 * Onde os PIDs deste processo valem. Contêineres, máquinas virtuais e o WSL podem ter o mesmo nome de
 * máquina, mas cada um numera os próprios processos. Sempre gravado: sem ele, a trava é de uma versão até a 1.2.1.
 */
const PID_SPACE = (() => {
    try {
        return `${readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()}/${readlinkSync("/proc/self/ns/pid")}`;
    }
    catch {
        return process.platform;
    }
})();
/** Um contêiner pode enxergar o /proc de fora, em que o mesmo número é de outro processo. */
const PROC_MATCHES = (() => {
    try {
        return readlinkSync("/proc/self") === String(process.pid);
    }
    catch {
        return false;
    }
})();
/** Estado e instante de início do processo, só no Linux. */
function processStat(pid) {
    if (!PROC_MATCHES)
        return {};
    try {
        const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
        const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
        return { state: fields[0], start: fields[19] };
    }
    catch {
        return {};
    }
}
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
/** Falso também para um processo encerrado que o pai não recolheu ou cujo PID já é de outro. */
function isLiveOwner({ pid, start }) {
    if (!isLiveProcess(pid))
        return false;
    const current = processStat(pid);
    return current.state !== "Z" && (!start || !current.start || start === current.start);
}
const errorCode = (error) => error.code;
/** Trava de outro usuário ou, no Windows, em exclusão ou aberta por outro processo. */
const isBusy = (error) => ["EPERM", "EACCES", "EBUSY"].includes(errorCode(error) ?? "");
/**
 * Falha com EEXIST se a trava já tiver dono. Ligar a senha, já escrita, publica a trava com o conteúdo:
 * uma queda não deixa uma trava vazia. Sem senha ou sem suporte a links, o arquivo é criado e depois escrito.
 */
async function claim(lockPath, owner, ticket) {
    if (ticket) {
        try {
            return await link(ticket, lockPath);
        }
        catch (err) {
            if (errorCode(err) === "EEXIST")
                throw err;
        }
    }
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
}
/** Remove a trava só se ainda for deste dono. */
async function release(lockPath, owner) {
    if (await readFile(lockPath, "utf8").catch(() => null) === owner) {
        await rm(lockPath, { force: true }).catch(() => { });
    }
}
/**
 * Renova a trava só se ainda for deste dono: renovar a de quem a assumiu impediria descartá-la se ele for
 * encerrado. Quem a assume cria outro arquivo, então a data muda pelo mesmo arquivo aberto que foi lido.
 */
async function renew(lockPath, owner) {
    // No Windows, mudar a data exige abrir também para escrita.
    const handle = await open(lockPath, "r+").catch(() => undefined);
    if (!handle)
        return;
    try {
        if (await handle.readFile("utf8") !== owner)
            return;
        const now = new Date();
        await handle.utimes(now, now);
    }
    catch {
        // Uma falha passageira não encerra a operação; a próxima renovação tenta de novo.
    }
    finally {
        await handle.close().catch(() => { });
    }
}
async function inspect(lockPath) {
    const stat = await lstat(lockPath);
    if (!stat.isFile())
        return undefined;
    return { ino: stat.ino, mtimeMs: stat.mtimeMs, data: await readFile(lockPath, "utf8") };
}
/** Dono cujo PID pode ser consultado daqui. */
function localOwner(data) {
    let owner;
    try {
        owner = JSON.parse(data);
    }
    catch { /* o dono pode estar no meio da escrita */ }
    return Number.isSafeInteger(owner?.pid) && owner.pid > 0 &&
        (owner.host ?? os.hostname()) === os.hostname() && (owner.ns ?? PID_SPACE) === PID_SPACE ? owner : undefined;
}
function isAbandoned({ data, mtimeMs }) {
    const owner = localOwner(data);
    // Sem um PID que possa ser consultado daqui, só o tempo indica o abandono.
    return owner ? !isLiveOwner(owner) : Date.now() - mtimeMs > LOCK_STALE_MS;
}
/**
 * Remove a trava de um processo encerrado. Só um processo por vez pode remover cada trava, e ele
 * confere de novo o conteúdo antes: outro pode ter assumido a trava desde a primeira leitura.
 * A guarda é uma trava como as outras e também é recuperada se quem a criou for encerrado.
 */
async function reap(lockPath, owner, seen, ticket) {
    const guard = `${lockPath}.${seen.ino}.reap`;
    try {
        await claim(guard, owner, ticket);
    }
    catch (err) {
        if (errorCode(err) !== "EEXIST")
            throw err;
        const other = await inspect(guard);
        return !!other && isAbandoned(other) && reap(guard, owner, other, ticket);
    }
    try {
        const current = await inspect(lockPath);
        if (current?.ino === seen.ino && current.mtimeMs === seen.mtimeMs && current.data === seen.data)
            await rm(lockPath);
        return true;
    }
    finally {
        await release(guard, owner);
    }
}
/**
 * Fila de quem espera a trava: um arquivo por processo, em ordem de chegada. Ela só decide quem tenta primeiro.
 * Quem garante um dono por vez continua sendo a trava, e um erro na fila apenas volta à disputa sem ordem.
 */
class LockQueue {
    owner;
    token;
    dir;
    name;
    written = false;
    renewedAt = 0;
    seen = new Map();
    constructor(lockPath, owner, token) {
        this.owner = owner;
        this.token = token;
        this.dir = `${lockPath}.queue`;
    }
    /** Caminho da senha, se ela existir. */
    get ticket() {
        return this.written ? path.join(this.dir, this.name) : undefined;
    }
    async names() {
        const names = await readdir(this.dir).catch(() => []);
        return names.filter((name) => /^\d{12}-[0-9a-f-]{36}$/.test(name)).sort();
    }
    /** Pega a senha, ou a renova. Quem a perdeu por ficar suspenso volta ao mesmo lugar. */
    async enter() {
        if (this.written) {
            if (performance.now() - this.renewedAt < TICKET_RENEW_MS)
                return;
            const now = new Date();
            this.renewedAt = performance.now();
            this.written = await utimes(this.ticket, now, now).then(() => true, (err) => errorCode(err) !== "ENOENT");
            if (this.written)
                return;
        }
        // Quem sai remove a pasta vazia, talvez entre a criação dela e a da senha.
        for (let attempt = 0; attempt < 20 && !this.written; attempt++) {
            try {
                const created = await mkdir(this.dir, { mode: 0o700 }).then(() => true, (err) => {
                    if (errorCode(err) !== "EEXIST")
                        throw err;
                    return false;
                });
                if (!created && !(await lstat(this.dir)).isDirectory())
                    return;
                const last = created ? undefined : (await this.names()).at(-1);
                this.name ??= `${String(Number(last?.slice(0, 12) ?? 0) + 1).padStart(12, "0")}-${this.token}`;
                await writeFile(path.join(this.dir, this.name), this.owner, { flag: "wx", mode: 0o600 });
                this.written = true;
                this.renewedAt = performance.now();
            }
            catch (err) {
                if (errorCode(err) === "ENOENT" || (process.platform === "win32" && isBusy(err)))
                    continue;
                await this.leave();
                return;
            }
        }
    }
    /** Remove as senhas abandonadas à frente e devolve quantas restam. */
    async ahead() {
        if (!this.written)
            return 0;
        const names = (await this.names()).filter((name) => name < this.name);
        let waiting = false;
        // Da mais próxima para a mais antiga. Quem espera logo à frente já descarta as mortas anteriores à dele.
        for (const name of names.reverse()) {
            const last = this.seen.get(name);
            if (waiting && last?.local)
                continue;
            const file = path.join(this.dir, name);
            const ticket = await inspect(file).catch(() => undefined);
            if (!ticket)
                continue;
            const now = performance.now();
            if (last?.mtimeMs !== ticket.mtimeMs) {
                this.seen.set(name, { mtimeMs: ticket.mtimeMs, since: now, local: !!localOwner(ticket.data) });
            }
            const stalled = last?.mtimeMs === ticket.mtimeMs && now - last.since > TICKET_STALL_MS;
            if (stalled || isAbandoned(ticket))
                await rm(file, { force: true }).catch(() => { });
            else
                waiting = true;
        }
        return waiting ? names.length : 0;
    }
    async leave() {
        if (this.name)
            await rm(path.join(this.dir, this.name), { force: true }).catch(() => { });
        this.written = false;
        // Falha enquanto houver outra senha.
        await rmdir(this.dir).catch(() => { });
    }
}
const leases = new AsyncLocalStorage();
export class LockLostError extends Error {
    constructor(label) {
        super(`Outro processo assumiu a trava de ${label} enquanto este estava suspenso. ` +
            "A gravação foi interrompida para não sobrescrever o trabalho dele. Tente novamente.");
        this.name = "LockLostError";
    }
}
/**
 * Chame antes de cada renomeação ou remoção protegida: falha se outro processo assumiu a trava.
 * Também a renova, para que só outra suspensão longa permita perdê-la entre a consulta e a gravação.
 * Sem `lockPath`, confere todas as travas em posse da operação atual.
 */
export async function assertLockHeld(lockPath) {
    for (let lease = leases.getStore(); lease; lease = lease.outer) {
        if (lease.released || (lockPath !== undefined && lease.lockPath !== lockPath))
            continue;
        await renew(lease.lockPath, lease.owner);
        // Depois de renovar: outro processo pode ter assumido a trava entre as duas operações.
        const current = await readFile(lease.lockPath, "utf8").catch((err) => {
            if (errorCode(err) === "ENOENT")
                return undefined;
            throw err;
        });
        if (current !== lease.owner)
            throw new LockLostError(lease.label);
    }
}
/** `signal` só cancela a espera: depois de obtida a trava, é a operação que trata o cancelamento. */
export async function withFileLock(lockPath, label, operation, { signal, waitMs = LOCK_WAIT_MS } = {}) {
    await mkdir(path.dirname(lockPath), { recursive: true, mode: 0o700 });
    const deadline = Date.now() + waitMs;
    const longWait = Date.now() + LOCK_WAIT_MS;
    let busyUntil = longWait;
    const token = randomUUID();
    const owner = JSON.stringify({
        pid: process.pid, host: os.hostname(), ns: PID_SPACE, start: processStat(process.pid).start,
        token, createdAt: Date.now(),
    });
    const queue = new LockQueue(lockPath, owner, token);
    let inspectAt = 0;
    try {
        while (true) {
            signal?.throwIfAborted();
            await queue.enter();
            const ahead = await queue.ahead();
            if (!ahead) {
                try {
                    await claim(lockPath, owner, queue.ticket);
                    break;
                }
                catch (err) {
                    const transient = process.platform === "win32" && isBusy(err) && Date.now() < Math.min(busyUntil, deadline);
                    if (errorCode(err) === "EEXIST")
                        busyUntil = Date.now() + LOCK_WAIT_MS;
                    else if (!transient)
                        throw err;
                }
                if (performance.now() >= inspectAt) {
                    inspectAt = performance.now() + INSPECT_MS;
                    try {
                        const seen = await inspect(lockPath);
                        if (!seen)
                            throw new Error(`Trava de ${label} inválida.`);
                        if (isAbandoned(seen) && await reap(lockPath, owner, seen, queue.ticket)) {
                            inspectAt = 0;
                            continue;
                        }
                    }
                    catch (err) {
                        if (errorCode(err) === "ENOENT") {
                            inspectAt = 0;
                            continue;
                        }
                        if (!isBusy(err))
                            throw err;
                    }
                }
            }
            if (Date.now() >= deadline) {
                throw new Error(`Outra operação de ${label} já está em andamento (trava em ${lockPath}). Tente novamente.`);
            }
            const poll = Date.now() < longWait ? FIRST_POLL_MS : LONG_WAIT_POLL_MS;
            await new Promise((r) => setTimeout(r, ahead ? Math.min(ahead * QUEUE_POLL_MS, QUEUE_POLL_MAX_MS) : poll));
        }
    }
    finally {
        await queue.leave();
    }
    let outer = leases.getStore();
    while (outer?.released)
        outer = outer.outer;
    const lease = { lockPath, label, owner, released: false, outer };
    const renewal = setInterval(() => renew(lockPath, owner), LOCK_RENEW_MS);
    renewal.unref();
    try {
        return await leases.run(lease, operation);
    }
    finally {
        clearInterval(renewal);
        lease.released = true;
        await release(lockPath, owner);
    }
}
//# sourceMappingURL=file-lock.js.map