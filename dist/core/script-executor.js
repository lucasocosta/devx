import { spawn } from "node:child_process";
import path from "node:path";
import { assertRegularFileUnderRoot } from "./artifacts.js";
import { isLiveProcess } from "./file-lock.js";
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_OUTPUT_BYTES = 256 * 1024;
const KILL_GRACE_MS = 500;
const SAFE_BASE_ENV_KEYS = new Set([
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TMPDIR",
    "TEMP",
    "TMP",
    "TZ",
    // Windows essentials
    "SYSTEMROOT",
    "COMSPEC",
    "PATHEXT",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
    "APPDATA",
    "LOCALAPPDATA",
    "WINDIR",
    "NUMBER_OF_PROCESSORS",
    "OS",
    "PROGRAMDATA",
    "PROGRAMFILES",
    "PROGRAMFILES(X86)",
    "PROGRAMW6432",
    "SYSTEMDRIVE",
]);
const BLOCKED_INJECTION_ENV_KEYS = new Set([
    "NODE_OPTIONS",
    "NODE_PATH",
    "PYTHONPATH",
    "PYTHONSTARTUP",
    "BASH_ENV",
    "ENV",
    "LD_PRELOAD",
    "LD_LIBRARY_PATH",
    "DYLD_INSERT_LIBRARIES",
    "DYLD_LIBRARY_PATH",
]);
function nodeSupportsStripTypes() {
    const [majorStr, minorStr] = process.versions.node.split(".");
    const major = Number(majorStr);
    const minor = Number(minorStr);
    if (major > 22)
        return { supported: true, needsFlag: major === 23 && minor < 6 };
    if (major === 22 && minor >= 18)
        return { supported: true, needsFlag: false };
    if (major === 22 && minor >= 6)
        return { supported: true, needsFlag: true };
    return { supported: false, needsFlag: false };
}
export function buildSanitizedEnv(allowEnv = [], extraEnv = {}, sourceEnv = process.env) {
    const isWin = process.platform === "win32";
    const allowSet = new Set(allowEnv.map((k) => (isWin ? k.toUpperCase() : k)));
    const out = Object.create(null);
    for (const [source, explicit] of [[sourceEnv, false], [extraEnv, true]]) {
        for (const [key, value] of Object.entries(source)) {
            if (value === undefined)
                continue;
            const upper = key.toUpperCase();
            const isWinSafeSpecial = isWin && upper === "PROGRAMFILES(X86)";
            if (!isWinSafeSpecial && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
                continue;
            const name = isWin ? upper : key;
            if (BLOCKED_INJECTION_ENV_KEYS.has(upper))
                continue;
            if (explicit || SAFE_BASE_ENV_KEYS.has(name) || allowSet.has(name))
                out[name] = value;
        }
    }
    return out;
}
export async function resolveScriptInvocation(request) {
    const extraArgs = request.args ?? [];
    if (request.script && request.command) {
        throw new Error('Informe apenas "script" ou "command", nunca ambos.');
    }
    if (!request.script && (!request.command || request.command.length === 0)) {
        throw new Error('Informe "script" ou "command" para executar.');
    }
    if (request.script) {
        const absPath = await assertRegularFileUnderRoot(request.scriptRoot ?? request.workingDirectory, request.script, "script");
        const ext = path.extname(absPath).toLowerCase();
        const relDisplay = [request.script, ...extraArgs].join(" ");
        switch (ext) {
            case ".mjs":
            case ".js":
            case ".cjs":
                return { bin: process.execPath, argv: [absPath, ...extraArgs], displayCommand: `node ${relDisplay}` };
            case ".ts": {
                const cap = nodeSupportsStripTypes();
                if (!cap.supported) {
                    throw new Error(`Execução direta de "${request.script}" (.ts) exige Node.js >= 22.6 (atual: ${process.versions.node}). Use .mjs ou command.`);
                }
                const flags = cap.needsFlag ? ["--experimental-strip-types"] : [];
                return {
                    bin: process.execPath,
                    argv: [...flags, absPath, ...extraArgs],
                    displayCommand: `node ${relDisplay}`,
                };
            }
            case ".py": {
                const py = process.platform === "win32" ? "python" : "python3";
                return { bin: py, argv: [absPath, ...extraArgs], displayCommand: `${py} ${relDisplay}` };
            }
            case ".sh":
                return { bin: "bash", argv: [absPath, ...extraArgs], displayCommand: `bash ${relDisplay}` };
            case ".ps1":
                return {
                    bin: "pwsh",
                    argv: ["-NoProfile", "-File", absPath, ...extraArgs],
                    displayCommand: `pwsh ${relDisplay}`,
                };
            default:
                throw new Error(`Extensão de script não suportada "${ext || "(sem extensão)"}" em "${request.script}". Use .mjs, .js, .cjs, .ts, .py, .sh, .ps1 ou "command".`);
        }
    }
    const [bin, ...cmdArgs] = request.command;
    if (!bin?.trim()) {
        throw new Error('O executável em "command" não pode ser vazio.');
    }
    const argv = [...cmdArgs, ...extraArgs];
    return {
        bin,
        argv,
        displayCommand: [bin, ...argv].join(" "),
    };
}
function boundedOutput(limit) {
    const chunks = [];
    let size = 0;
    let truncated = false;
    return {
        append(chunk) {
            const take = Math.min(limit - size, chunk.length);
            if (take > 0)
                chunks.push(chunk.subarray(0, take));
            size += take;
            if (take < chunk.length)
                truncated = true;
        },
        get truncated() { return truncated; },
        text() {
            // Streaming mode holds back an incomplete final code point at the byte cap.
            return new TextDecoder("utf-8", { ignoreBOM: true }).decode(Buffer.concat(chunks), { stream: truncated });
        },
    };
}
/**
 * Sinaliza o grupo do script. Enquanto restar um processo no grupo, o sistema não reutiliza o PID do líder:
 * se o líder terminou e o PID existe, ele já é de um processo alheio. Lança se o grupo não existir.
 */
function killGroup(child, signal) {
    const exited = child.exitCode !== null || child.signalCode !== null;
    if (child.pid && !(exited && isLiveProcess(child.pid)))
        process.kill(-child.pid, signal);
}
// Uma saída forçada (process.exit) não espera o prazo do SIGTERM: o que ainda roda é encerrado aqui.
const runningGroups = new Set();
function killRunningGroups() {
    for (const child of runningGroups) {
        try {
            killGroup(child, "SIGKILL");
        }
        catch { /* group already gone */ }
    }
}
function trackGroup(child) {
    if (!runningGroups.size)
        process.on("exit", killRunningGroups);
    runningGroups.add(child);
    return () => {
        runningGroups.delete(child);
        if (!runningGroups.size)
            process.off("exit", killRunningGroups);
    };
}
export class LocalScriptExecutor {
    name = "local-script";
    async execute(request) {
        const startedAt = Date.now();
        if (request.signal?.aborted) {
            return {
                exitCode: null,
                stdout: "",
                stderr: "",
                durationMs: 0,
                timedOut: false,
                aborted: true,
                error: "Execução cancelada antes de iniciar.",
            };
        }
        let resolved;
        try {
            resolved = await resolveScriptInvocation(request);
            request.signal?.throwIfAborted();
        }
        catch (error) {
            return {
                exitCode: null,
                stdout: "",
                stderr: "",
                durationMs: Math.max(0, Date.now() - startedAt),
                timedOut: false,
                aborted: request.signal?.aborted ?? false,
                error: error instanceof Error ? error.message : String(error),
            };
        }
        const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
        const limit = request.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
        const maxBytes = Number.isSafeInteger(limit) && limit >= 0 ? limit : DEFAULT_MAX_OUTPUT_BYTES;
        const env = buildSanitizedEnv(request.allowEnv, request.extraEnv);
        const useProcessGroup = process.platform !== "win32";
        return new Promise((resolve) => {
            const stdoutBuf = boundedOutput(maxBytes);
            const stderrBuf = boundedOutput(maxBytes);
            let timedOut = false;
            let aborted = false;
            let settled = false;
            let killTimer;
            let child;
            try {
                child = spawn(resolved.bin, resolved.argv, {
                    cwd: path.resolve(request.workingDirectory),
                    shell: false,
                    env,
                    detached: useProcessGroup,
                    stdio: ["pipe", "pipe", "pipe"],
                });
            }
            catch (error) {
                resolve({
                    exitCode: null, stdout: "", stderr: "", durationMs: Date.now() - startedAt,
                    timedOut, aborted, error: `Falha ao iniciar "${resolved.bin}": ${String(error)}`,
                });
                return;
            }
            const untrackGroup = useProcessGroup && child.pid ? trackGroup(child) : undefined;
            const terminateChild = () => {
                // The leader can exit while descendants still own its output pipes.
                const terminateGroup = (signal) => {
                    try {
                        killGroup(child, signal);
                    }
                    catch {
                        if (child.exitCode === null && child.signalCode === null)
                            child.kill(signal);
                    }
                };
                if (useProcessGroup) {
                    terminateGroup("SIGTERM");
                }
                else if (child.pid && child.exitCode === null && child.signalCode === null) {
                    const taskkill = path.join(process.env.SystemRoot ?? "C:/Windows", "System32", "taskkill.exe");
                    const killer = spawn(taskkill, ["/PID", String(child.pid), "/T", "/F"], {
                        shell: false, windowsHide: true, stdio: "ignore", timeout: KILL_GRACE_MS,
                    });
                    killer.on("error", () => child.kill());
                }
                killTimer = setTimeout(() => {
                    if (useProcessGroup)
                        terminateGroup("SIGKILL");
                    else if (child.exitCode === null && child.signalCode === null)
                        child.kill();
                    // A detached descendant may still hold a duplicated pipe.
                    child.stdin.destroy();
                    child.stdout.destroy();
                    child.stderr.destroy();
                }, KILL_GRACE_MS);
            };
            const onAbort = () => {
                if (timedOut || aborted)
                    return;
                aborted = true;
                terminateChild();
            };
            request.signal?.addEventListener("abort", onAbort, { once: true });
            const timeoutHandle = setTimeout(() => {
                if (aborted)
                    return;
                timedOut = true;
                terminateChild();
            }, timeoutMs);
            timeoutHandle.unref?.();
            const finish = (exitCode, spawnError) => {
                if (settled)
                    return;
                settled = true;
                untrackGroup?.();
                clearTimeout(timeoutHandle);
                if (killTimer) {
                    clearTimeout(killTimer);
                    // close can arrive before grace expires when descendants ignore stdio.
                    if (useProcessGroup) {
                        try {
                            killGroup(child, "SIGKILL");
                        }
                        catch { /* group already gone */ }
                    }
                }
                request.signal?.removeEventListener("abort", onAbort);
                const stdout = stdoutBuf.text();
                const stderr = stderrBuf.text();
                let error;
                if (spawnError) {
                    error = `Falha ao iniciar "${resolved.bin}": ${spawnError.message}`;
                }
                else if (aborted) {
                    error = "Execução do script cancelada.";
                }
                else if (timedOut) {
                    error = `Tempo limite de ${timeoutMs} ms excedido ao executar "${resolved.displayCommand}".`;
                }
                else if (exitCode !== 0) {
                    const detail = (stderr.trim() || stdout.trim()).slice(0, 600);
                    error = detail
                        ? `Script encerrou com código ${exitCode}: ${detail}`
                        : `Script encerrou com código ${exitCode}.`;
                }
                resolve({
                    exitCode: aborted || timedOut ? null : exitCode,
                    stdout,
                    stderr,
                    durationMs: Math.max(0, Date.now() - startedAt),
                    timedOut,
                    aborted,
                    truncated: stdoutBuf.truncated || stderrBuf.truncated || undefined,
                    error,
                });
            };
            child.stdout.on("data", stdoutBuf.append);
            child.stderr.on("data", stderrBuf.append);
            child.stdin?.on("error", () => {
                // Ignore EPIPE when child exits without reading stdin
            });
            if (request.stdin !== undefined) {
                child.stdin?.end(request.stdin, "utf8");
            }
            else {
                child.stdin?.end();
            }
            child.on("error", (err) => finish(null, err));
            child.on("close", (code) => finish(code));
        });
    }
}
export class MockScriptExecutor {
    name = "mock-script";
    calls = [];
    handlers;
    constructor(handlers = {}) {
        this.handlers = handlers;
    }
    /** Indica se quem criou o executor definiu respostas. Sem elas, todo script simulado termina com sucesso. */
    get hasHandlers() {
        return Object.keys(this.handlers).length > 0;
    }
    async execute(request) {
        this.calls.push(request);
        const handler = (request.label ? this.handlers[request.label] : undefined) ??
            (request.script ? this.handlers[request.script] : undefined) ??
            (request.command ? this.handlers[request.command.join(" ")] : undefined);
        const defaultStdout = [
            `[mock-script] ${request.label ?? request.script ?? request.command?.join(" ") ?? "ok"}`,
            ...(request.captureSections ?? []).map((titulo) => `${titulo}\nConteúdo simulado.`),
            ...(request.mockParentVerdicts ?? []),
            ...(request.verdictSpec ? [`${request.verdictSpec.field}: ${request.verdictSpec.defaultValue}`] : []),
        ].join("\n");
        const partial = handler
            ? typeof handler === "function"
                ? await handler(request)
                : handler
            : { exitCode: 0, stdout: defaultStdout, stderr: "" };
        const exitCode = partial.exitCode === undefined ? 0 : partial.exitCode;
        const stdout = partial.stdout ?? "";
        const stderr = partial.stderr ?? "";
        return {
            exitCode,
            stdout,
            stderr,
            durationMs: partial.durationMs ?? 5,
            timedOut: partial.timedOut ?? false,
            aborted: partial.aborted ?? false,
            truncated: partial.truncated,
            error: partial.error ??
                (exitCode !== 0 ? `Script mock encerrou com código ${exitCode}${stderr ? `: ${stderr}` : ""}` : undefined),
        };
    }
}
export class BlockedScriptExecutor {
    name = "blocked-script";
    reason;
    constructor(reason = "Execução de scripts locais está desabilitada no modo replay.") {
        this.reason = reason;
    }
    async execute(_request) {
        return {
            exitCode: null,
            stdout: "",
            stderr: "",
            durationMs: 0,
            timedOut: false,
            aborted: false,
            error: this.reason,
        };
    }
}
//# sourceMappingURL=script-executor.js.map