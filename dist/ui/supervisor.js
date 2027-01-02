import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { redactSecrets } from "../core/redact.js";
import { safeForwardExecArgv } from "./daemon.js";
const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_CONCURRENT_JOBS = 6;
const MAX_CONCURRENT_PER_PROJECT_WORKTREE = 2;
const MAX_CONCURRENT_PER_PROJECT_LOCAL = 1;
const MAX_JOB_HISTORY = 48;
const MAX_STDIO_TAIL_BYTES = 8 * 1024;
const ABORT_SIGTERM_MS = 5_000;
const ABORT_SIGKILL_MS = 3_000;
export function isValidClientRequestId(id) {
    return UUID_V4_RE.test(id);
}
function resolveDefaultCliEntry() {
    const distCli = path.join(PACKAGE_ROOT, "dist", "cli.js");
    if (existsSync(distCli)) {
        return { entry: distCli, execArgs: [] };
    }
    const srcCli = path.join(PACKAGE_ROOT, "src", "cli.ts");
    if (existsSync(srcCli)) {
        return { entry: srcCli, execArgs: safeForwardExecArgv(process.execArgv) };
    }
    return undefined;
}
function buildCleanWorkerEnv(homeDir) {
    const env = { ...process.env };
    // Nunca propaga NODE_OPTIONS ou flags que possam alterar o processo filho
    delete env.NODE_OPTIONS;
    env.DEVX_UI_DAEMON = "1";
    env.DEVX_NO_UI = "1";
    env.DEVX_UI_HOME_DIR = path.resolve(homeDir);
    return env;
}
function isJobActive(status) {
    return status === "starting" || status === "running" || status === "aborting";
}
function toPublicJob(job) {
    return {
        jobId: job.jobId,
        mode: job.mode,
        canonicalRoot: job.canonicalRoot,
        repoName: job.repoName,
        workflowId: job.workflowId,
        worktree: job.worktree,
        autopilot: job.autopilot,
        status: job.status,
        ...(job.runId ? { runId: job.runId } : {}),
        createdAt: job.createdAt,
        ...(job.finishedAt ? { finishedAt: job.finishedAt } : {}),
        ...(job.error ? { error: job.error } : {}),
    };
}
/**
 * Supervisiona exclusivamente subprocessos criados por esta instância do `devx ui`:
 * - Nunca mata PIDs lidos de snapshots em disco.
 * - Impõe limites de concorrência global e por projeto (mais restrito sem worktree).
 * - Envia payload e abort apenas via IPC, drenando stdout/stderr em memória limitada.
 * - Escala aborto limpo: IPC `abort` → SIGTERM (5s) → SIGKILL (+3s).
 */
export class UiRunSupervisor {
    options;
    jobs = new Map();
    jobByClientRequest = new Map();
    constructor(options) {
        this.options = options;
    }
    get activeCount() {
        let n = 0;
        for (const job of this.jobs.values()) {
            if (isJobActive(job.status))
                n += 1;
        }
        return n;
    }
    listJobs() {
        return Array.from(this.jobs.values())
            .map(toPublicJob)
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }
    listActiveJobs() {
        return Array.from(this.jobs.values())
            .filter((j) => isJobActive(j.status))
            .map(toPublicJob)
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }
    getJob(jobId) {
        const job = this.jobs.get(jobId);
        return job ? toPublicJob(job) : undefined;
    }
    hasClientRequest(clientRequestId) {
        const jobId = this.jobByClientRequest.get(clientRequestId);
        return Boolean(jobId && this.jobs.has(jobId));
    }
    isRunSupervised(runId) {
        for (const job of this.jobs.values()) {
            if (isJobActive(job.status) && job.runId === runId)
                return true;
        }
        return false;
    }
    getActiveJobForRun(runId) {
        for (const job of this.jobs.values()) {
            if (isJobActive(job.status) && job.runId === runId)
                return toPublicJob(job);
        }
        return undefined;
    }
    pruneOldJobs() {
        if (this.jobs.size <= MAX_JOB_HISTORY)
            return;
        const finished = Array.from(this.jobs.values())
            .filter((j) => !isJobActive(j.status))
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        while (this.jobs.size > MAX_JOB_HISTORY && finished.length > 0) {
            const oldest = finished.shift();
            this.jobs.delete(oldest.jobId);
            if (oldest.clientRequestId) {
                this.jobByClientRequest.delete(oldest.clientRequestId);
            }
        }
    }
    checkConcurrency(canonicalRoot, worktree, resumeRunId) {
        let totalActive = 0;
        let projectActive = 0;
        let projectLocalActive = 0;
        for (const job of this.jobs.values()) {
            if (!isJobActive(job.status))
                continue;
            totalActive += 1;
            if (resumeRunId && job.runId === resumeRunId) {
                return "run_already_active";
            }
            if (job.canonicalRoot === canonicalRoot) {
                projectActive += 1;
                if (!job.worktree)
                    projectLocalActive += 1;
            }
        }
        if (totalActive >= MAX_CONCURRENT_JOBS) {
            return "max_concurrent_jobs_reached";
        }
        if (!worktree && projectActive >= MAX_CONCURRENT_PER_PROJECT_LOCAL) {
            return "project_busy_without_worktree";
        }
        if (projectLocalActive > 0) {
            return "project_busy_without_worktree";
        }
        if (projectActive >= MAX_CONCURRENT_PER_PROJECT_WORKTREE) {
            return "max_concurrent_project_jobs_reached";
        }
        return undefined;
    }
    startJob(params) {
        const autopilotAllowed = this.options.autopilotAllowed !== false;
        const requestedAutopilot = Boolean(params.autopilot && autopilotAllowed);
        const requestFingerprint = createHash("sha256")
            .update(JSON.stringify([
            params.mode,
            params.canonicalRoot,
            params.workflowId,
            params.expectedRevision ?? "",
            params.task ?? "",
            params.worktree,
            requestedAutopilot,
            params.resumeRunId ?? "",
            params.feedback ?? "",
            Boolean(params.mock),
        ]))
            .digest("hex");
        if (params.clientRequestId) {
            const existingId = this.jobByClientRequest.get(params.clientRequestId);
            if (existingId) {
                const existing = this.jobs.get(existingId);
                if (existing) {
                    if (existing.requestFingerprint !== requestFingerprint) {
                        return { ok: false, status: 409, error: "client_request_id_conflict" };
                    }
                    return { ok: true, job: toPublicJob(existing), reused: true };
                }
            }
        }
        const limitErr = this.checkConcurrency(params.canonicalRoot, params.worktree, params.resumeRunId);
        if (limitErr) {
            return { ok: false, status: 409, error: limitErr };
        }
        const resolved = this.options.cliEntryPath
            ? { entry: this.options.cliEntryPath, execArgs: [] }
            : resolveDefaultCliEntry();
        if (!resolved) {
            return { ok: false, status: 500, error: "cli_entry_unavailable" };
        }
        const jobId = randomUUID();
        const job = {
            jobId,
            mode: params.mode,
            canonicalRoot: params.canonicalRoot,
            repoName: path.basename(params.canonicalRoot) || params.canonicalRoot,
            workflowId: params.workflowId,
            worktree: params.worktree,
            autopilot: requestedAutopilot,
            status: "starting",
            ...(params.resumeRunId ? { runId: params.resumeRunId } : {}),
            createdAt: new Date().toISOString(),
            clientRequestId: params.clientRequestId,
            requestFingerprint,
            abortTimers: [],
            stderrTail: "",
        };
        const childArgs = [...resolved.execArgs, resolved.entry, "__ui-worker"];
        let child;
        try {
            child = spawn(process.execPath, childArgs, {
                cwd: params.canonicalRoot,
                env: buildCleanWorkerEnv(this.options.homeDir),
                stdio: ["ignore", "pipe", "pipe", "ipc"],
                detached: false,
                windowsHide: true,
            });
        }
        catch {
            return { ok: false, status: 500, error: "spawn_failed" };
        }
        job.child = child;
        this.jobs.set(jobId, job);
        if (params.clientRequestId) {
            this.jobByClientRequest.set(params.clientRequestId, jobId);
        }
        this.pruneOldJobs();
        // Drena stdout/stderr continuamente para evitar backpressure/deadlock em pipes
        child.stdout?.resume();
        child.stderr?.on("data", (chunk) => {
            const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
            job.stderrTail = (job.stderrTail + text).slice(-MAX_STDIO_TAIL_BYTES);
        });
        const clearAbortTimers = () => {
            while (job.abortTimers.length > 0) {
                clearTimeout(job.abortTimers.pop());
            }
        };
        child.on("message", (msg) => {
            if (!msg || typeof msg !== "object")
                return;
            const typed = msg;
            if (typed.jobId !== jobId)
                return;
            if (typed.type === "started") {
                job.runId = typed.runId;
                if (job.status === "starting")
                    job.status = "running";
            }
            else if (typed.type === "autopilot") {
                if (typed.runId)
                    job.runId = typed.runId;
                job.autopilot = Boolean(typed.enabled);
            }
            else if (typed.type === "finished") {
                if (typed.runId)
                    job.runId = typed.runId;
                const st = typed.status;
                if (st === "completed" || st === "blocked" || st === "failed" || st === "aborted") {
                    job.status = st;
                }
                else {
                    job.status = "failed";
                }
                if (typed.error)
                    job.error = redactSecrets(typed.error).slice(0, 300);
                job.finishedAt = new Date().toISOString();
            }
        });
        child.on("error", () => {
            // Erro de IPC (ex.: ERR_IPC_CHANNEL_CLOSED durante abort) NÃO deve cancelar timers de escalada nem
            // desanexar um filho que ainda está vivo! Somente `exit` limpa os timers.
            if (child.exitCode === null && child.signalCode === null && job.status === "aborting") {
                return;
            }
            if (isJobActive(job.status) && job.status === "starting" && child.pid === undefined) {
                clearAbortTimers();
                job.status = "failed";
                job.error = "Falha ao iniciar o processo filho supervisionado.";
                job.finishedAt = new Date().toISOString();
                job.child = undefined;
            }
        });
        child.once("exit", (code, signal) => {
            clearAbortTimers();
            if (isJobActive(job.status)) {
                if (job.status === "aborting" || signal === "SIGTERM" || signal === "SIGKILL" || code === 130) {
                    job.status = "aborted";
                }
                else if (code === 0) {
                    job.status = "completed";
                }
                else {
                    job.status = "failed";
                    job.error = job.error || `Processo encerrou com código ${code ?? "desconhecido"}.`;
                }
                job.finishedAt = new Date().toISOString();
            }
            job.child = undefined;
        });
        const payload = {
            jobId,
            mode: params.mode,
            homeDir: this.options.homeDir,
            liveDir: this.options.liveDir,
            authToken: this.options.authToken,
            canonicalRoot: params.canonicalRoot,
            workflowId: params.workflowId,
            expectedRevision: params.expectedRevision,
            task: params.task,
            worktree: params.worktree,
            autopilot: requestedAutopilot,
            autopilotAllowed,
            resumeRunId: params.resumeRunId,
            feedback: params.feedback,
            promptTimeoutMs: this.options.promptTimeoutMs,
            mock: Boolean(this.options.allowMockRuns && params.mock),
        };
        try {
            child.send({ type: "start", payload });
        }
        catch {
            try {
                child.kill("SIGTERM");
            }
            catch { }
            job.status = "failed";
            job.error = "Falha ao enviar configuração inicial por IPC.";
            job.finishedAt = new Date().toISOString();
            return { ok: false, status: 500, error: "ipc_send_failed" };
        }
        return { ok: true, job: toPublicJob(job), reused: false };
    }
    abortByRunOrJobId(runOrJobId) {
        let target = this.jobs.get(runOrJobId);
        if (!target) {
            for (const job of this.jobs.values()) {
                if (isJobActive(job.status) && job.runId === runOrJobId) {
                    target = job;
                    break;
                }
            }
        }
        if (!target || !isJobActive(target.status) || !target.child) {
            return { ok: false, status: 409, error: "not_supervised" };
        }
        if (target.status !== "aborting") {
            target.status = "aborting";
            const child = target.child;
            let ipcSent = false;
            if (child.connected) {
                try {
                    child.send({ type: "abort" });
                    ipcSent = true;
                }
                catch {
                    ipcSent = false;
                }
            }
            const scheduleSigkill = () => {
                const killTimer = setTimeout(() => {
                    if (target && target.child === child) {
                        try {
                            child.kill("SIGKILL");
                        }
                        catch { }
                    }
                }, ABORT_SIGKILL_MS);
                killTimer.unref?.();
                target.abortTimers.push(killTimer);
            };
            if (!ipcSent) {
                try {
                    child.kill("SIGTERM");
                }
                catch { }
                scheduleSigkill();
            }
            else {
                const termTimer = setTimeout(() => {
                    if (target && target.child === child) {
                        try {
                            child.kill("SIGTERM");
                        }
                        catch { }
                        scheduleSigkill();
                    }
                }, ABORT_SIGTERM_MS);
                termTimer.unref?.();
                target.abortTimers.push(termTimer);
            }
        }
        return { ok: true, job: toPublicJob(target) };
    }
    setAutopilotByRunOrJobId(runOrJobId, enabled) {
        if (enabled && this.options.autopilotAllowed === false) {
            return { ok: false, status: 403, error: "autopilot_blocked_by_governance" };
        }
        let target = this.jobs.get(runOrJobId);
        if (!target) {
            for (const job of this.jobs.values()) {
                if (isJobActive(job.status) && job.runId === runOrJobId) {
                    target = job;
                    break;
                }
            }
        }
        if (!target || !isJobActive(target.status) || target.status === "aborting" || !target.child) {
            return { ok: false, status: 409, error: "not_supervised" };
        }
        if (!target.child.connected) {
            return { ok: false, status: 409, error: "ipc_disconnected" };
        }
        try {
            target.child.send({ type: "autopilot", enabled });
        }
        catch {
            return { ok: false, status: 500, error: "ipc_send_failed" };
        }
        target.autopilot = enabled;
        return { ok: true, job: toPublicJob(target) };
    }
    async closeAll(graceMs = 3_000) {
        const activeChildren = [];
        for (const job of this.jobs.values()) {
            if (isJobActive(job.status) && job.child) {
                this.abortByRunOrJobId(job.jobId);
                activeChildren.push(job.child);
            }
        }
        if (activeChildren.length === 0)
            return;
        await Promise.race([
            Promise.all(activeChildren.map((c) => new Promise((resolve) => {
                if (c.exitCode !== null || c.signalCode !== null)
                    resolve();
                else
                    c.once("exit", () => resolve());
            }))),
            new Promise((resolve) => setTimeout(resolve, graceMs)),
        ]);
        for (const c of activeChildren) {
            if (c.exitCode === null && c.signalCode === null) {
                try {
                    c.kill("SIGKILL");
                }
                catch { }
            }
        }
    }
}
//# sourceMappingURL=supervisor.js.map