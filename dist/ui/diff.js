import { spawn } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { redactSecrets } from "../core/redact.js";
import { readOriginalRepoHead } from "./worktree-actions.js";
const MAX_DIFF_STREAM_BYTES = 128 * 1024;
const MAX_DIFF_FILES = 100;
const MAX_DIFF_LINE_CHARS = 500;
const DIFF_TIMEOUT_MS = 8_000;
const GIT_OID_RE = /^[0-9a-f]{40,64}$/i;
const CHECKPOINT_ID_RE = /^cp-(\d+)$/;
const SENSITIVE_DIFF_PATH_RE = /(?:^|[/\\])(?:\.env(?:\.[^/\\]+)?|ui\.token|\.npmrc|\.netrc|\.pypirc|id_rsa(?:\.[^/\\]+)?|id_ed25519(?:\.[^/\\]+)?|.*(?:secret|token|credential|password|passwd|private[_-]?key).*|[^/\\]+\.(?:pem|key|p12|pfx|jks|kdbx))$/i;
const PEM_GREP_PATTERN = "-----BEGIN [A-Z0-9 ]*(PRIVATE KEY|CERTIFICATE|RSA|EC|OPENSSH|PGP)[A-Z0-9 ]*-----";
const PEM_BEGIN_RE = /-----BEGIN [A-Z0-9 ]*(?:PRIVATE KEY|CERTIFICATE|RSA|EC|OPENSSH|PGP)[A-Z0-9 ]*-----/;
const PEM_END_RE = /-----END [A-Z0-9 ]*(?:PRIVATE KEY|CERTIFICATE|RSA|EC|OPENSSH|PGP)[A-Z0-9 ]*-----/;
function buildCleanGitEnv(repoDir) {
    const env = {};
    for (const key of ["PATH", "Path", "HOME", "USERPROFILE", "SYSTEMROOT", "SystemRoot", "TMP", "TEMP", "TMPDIR", "LANG", "LC_ALL"]) {
        const val = process.env[key];
        if (val !== undefined)
            env[key] = val;
    }
    env.GIT_TERMINAL_PROMPT = "0";
    env.GIT_CONFIG_NOSYSTEM = "1";
    env.GIT_CONFIG_GLOBAL = process.platform === "win32" ? "NUL" : "/dev/null";
    env.GIT_ATTR_NOSYSTEM = "1";
    env.GIT_NO_REPLACE_OBJECTS = "1";
    // Bloqueia qualquer fetch preguiçoso em clones parciais (garante operação 100% offline/read-only)
    env.GIT_ALLOW_PROTOCOL = "";
    env.GIT_CEILING_DIRECTORIES = path.dirname(repoDir);
    env.GIT_PAGER = "cat";
    return env;
}
function unquoteGitPath(raw) {
    const noCr = raw.replace(/\r$/, "");
    if (!(noCr.startsWith("\"") && noCr.endsWith("\"") && noCr.length >= 2)) {
        return noCr;
    }
    const inner = noCr.slice(1, -1);
    // Decodifica escapes C básicos gerados pelo Git (\", \\, \t, \n, \r e sequências octais)
    let out = "";
    for (let i = 0; i < inner.length; i++) {
        const ch = inner[i];
        if (ch !== "\\" || i + 1 >= inner.length) {
            out += ch;
            continue;
        }
        const next = inner[i + 1];
        if (next === "\"" || next === "\\") {
            out += next;
            i += 1;
        }
        else if (next === "t") {
            out += "\t";
            i += 1;
        }
        else if (next === "n") {
            out += "\n";
            i += 1;
        }
        else if (next === "r") {
            out += "\r";
            i += 1;
        }
        else if (/[0-7]/.test(next)) {
            const oct = inner.slice(i + 1, i + 4).match(/^[0-7]{1,3}/)?.[0] ?? next;
            out += String.fromCharCode(Number.parseInt(oct, 8));
            i += oct.length;
        }
        else {
            out += next;
            i += 1;
        }
    }
    return out;
}
function stripDiffPrefix(p) {
    const unquoted = unquoteGitPath(p);
    if (unquoted.startsWith("a/") || unquoted.startsWith("b/"))
        return unquoted.slice(2);
    return unquoted;
}
function parseDiffGitHeaderPaths(headerLine) {
    const rest = headerLine.slice("diff --git ".length).replace(/\r$/, "");
    if (!rest)
        return {};
    // Formato com aspas: "a/..." "b/..." (um ou ambos entre aspas)
    const parts = [];
    let i = 0;
    while (i < rest.length && parts.length < 2) {
        if (parts.length > 0 && rest[i] === " ")
            i++;
        if (i >= rest.length)
            break;
        if (rest[i] === "\"") {
            let j = i + 1;
            while (j < rest.length) {
                if (rest[j] === "\\" && j + 1 < rest.length) {
                    j += 2;
                    continue;
                }
                if (rest[j] === "\"") {
                    j += 1;
                    break;
                }
                j += 1;
            }
            parts.push(rest.slice(i, j));
            i = j;
        }
        else {
            // Sem aspas: procura separador " b/" ou " \"b/" se ainda for o primeiro token
            if (parts.length === 0) {
                const idx = rest.indexOf(" b/", i);
                const idxQ = rest.indexOf(" \"b/", i);
                const splitAt = idx >= 0 && (idxQ < 0 || idx < idxQ) ? idx : idxQ;
                if (splitAt > i) {
                    parts.push(rest.slice(i, splitAt));
                    i = splitAt + 1;
                    continue;
                }
            }
            parts.push(rest.slice(i));
            break;
        }
    }
    if (parts.length < 2)
        return {};
    return { aPath: stripDiffPrefix(parts[0]), bPath: stripDiffPrefix(parts[1]) };
}
function isSensitiveDiffPath(filePath) {
    const normalized = filePath.replace(/\\/g, "/").replace(/^\/+/, "");
    return SENSITIVE_DIFF_PATH_RE.test(normalized);
}
function sanitizeLine(raw, redact) {
    const clean = redactSecrets(redact(raw)).replace(/\r$/, "");
    if (clean.length <= MAX_DIFF_LINE_CHARS)
        return clean;
    return `${clean.slice(0, MAX_DIFF_LINE_CHARS - 1)}…`;
}
async function hasUntrustedAncestorSymlink(targetPath, uid) {
    if (process.platform === "win32")
        return false;
    let cur = path.resolve(targetPath);
    while (true) {
        const st = await lstat(cur).catch(() => undefined);
        if (!st)
            return true;
        if (st.isSymbolicLink()) {
            // Permite apenas symlinks de sistema pertencentes ao root (ex.: /var -> /private/var no macOS)
            if (st.uid !== 0)
                return true;
        }
        else if (uid !== undefined && st.uid !== uid && st.uid !== 0) {
            return true;
        }
        const parent = path.dirname(cur);
        if (parent === cur)
            break;
        cur = parent;
    }
    return false;
}
async function resolveReadableGitRepoDir(candidates) {
    const uid = process.platform !== "win32" && typeof process.getuid === "function" ? process.getuid() : undefined;
    for (const dir of candidates) {
        if (!dir)
            continue;
        try {
            const resolved = path.resolve(dir);
            const st = await lstat(resolved);
            if (!st.isDirectory() || st.isSymbolicLink())
                continue;
            if (uid !== undefined && st.uid !== uid)
                continue;
            if (await hasUntrustedAncestorSymlink(resolved, uid))
                continue;
            const canonical = await realpath(resolved);
            const gitEntry = await lstat(path.join(canonical, ".git")).catch(() => undefined);
            if (!gitEntry || gitEntry.isSymbolicLink())
                continue;
            if (uid !== undefined && gitEntry.uid !== uid)
                continue;
            const canStat = await lstat(canonical);
            if (!canStat.isDirectory() || canStat.isSymbolicLink())
                continue;
            if (uid !== undefined && canStat.uid !== uid)
                continue;
            return canonical;
        }
        catch {
            // tenta próximo
        }
    }
    return undefined;
}
function runBoundedGitDiff(cwd, fromCommit, toCommit) {
    return new Promise((resolve) => {
        const args = [
            "--no-replace-objects",
            "-c", "core.fsmonitor=false",
            "-c", "core.quotepath=false",
            "-c", "diff.external=",
            "-c", "diff.mnemonicPrefix=false",
            "-c", "diff.noprefix=false",
            "-c", "extensions.partialClone=",
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--no-color",
            "--unified=3",
            fromCommit,
            toCommit,
            "--",
        ];
        let settled = false;
        const chunks = [];
        let totalBytes = 0;
        let truncated = false;
        let timedOut = false;
        const child = spawn("git", args, {
            cwd,
            env: buildCleanGitEnv(cwd),
            stdio: ["ignore", "pipe", "pipe"],
            windowsHide: true,
        });
        const finish = (result) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            resolve(result);
        };
        const timer = setTimeout(() => {
            timedOut = true;
            try {
                child.kill();
            }
            catch { }
            finish({ ok: false, reason: "Tempo limite excedido ao calcular o diff Git." });
        }, DIFF_TIMEOUT_MS);
        timer.unref?.();
        child.stdout?.on("data", (chunk) => {
            if (settled || truncated)
                return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
            const remaining = MAX_DIFF_STREAM_BYTES - totalBytes;
            if (buf.length > remaining) {
                if (remaining > 0)
                    chunks.push(buf.subarray(0, remaining));
                totalBytes = MAX_DIFF_STREAM_BYTES;
                truncated = true;
                try {
                    child.kill();
                }
                catch { }
                return;
            }
            chunks.push(buf);
            totalBytes += buf.length;
        });
        child.stderr?.resume();
        child.once("error", () => {
            finish({ ok: false, reason: "Git indisponível para calcular o diff." });
        });
        child.once("close", (code) => {
            if (settled || timedOut)
                return;
            if (!truncated && code !== 0) {
                finish({ ok: false, reason: "Não foi possível ler os commits da worktree neste repositório." });
                return;
            }
            let raw = Buffer.concat(chunks).toString("utf8");
            if (truncated) {
                // Descarta a última linha potencialmente cortada ao meio no limite de bytes
                const lastNl = raw.lastIndexOf("\n");
                raw = lastNl >= 0 ? raw.slice(0, lastNl) : "";
            }
            finish({ ok: true, raw, truncated });
        });
    });
}
function formatSafeHunkHeader(rawLine) {
    // Remove o contexto de função opcional após o segundo "@@" para nunca vazar segredos/PEM no cabeçalho do hunk.
    const match = /^(@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@)/.exec(rawLine);
    return match ? match[1] : "@@";
}
function listChangedPathsExact(cwd, fromCommit, toCommit) {
    return new Promise((resolve) => {
        const args = [
            "--no-replace-objects",
            "-c", "core.fsmonitor=false",
            "-c", "core.quotepath=false",
            "-c", "extensions.partialClone=",
            "diff",
            "--name-only",
            "-z",
            "--no-renames",
            fromCommit,
            toCommit,
            "--",
        ];
        let settled = false;
        const chunks = [];
        let totalBytes = 0;
        const child = spawn("git", args, {
            cwd,
            env: buildCleanGitEnv(cwd),
            stdio: ["ignore", "pipe", "pipe"],
            windowsHide: true,
        });
        const finish = (result) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            resolve(result);
        };
        const timer = setTimeout(() => {
            try {
                child.kill();
            }
            catch { }
            finish({ ok: false });
        }, DIFF_TIMEOUT_MS);
        timer.unref?.();
        child.stdout?.on("data", (chunk) => {
            if (settled)
                return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
            totalBytes += buf.length;
            if (totalBytes > MAX_DIFF_STREAM_BYTES) {
                try {
                    child.kill();
                }
                catch { }
                finish({ ok: false });
                return;
            }
            chunks.push(buf);
        });
        child.stderr?.resume();
        child.once("error", () => finish({ ok: false }));
        child.once("close", (code) => {
            if (settled)
                return;
            if (code !== 0) {
                finish({ ok: false });
                return;
            }
            const bytes = Buffer.concat(chunks);
            const out = bytes.toString("utf8");
            // Fail-closed: rejeita listagens com nomes de bytes não-UTF-8 (evita mismatch U+FFFD no git grep)
            if (!Buffer.from(out, "utf8").equals(bytes)) {
                finish({ ok: false });
                return;
            }
            const paths = out.split("\0").filter((p) => p.length > 0);
            finish({ ok: true, paths });
        });
    });
}
function findPemFilesInCommits(cwd, fromCommit, toCommit, candidatePaths) {
    if (candidatePaths.length === 0) {
        return Promise.resolve({ ok: true, pemPaths: new Set() });
    }
    return new Promise((resolve) => {
        const args = [
            "--no-replace-objects",
            "--literal-pathspecs",
            "-c", "core.fsmonitor=false",
            "-c", "core.quotepath=false",
            "-c", "extensions.partialClone=",
            "grep",
            "-l",
            "-z",
            "-E",
            "-e", PEM_GREP_PATTERN,
            fromCommit,
            toCommit,
            "--",
            ...candidatePaths,
        ];
        let settled = false;
        const chunks = [];
        let totalBytes = 0;
        const child = spawn("git", args, {
            cwd,
            env: buildCleanGitEnv(cwd),
            stdio: ["ignore", "pipe", "pipe"],
            windowsHide: true,
        });
        const finish = (result) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            resolve(result);
        };
        const timer = setTimeout(() => {
            try {
                child.kill();
            }
            catch { }
            finish({ ok: false });
        }, DIFF_TIMEOUT_MS);
        timer.unref?.();
        child.stdout?.on("data", (chunk) => {
            if (settled)
                return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
            totalBytes += buf.length;
            if (totalBytes > MAX_DIFF_STREAM_BYTES) {
                try {
                    child.kill();
                }
                catch { }
                finish({ ok: false });
                return;
            }
            chunks.push(buf);
        });
        child.stderr?.resume();
        child.once("error", () => finish({ ok: false }));
        child.once("close", (code) => {
            if (settled)
                return;
            // git grep retorna 0 quando encontra correspondências e 1 quando nenhum blob bate (caminho feliz).
            if (code !== 0 && code !== 1) {
                finish({ ok: false });
                return;
            }
            const pemPaths = new Set();
            const out = Buffer.concat(chunks).toString("utf8");
            for (const token of out.split("\0")) {
                if (!token)
                    continue;
                // Formato: <commit>:<path> (preserva o caminho literal do Git sem reescrever barras)
                const colon = token.indexOf(":");
                if (colon >= 0) {
                    pemPaths.add(token.slice(colon + 1));
                }
            }
            finish({ ok: true, pemPaths });
        });
    });
}
function parseUnifiedDiff(raw, redact, streamTruncated) {
    const files = [];
    let truncated = streamTruncated;
    if (!raw)
        return { files, truncated, sensitiveCount: 0 };
    const lines = raw.split("\n");
    let current;
    let currentRawPaths = [];
    let inHeader = false;
    let inPemBlock = false;
    let sensitiveSeq = 0;
    const markCurrentSensitive = () => {
        if (!current || current.sensitive)
            return;
        sensitiveSeq += 1;
        current.sensitive = true;
        current.path = `Arquivo sensível #${sensitiveSeq} (omitido)`;
        current.insertions = 0;
        current.deletions = 0;
        current.lines = [];
    };
    const finalizeCurrent = () => {
        if (!current)
            return;
        if (current.sensitive) {
            current.lines = [];
            current.insertions = 0;
            current.deletions = 0;
            current.omittedReason = "Arquivo sensível omitido por segurança.";
        }
        else if (current.binary) {
            current.lines = [];
            current.status = "binary";
            current.omittedReason = "Arquivo binário.";
        }
        files.push({ file: current, rawPaths: currentRawPaths });
        current = undefined;
        currentRawPaths = [];
        inPemBlock = false;
    };
    for (const rawLine of lines) {
        if (rawLine.startsWith("diff --git ")) {
            finalizeCurrent();
            if (files.length >= MAX_DIFF_FILES) {
                truncated = true;
                break;
            }
            const { aPath, bPath } = parseDiffGitHeaderPaths(rawLine);
            const candidatePath = bPath ?? aPath;
            const sensitive = !candidatePath ||
                (aPath !== undefined && isSensitiveDiffPath(aPath)) ||
                (bPath !== undefined && isSensitiveDiffPath(bPath));
            if (sensitive) {
                sensitiveSeq += 1;
            }
            const safePath = sensitive
                ? `Arquivo sensível #${sensitiveSeq} (omitido)`
                : sanitizeLine(candidatePath, redact);
            // Preserva os caminhos exatos literais do Git (sem converter \ em /, pois POSIX aceita \ no nome)
            currentRawPaths = [aPath, bPath].filter((p) => Boolean(p));
            current = {
                path: safePath,
                status: "modified",
                insertions: 0,
                deletions: 0,
                ...(sensitive ? { sensitive: true } : {}),
                lines: [],
            };
            inHeader = true;
            inPemBlock = false;
            continue;
        }
        if (!current)
            continue;
        if (inHeader) {
            if (rawLine.startsWith("--- ") || rawLine.startsWith("+++ ")) {
                // Preserva espaços finais literais; remove apenas \r e o \t que o Git anexa em nomes com espaços
                const hdrPath = rawLine.slice(4).replace(/\r$/, "").replace(/\t$/, "");
                if (hdrPath !== "/dev/null") {
                    const cleanHdr = stripDiffPrefix(hdrPath);
                    if (isSensitiveDiffPath(cleanHdr)) {
                        markCurrentSensitive();
                    }
                    else if (!currentRawPaths.includes(cleanHdr)) {
                        currentRawPaths.push(cleanHdr);
                    }
                }
                continue;
            }
            if (rawLine.startsWith("new file mode ")) {
                current.status = "added";
                continue;
            }
            if (rawLine.startsWith("deleted file mode ")) {
                current.status = "deleted";
                continue;
            }
            if (rawLine.startsWith("Binary files ") || rawLine === "GIT binary patch") {
                current.binary = true;
                continue;
            }
            if (rawLine.startsWith("@@ ")) {
                inHeader = false;
                if (!current.sensitive && !current.binary) {
                    current.lines.push({ kind: "hunk", text: formatSafeHunkHeader(rawLine) });
                }
                continue;
            }
            continue;
        }
        if (current.sensitive || current.binary)
            continue;
        if (rawLine.startsWith("@@ ")) {
            inPemBlock = false;
            current.lines.push({ kind: "hunk", text: formatSafeHunkHeader(rawLine) });
            continue;
        }
        if (rawLine.startsWith("Binary files ") || rawLine === "GIT binary patch") {
            current.binary = true;
            continue;
        }
        let kind;
        if (rawLine.startsWith("+")) {
            kind = "add";
            current.insertions += 1;
        }
        else if (rawLine.startsWith("-")) {
            kind = "del";
            current.deletions += 1;
        }
        else if (rawLine.startsWith(" ")) {
            kind = "ctx";
        }
        if (!kind)
            continue;
        const prefix = rawLine[0];
        const body = rawLine.slice(1);
        if (PEM_BEGIN_RE.test(body)) {
            inPemBlock = true;
            current.lines.push({ kind, text: `${prefix}[REDACTED: PEM_BLOCK]` });
            if (PEM_END_RE.test(body))
                inPemBlock = false;
            continue;
        }
        if (inPemBlock) {
            current.lines.push({ kind, text: `${prefix}[REDACTED: PEM_BLOCK]` });
            if (PEM_END_RE.test(body))
                inPemBlock = false;
            continue;
        }
        if (PEM_END_RE.test(body)) {
            // Hunk começou no meio de um bloco PEM: mascara retroativamente até o início do hunk atual.
            for (let idx = current.lines.length - 1; idx >= 0; idx--) {
                const prev = current.lines[idx];
                if (prev.kind === "hunk")
                    break;
                const pfx = prev.kind === "add" ? "+" : prev.kind === "del" ? "-" : " ";
                prev.text = `${pfx}[REDACTED: PEM_BLOCK]`;
            }
            current.lines.push({ kind, text: `${prefix}[REDACTED: PEM_BLOCK]` });
            continue;
        }
        current.lines.push({ kind, text: sanitizeLine(rawLine, redact) });
    }
    finalizeCurrent();
    return { files, truncated, sensitiveCount: sensitiveSeq };
}
/**
 * Calcula o diff somente leitura entre commits imutáveis de checkpoints da worktree da sessão.
 * Nunca escreve objetos no Git, nunca altera índice e nunca aceita caminhos ou revisões arbitrárias.
 */
export async function computeSafeUiRunDiff(options) {
    const { session, scope, checkpointId, redact } = options;
    const empty = (reason, checkpoints = []) => ({
        available: false,
        reason,
        scope,
        ...(checkpointId ? { checkpointId } : {}),
        checkpoints,
        summary: { filesChanged: 0, insertions: 0, deletions: 0 },
        files: [],
        truncated: false,
    });
    if (!session) {
        return empty("Sessão histórica ainda não gravada para leitura de diff.");
    }
    const wt = session.worktree;
    if (!wt) {
        return empty("Esta execução não usa worktree Git (--worktree).");
    }
    const checkpoints = (wt.checkpoints ?? []).map((cp, idx) => ({
        id: `cp-${idx}`,
        stageId: cp.stageId,
        filesChanged: cp.filesChanged,
        insertions: cp.insertions,
        deletions: cp.deletions,
    }));
    let fromCommit;
    let toCommit;
    let resolvedCheckpointId;
    if (scope === "checkpoint") {
        const m = checkpointId ? CHECKPOINT_ID_RE.exec(checkpointId) : null;
        if (!m) {
            return empty("Checkpoint inválido.", checkpoints);
        }
        const idx = Number.parseInt(m[1], 10);
        const cp = wt.checkpoints?.[idx];
        if (!cp) {
            return empty("Checkpoint não encontrado nesta execução.", checkpoints);
        }
        fromCommit = cp.beforeCommit;
        toCommit = cp.afterCommit;
        resolvedCheckpointId = `cp-${idx}`;
    }
    else {
        const lastCp = wt.checkpoints?.[wt.checkpoints.length - 1];
        fromCommit = wt.baseCommit;
        toCommit = lastCp?.afterCommit ?? wt.headCommit;
        if (!lastCp && wt.headCommit === wt.baseCommit) {
            const origHead = wt.originalRoot ? await readOriginalRepoHead(wt.originalRoot) : undefined;
            return {
                available: true,
                scope: "total",
                asOf: session.finishedAt ?? session.startedAt,
                headCommit: wt.headCommit,
                ...(origHead ? { originalHeadCommit: origHead } : {}),
                worktreeBranch: redact(wt.branch),
                worktreeStatus: wt.status,
                checkpoints,
                summary: { filesChanged: 0, insertions: 0, deletions: 0 },
                files: [],
                truncated: false,
            };
        }
    }
    if (!GIT_OID_RE.test(fromCommit) || !GIT_OID_RE.test(toCommit)) {
        return empty("Revisões de checkpoint inválidas na sessão.", checkpoints);
    }
    const repoDir = await resolveReadableGitRepoDir([wt.originalRoot, wt.worktreePath]);
    if (!repoDir) {
        return empty("Diretório do repositório Git não encontrado localmente.", checkpoints);
    }
    const changedRes = await listChangedPathsExact(repoDir, fromCommit, toCommit);
    if (!changedRes.ok) {
        return empty("Não foi possível listar arquivos alterados com segurança.", checkpoints);
    }
    const nonSensitiveChanged = changedRes.paths.filter((p) => !isSensitiveDiffPath(p));
    const pemCheck = await findPemFilesInCommits(repoDir, fromCommit, toCommit, nonSensitiveChanged);
    if (!pemCheck.ok) {
        return empty("Não foi possível validar segurança de blocos PEM neste diff.", checkpoints);
    }
    // Conjunto fechado de caminhos exatamente verificados via `git diff --name-only -z` e livres de PEM/sensíveis.
    // Qualquer caminho ambíguo ou não verificado cai em fail-closed (omitido).
    const safeVerifiedPaths = new Set(nonSensitiveChanged.filter((p) => !pemCheck.pemPaths.has(p)));
    const diffRes = await runBoundedGitDiff(repoDir, fromCommit, toCommit);
    if (!diffRes.ok) {
        return empty(diffRes.reason, checkpoints);
    }
    const parsed = parseUnifiedDiff(diffRes.raw, redact, diffRes.truncated);
    let sensitiveSeq = parsed.sensitiveCount;
    const files = parsed.files.map(({ file, rawPaths }) => {
        if (!file.sensitive && !file.binary) {
            const hasPem = rawPaths.some((p) => pemCheck.pemPaths.has(p));
            const allVerifiedSafe = rawPaths.length > 0 && rawPaths.every((p) => safeVerifiedPaths.has(p));
            if (hasPem || !allVerifiedSafe) {
                sensitiveSeq += 1;
                return {
                    path: `Arquivo sensível #${sensitiveSeq} (omitido)`,
                    status: file.status,
                    insertions: 0,
                    deletions: 0,
                    sensitive: true,
                    omittedReason: hasPem
                        ? "Arquivo contendo bloco PEM omitido por segurança."
                        : "Arquivo com caminho ambíguo ou sensível omitido por segurança.",
                    lines: [],
                };
            }
        }
        return file;
    });
    const truncated = parsed.truncated;
    const insertions = files.reduce((acc, f) => acc + f.insertions, 0);
    const deletions = files.reduce((acc, f) => acc + f.deletions, 0);
    const originalHeadCommit = wt.originalRoot ? await readOriginalRepoHead(wt.originalRoot) : undefined;
    return {
        available: true,
        scope,
        ...(resolvedCheckpointId ? { checkpointId: resolvedCheckpointId } : {}),
        asOf: session.finishedAt ?? session.startedAt,
        headCommit: wt.headCommit,
        ...(originalHeadCommit ? { originalHeadCommit } : {}),
        worktreeBranch: redact(wt.branch),
        worktreeStatus: wt.status,
        checkpoints,
        summary: {
            filesChanged: files.length,
            insertions,
            deletions,
        },
        files,
        truncated,
    };
}
//# sourceMappingURL=diff.js.map