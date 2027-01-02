import { createHash, randomUUID } from "node:crypto";
import { constants, readFileSync, readlinkSync } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isLiveProcess } from "./file-lock.js";
import { redactSecretsInPayload, redactSecretsWithPatterns } from "./redact.js";
import { accumulateUsage, createEmptyUsageMetrics } from "./usage.js";
export const LIVE_SNAPSHOT_VERSION = 1;
const DEFAULT_DEBOUNCE_MS = 150;
const DEFAULT_HEARTBEAT_MS = 5_000;
const DEFAULT_STALE_MS = 25_000;
const MAX_SNAPSHOT_BYTES = 256 * 1024;
const MAX_NESTED_STAGES = 60;
const MAX_ARTIFACTS = 80;
const MAX_ACTIVITY_EVENTS = 48;
const MAX_ACTIVITY_PER_STAGE = 8;
const MAX_ACTIVITY_BYTES = 12 * 1024;
const MAX_ACTIVITY_LABEL_CHARS = 80;
const MAX_TASK_CHARS = 240;
const MAX_SUMMARY_CHARS = 280;
const MAX_ACTION_CHARS = 140;
const SAFE_RUN_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const SENSITIVE_PATH_RE = /(?:^|[/\\])(?:\.env(?:\.[^/\\]+)?|ui\.token|\.npmrc|\.netrc|\.pypirc|id_rsa(?:\.[^/\\]+)?|id_ed25519(?:\.[^/\\]+)?|.*(?:secret|token|credential|password|passwd|private[_-]?key).*|[^/\\]+\.(?:pem|key|p12|pfx|jks|kdbx))$/i;
const SAFE_SHELL_PREFIX_RE = /^(?:npm\s+(?:test|run\s+[a-zA-Z0-9:_-]{1,32}|ci|install)|npx\s+[a-zA-Z0-9@/_-]{1,32}(?:\s+run)?|pnpm\s+(?:test|run\s+[a-zA-Z0-9:_-]{1,32}|build|typecheck)|yarn\s+(?:test|build|typecheck|[a-zA-Z0-9:_-]{1,32})|git\s+(?:status|diff|log|branch|rev-parse|show)|(?:vitest|jest|tsc|eslint|prettier|pytest|mypy|ruff|cargo\s+(?:test|build|check|clippy)|go\s+(?:test|build|vet)|dotnet\s+(?:test|build)|mvn\s+(?:test|package)|gradle\s+(?:test|build)|make\s+[a-zA-Z0-9_-]{1,24}|node))/;
export const LOCAL_BOOT_ID = (() => {
    try {
        const raw = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
        return raw || undefined;
    }
    catch {
        return undefined;
    }
})();
export const LOCAL_MACHINE_ID = (() => {
    for (const candidate of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
        try {
            const raw = readFileSync(candidate, "utf8").trim();
            if (raw) {
                return `linux:${createHash("sha256").update(raw, "utf8").digest("hex").slice(0, 24)}`;
            }
        }
        catch {
            // tenta próximo
        }
    }
    return `host:${createHash("sha256").update(`${process.platform}:${os.hostname()}`, "utf8").digest("hex").slice(0, 24)}`;
})();
export const LOCAL_PID_SPACE = (() => {
    try {
        return `${readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()}/${readlinkSync("/proc/self/ns/pid")}`;
    }
    catch {
        return process.platform;
    }
})();
export function isProcessFromDeadMachineOrBoot(identity, env = {}) {
    const localHost = env.host ?? os.hostname();
    const localPidSpace = env.pidSpace ?? LOCAL_PID_SPACE;
    const localMachineId = env.machineId ?? LOCAL_MACHINE_ID;
    const localBootId = "bootId" in env ? env.bootId : LOCAL_BOOT_ID;
    const checkLive = env.isPidLive ?? isLiveProcess;
    if (identity.machineId && localMachineId && identity.machineId !== localMachineId) {
        return false;
    }
    if (identity.machineId &&
        localMachineId &&
        identity.machineId === localMachineId &&
        identity.bootId &&
        localBootId &&
        identity.bootId !== localBootId) {
        return true;
    }
    if (identity.host === localHost && identity.pidSpace === localPidSpace && !checkLive(identity.pid)) {
        return true;
    }
    return false;
}
// Preserva apenas identificadores estruturais/opacos indispensáveis (sem callPath bruto, sem branch,
// sem modelo e sem caminhos relativos). Chaves de sub-etapas são projetadas para IDs opacos (`sub-N:<stageId>`).
const LIVE_KEEP_FIELDS = {
    runId: true,
    instanceId: true,
    pidSpace: true,
    host: true,
    startedAt: true,
    updatedAt: true,
    heartbeatAt: true,
    workingDirectory: true,
    workflowId: true,
    complexity: true,
    runtimeName: true,
    sandboxKind: true,
    status: true,
    currentStageId: true,
    stages: {
        "*": {
            key: true,
            id: true,
            kind: true,
            status: true,
            agentId: true,
            startedAt: true,
            finishedAt: true,
            verdict: true,
            verdictTarget: true,
        },
    },
    pendingHuman: {
        requestId: true,
        kind: true,
        stageId: true,
        requestedAt: true,
    },
    blocker: {
        stageId: true,
    },
    usage: {
        aiCreditsStatus: true,
    },
    artifacts: {
        "*": {
            stageId: true,
        },
    },
    activity: {
        "*": {
            stageKey: true,
            kind: true,
            tool: true,
            status: true,
        },
    },
};
export function resolveLiveDir(homeDir = os.homedir()) {
    return path.join(path.resolve(homeDir), ".devx", "live");
}
function isSafeRunId(runId) {
    return SAFE_RUN_ID_RE.test(runId) && !runId.includes("..");
}
function liveSnapshotFilename(runId, instanceId) {
    return `${runId}--${instanceId}.json`;
}
function compactText(text, maxChars) {
    if (!text)
        return "";
    const single = text.replace(/\s+/g, " ").trim();
    if (single.length <= maxChars)
        return single;
    return `${single.slice(0, Math.max(0, maxChars - 1))}…`;
}
function rawStageKeyFor(stageId, callPath) {
    return callPath && callPath !== stageId ? callPath : stageId;
}
function callPathFramePrefix(callPath) {
    if (!callPath)
        return undefined;
    const slash = callPath.lastIndexOf("/");
    if (slash < 0)
        return undefined;
    return callPath.slice(0, slash + 1);
}
function isDirectChildInFrame(rawCallPath, framePrefix, stageId) {
    if (!rawCallPath || !rawCallPath.startsWith(framePrefix))
        return false;
    const tail = rawCallPath.slice(framePrefix.length);
    if (tail.includes("/"))
        return false;
    return tail === stageId || tail.startsWith(`${stageId}#`);
}
function isSafePosixDir(stat) {
    if (stat.isSymbolicLink() || !stat.isDirectory())
        return false;
    if (process.platform !== "win32") {
        const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
        if (uid !== undefined && stat.uid !== uid)
            return false;
        if ((stat.mode & 0o022) !== 0)
            return false;
    }
    return true;
}
async function ensureSafeLiveDir(liveDir) {
    await mkdir(liveDir, { recursive: true, mode: 0o700 });
    const stat = await lstat(liveDir);
    return isSafePosixDir(stat);
}
async function atomicWriteJson(filePath, content) {
    const dir = path.dirname(filePath);
    const tmpPath = path.join(dir, `.${path.basename(filePath)}.${randomUUID().slice(0, 12)}.tmp`);
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
    let created = false;
    try {
        const handle = await open(tmpPath, flags, 0o600);
        created = true;
        try {
            await handle.writeFile(content, "utf8");
        }
        finally {
            await handle.close();
        }
        for (let attempt = 0; attempt < 4; attempt++) {
            try {
                await rename(tmpPath, filePath);
                created = false;
                return;
            }
            catch (error) {
                const code = error.code;
                if (process.platform === "win32" && (code === "EPERM" || code === "EACCES") && attempt < 3) {
                    await new Promise((r) => setTimeout(r, 20 * (attempt + 1)));
                    continue;
                }
                throw error;
            }
        }
    }
    finally {
        if (created) {
            await rm(tmpPath, { force: true }).catch(() => { });
        }
    }
}
async function readRegularFileNoFollow(filePath, maxBytes) {
    try {
        const pre = await lstat(filePath);
        if (pre.isSymbolicLink() || !pre.isFile() || pre.size > maxBytes)
            return undefined;
    }
    catch {
        return undefined;
    }
    const flags = constants.O_RDONLY |
        (constants.O_NOFOLLOW ?? 0) |
        (process.platform !== "win32" ? (constants.O_NONBLOCK ?? 0) : 0);
    let handle;
    try {
        handle = await open(filePath, flags);
    }
    catch {
        return undefined;
    }
    try {
        const st = await handle.stat();
        if (!st.isFile() || st.size > maxBytes)
            return undefined;
        if (process.platform !== "win32") {
            if (st.nlink !== 1)
                return undefined;
            const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
            if (uid !== undefined && st.uid !== uid)
                return undefined;
            if ((st.mode & 0o022) !== 0)
                return undefined;
        }
        return await handle.readFile({ encoding: "utf8" });
    }
    finally {
        await handle.close();
    }
}
function fitSnapshotByteBudget(sanitized) {
    let body = JSON.stringify(sanitized) + "\n";
    if (Buffer.byteLength(body, "utf8") <= MAX_SNAPSHOT_BYTES)
        return body;
    // 0. Descarta primeiro o mini-feed de atividade (mantendo activitySeq)
    if (sanitized.activity && sanitized.activity.length > 0) {
        delete sanitized.activity;
        body = JSON.stringify(sanitized) + "\n";
        if (Buffer.byteLength(body, "utf8") <= MAX_SNAPSHOT_BYTES)
            return body;
    }
    // 1. Remove sub-etapas aninhadas
    const rootOnly = sanitized.stages.filter((s) => !s.isNested);
    const omittedNested = sanitized.stages.length - rootOnly.length;
    sanitized.stages = rootOnly;
    if (omittedNested > 0)
        sanitized.nestedStagesTruncated = (sanitized.nestedStagesTruncated ?? 0) + omittedNested;
    body = JSON.stringify(sanitized) + "\n";
    if (Buffer.byteLength(body, "utf8") <= MAX_SNAPSHOT_BYTES)
        return body;
    // 2. Reduz lista de artefatos
    if (sanitized.artifacts.length > 10) {
        sanitized.artifactsTruncated = (sanitized.artifactsTruncated ?? 0) + (sanitized.artifacts.length - 10);
        sanitized.artifacts = sanitized.artifacts.slice(0, 10);
        body = JSON.stringify(sanitized) + "\n";
        if (Buffer.byteLength(body, "utf8") <= MAX_SNAPSHOT_BYTES)
            return body;
    }
    // 3. Compacta textos de etapas
    for (const stage of sanitized.stages) {
        stage.title = compactText(stage.title, 48);
        if (stage.currentAction)
            stage.currentAction = compactText(stage.currentAction, 64);
        if (stage.error)
            stage.error = compactText(stage.error, 80);
    }
    body = JSON.stringify(sanitized) + "\n";
    if (Buffer.byteLength(body, "utf8") <= MAX_SNAPSHOT_BYTES)
        return body;
    // 4. Fallback mínimo garantido sob o limite de bytes
    const activeRoot = sanitized.stages.filter((s) => s.status === "running" || s.status === "awaiting_approval");
    const kept = activeRoot.length > 0 ? activeRoot.slice(0, 10) : sanitized.stages.slice(0, 10);
    const droppedStages = Math.max(0, sanitized.stages.length - kept.length);
    const minimal = {
        version: LIVE_SNAPSHOT_VERSION,
        runId: sanitized.runId,
        instanceId: sanitized.instanceId,
        pid: sanitized.pid,
        ...(sanitized.pidSpace ? { pidSpace: sanitized.pidSpace } : {}),
        host: sanitized.host,
        startedAt: sanitized.startedAt,
        updatedAt: sanitized.updatedAt,
        heartbeatAt: sanitized.heartbeatAt,
        workingDirectory: sanitized.workingDirectory,
        repoName: compactText(sanitized.repoName, 64),
        workflowId: sanitized.workflowId,
        workflowName: compactText(sanitized.workflowName, 64),
        task: compactText(sanitized.task, 120),
        complexity: sanitized.complexity,
        status: sanitized.status,
        ...(sanitized.currentStageId ? { currentStageId: sanitized.currentStageId } : {}),
        stages: kept,
        ...(droppedStages > 0 ? { stagesTruncated: (sanitized.stagesTruncated ?? 0) + droppedStages } : {}),
        ...(sanitized.nestedStagesTruncated ? { nestedStagesTruncated: sanitized.nestedStagesTruncated } : {}),
        ...(sanitized.artifactsTruncated ? { artifactsTruncated: sanitized.artifactsTruncated } : {}),
        ...(sanitized.pendingHuman ? { pendingHuman: sanitized.pendingHuman } : {}),
        ...(sanitized.blocker ? { blocker: sanitized.blocker } : {}),
        usage: sanitized.usage,
        artifacts: [],
        ...(sanitized.steeringEnabled ? { steeringEnabled: true } : {}),
        ...(sanitized.supervised ? { supervised: true } : {}),
        ...(sanitized.autopilotEnabled ? { autopilotEnabled: true } : {}),
        ...(sanitized.autopilotSupported ? { autopilotSupported: true } : {}),
        ...(sanitized.activitySeq !== undefined ? { activitySeq: sanitized.activitySeq } : {}),
    };
    let minimalBody = JSON.stringify(minimal) + "\n";
    if (Buffer.byteLength(minimalBody, "utf8") > MAX_SNAPSHOT_BYTES) {
        minimal.stages = kept.slice(0, 3).map((s) => ({
            key: s.key,
            id: s.id,
            title: compactText(s.title, 32),
            status: s.status,
            attempt: s.attempt,
        }));
        delete minimal.blocker;
        minimalBody = JSON.stringify(minimal) + "\n";
    }
    return minimalBody;
}
/**
 * Projeta eventos `HarnessEvent` em um arquivo JSON atômico isolado por instância em
 * `~/.devx/live/<runId>--<instanceId>.json`. Falhas de E/S nunca interferem na execução.
 */
export class LiveRunPublisher {
    liveDir;
    instanceId;
    workingDirectory;
    runtimeName;
    sandboxKind;
    extraRedactPatterns;
    redactText;
    debounceMs;
    heartbeatMs;
    snapshot;
    seededUsage;
    usage = createEmptyUsageMetrics();
    activeToolCallByStage = new Map();
    activeActivityByToolCall = new Map();
    pendingHumansByKey = new Map();
    rawToPublicStageKey = new Map();
    publicToRawCallPath = new Map();
    nestedStageSeq = 0;
    activitySeq = 0;
    debounceTimer;
    heartbeatTimer;
    dirty = false;
    writing;
    closed = false;
    worktreeBranch;
    steeringEnabled = false;
    supervised = false;
    autopilotEnabled = false;
    autopilotSupported = false;
    constructor(options) {
        this.liveDir = path.resolve(options.liveDir ?? resolveLiveDir(options.homeDir));
        this.instanceId = randomUUID();
        this.workingDirectory = path.resolve(options.workingDirectory);
        this.runtimeName = options.runtimeName;
        this.sandboxKind = options.sandboxKind;
        this.worktreeBranch = options.worktreeBranch;
        this.extraRedactPatterns = options.extraRedactPatterns;
        this.redactText = options.redactText;
        this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
        this.heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
    }
    get currentSnapshot() {
        return this.snapshot ? structuredClone(this.snapshot) : undefined;
    }
    get hasPendingHuman() {
        return this.pendingHumansByKey.size > 0 || Boolean(this.snapshot?.pendingHuman);
    }
    setSteeringEnabled(enabled) {
        this.steeringEnabled = enabled;
        if (this.snapshot) {
            if (enabled)
                this.snapshot.steeringEnabled = true;
            else
                delete this.snapshot.steeringEnabled;
            this.scheduleFlush(true);
        }
    }
    setSupervised(enabled) {
        this.supervised = enabled;
        if (this.snapshot) {
            if (enabled)
                this.snapshot.supervised = true;
            else
                delete this.snapshot.supervised;
            this.scheduleFlush(true);
        }
    }
    setAutopilotState(enabled, supported) {
        this.autopilotEnabled = enabled;
        if (supported !== undefined) {
            this.autopilotSupported = supported;
        }
        if (this.snapshot) {
            if (this.autopilotEnabled)
                this.snapshot.autopilotEnabled = true;
            else
                delete this.snapshot.autopilotEnabled;
            if (this.autopilotSupported)
                this.snapshot.autopilotSupported = true;
            else
                delete this.snapshot.autopilotSupported;
            this.scheduleFlush(true);
        }
    }
    get filePath() {
        const runId = this.snapshot?.runId;
        if (!runId || !isSafeRunId(runId))
            return undefined;
        return path.join(this.liveDir, liveSnapshotFilename(runId, this.instanceId));
    }
    setWorktreeBranch(branch) {
        this.worktreeBranch = branch;
        if (this.snapshot && branch) {
            this.snapshot.worktreeBranch = this.sanitizeCompact(branch, 160);
        }
    }
    seedUsage(usage) {
        if (!usage)
            return;
        this.seededUsage = structuredClone(usage);
        if (this.snapshot) {
            this.usage = structuredClone(usage);
            this.snapshot.usage = {
                aiCredits: this.usage.aiCredits,
                aiCreditsStatus: this.usage.aiCreditsStatus,
                calls: this.usage.calls,
                inputTokens: this.usage.inputTokens,
                outputTokens: this.usage.outputTokens,
            };
        }
    }
    syncPendingHumans() {
        if (!this.snapshot)
            return;
        const all = Array.from(this.pendingHumansByKey.values());
        this.snapshot.pendingHuman = all[0];
        this.snapshot.pendingHumans = all.length > 0 ? all : undefined;
    }
    setPendingHumanEntry(key, entry) {
        this.pendingHumansByKey.set(key, entry);
        this.syncPendingHumans();
    }
    deletePendingHumanEntry(key) {
        const deleted = this.pendingHumansByKey.delete(key);
        if (deleted)
            this.syncPendingHumans();
        return deleted;
    }
    deletePendingHumanByPredicate(predicate) {
        let deleted = false;
        for (const [k, v] of this.pendingHumansByKey) {
            if (predicate(v)) {
                this.pendingHumansByKey.delete(k);
                deleted = true;
            }
        }
        if (deleted)
            this.syncPendingHumans();
        return deleted;
    }
    setShellAuthPending(info) {
        if (this.closed || !this.snapshot)
            return;
        const now = new Date().toISOString();
        const program = this.sanitizeCompact(info.program, 60);
        this.setPendingHumanEntry(`shell_auth:${info.requestId}`, {
            requestId: info.requestId,
            kind: "shell_auth",
            stageId: info.stageId,
            stageTitle: this.sanitizeCompact(info.stageTitle, 120),
            summary: program ? `Autenticação solicitada por ${program}` : "Autenticação de shell solicitada",
            requestedAt: now,
        });
        this.snapshot.updatedAt = now;
        this.snapshot.heartbeatAt = now;
        this.scheduleFlush(true);
    }
    clearShellAuthPending(requestId) {
        if (this.closed || !this.snapshot)
            return;
        if (this.deletePendingHumanEntry(`shell_auth:${requestId}`)) {
            const now = new Date().toISOString();
            this.snapshot.updatedAt = now;
            this.snapshot.heartbeatAt = now;
            this.scheduleFlush(true);
        }
    }
    sanitizeText(text) {
        if (!text)
            return "";
        const custom = this.redactText ? this.redactText(text) : text;
        return redactSecretsWithPatterns(custom, this.extraRedactPatterns);
    }
    sanitizeCompact(text, maxChars) {
        return compactText(this.sanitizeText(text), maxChars);
    }
    classifyToolToken(toolName, mcpServer) {
        if (mcpServer)
            return "mcp";
        const lower = toolName.toLowerCase();
        if (/^(read|view|cat|get_file|read_file|open)/.test(lower))
            return "read";
        if (/^(edit|replace|patch|str_replace|apply_patch|multi_edit)/.test(lower))
            return "edit";
        if (/^(write|create|save)/.test(lower))
            return "write";
        if (/^(grep|rg|search|find|glob|list|ls|ripgrep)/.test(lower))
            return "search";
        if (/^(bash|shell|exec|run_command|terminal|powershell|cmd)/.test(lower))
            return "shell";
        if (/^(ask_user|elicit)/.test(lower))
            return "ask_user";
        const safe = lower.replace(/[^a-z0-9_-]/g, "").slice(0, 20);
        return safe || "tool";
    }
    sanitizeSafeRelativePath(rawPath) {
        if (!rawPath)
            return undefined;
        const trimmed = rawPath.trim();
        if (!trimmed)
            return undefined;
        let rel = trimmed;
        if (path.isAbsolute(trimmed)) {
            const computed = path.relative(this.workingDirectory, trimmed);
            if (!computed || computed.startsWith("..") || path.isAbsolute(computed))
                return undefined;
            rel = computed;
        }
        const normalized = rel.replace(/\\/g, "/").replace(/^\.\//, "");
        if (!normalized || normalized.startsWith("../") || normalized === "..")
            return undefined;
        if (SENSITIVE_PATH_RE.test(normalized))
            return undefined;
        const redacted = this.sanitizeCompact(normalized, MAX_ACTIVITY_LABEL_CHARS);
        if (!redacted || redacted.includes("[REDACTED"))
            return undefined;
        return redacted;
    }
    buildSafeShellLabel(command) {
        if (!command)
            return undefined;
        const sanitized = this.sanitizeText(command).replace(/\s+/g, " ").trim();
        if (!sanitized || sanitized.includes("[REDACTED"))
            return undefined;
        // Ignora pipelines/encadeamentos complexos ou qualquer segmento com atribuições (ex.: TOKEN=abc)
        const firstSegment = sanitized.split(/[;&|]/)[0]?.trim() ?? "";
        if (!firstSegment || /[=]/.test(firstSegment)) {
            return undefined;
        }
        const matched = SAFE_SHELL_PREFIX_RE.exec(firstSegment);
        if (matched) {
            return compactText(matched[0], MAX_ACTIVITY_LABEL_CHARS);
        }
        const bin = firstSegment.split(/\s+/)[0]?.replace(/[^a-zA-Z0-9._-]/g, "");
        return bin && bin.length <= 24 ? bin : undefined;
    }
    buildSafeToolActivityLabel(toolToken, event) {
        if (event.mcpServer) {
            const safeServer = event.mcpServer.replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 32);
            const safeTool = event.toolName.replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 32);
            return safeServer && safeTool ? `${safeServer}/${safeTool}` : undefined;
        }
        if (toolToken === "shell") {
            return this.buildSafeShellLabel(event.displayCommand);
        }
        const argsObj = event.args && typeof event.args === "object" && !Array.isArray(event.args)
            ? event.args
            : undefined;
        const candidatePath = typeof argsObj?.path === "string"
            ? argsObj.path
            : typeof argsObj?.filePath === "string"
                ? argsObj.filePath
                : typeof argsObj?.file === "string"
                    ? argsObj.file
                    : undefined;
        if (candidatePath) {
            const safeRel = this.sanitizeSafeRelativePath(candidatePath);
            if (safeRel)
                return safeRel;
        }
        return undefined;
    }
    enforceActivityBudget() {
        if (!this.snapshot?.activity)
            return;
        const list = this.snapshot.activity;
        // 1. Limite por etapa (mantém os mais recentes de cada stageKey)
        const countByStage = new Map();
        const keptRev = [];
        for (let i = list.length - 1; i >= 0; i--) {
            const entry = list[i];
            const c = countByStage.get(entry.stageKey) ?? 0;
            if (c >= MAX_ACTIVITY_PER_STAGE)
                continue;
            countByStage.set(entry.stageKey, c + 1);
            keptRev.push(entry);
        }
        keptRev.reverse();
        // 2. Limite global de 48 itens
        while (keptRev.length > MAX_ACTIVITY_EVENTS) {
            keptRev.shift();
        }
        // 3. Limite estrito de 12 KiB em UTF-8
        while (keptRev.length > 0 && Buffer.byteLength(JSON.stringify(keptRev), "utf8") > MAX_ACTIVITY_BYTES) {
            keptRev.shift();
        }
        this.snapshot.activity = keptRev;
    }
    pushActivity(entry) {
        if (!this.snapshot)
            return 0;
        const seq = ++this.activitySeq;
        this.snapshot.activitySeq = seq;
        this.snapshot.activity ??= [];
        const safeLabel = entry.label ? this.sanitizeCompact(entry.label, MAX_ACTIVITY_LABEL_CHARS) : undefined;
        this.snapshot.activity.push({
            seq,
            at: entry.at,
            stageKey: entry.stageKey,
            ...(entry.attempt !== undefined ? { attempt: entry.attempt } : {}),
            kind: entry.kind,
            tool: entry.tool,
            status: entry.status,
            ...(safeLabel ? { label: safeLabel } : {}),
        });
        this.enforceActivityBudget();
        return seq;
    }
    summarizeToolAction(toolToken, safeLabel) {
        if (safeLabel) {
            return compactText(`${toolToken}: ${safeLabel}`, MAX_ACTION_CHARS);
        }
        return compactText(toolToken, MAX_ACTION_CHARS);
    }
    resolvePublicStageKey(stageId, callPath) {
        const rawKey = rawStageKeyFor(stageId, callPath);
        if (!callPath || callPath === stageId) {
            this.rawToPublicStageKey.set(rawKey, stageId);
            return stageId;
        }
        const existing = this.rawToPublicStageKey.get(rawKey);
        if (existing)
            return existing;
        const opaque = `sub-${++this.nestedStageSeq}:${stageId}`;
        this.rawToPublicStageKey.set(rawKey, opaque);
        this.publicToRawCallPath.set(opaque, callPath);
        return opaque;
    }
    onEvent(event) {
        if (this.closed)
            return;
        const now = event.timestamp || new Date().toISOString();
        switch (event.type) {
            case "workflow.started": {
                if (!isSafeRunId(event.runId))
                    return;
                this.usage = this.seededUsage ? structuredClone(this.seededUsage) : createEmptyUsageMetrics();
                this.activeToolCallByStage.clear();
                this.activeActivityByToolCall.clear();
                this.rawToPublicStageKey.clear();
                this.publicToRawCallPath.clear();
                this.nestedStageSeq = 0;
                this.activitySeq = 0;
                const cwd = path.resolve(event.workingDirectory ?? this.workingDirectory);
                const branch = event.worktree?.branch ?? this.worktreeBranch;
                const initialStatuses = event.initialStageStatuses ?? {};
                for (const stage of event.stages) {
                    this.rawToPublicStageKey.set(stage.id, stage.id);
                }
                this.snapshot = {
                    version: LIVE_SNAPSHOT_VERSION,
                    runId: event.runId,
                    instanceId: this.instanceId,
                    pid: process.pid,
                    pidSpace: LOCAL_PID_SPACE,
                    host: os.hostname(),
                    startedAt: now,
                    updatedAt: now,
                    heartbeatAt: now,
                    workingDirectory: cwd,
                    repoName: this.sanitizeCompact(path.basename(cwd) || cwd, 120),
                    workflowId: event.workflowId,
                    workflowName: this.sanitizeCompact(event.workflowName, 140),
                    task: this.sanitizeCompact(event.task, MAX_TASK_CHARS),
                    complexity: event.complexity,
                    ...(event.runtimeName ?? this.runtimeName ? { runtimeName: event.runtimeName ?? this.runtimeName } : {}),
                    ...(event.sandboxKind ?? this.sandboxKind ? { sandboxKind: event.sandboxKind ?? this.sandboxKind } : {}),
                    ...(branch ? { worktreeBranch: this.sanitizeCompact(branch, 160) } : {}),
                    status: "running",
                    stages: event.stages.map((stage) => ({
                        key: stage.id,
                        id: stage.id,
                        title: this.sanitizeCompact(stage.title, 120),
                        ...(stage.kind ? { kind: stage.kind } : {}),
                        status: initialStatuses[stage.id] ?? "pending",
                        attempt: 0,
                        agentId: stage.agent,
                    })),
                    usage: {
                        aiCredits: this.usage.aiCredits,
                        aiCreditsStatus: this.usage.aiCreditsStatus,
                        calls: this.usage.calls,
                        inputTokens: this.usage.inputTokens,
                        outputTokens: this.usage.outputTokens,
                    },
                    ...(this.steeringEnabled ? { steeringEnabled: true } : {}),
                    ...(this.supervised ? { supervised: true } : {}),
                    ...(this.autopilotEnabled ? { autopilotEnabled: true } : {}),
                    ...(this.autopilotSupported ? { autopilotSupported: true } : {}),
                    artifacts: [],
                };
                this.startHeartbeat();
                this.scheduleFlush(true);
                break;
            }
            case "stage.started": {
                if (!this.snapshot)
                    return;
                const publicKey = this.resolvePublicStageKey(event.stageId, event.callPath);
                const stage = this.ensureStage(publicKey, event.stageId, event.stageTitle, event.callPath);
                stage.title = this.sanitizeCompact(event.stageTitle, 120);
                if (event.stageKind)
                    stage.kind = event.stageKind;
                stage.status = "running";
                stage.attempt = event.attempt;
                stage.agentId = event.agentId;
                stage.model = event.model ? this.sanitizeCompact(event.model, 100) : undefined;
                stage.startedAt = now;
                stage.finishedAt = undefined;
                stage.durationMs = undefined;
                stage.verdict = undefined;
                stage.verdictTarget = undefined;
                stage.contextPercent = undefined;
                stage.error = undefined;
                stage.currentAction = undefined;
                this.activeToolCallByStage.delete(publicKey);
                this.snapshot.currentStageId = publicKey;
                this.snapshot.status = "running";
                this.pushActivity({
                    at: now,
                    stageKey: publicKey,
                    attempt: event.attempt,
                    kind: "stage",
                    tool: event.stageKind ?? "stage",
                    status: "started",
                    label: event.stageTitle,
                });
                this.snapshot.updatedAt = now;
                this.snapshot.heartbeatAt = now;
                this.scheduleFlush(true);
                break;
            }
            case "tool.started": {
                if (!this.snapshot)
                    return;
                const stage = this.findStage(event.stageId, event.callPath);
                if (!stage)
                    return;
                const toolToken = this.classifyToolToken(event.toolName, event.mcpServer);
                const label = this.buildSafeToolActivityLabel(toolToken, event);
                stage.currentAction = this.summarizeToolAction(toolToken, label);
                this.activeToolCallByStage.set(stage.key, event.toolCallId);
                const seq = this.pushActivity({
                    at: now,
                    stageKey: stage.key,
                    attempt: stage.attempt || undefined,
                    kind: "tool",
                    tool: toolToken,
                    status: "started",
                    label,
                });
                this.activeActivityByToolCall.set(event.toolCallId, seq);
                this.snapshot.updatedAt = now;
                this.snapshot.heartbeatAt = now;
                this.scheduleFlush(false);
                break;
            }
            case "tool.completed": {
                if (!this.snapshot)
                    return;
                const stage = this.findStage(event.stageId, event.callPath);
                if (!stage)
                    return;
                if (this.activeToolCallByStage.get(stage.key) === event.toolCallId) {
                    this.activeToolCallByStage.delete(stage.key);
                    stage.currentAction = undefined;
                }
                const toolToken = this.classifyToolToken(event.toolName);
                const editedPath = event.fileEdits?.length
                    ? this.sanitizeSafeRelativePath(event.fileEdits[0]?.path)
                    : undefined;
                const startedSeq = this.activeActivityByToolCall.get(event.toolCallId);
                this.activeActivityByToolCall.delete(event.toolCallId);
                const existing = startedSeq !== undefined
                    ? this.snapshot.activity?.find((a) => a.seq === startedSeq)
                    : undefined;
                if (existing) {
                    existing.status = event.success ? "completed" : "failed";
                    existing.at = now;
                    if (!existing.label && editedPath)
                        existing.label = editedPath;
                    this.snapshot.activitySeq = ++this.activitySeq;
                    this.enforceActivityBudget();
                }
                else {
                    this.pushActivity({
                        at: now,
                        stageKey: stage.key,
                        attempt: stage.attempt || undefined,
                        kind: "tool",
                        tool: toolToken,
                        status: event.success ? "completed" : "failed",
                        label: editedPath,
                    });
                }
                this.snapshot.updatedAt = now;
                this.snapshot.heartbeatAt = now;
                this.scheduleFlush(false);
                break;
            }
            case "subagent.started": {
                if (!this.snapshot)
                    return;
                const stage = this.findStage(event.stageId, event.callPath);
                if (!stage)
                    return;
                stage.currentAction = this.sanitizeCompact(`subagente: ${event.displayName || event.agentName}`, MAX_ACTION_CHARS);
                this.pushActivity({
                    at: now,
                    stageKey: stage.key,
                    attempt: stage.attempt || undefined,
                    kind: "subagent",
                    tool: "subagent",
                    status: "started",
                    label: event.displayName || event.agentName,
                });
                this.snapshot.updatedAt = now;
                this.snapshot.heartbeatAt = now;
                this.scheduleFlush(false);
                break;
            }
            case "subagent.completed": {
                if (!this.snapshot)
                    return;
                const stage = this.findStage(event.stageId, event.callPath);
                if (!stage)
                    return;
                stage.currentAction = undefined;
                this.pushActivity({
                    at: now,
                    stageKey: stage.key,
                    attempt: stage.attempt || undefined,
                    kind: "subagent",
                    tool: "subagent",
                    status: event.success ? "completed" : "failed",
                    label: event.agentName,
                });
                this.snapshot.updatedAt = now;
                this.snapshot.heartbeatAt = now;
                this.scheduleFlush(false);
                break;
            }
            case "context.updated": {
                if (!this.snapshot)
                    return;
                const stage = this.findStage(event.stageId, event.callPath);
                if (!stage)
                    return;
                if (event.tokenLimit > 0) {
                    stage.contextPercent = Math.min(100, Math.max(0, Math.round((event.currentTokens / event.tokenLimit) * 100)));
                    this.snapshot.updatedAt = now;
                    this.snapshot.heartbeatAt = now;
                    this.scheduleFlush(false);
                }
                break;
            }
            case "gate.requested": {
                if (!this.snapshot)
                    return;
                const cp = event.callPath ?? event.request.callPath;
                const publicKey = this.resolvePublicStageKey(event.request.stageId, cp);
                const stage = this.findStage(event.request.stageId, cp);
                if (stage) {
                    stage.status = "awaiting_approval";
                    stage.currentAction = undefined;
                }
                this.snapshot.status = "awaiting_approval";
                const gateKey = `gate:${publicKey}:${event.request.attempt}`;
                this.setPendingHumanEntry(gateKey, {
                    requestId: `gate-${publicKey}-${event.request.attempt}`,
                    kind: "gate",
                    stageId: event.request.stageId,
                    stageTitle: this.sanitizeCompact(event.request.stageTitle, 120),
                    summary: this.sanitizeCompact(event.request.summary, MAX_SUMMARY_CHARS),
                    ...(event.request.allowSkip !== undefined ? { allowSkip: event.request.allowSkip } : {}),
                    requestedAt: now,
                });
                this.pushActivity({
                    at: now,
                    stageKey: publicKey,
                    attempt: event.request.attempt,
                    kind: "gate",
                    tool: "gate",
                    status: "started",
                    label: event.request.stageTitle,
                });
                this.snapshot.updatedAt = now;
                this.snapshot.heartbeatAt = now;
                this.scheduleFlush(true);
                break;
            }
            case "gate.resolved": {
                if (!this.snapshot)
                    return;
                const publicKey = this.resolvePublicStageKey(event.stageId, event.callPath);
                const prefix = `gate:${publicKey}:`;
                let removed = false;
                for (const key of Array.from(this.pendingHumansByKey.keys())) {
                    if (key.startsWith(prefix)) {
                        this.pendingHumansByKey.delete(key);
                        removed = true;
                    }
                }
                if (removed) {
                    this.syncPendingHumans();
                }
                else {
                    this.deletePendingHumanByPredicate((entry) => entry.kind === "gate" && entry.stageId === event.stageId);
                }
                if (this.snapshot.status === "awaiting_approval" && !this.snapshot.pendingHumans?.some((p) => p.kind === "gate")) {
                    this.snapshot.status = "running";
                }
                this.pushActivity({
                    at: now,
                    stageKey: publicKey,
                    kind: "gate",
                    tool: "gate",
                    status: event.decision.action === "abort" ? "failed" : "completed",
                    label: `gate: ${event.decision.action}`,
                });
                this.snapshot.updatedAt = now;
                this.snapshot.heartbeatAt = now;
                this.scheduleFlush(true);
                break;
            }
            case "human.intervention": {
                if (!this.snapshot)
                    return;
                const stageKey = event.stageId
                    ? this.resolvePublicStageKey(event.stageId)
                    : (this.snapshot.currentStageId ?? "workflow");
                this.pushActivity({
                    at: now,
                    stageKey,
                    kind: "intervention",
                    tool: "steer",
                    status: event.delivery === "immediate" ? "immediate" : "queued",
                    label: event.delivery === "immediate" ? "Orientação entregue ao vivo" : "Orientação enfileirada",
                });
                this.snapshot.updatedAt = now;
                this.snapshot.heartbeatAt = now;
                this.scheduleFlush(true);
                break;
            }
            case "user_input.requested": {
                if (!this.snapshot)
                    return;
                this.setPendingHumanEntry(`ask_user:${event.request.id}`, {
                    requestId: event.request.id,
                    kind: "ask_user",
                    stageId: event.request.stageId,
                    stageTitle: this.sanitizeCompact(event.request.stageTitle, 120),
                    summary: this.sanitizeCompact(event.request.question, MAX_SUMMARY_CHARS),
                    ...(event.request.choices?.length
                        ? { choices: event.request.choices.slice(0, 10).map((c) => this.sanitizeCompact(c, 120)) }
                        : {}),
                    requestedAt: now,
                });
                this.snapshot.updatedAt = now;
                this.snapshot.heartbeatAt = now;
                this.scheduleFlush(true);
                break;
            }
            case "elicitation.requested": {
                if (!this.snapshot)
                    return;
                this.setPendingHumanEntry(`elicitation:${event.request.id}`, {
                    requestId: event.request.id,
                    kind: "elicitation",
                    stageId: event.request.stageId,
                    stageTitle: this.sanitizeCompact(event.request.stageTitle, 120),
                    summary: this.sanitizeCompact(event.request.message, MAX_SUMMARY_CHARS),
                    requestedAt: now,
                });
                this.snapshot.updatedAt = now;
                this.snapshot.heartbeatAt = now;
                this.scheduleFlush(true);
                break;
            }
            case "user_input.resolved": {
                if (!this.snapshot)
                    return;
                const removedById = this.deletePendingHumanEntry(`ask_user:${event.record.id}`) ||
                    this.deletePendingHumanEntry(`elicitation:${event.record.id}`);
                if (!removedById) {
                    this.deletePendingHumanByPredicate((entry) => (entry.kind === "ask_user" || entry.kind === "elicitation") && entry.stageId === event.stageId);
                }
                this.snapshot.updatedAt = now;
                this.snapshot.heartbeatAt = now;
                this.scheduleFlush(true);
                break;
            }
            case "permission.requested": {
                if (!this.snapshot)
                    return;
                this.setPendingHumanEntry(`permission:${event.request.id}`, {
                    requestId: event.request.id,
                    kind: "permission",
                    stageId: event.request.stageId,
                    stageTitle: this.sanitizeCompact(event.request.stageTitle, 120),
                    summary: this.sanitizeCompact(event.request.summary, MAX_SUMMARY_CHARS),
                    requestedAt: now,
                });
                this.snapshot.updatedAt = now;
                this.snapshot.heartbeatAt = now;
                this.scheduleFlush(true);
                break;
            }
            case "permission.resolved": {
                if (!this.snapshot)
                    return;
                // Quando o evento possui ID conhecido (inclusive decisões automáticas paralelas sem prompt pendente),
                // só remove o prompt com aquele ID exato — nunca limpa outras permissões pendentes do mesmo estágio.
                const removed = event.record?.id
                    ? this.deletePendingHumanEntry(`permission:${event.record.id}`)
                    : this.deletePendingHumanByPredicate((entry) => entry.kind === "permission" && entry.stageId === event.stageId);
                if (removed) {
                    this.snapshot.updatedAt = now;
                    this.snapshot.heartbeatAt = now;
                    this.scheduleFlush(true);
                }
                break;
            }
            case "usage.recorded": {
                if (!this.snapshot)
                    return;
                this.usage = accumulateUsage(this.usage, event);
                this.snapshot.usage = {
                    aiCredits: this.usage.aiCredits,
                    aiCreditsStatus: this.usage.aiCreditsStatus,
                    calls: this.usage.calls,
                    inputTokens: this.usage.inputTokens,
                    outputTokens: this.usage.outputTokens,
                };
                this.snapshot.updatedAt = now;
                this.snapshot.heartbeatAt = now;
                this.scheduleFlush(false);
                break;
            }
            case "artifact.saved": {
                if (!this.snapshot)
                    return;
                const safeKey = this.sanitizeCompact(event.key, 128);
                const idx = this.snapshot.artifacts.findIndex((a) => a.key === safeKey);
                const entry = {
                    key: safeKey,
                    ...(event.relativePath ? { relativePath: this.sanitizeCompact(event.relativePath, 200) } : {}),
                    ...(event.stageId ? { stageId: event.stageId } : {}),
                };
                if (idx >= 0) {
                    this.snapshot.artifacts[idx] = entry;
                }
                else if (this.snapshot.artifacts.length < MAX_ARTIFACTS) {
                    this.snapshot.artifacts.push(entry);
                }
                else {
                    this.snapshot.artifactsTruncated = (this.snapshot.artifactsTruncated ?? 0) + 1;
                }
                this.snapshot.updatedAt = now;
                this.snapshot.heartbeatAt = now;
                this.scheduleFlush(false);
                break;
            }
            case "stage.completed": {
                if (!this.snapshot)
                    return;
                const r = event.result;
                const callPath = event.callPath ?? r.callPath;
                const publicKey = this.resolvePublicStageKey(r.stageId, callPath);
                const stage = this.ensureStage(publicKey, r.stageId, r.stageId, callPath);
                stage.status =
                    r.status === "passed"
                        ? "completed"
                        : r.status === "blocked"
                            ? "blocked"
                            : r.status === "skipped"
                                ? "skipped"
                                : "failed";
                stage.attempt = r.attempt;
                stage.durationMs = r.durationMs;
                stage.finishedAt = now;
                stage.currentAction = undefined;
                if (r.verdict)
                    stage.verdict = r.verdict;
                if (r.verdictTarget)
                    stage.verdictTarget = r.verdictTarget;
                if (r.error)
                    stage.error = this.sanitizeCompact(r.error, MAX_SUMMARY_CHARS);
                this.activeToolCallByStage.delete(stage.key);
                this.pushActivity({
                    at: now,
                    stageKey: stage.key,
                    attempt: r.attempt,
                    kind: "stage",
                    tool: stage.kind ?? "stage",
                    status: r.status === "passed"
                        ? "completed"
                        : r.status === "blocked"
                            ? "blocked"
                            : r.status === "skipped"
                                ? "skipped"
                                : "failed",
                    label: r.verdict ? `${stage.id} · ${r.verdict}` : stage.id,
                });
                if (this.snapshot.pendingHuman?.stageId === r.stageId) {
                    this.snapshot.pendingHuman = undefined;
                }
                if (event.transition?.statuses) {
                    const framePrefix = callPathFramePrefix(callPath);
                    for (const [stageId, nextStatus] of Object.entries(event.transition.statuses)) {
                        if (!framePrefix) {
                            const target = this.snapshot.stages.find((s) => !s.isNested && s.id === stageId);
                            if (target)
                                target.status = nextStatus;
                        }
                        else {
                            // Localiza a tentativa mais recente da etapa dentro do mesmo frame de callPath (ex.: frame/plan#1).
                            for (let i = this.snapshot.stages.length - 1; i >= 0; i--) {
                                const candidate = this.snapshot.stages[i];
                                if (!candidate.isNested || candidate.id !== stageId)
                                    continue;
                                const rawCp = this.publicToRawCallPath.get(candidate.key);
                                if (isDirectChildInFrame(rawCp, framePrefix, stageId)) {
                                    candidate.status = nextStatus;
                                    break;
                                }
                            }
                        }
                    }
                }
                this.snapshot.updatedAt = now;
                this.snapshot.heartbeatAt = now;
                this.scheduleFlush(true);
                break;
            }
            case "workflow.completed": {
                if (!this.snapshot)
                    return;
                this.snapshot.status = event.state.status;
                this.snapshot.pendingHuman = undefined;
                if (event.state.blocker) {
                    this.snapshot.blocker = {
                        ...(event.state.blocker.stageId ? { stageId: event.state.blocker.stageId } : {}),
                        reason: this.sanitizeCompact(event.state.blocker.reason, MAX_SUMMARY_CHARS),
                        ...(event.state.blocker.actionRequired
                            ? { actionRequired: this.sanitizeCompact(event.state.blocker.actionRequired, MAX_SUMMARY_CHARS) }
                            : {}),
                    };
                }
                this.snapshot.updatedAt = now;
                this.snapshot.heartbeatAt = now;
                break;
            }
            default:
                break;
        }
    }
    findStage(stageId, callPath) {
        if (!this.snapshot)
            return undefined;
        const rawKey = rawStageKeyFor(stageId, callPath);
        const publicKey = this.rawToPublicStageKey.get(rawKey) ?? stageId;
        return this.snapshot.stages.find((s) => s.key === publicKey) ?? this.snapshot.stages.find((s) => !s.isNested && s.id === stageId);
    }
    ensureStage(publicKey, stageId, stageTitle, callPath) {
        const existing = this.snapshot.stages.find((s) => s.key === publicKey);
        if (existing)
            return existing;
        const isNested = Boolean(callPath && callPath !== stageId);
        const sanitizedCallPath = callPath ? this.sanitizeCompact(callPath.replace(/item\[[^\]]+\]/g, "item[…]"), 160) : undefined;
        const created = {
            key: publicKey,
            id: stageId,
            title: this.sanitizeCompact(stageTitle, 120),
            status: "pending",
            attempt: 0,
            ...(sanitizedCallPath ? { callPath: sanitizedCallPath } : {}),
            ...(isNested ? { isNested: true } : {}),
        };
        this.snapshot.stages.push(created);
        if (isNested) {
            this.trimNestedStages();
        }
        return created;
    }
    trimNestedStages() {
        if (!this.snapshot)
            return;
        const nestedIndices = [];
        for (let i = 0; i < this.snapshot.stages.length; i++) {
            if (this.snapshot.stages[i].isNested)
                nestedIndices.push(i);
        }
        if (nestedIndices.length <= MAX_NESTED_STAGES)
            return;
        const excess = nestedIndices.length - MAX_NESTED_STAGES;
        const dropSet = new Set();
        for (const idx of nestedIndices) {
            if (dropSet.size >= excess)
                break;
            const st = this.snapshot.stages[idx];
            if (st.status !== "running" && st.status !== "awaiting_approval") {
                dropSet.add(idx);
            }
        }
        if (dropSet.size > 0) {
            for (const idx of dropSet) {
                const dropped = this.snapshot.stages[idx];
                this.publicToRawCallPath.delete(dropped.key);
            }
            this.snapshot.stages = this.snapshot.stages.filter((_, i) => !dropSet.has(i));
            this.snapshot.nestedStagesTruncated = (this.snapshot.nestedStagesTruncated ?? 0) + dropSet.size;
        }
    }
    startHeartbeat() {
        this.stopHeartbeat();
        if (this.heartbeatMs <= 0)
            return;
        this.heartbeatTimer = setInterval(() => {
            if (this.closed || !this.snapshot)
                return;
            this.snapshot.heartbeatAt = new Date().toISOString();
            this.scheduleFlush(true);
        }, this.heartbeatMs);
        this.heartbeatTimer.unref?.();
    }
    stopHeartbeat() {
        if (this.heartbeatTimer) {
            clearInterval(this.heartbeatTimer);
            this.heartbeatTimer = undefined;
        }
    }
    scheduleFlush(immediate) {
        if (this.closed || !this.snapshot)
            return;
        if (immediate) {
            if (this.debounceTimer) {
                clearTimeout(this.debounceTimer);
                this.debounceTimer = undefined;
            }
            this.enqueueWrite();
            return;
        }
        if (this.debounceTimer)
            return;
        this.debounceTimer = setTimeout(() => {
            this.debounceTimer = undefined;
            this.enqueueWrite();
        }, this.debounceMs);
        this.debounceTimer.unref?.();
    }
    enqueueWrite() {
        if (this.closed || !this.snapshot)
            return;
        this.dirty = true;
        if (this.writing)
            return;
        this.writing = this.drainWrites().finally(() => {
            this.writing = undefined;
        });
    }
    async drainWrites() {
        while (!this.closed && this.dirty && this.snapshot) {
            this.dirty = false;
            const raw = structuredClone(this.snapshot);
            const sanitized = redactSecretsInPayload(raw, LIVE_KEEP_FIELDS, this.extraRedactPatterns, this.redactText);
            const filePath = path.join(this.liveDir, liveSnapshotFilename(sanitized.runId, sanitized.instanceId));
            const body = fitSnapshotByteBudget(sanitized);
            try {
                if (!(await ensureSafeLiveDir(this.liveDir)))
                    return;
                if (this.closed)
                    return;
                await atomicWriteJson(filePath, body);
            }
            catch {
                // Telemetria live nunca interrompe a execução do workflow.
            }
        }
    }
    async flush() {
        if (this.debounceTimer) {
            clearTimeout(this.debounceTimer);
            this.debounceTimer = undefined;
            this.enqueueWrite();
        }
        while (this.writing) {
            await this.writing;
        }
    }
    async close() {
        if (this.closed)
            return;
        this.closed = true;
        this.dirty = false;
        this.stopHeartbeat();
        if (this.debounceTimer) {
            clearTimeout(this.debounceTimer);
            this.debounceTimer = undefined;
        }
        while (this.writing) {
            await this.writing;
        }
        const targetPath = this.filePath;
        if (!targetPath)
            return;
        await rm(targetPath, { force: true }).catch(() => { });
    }
}
export function isValidLiveSnapshot(value) {
    if (!value || typeof value !== "object" || Array.isArray(value))
        return false;
    const obj = value;
    return (obj.version === LIVE_SNAPSHOT_VERSION &&
        typeof obj.runId === "string" &&
        isSafeRunId(obj.runId) &&
        typeof obj.instanceId === "string" &&
        obj.instanceId.length > 0 &&
        typeof obj.pid === "number" &&
        Number.isSafeInteger(obj.pid) &&
        obj.pid > 0 &&
        typeof obj.host === "string" &&
        typeof obj.heartbeatAt === "string" &&
        typeof obj.workingDirectory === "string" &&
        typeof obj.workflowId === "string" &&
        Array.isArray(obj.stages));
}
export class LiveRunReader {
    liveDir;
    staleMs;
    pruneStale;
    constructor(options = {}) {
        this.liveDir = path.resolve(options.liveDir ?? resolveLiveDir(options.homeDir));
        this.staleMs = options.staleMs ?? DEFAULT_STALE_MS;
        this.pruneStale = options.pruneStale ?? false;
    }
    async listActive(nowMs = Date.now()) {
        let dirStat;
        try {
            dirStat = await lstat(this.liveDir);
        }
        catch {
            return [];
        }
        if (!isSafePosixDir(dirStat))
            return [];
        let entries;
        try {
            entries = await readdir(this.liveDir, { withFileTypes: true });
        }
        catch {
            return [];
        }
        const localHost = os.hostname();
        const byRunId = new Map();
        for (const entry of entries) {
            if (!entry.isFile() || !entry.name.endsWith(".json") || entry.name.startsWith("."))
                continue;
            const filePath = path.join(this.liveDir, entry.name);
            try {
                const raw = await readRegularFileNoFollow(filePath, MAX_SNAPSHOT_BYTES);
                if (!raw)
                    continue;
                const parsed = JSON.parse(raw);
                if (!isValidLiveSnapshot(parsed))
                    continue;
                const heartbeatMs = Date.parse(parsed.heartbeatAt);
                const isStale = !Number.isFinite(heartbeatMs) || nowMs - heartbeatMs > this.staleMs;
                // Só consulta PID local quando host E namespace de PID coincidem (evita falso-positivo entre contêineres).
                const samePidSpace = parsed.pidSpace === LOCAL_PID_SPACE && parsed.host === localHost;
                const isDeadLocal = samePidSpace && !isLiveProcess(parsed.pid);
                if (isStale || isDeadLocal) {
                    if (this.pruneStale) {
                        await rm(filePath, { force: true }).catch(() => { });
                    }
                    continue;
                }
                const existing = byRunId.get(parsed.runId);
                if (!existing || Date.parse(parsed.updatedAt) >= Date.parse(existing.updatedAt)) {
                    byRunId.set(parsed.runId, parsed);
                }
            }
            catch {
                // Arquivo sendo renomeado ou corrompido: ignora silenciosamente nesta leitura.
            }
        }
        const active = Array.from(byRunId.values());
        active.sort((a, b) => {
            const aHuman = a.pendingHuman ? 1 : 0;
            const bHuman = b.pendingHuman ? 1 : 0;
            if (aHuman !== bHuman)
                return bHuman - aHuman;
            return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
        });
        return active;
    }
    async getActive(runId, nowMs = Date.now()) {
        if (!isSafeRunId(runId))
            return undefined;
        const all = await this.listActive(nowMs);
        return all.find((item) => item.runId === runId);
    }
}
//# sourceMappingURL=live-state.js.map