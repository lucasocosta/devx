import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, readdir, realpath, readFile, rename, rm, writeFile, } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { assertLockHeld, isLiveProcess, withFileLock } from "./file-lock.js";
import { GovernanceViolationError, assertWorkflowSourceAllowedByGovernance } from "./governance.js";
import { WorkflowDefinitionSchema, WorkflowIdSchema, } from "./schemas.js";
import { parseTomlFile, parseTomlString } from "./toml.js";
import { MAX_WORKFLOW_DEPTH } from "./workflow-registry.js";
const LOCKFILE_VERSION = 1;
const MAX_STORE_FILES = 500;
const MAX_STORE_BYTES = 20 * 1024 * 1024;
const MAX_GRAPH_NODES = 64;
const GIT_TIMEOUT_MS = 60_000;
export const RESERVED_BUILTIN_WORKFLOW_IDS = new Set([
    "architecture",
    "feature",
    "quick-fix",
    "sdd",
    "verify-and-test",
    "workflow-author",
]);
const FULL_COMMIT_SHA_RE = /^[0-9a-f]{40}$/i;
const WINDOWS_RESERVED_NAME_RE = /^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i;
function assertSafeSubpath(subpath) {
    if (!subpath || /%[0-9a-f]{2}/i.test(subpath) || subpath.includes("\\") || /[\x00-\x1f\x7f:]/.test(subpath)) {
        throw new Error(`Subcaminho inválido na origem do workflow: "${subpath}".`);
    }
    const parts = subpath.split("/");
    for (const part of parts) {
        if (!part ||
            part === "." ||
            part === ".." ||
            part.toLowerCase() === ".git" ||
            /[. ]$/.test(part) ||
            WINDOWS_RESERVED_NAME_RE.test(part)) {
            throw new Error(`Subcaminho inválido ou inseguro na origem do workflow: "${subpath}".`);
        }
    }
    return parts.join("/");
}
function assertSafeGitRef(ref) {
    const trimmed = ref.trim();
    if (!trimmed ||
        trimmed !== ref ||
        /^[+-]/.test(trimmed) ||
        trimmed === "@" ||
        (trimmed.startsWith("refs/") && !/^refs\/(heads|tags)\//.test(trimmed)) ||
        trimmed.endsWith(".") ||
        trimmed.split("/").some((part) => !part || part.startsWith(".") || part.endsWith(".lock")) ||
        trimmed.includes("..") ||
        trimmed.includes("@{") ||
        /[\s~^:?*[\]\\\x00-\x1f\x7f]/.test(trimmed)) {
        throw new Error(`Referência Git inválida: "${ref}".`);
    }
    return trimmed;
}
function assertSafeRelativeEntryPath(relPosix) {
    if (!relPosix || relPosix.includes("\\") || /[\x00-\x1f\x7f:]/.test(relPosix)) {
        throw new Error(`Entrada de arquivo inválida no workflow: "${relPosix}".`);
    }
    if (relPosix.length > 240) {
        throw new Error(`Caminho excessivamente longo no workflow: "${relPosix}".`);
    }
    const parts = relPosix.split("/");
    for (const part of parts) {
        if (!part ||
            part === "." ||
            part === ".." ||
            part.toLowerCase() === ".git" ||
            part.toLowerCase() === ".gitmodules" ||
            /[. ]$/.test(part) ||
            WINDOWS_RESERVED_NAME_RE.test(part)) {
            throw new Error(`Caminho proibido ou reservado no workflow: "${relPosix}".`);
        }
    }
}
/**
 * Single source parser shared by CLI `devx workflow add` and `[dependencies]` in `workflow.toml`.
 */
export function parseWorkflowSource(rawInput, options = {}) {
    const raw = rawInput.trim();
    if (!raw || /[\x00-\x1f\x7f]/.test(rawInput) || raw.startsWith("-")) {
        throw new Error(`Origem de workflow inválida: "${rawInput}".`);
    }
    if (raw.startsWith("builtin:")) {
        const id = raw.slice("builtin:".length);
        if (!WorkflowIdSchema.safeParse(id).success) {
            throw new Error(`ID de workflow built-in inválido: "${raw}".`);
        }
        return { kind: "builtin", id, raw };
    }
    // Extract optional `#ref` from the end
    let body = raw;
    let ref;
    const hashIdx = body.indexOf("#");
    if (hashIdx !== -1) {
        ref = assertSafeGitRef(body.slice(hashIdx + 1));
        body = body.slice(0, hashIdx);
    }
    // Shorthand: github:owner/repo[//subpath]
    if (body.startsWith("github:")) {
        const rest = body.slice("github:".length);
        const [repoPart, ...subParts] = rest.split("//");
        if (subParts.length > 1 || !repoPart) {
            throw new Error(`Formato github: inválido em "${rawInput}". Use github:dono/repo[//subpasta][#ref].`);
        }
        const cleanRepo = repoPart.replace(/\.git$/i, "");
        if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(cleanRepo) || cleanRepo.includes("..")) {
            throw new Error(`Repositório GitHub inválido em "${rawInput}".`);
        }
        const subpath = subParts[0] !== undefined ? assertSafeSubpath(subParts[0]) : undefined;
        const url = `https://github.com/${cleanRepo}.git`;
        const canonicalSource = `github:${cleanRepo}${subpath ? `//${subpath}` : ""}`;
        return { kind: "git", url, canonicalSource, subpath, ref, raw };
    }
    // URL with explicit scheme (https://, ssh://, or test-only file://)
    const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(body);
    if (schemeMatch) {
        const scheme = schemeMatch[1].toLowerCase();
        if (scheme !== "https" && scheme !== "ssh" && !(scheme === "file" && options.allowFileGitUrl)) {
            throw new Error(`Protocolo não suportado na origem "${rawInput}". Use github:, https://, ssh:// ou git@host:repo.`);
        }
        const afterScheme = body.slice(schemeMatch[0].length);
        const subSepIdx = afterScheme.indexOf("//");
        const urlPart = subSepIdx === -1 ? body : `${schemeMatch[0]}${afterScheme.slice(0, subSepIdx)}`;
        const subpath = subSepIdx === -1 ? undefined : assertSafeSubpath(afterScheme.slice(subSepIdx + 2));
        if (/[\s\\?#]/.test(urlPart) || afterScheme.startsWith("/") && scheme !== "file") {
            throw new Error("URL Git inválida.");
        }
        let parsedUrl;
        try {
            parsedUrl = new URL(urlPart);
        }
        catch {
            throw new Error("URL Git inválida.");
        }
        if (parsedUrl.password || (scheme === "https" && parsedUrl.username)) {
            throw new Error("URL Git não pode conter credenciais embutidas.");
        }
        if (scheme !== "file" && (!parsedUrl.hostname || parsedUrl.hostname.startsWith("-") ||
            !parsedUrl.pathname.slice(1) || parsedUrl.pathname.startsWith("/-") ||
            (scheme === "ssh" && (!/^[a-zA-Z0-9._-]*$/.test(parsedUrl.username) ||
                parsedUrl.username.startsWith("-") || parsedUrl.hostname.includes("%"))))) {
            throw new Error(`Host Git inválido em "${rawInput}".`);
        }
        const canonicalSource = `${urlPart}${subpath ? `//${subpath}` : ""}`;
        return { kind: "git", url: urlPart, canonicalSource, subpath, ref, raw };
    }
    // SCP-style SSH URL: git@host:org/repo.git[//subpath]
    if (/^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:/.test(body)) {
        const colonIdx = body.indexOf(":");
        const hostPart = body.slice(0, colonIdx);
        const pathPart = body.slice(colonIdx + 1);
        const [repoPath, ...subParts] = pathPart.split("//");
        if (hostPart.includes("@-") || !repoPath || repoPath.startsWith("-") || subParts.length > 1 || /\s/.test(body)) {
            throw new Error(`URL SSH inválida: "${rawInput}".`);
        }
        const subpath = subParts[0] !== undefined ? assertSafeSubpath(subParts[0]) : undefined;
        const url = `${hostPart}:${repoPath}`;
        const canonicalSource = `${url}${subpath ? `//${subpath}` : ""}`;
        return { kind: "git", url, canonicalSource, subpath, ref, raw };
    }
    // Reject ext:: or unknown colon protocols before treating as local path
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*::/.test(body) || /^[a-zA-Z][a-zA-Z0-9+.-]{1,}:/.test(body)) {
        throw new Error(`Protocolo não suportado na origem "${rawInput}".`);
    }
    // Local directory path
    if (!options.allowLocal) {
        throw new Error(`Dependência remota não pode apontar para caminho local ("${rawInput}"). Use github:, https://, ssh:// ou builtin:.`);
    }
    if (ref) {
        throw new Error(`Origem local não aceita referência #${ref}: "${rawInput}".`);
    }
    const baseDir = path.resolve(options.baseDir ?? process.cwd());
    const localPath = path.resolve(baseDir, body);
    return {
        kind: "local",
        localPath,
        canonicalSource: localPath,
        raw,
    };
}
const StoreDirNameSchema = z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,63}@[0-9a-f]{12,64}$/, "Nome de diretório do store inválido");
const NodeKeySchema = z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,63}@[0-9a-f]{12,64}$/, "Chave de nó inválida no lockfile");
const LockDepTargetSchema = z.union([
    NodeKeySchema,
    z.string().regex(/^builtin:[a-z0-9][a-z0-9-]{0,63}$/),
]);
const LockNodeSchema = z.strictObject({
    id: WorkflowIdSchema,
    version: z.string().min(1),
    source: z.string().min(1),
    source_kind: z.enum(["git", "local"]),
    ref: z.string().min(1).optional(),
    commit: z.string().regex(FULL_COMMIT_SHA_RE).optional(),
    subpath: z.string().min(1).optional(),
    digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    store_dir: StoreDirNameSchema,
    installed_at: z.string().min(1),
    deps: z.record(WorkflowIdSchema, LockDepTargetSchema).default({}),
});
const WorkflowsLockSchema = z.strictObject({
    version: z.literal(LOCKFILE_VERSION),
    roots: z.record(WorkflowIdSchema, NodeKeySchema).default({}),
    nodes: z.record(NodeKeySchema, LockNodeSchema).default({}),
});
// Equal files can share a directory, but provenance and pinned edges drive future updates.
function resolutionKey(node) {
    const identity = JSON.stringify([
        node.id, node.version, node.source_kind, node.source, node.ref, node.commit, node.subpath,
        node.digest, Object.keys(node.deps).sort().map((id) => [id, node.deps[id]]),
    ]);
    return `${node.id}@${createHash("sha256").update(identity).digest("hex")}`;
}
function emptyLock() {
    return { version: LOCKFILE_VERSION, roots: {}, nodes: {} };
}
function escapeToml(value) {
    return value
        .replaceAll("\\", "\\\\")
        .replaceAll('"', '\\"')
        .replaceAll("\n", "\\n")
        .replaceAll("\r", "\\r")
        .replaceAll("\t", "\\t")
        .replace(/[\x00-\x1f\x7f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}
function quoteTomlKey(key) {
    return /^[A-Za-z0-9_-]+$/.test(key) ? key : `"${escapeToml(key)}"`;
}
export function serializeWorkflowsLockToml(lock) {
    const parsed = WorkflowsLockSchema.parse(lock);
    const lines = [
        "# Lockfile global de workflows do devx (gerado automaticamente)",
        `version = ${parsed.version}`,
    ];
    const rootIds = Object.keys(parsed.roots).sort();
    if (rootIds.length > 0) {
        lines.push("", "[roots]");
        for (const id of rootIds) {
            lines.push(`${quoteTomlKey(id)} = "${escapeToml(parsed.roots[id])}"`);
        }
    }
    const nodeKeys = Object.keys(parsed.nodes).sort();
    for (const key of nodeKeys) {
        const node = parsed.nodes[key];
        lines.push("", `[nodes.${quoteTomlKey(key)}]`);
        lines.push(`id = "${escapeToml(node.id)}"`);
        lines.push(`version = "${escapeToml(node.version)}"`);
        lines.push(`source = "${escapeToml(node.source)}"`);
        lines.push(`source_kind = "${node.source_kind}"`);
        if (node.ref)
            lines.push(`ref = "${escapeToml(node.ref)}"`);
        if (node.commit)
            lines.push(`commit = "${escapeToml(node.commit)}"`);
        if (node.subpath)
            lines.push(`subpath = "${escapeToml(node.subpath)}"`);
        lines.push(`digest = "${escapeToml(node.digest)}"`);
        lines.push(`store_dir = "${escapeToml(node.store_dir)}"`);
        lines.push(`installed_at = "${escapeToml(node.installed_at)}"`);
        const depIds = Object.keys(node.deps).sort();
        if (depIds.length > 0) {
            lines.push("", `[nodes.${quoteTomlKey(key)}.deps]`);
            for (const depId of depIds) {
                lines.push(`${quoteTomlKey(depId)} = "${escapeToml(node.deps[depId])}"`);
            }
        }
    }
    return `${lines.join("\n")}\n`;
}
function buildSafeGitEnv(emptyHooksDir) {
    const env = {};
    for (const key of [
        "PATH",
        "HOME",
        "USER",
        "LOGNAME",
        "TMPDIR",
        "TEMP",
        "TMP",
        "LANG",
        "LC_ALL",
        "SSH_AUTH_SOCK",
        "SSH_AGENT_PID",
        "SYSTEMROOT",
        "COMSPEC",
        "PATHEXT",
        "USERPROFILE",
        "HOMEDRIVE",
        "HOMEPATH",
        "APPDATA",
        "LOCALAPPDATA",
        "WINDIR",
        "SSL_CERT_FILE",
        "SSL_CERT_DIR",
    ]) {
        if (process.env[key] !== undefined)
            env[key] = process.env[key];
    }
    env.GIT_SSH_COMMAND = "ssh -o BatchMode=yes";
    env.GIT_TERMINAL_PROMPT = "0";
    env.GIT_CONFIG_NOSYSTEM = "1";
    env.GIT_CONFIG_GLOBAL = path.join(emptyHooksDir, "empty.gitconfig");
    env.GIT_ASKPASS = "";
    env.GIT_TEMPLATE_DIR = emptyHooksDir;
    return env;
}
async function runGit(args, options) {
    const fullArgs = [
        "-c",
        `core.hooksPath=${options.emptyHooksDir}`,
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.autocrlf=false",
        "-c",
        `protocol.file.allow=${options.allowFileProtocol ? "always" : "never"}`,
        "-c",
        "protocol.ext.allow=never",
        ...args,
    ];
    return new Promise((resolve, reject) => {
        const child = spawn("git", fullArgs, {
            cwd: options.cwd,
            env: { ...buildSafeGitEnv(options.emptyHooksDir), GIT_ALLOW_PROTOCOL: options.allowFileProtocol ? "https:ssh:file" : "https:ssh" },
            shell: false,
            detached: process.platform !== "win32",
            stdio: ["ignore", "pipe", "pipe"],
        });
        const stopGit = () => {
            if (process.platform !== "win32" && child.pid) {
                try {
                    process.kill(-child.pid, "SIGKILL");
                }
                catch { /* already closed */ }
            }
            else
                child.kill("SIGKILL");
        };
        const stdoutChunks = [];
        const stderrChunks = [];
        let totalBytes = 0;
        let settled = false;
        const timer = setTimeout(() => {
            if (!settled) {
                settled = true;
                stopGit();
                reject(new Error(`Comando git excedeu o tempo limite (${options.timeoutMs ?? GIT_TIMEOUT_MS}ms).`));
            }
        }, options.timeoutMs ?? GIT_TIMEOUT_MS);
        child.stdout.on("data", (chunk) => {
            totalBytes += chunk.length;
            if (totalBytes > MAX_STORE_BYTES + 4 * 1024 * 1024) {
                if (!settled) {
                    settled = true;
                    clearTimeout(timer);
                    stopGit();
                    reject(new Error(`Saída do git excedeu o limite máximo permitido (${MAX_STORE_BYTES} bytes).`));
                }
                return;
            }
            stdoutChunks.push(chunk);
        });
        child.stderr.on("data", (chunk) => {
            if (stderrChunks.reduce((acc, b) => acc + b.length, 0) < 32 * 1024) {
                stderrChunks.push(chunk);
            }
        });
        child.on("error", (err) => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                reject(err);
            }
        });
        child.on("close", (code) => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                resolve({
                    exitCode: code,
                    stdout: Buffer.concat(stdoutChunks),
                    stderr: Buffer.concat(stderrChunks).toString("utf8").trim(),
                });
            }
        });
    });
}
async function computeDirectoryDigestAndVerify(rootDir) {
    const entries = [];
    const lowerSeen = new Set();
    let totalBytes = 0;
    const walk = async (absDir, relPrefix) => {
        const items = await readdir(absDir, { withFileTypes: true });
        items.sort((a, b) => a.name.localeCompare(b.name));
        for (const item of items) {
            const rel = relPrefix ? `${relPrefix}/${item.name}` : item.name;
            assertSafeRelativeEntryPath(rel);
            const lower = rel.normalize("NFC").toLowerCase();
            if (lowerSeen.has(lower)) {
                throw new Error(`Colisão de nomes por maiúsculas/minúsculas no workflow: "${rel}".`);
            }
            lowerSeen.add(lower);
            const absPath = path.join(absDir, item.name);
            const st = await lstat(absPath);
            if (st.isSymbolicLink()) {
                throw new Error(`Symlink proibido encontrado no workflow: "${rel}".`);
            }
            if (st.isDirectory()) {
                await walk(absPath, rel);
            }
            else if (st.isFile()) {
                if (st.nlink > 1) {
                    throw new Error(`Hardlink proibido encontrado no workflow: "${rel}".`);
                }
                if (entries.length >= MAX_STORE_FILES) {
                    throw new Error(`O workflow excede o limite máximo de ${MAX_STORE_FILES} arquivos.`);
                }
                if (st.size > MAX_STORE_BYTES - totalBytes) {
                    throw new Error(`O workflow excede o limite máximo de ${MAX_STORE_BYTES} bytes.`);
                }
                const bytes = await readFile(absPath);
                totalBytes += bytes.length;
                if (totalBytes > MAX_STORE_BYTES) {
                    throw new Error(`O workflow excede o limite máximo de ${MAX_STORE_BYTES} bytes.`);
                }
                const mode = (st.mode & 0o111) !== 0 ? "100755" : "100644";
                entries.push({ rel, mode, bytes });
            }
            else {
                throw new Error(`Tipo de entrada não suportado no workflow: "${rel}".`);
            }
        }
    };
    await walk(rootDir, "");
    entries.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
    const hash = createHash("sha256");
    for (const entry of entries) {
        hash.update(`file\0${entry.rel}\0${entry.mode}\0${entry.bytes.length}\0`);
        hash.update(entry.bytes);
        hash.update("\0");
    }
    return `sha256:${hash.digest("hex")}`;
}
async function copyLocalWorkflowToStaging(sourceDir, stagingDir) {
    const rootStat = await lstat(sourceDir);
    const relativeStore = path.relative(await realpath(sourceDir), await realpath(stagingDir));
    if (!relativeStore.startsWith(".." + path.sep) && !path.isAbsolute(relativeStore)) {
        throw new Error("A origem local não pode conter o store de workflows.");
    }
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
        throw new Error(`Diretório local de workflow inválido ou symlink: "${sourceDir}".`);
    }
    const manifestPath = path.join(sourceDir, "workflow.toml");
    let manifestStat;
    try {
        manifestStat = await lstat(manifestPath);
    }
    catch {
        throw new Error(`Manifesto "workflow.toml" não encontrado em "${sourceDir}".`);
    }
    if (manifestStat.isSymbolicLink() || !manifestStat.isFile() || manifestStat.nlink > 1) {
        throw new Error(`Manifesto "workflow.toml" inválido ou inseguro em "${sourceDir}".`);
    }
    let fileCount = 0;
    let totalBytes = 0;
    const copyWalk = async (srcDir, dstDir, relPrefix) => {
        await mkdir(dstDir, { recursive: true });
        const items = await readdir(srcDir, { withFileTypes: true });
        items.sort((a, b) => a.name.localeCompare(b.name));
        for (const item of items) {
            if (!relPrefix && item.name === ".git")
                continue;
            const rel = relPrefix ? `${relPrefix}/${item.name}` : item.name;
            assertSafeRelativeEntryPath(rel);
            const srcPath = path.join(srcDir, item.name);
            const dstPath = path.join(dstDir, item.name);
            const st = await lstat(srcPath);
            if (st.isSymbolicLink()) {
                throw new Error(`Symlink proibido no diretório local do workflow: "${rel}".`);
            }
            if (st.isDirectory()) {
                await copyWalk(srcPath, dstPath, rel);
            }
            else if (st.isFile()) {
                if (st.nlink > 1) {
                    throw new Error(`Hardlink proibido no diretório local do workflow: "${rel}".`);
                }
                fileCount += 1;
                if (fileCount > MAX_STORE_FILES) {
                    throw new Error(`O workflow excede o limite máximo de ${MAX_STORE_FILES} arquivos.`);
                }
                if (st.size > MAX_STORE_BYTES - totalBytes) {
                    throw new Error(`O workflow excede o limite máximo de ${MAX_STORE_BYTES} bytes.`);
                }
                const bytes = await readFile(srcPath);
                totalBytes += bytes.length;
                if (totalBytes > MAX_STORE_BYTES) {
                    throw new Error(`O workflow excede o limite máximo de ${MAX_STORE_BYTES} bytes.`);
                }
                await writeFile(dstPath, bytes, { flag: "wx", mode: 0o644 });
                if ((st.mode & 0o111) !== 0) {
                    await chmod(dstPath, 0o755);
                }
            }
            else {
                throw new Error(`Entrada não suportada no workflow local: "${rel}".`);
            }
        }
    };
    await copyWalk(sourceDir, stagingDir, "");
}
async function materializeGitWorkflowToStaging(source, stagingDir, options) {
    const workTmp = await mkdtemp(path.join(os.tmpdir(), "devx-git-fetch-"));
    const bareRepo = path.join(workTmp, "repo.git");
    const emptyHooks = path.join(workTmp, "hooks");
    try {
        await Promise.all([mkdir(bareRepo, { recursive: true }), mkdir(emptyHooks, { recursive: true })]);
        const initRes = await runGit(["init", "--bare", "--quiet"], {
            cwd: bareRepo,
            emptyHooksDir: emptyHooks,
            allowFileProtocol: options.allowFileProtocol,
        });
        if (initRes.exitCode !== 0) {
            throw new Error(`Falha ao inicializar repositório temporário Git: ${initRes.stderr}`);
        }
        if (options.restrictSources) {
            // O Git segue redirecionamentos HTTP por padrão. Restrinja apenas este repositório temporário.
            const config = await runGit(["config", "--local", "http.followRedirects", "false"], {
                cwd: bareRepo, emptyHooksDir: emptyHooks,
            });
            if (config.exitCode !== 0)
                throw new GovernanceViolationError("allowedWorkflowSources", "Política de governança (allowedWorkflowSources): não foi possível bloquear redirecionamentos Git.");
        }
        let ref = source.ref ?? "HEAD";
        if (ref !== "HEAD" && !FULL_COMMIT_SHA_RE.test(ref) && !ref.startsWith("refs/")) {
            const names = [`refs/heads/${ref}`, `refs/tags/${ref}`];
            const refs = await runGit(["ls-remote", "--refs", "--", source.url, ...names], {
                cwd: bareRepo, emptyHooksDir: emptyHooks, allowFileProtocol: options.allowFileProtocol,
            });
            const matches = refs.stdout.toString("utf8").split("\n")
                .map((line) => line.split("\t")[1]).filter((name) => !!name && names.includes(name));
            if (refs.exitCode !== 0 || !matches.length) {
                throw new Error(`Falha ao baixar referência "${ref}" de "${source.canonicalSource}". ${refs.stderr}`);
            }
            if (matches.length > 1)
                throw new Error(`Referência Git ambígua: use refs/heads/${ref} ou refs/tags/${ref}.`);
            ref = matches[0];
        }
        const fetchArgs = ["fetch", "--no-tags", "--depth", "1", "--", source.url, ref];
        let fetchRes = await runGit(fetchArgs, {
            cwd: bareRepo,
            emptyHooksDir: emptyHooks,
            allowFileProtocol: options.allowFileProtocol,
        });
        // If fetching a pinned commit SHA with --depth 1 failed (server doesn't allow direct SHA fetch), try full fetch.
        let targetCommitish = "FETCH_HEAD";
        if (fetchRes.exitCode !== 0 && source.ref && FULL_COMMIT_SHA_RE.test(source.ref)) {
            fetchRes = await runGit(["fetch", "--no-tags", "--", source.url], {
                cwd: bareRepo,
                emptyHooksDir: emptyHooks,
                allowFileProtocol: options.allowFileProtocol,
            });
            targetCommitish = source.ref;
        }
        if (fetchRes.exitCode !== 0) {
            throw new Error(`Falha ao baixar workflow de "${source.canonicalSource}"${source.ref ? `#${source.ref}` : ""}: ${fetchRes.stderr || `git exit ${fetchRes.exitCode}`}`);
        }
        const revRes = await runGit(["rev-parse", "--verify", `${targetCommitish}^{commit}`], {
            cwd: bareRepo,
            emptyHooksDir: emptyHooks,
            allowFileProtocol: options.allowFileProtocol,
        });
        if (revRes.exitCode !== 0) {
            throw new Error(`Não foi possível resolver o commit para "${source.canonicalSource}"${source.ref ? `#${source.ref}` : ""}: ${revRes.stderr}`);
        }
        const commit = revRes.stdout.toString("utf8").trim();
        if (!FULL_COMMIT_SHA_RE.test(commit) || (source.ref && FULL_COMMIT_SHA_RE.test(source.ref) && source.ref.toLowerCase() !== commit)) {
            throw new Error(`Commit Git inválido retornado: "${commit}".`);
        }
        const treeSpec = source.subpath ? `${commit}:${source.subpath}` : commit;
        const lsRes = await runGit(["ls-tree", "-r", "-z", treeSpec], {
            cwd: bareRepo,
            emptyHooksDir: emptyHooks,
            allowFileProtocol: options.allowFileProtocol,
        });
        if (lsRes.exitCode !== 0) {
            throw new Error(`Árvore não encontrada em "${source.canonicalSource}"${source.subpath ? ` (subpasta "${source.subpath}")` : ""}: ${lsRes.stderr}`);
        }
        const records = new TextDecoder("utf-8", { fatal: true }).decode(lsRes.stdout).split("\0").filter(Boolean);
        if (records.length === 0) {
            throw new Error(`Pasta de workflow vazia em "${source.canonicalSource}".`);
        }
        if (records.length > MAX_STORE_FILES) {
            throw new Error(`Workflow excede o limite máximo de ${MAX_STORE_FILES} arquivos.`);
        }
        const blobs = [];
        let hasManifest = false;
        const lowerSeen = new Set();
        for (const rec of records) {
            const tabIdx = rec.indexOf("\t");
            if (tabIdx === -1)
                throw new Error("Registro inválido na árvore Git.");
            const meta = rec.slice(0, tabIdx).split(" ");
            const relPath = rec.slice(tabIdx + 1);
            const mode = meta[0] ?? "";
            const objType = meta[1] ?? "";
            const oid = meta[2] ?? "";
            if (mode === "120000") {
                throw new Error(`Symlink proibido encontrado no repositório Git: "${relPath}".`);
            }
            if (mode === "160000" || objType === "commit") {
                throw new Error(`Submódulo/gitlink proibido encontrado no repositório Git: "${relPath}".`);
            }
            if (!FULL_COMMIT_SHA_RE.test(oid) || objType !== "blob" || (mode !== "100644" && mode !== "100755")) {
                throw new Error(`Tipo de entrada Git não suportado (${mode} ${objType}): "${relPath}".`);
            }
            assertSafeRelativeEntryPath(relPath);
            const lower = relPath.normalize("NFC").toLowerCase();
            if (lowerSeen.has(lower)) {
                throw new Error(`Colisão de nomes por maiúsculas/minúsculas no repositório: "${relPath}".`);
            }
            lowerSeen.add(lower);
            if (relPath === "workflow.toml")
                hasManifest = true;
            blobs.push({ mode, oid, relPath });
        }
        if (!hasManifest) {
            throw new Error(`Manifesto "workflow.toml" não encontrado em "${source.canonicalSource}".`);
        }
        await mkdir(stagingDir, { recursive: true });
        let totalBytes = 0;
        for (const blob of blobs) {
            const catRes = await runGit(["cat-file", "blob", blob.oid], {
                cwd: bareRepo,
                emptyHooksDir: emptyHooks,
                allowFileProtocol: options.allowFileProtocol,
            });
            if (catRes.exitCode !== 0) {
                throw new Error(`Falha ao extrair arquivo "${blob.relPath}" do Git: ${catRes.stderr}`);
            }
            totalBytes += catRes.stdout.length;
            if (totalBytes > MAX_STORE_BYTES) {
                throw new Error(`Workflow excede o limite máximo de ${MAX_STORE_BYTES} bytes.`);
            }
            const destPath = path.join(stagingDir, ...blob.relPath.split("/"));
            await mkdir(path.dirname(destPath), { recursive: true });
            await writeFile(destPath, catRes.stdout, { flag: "wx", mode: 0o644 });
            if (blob.mode === "100755") {
                await chmod(destPath, 0o755);
            }
        }
        return { commit };
    }
    finally {
        await rm(workTmp, { recursive: true, force: true });
    }
}
export class WorkflowStore {
    devxHomeDir;
    storeDir;
    lockFilePath;
    lockMutexPath;
    reservedBuiltinIds;
    allowFileGitUrl;
    sourcePolicies = [];
    constructor(options = {}) {
        const homeDir = path.resolve(options.homeDir ?? os.homedir());
        this.devxHomeDir = path.join(homeDir, ".devx");
        this.storeDir = path.join(this.devxHomeDir, "store");
        this.lockFilePath = path.join(this.devxHomeDir, "workflows.lock.toml");
        this.lockMutexPath = path.join(this.devxHomeDir, ".workflows.lock");
        this.reservedBuiltinIds = options.reservedBuiltinIds ?? RESERVED_BUILTIN_WORKFLOW_IDS;
        this.allowFileGitUrl = options.allowFileGitUrl ?? false;
        if (options.governance?.allowedWorkflowSources)
            this.sourcePolicies.push(options.governance);
    }
    /** Aplica a política do harness sem relaxar nem alterar a política de um store compartilhado. */
    withGovernance(policy) {
        if (!policy?.allowedWorkflowSources || this.sourcePolicies.includes(policy))
            return this;
        const scoped = new WorkflowStore({
            homeDir: path.dirname(this.devxHomeDir),
            reservedBuiltinIds: this.reservedBuiltinIds,
            allowFileGitUrl: this.allowFileGitUrl,
            governance: policy,
        });
        scoped.sourcePolicies.push(...this.sourcePolicies);
        return scoped;
    }
    /**
     * Reads `~/.devx/workflows.lock.toml`. Returns empty lock when the file does not yet exist;
     * throws a clear PT-BR error if the lockfile exists but is corrupted or unreadable.
     */
    async readLock() {
        try {
            const stat = await lstat(this.lockFilePath);
            if (!stat.isFile() || stat.nlink !== 1)
                throw new Error("Lockfile de workflows inseguro.");
        }
        catch (err) {
            if (err.code === "ENOENT") {
                return emptyLock();
            }
            throw err;
        }
        const lock = await parseTomlFile(this.lockFilePath, WorkflowsLockSchema);
        this.validateLock(lock);
        return lock;
    }
    validateLock(lock) {
        const visited = new Set();
        const digestByDir = new Map();
        for (const [root, key] of Object.entries(lock.roots)) {
            const depths = new Map();
            const visit = (id, target, depth) => {
                const node = lock.nodes[target];
                // Um ID reservado é aceito aqui: o built-in pode ter surgido depois da instalação, e a
                // remoção precisa ler o lockfile. `add` recusa esses IDs e o catálogo os ignora.
                if (!node || node.id !== id) {
                    throw new Error(`Lockfile inconsistente: nó ausente ou incompatível para "${id}" (${target}).`);
                }
                if (depth > MAX_WORKFLOW_DEPTH)
                    throw new Error("Ciclo ou profundidade excessiva no lockfile.");
                if ((depths.get(target) ?? -1) >= depth)
                    return;
                depths.set(target, depth);
                if (depths.size > MAX_GRAPH_NODES)
                    throw new Error("Grafo excessivo no lockfile.");
                const digest = digestByDir.get(node.store_dir);
                if (digest && digest !== node.digest)
                    throw new Error("Colisão de digest no lockfile.");
                digestByDir.set(node.store_dir, node.digest);
                visited.add(target);
                for (const [dep, child] of Object.entries(node.deps)) {
                    if (child.startsWith("builtin:")) {
                        if (!this.reservedBuiltinIds.has(child.slice(8)))
                            throw new Error("Dependência embutida inválida no lockfile.");
                    }
                    else
                        visit(dep, child, depth + 1);
                }
                const source = parseWorkflowSource(node.source + (node.ref ? `#${node.ref}` : ""), {
                    allowLocal: node.source_kind === "local", allowFileGitUrl: this.allowFileGitUrl,
                });
                if (source.kind !== node.source_kind || source.canonicalSource !== node.source ||
                    (source.kind === "git" ? !node.commit || source.subpath !== node.subpath || source.ref !== node.ref
                        : node.commit || node.subpath || node.ref) ||
                    target !== resolutionKey(node) || node.store_dir !== `${id}@${node.digest.slice(7, 19)}`) {
                    throw new Error(`Lockfile inconsistente: identidade inválida para "${target}".`);
                }
            };
            visit(root, key, 0);
        }
        if (visited.size !== Object.keys(lock.nodes).length)
            throw new Error("Lockfile inconsistente: nós órfãos.");
    }
    /** Primeiro ID do grafo que pertence a um workflow embutido. */
    findBuiltinConflict(lock, rootKey) {
        const seen = new Set();
        const visit = (key) => {
            const node = lock.nodes[key];
            if (!node || seen.has(key))
                return undefined;
            seen.add(key);
            if (this.reservedBuiltinIds.has(node.id))
                return node.id;
            for (const target of Object.values(node.deps)) {
                const found = target.startsWith("builtin:") ? undefined : visit(target);
                if (found)
                    return found;
            }
        };
        return visit(rootKey);
    }
    async checkStoreDirectory() {
        const stat = await lstat(this.storeDir);
        if (!stat.isDirectory())
            throw new Error(`Diretório do store inseguro: "${this.storeDir}".`);
    }
    async verifyNode(node) {
        await this.checkStoreDirectory();
        const dir = this.resolveNodeStorePath(node);
        if (!(await lstat(dir)).isDirectory() || await computeDirectoryDigestAndVerify(dir) !== node.digest) {
            throw new Error(`Workflow instalado "${node.id}" adulterado ou inseguro em "${dir}".`);
        }
        return dir;
    }
    resolveNodeStorePath(node) {
        StoreDirNameSchema.parse(node.store_dir);
        return path.join(this.storeDir, node.store_dir);
    }
    async withStoreLock(operation) {
        return withFileLock(this.lockMutexPath, "workflow", async () => {
            // Um dono anterior suspenso não pode mais publicar o que já tinha escrito.
            const prefix = `${path.basename(this.lockFilePath)}.`;
            for (const name of await readdir(path.dirname(this.lockFilePath)).catch(() => [])) {
                if (!name.startsWith(prefix) || !/^[0-9a-f-]{36}\.tmp$/.test(name.slice(prefix.length)))
                    continue;
                await assertLockHeld();
                await rm(path.join(path.dirname(this.lockFilePath), name), { force: true }).catch(() => { });
            }
            return operation();
        });
    }
    async writeLockAtomically(lock) {
        const content = serializeWorkflowsLockToml(lock);
        this.validateLock(parseTomlString(content, WorkflowsLockSchema));
        await mkdir(this.devxHomeDir, { recursive: true });
        const tmp = `${this.lockFilePath}.${randomUUID()}.tmp`;
        try {
            await writeFile(tmp, content, { flag: "wx", mode: 0o600, flush: true });
            await assertLockHeld();
            await rename(tmp, this.lockFilePath);
        }
        finally {
            await rm(tmp, { force: true }).catch(() => { });
        }
    }
    async publishStagingToStore(snapshot, publishedDirs) {
        await mkdir(this.storeDir, { recursive: true });
        await this.checkStoreDirectory();
        const finalPath = path.join(this.storeDir, snapshot.storeDirName);
        const existingStat = await lstat(finalPath).catch((err) => {
            if (err.code !== "ENOENT")
                throw err;
            return undefined;
        });
        if (existingStat) {
            if (existingStat.isSymbolicLink() || !existingStat.isDirectory()) {
                throw new Error(`Entrada corrompida ou insegura no store: "${finalPath}".`);
            }
            const existingDigest = await computeDirectoryDigestAndVerify(finalPath);
            if (existingDigest === snapshot.digest) {
                await rm(snapshot.stagingDir, { recursive: true, force: true });
                return finalPath;
            }
            // Never overwrite a directory referenced by another resolution.
            throw new Error(`Colisão de digest detectada no store para "${snapshot.storeDirName}".`);
        }
        await assertLockHeld();
        await rename(snapshot.stagingDir, finalPath);
        publishedDirs.push(finalPath);
        return finalPath;
    }
    async materializeSource(parsed, expectedId) {
        await mkdir(this.storeDir, { recursive: true });
        await this.checkStoreDirectory();
        const stagingDir = await mkdtemp(path.join(this.storeDir, ".tmp-"));
        let commit;
        try {
            if (parsed.kind === "local") {
                await copyLocalWorkflowToStaging(parsed.localPath, stagingDir);
            }
            else {
                const gitRes = await materializeGitWorkflowToStaging(parsed, stagingDir, {
                    allowFileProtocol: this.allowFileGitUrl,
                    restrictSources: this.sourcePolicies.length > 0,
                });
                commit = gitRes.commit;
            }
            const manifestPath = path.join(stagingDir, "workflow.toml");
            const workflow = await parseTomlFile(manifestPath, WorkflowDefinitionSchema);
            if (this.reservedBuiltinIds.has(workflow.id)) {
                throw new Error(`O ID "${workflow.id}" é reservado para um workflow built-in do devx. Renomeie o id no workflow.toml antes de instalar.`);
            }
            if (expectedId && workflow.id !== expectedId) {
                throw new Error(`Incompatibilidade de dependência: esperado workflow "${expectedId}", mas "${parsed.canonicalSource}" declara id="${workflow.id}".`);
            }
            const digest = await computeDirectoryDigestAndVerify(stagingDir);
            const digestHex = digest.slice("sha256:".length);
            const storeDirName = `${workflow.id}@${digestHex.slice(0, 12)}`;
            return { workflow, stagingDir, digest, storeDirName, commit };
        }
        catch (err) {
            await rm(stagingDir, { recursive: true, force: true }).catch(() => { });
            throw err;
        }
    }
    /**
     * Resolves a workflow source and its transitive `[dependencies]` graph into staged store dirs + candidate nodes.
     */
    async resolveGraphTransaction(rawSource, options) {
        if (options.depth > MAX_WORKFLOW_DEPTH) {
            throw new Error(`Profundidade máxima de dependências (${MAX_WORKFLOW_DEPTH}) excedida em "${rawSource}".`);
        }
        const parsed = parseWorkflowSource(rawSource, {
            baseDir: options.baseDir,
            allowLocal: options.allowLocal,
            allowFileGitUrl: this.allowFileGitUrl,
        });
        if (parsed.kind === "local" && options.depth > 0 && options.baseDir) {
            const boundary = await realpath(path.dirname(options.baseDir));
            const relative = path.relative(boundary, await realpath(parsed.localPath));
            if (path.isAbsolute(rawSource.trim()) || path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep)) {
                throw new Error("Dependência local deve usar um caminho relativo dentro da pasta pai do workflow.");
            }
        }
        if (parsed.kind === "builtin") {
            throw new Error(`Workflow built-in "${parsed.id}" já faz parte do devx e não precisa ser instalado.`);
        }
        if (this.sourcePolicies.length) {
            if (parsed.kind === "local") {
                const resolved = await realpath(parsed.localPath);
                if (resolved.includes("#") || resolved !== resolved.trim()) {
                    throw new GovernanceViolationError("allowedWorkflowSources", "Política de governança (allowedWorkflowSources): caminho local ambíguo.");
                }
                for (const policy of this.sourcePolicies)
                    assertWorkflowSourceAllowedByGovernance(policy, rawSource, resolved);
                // Materialize o caminho verificado, inclusive ao atualizar uma raiz instalada.
                parsed.localPath = parsed.canonicalSource = resolved;
            }
            else {
                // Git e servidores HTTP podem interpretar escapes e segmentos relativos de modos distintos.
                if (/(?:^|[/:])\.{1,2}(?:\/|$)|[%\\]/.test(parsed.url)) {
                    throw new GovernanceViolationError("allowedWorkflowSources", "Política de governança (allowedWorkflowSources): URL Git ambígua ou com segmentos relativos.");
                }
                const source = parsed.canonicalSource + (parsed.ref ? `#${parsed.ref}` : "");
                for (const policy of this.sourcePolicies)
                    assertWorkflowSourceAllowedByGovernance(policy, rawSource, source);
            }
        }
        const txKey = parsed.kind === "git"
            ? `git:${parsed.canonicalSource}#${parsed.ref ?? ""}`
            : `local:${parsed.localPath}`;
        if (options.activeStack.includes(txKey)) {
            throw new Error(`Ciclo de dependências detectado ao instalar workflows: ${[...options.activeStack, txKey].join(" -> ")}`);
        }
        const already = options.resolvedByCacheKey.get(txKey);
        if (already) {
            if (options.expectedId && already.nodes[already.nodeKey]?.id !== options.expectedId) {
                throw new Error(`Incompatibilidade de dependência: esperado "${options.expectedId}", obtido "${already.nodes[already.nodeKey]?.id}".`);
            }
            return already;
        }
        options.seenSources.add(txKey);
        if (options.seenSources.size > MAX_GRAPH_NODES) {
            throw new Error(`Grafo de dependências excede o limite máximo de ${MAX_GRAPH_NODES} nós.`);
        }
        const snapshot = await this.materializeSource(parsed, options.expectedId);
        options.stagedDirsToCleanup.push(snapshot.stagingDir);
        const depNodes = {};
        const depMap = {};
        const requiredMcps = new Set();
        for (const stage of snapshot.workflow.stages) {
            for (const mcpId of stage.mcp_servers)
                requiredMcps.add(mcpId);
        }
        const nextStack = [...options.activeStack, txKey];
        const depEntries = Object.entries(snapshot.workflow.dependencies).sort(([a], [b]) => a.localeCompare(b));
        for (const [depId, depSpec] of depEntries) {
            if (depSpec.trim().startsWith("builtin:")) {
                const builtinTarget = depSpec.trim().slice("builtin:".length);
                if (!this.reservedBuiltinIds.has(builtinTarget)) {
                    throw new Error(`Dependência built-in desconhecida "${depSpec}" no workflow "${snapshot.workflow.id}".`);
                }
                depMap[depId] = depSpec.trim();
                continue;
            }
            const childRes = await this.resolveGraphTransaction(depSpec, {
                baseDir: parsed.kind === "local" ? parsed.localPath : undefined,
                allowLocal: parsed.kind === "local",
                expectedId: depId,
                depth: options.depth + 1,
                activeStack: nextStack,
                seenSources: options.seenSources,
                resolvedByCacheKey: options.resolvedByCacheKey,
                stagedDirsToCleanup: options.stagedDirsToCleanup,
                publishedDirs: options.publishedDirs,
            });
            Object.assign(depNodes, childRes.nodes);
            depMap[depId] = childRes.nodeKey;
            for (const m of childRes.mcpServers)
                requiredMcps.add(m);
        }
        // Also check if any `kind = "workflow"` stage references a non-builtin workflow missing from `[dependencies]`!
        for (const stage of snapshot.workflow.stages) {
            if (stage.kind === "workflow" && stage.workflow) {
                if (!depMap[stage.workflow] && !this.reservedBuiltinIds.has(stage.workflow)) {
                    throw new Error(`O workflow "${snapshot.workflow.id}" chama o sub-workflow "${stage.workflow}" na etapa "${stage.id}", mas ele não foi declarado em [dependencies].`);
                }
            }
        }
        await this.publishStagingToStore(snapshot, options.publishedDirs);
        const nodeEntry = {
            id: snapshot.workflow.id,
            version: snapshot.workflow.version,
            source: parsed.canonicalSource,
            source_kind: parsed.kind,
            ...(parsed.kind === "git" && parsed.ref ? { ref: parsed.ref } : {}),
            ...(snapshot.commit ? { commit: snapshot.commit } : {}),
            ...(parsed.kind === "git" && parsed.subpath ? { subpath: parsed.subpath } : {}),
            digest: snapshot.digest,
            store_dir: snapshot.storeDirName,
            installed_at: new Date().toISOString(),
            deps: depMap,
        };
        const nodeKey = resolutionKey(nodeEntry);
        const allNodes = { ...depNodes, [nodeKey]: nodeEntry };
        if (Object.keys(allNodes).length > MAX_GRAPH_NODES) {
            throw new Error(`Grafo de dependências excede o limite máximo de ${MAX_GRAPH_NODES} nós.`);
        }
        const result = { nodeKey, nodes: allNodes, mcpServers: requiredMcps };
        options.resolvedByCacheKey.set(txKey, result);
        return result;
    }
    pruneLockAndCollectOrphans(lock) {
        const reachableNodes = new Set();
        const visit = (nodeKey) => {
            if (reachableNodes.has(nodeKey))
                return;
            const node = lock.nodes[nodeKey];
            if (!node)
                return;
            reachableNodes.add(nodeKey);
            for (const target of Object.values(node.deps)) {
                if (!target.startsWith("builtin:"))
                    visit(target);
            }
        };
        for (const rootKey of Object.values(lock.roots)) {
            visit(rootKey);
        }
        const keptNodes = {};
        const keptStoreDirs = new Set();
        for (const key of reachableNodes) {
            const node = lock.nodes[key];
            keptNodes[key] = node;
            keptStoreDirs.add(node.store_dir);
        }
        const orphanStoreDirs = new Set();
        for (const node of Object.values(lock.nodes)) {
            if (!keptStoreDirs.has(node.store_dir)) {
                orphanStoreDirs.add(node.store_dir);
            }
        }
        return {
            nextLock: {
                version: LOCKFILE_VERSION,
                roots: { ...lock.roots },
                nodes: keptNodes,
            },
            orphanStoreDirs,
        };
    }
    // Pin exact directories while an engine lazily reads a selected graph.
    async retainGraph(rootKey) {
        const reader = path.join(this.devxHomeDir, `.workflow-reader-${process.pid}-${randomUUID()}`);
        const dirs = await this.withStoreLock(async () => {
            const lock = await this.readLock();
            const root = lock.nodes[rootKey];
            if (!root || lock.roots[root.id] !== rootKey) {
                throw new Error("O workflow mudou desde a descoberta. Recarregue o catálogo antes de executar.");
            }
            const graph = this.pruneLockAndCollectOrphans({ ...lock, roots: { [root.id]: rootKey } }).nextLock;
            const names = new Set();
            for (const node of Object.values(graph.nodes)) {
                if (!names.has(node.store_dir))
                    await this.verifyNode(node);
                names.add(node.store_dir);
            }
            await writeFile(reader, JSON.stringify([...names]), { flag: "wx", mode: 0o600 });
            try {
                // Quem assumiu a trava antes deste registro pode ter removido o grafo.
                await assertLockHeld();
            }
            catch (err) {
                await rm(reader, { force: true });
                throw err;
            }
            return names;
        });
        return async () => {
            await this.withStoreLock(async () => {
                await rm(reader, { force: true });
                const lock = await this.readLock();
                for (const node of Object.values(lock.nodes))
                    dirs.delete(node.store_dir);
                await this.removeStoreDirsSafely(dirs);
            });
        };
    }
    async rollback(lock, published, staged) {
        const protectedDirs = new Set(Object.values(lock.nodes).map((node) => node.store_dir));
        await this.removeStoreDirsSafely(published.map((dir) => path.basename(dir)).filter((name) => !protectedDirs.has(name)));
        for (const tmp of staged)
            await rm(tmp, { recursive: true, force: true }).catch(() => { });
    }
    async pruneOrphanStoreDirs(lock, candidates) {
        const kept = new Set(Object.values(lock.nodes).map((node) => node.store_dir));
        try {
            await this.checkStoreDirectory();
            // Recover published snapshots left by an interrupted process. Ignore unrelated entries.
            for (const entry of await readdir(this.storeDir, { withFileTypes: true })) {
                const name = entry.name;
                // Esta operação já publicou as próprias cópias, e só quem tem a trava cria outras: esta foi interrompida.
                if (entry.isDirectory() && /^\.tmp-[A-Za-z0-9]{6}$/.test(name)) {
                    await assertLockHeld();
                    await rm(path.join(this.storeDir, name), { recursive: true, force: true }).catch(() => { });
                    continue;
                }
                if (!entry.isDirectory() || kept.has(name) || candidates.has(name) || !StoreDirNameSchema.safeParse(name).success)
                    continue;
                try {
                    const dir = path.join(this.storeDir, name);
                    const digest = await computeDirectoryDigestAndVerify(dir);
                    const manifest = await parseTomlFile(path.join(dir, "workflow.toml"), WorkflowDefinitionSchema);
                    if (name === `${manifest.id}@${digest.slice(7, 19)}`)
                        candidates.add(name);
                }
                catch { /* Not a recognizable snapshot. */ }
            }
        }
        catch { /* Missing or unsafe store. */ }
        return this.removeStoreDirsSafely(candidates);
    }
    async removeStoreDirsSafely(dirNames) {
        const removed = [];
        const candidates = new Set(dirNames);
        if (!candidates.size)
            return removed;
        try {
            for (const file of await readdir(this.devxHomeDir, { withFileTypes: true })) {
                const match = /^\.workflow-reader-(\d+)-[a-f0-9-]+$/.exec(file.name);
                if (!match || !file.isFile())
                    continue;
                const reader = path.join(this.devxHomeDir, file.name);
                if (!isLiveProcess(Number(match[1]))) {
                    await rm(reader, { force: true });
                    continue;
                }
                for (const name of JSON.parse(await readFile(reader, "utf8")))
                    candidates.delete(name);
            }
        }
        catch {
            return removed; // An unreadable reader is safer to retain than to invalidate.
        }
        for (const name of candidates) {
            if (!StoreDirNameSchema.safeParse(name).success)
                continue;
            const fullPath = path.join(this.storeDir, name);
            try {
                await this.checkStoreDirectory();
                const st = await lstat(fullPath);
                if (!st.isDirectory())
                    continue;
                await assertLockHeld();
                await rm(fullPath, { recursive: true, force: true });
                removed.push(name);
            }
            catch {
                // Ignore already-absent dirs
            }
        }
        return removed.sort();
    }
    async add(rawSource, options = {}) {
        return this.withStoreLock(async () => {
            const currentLock = await this.readLock();
            const stagedDirsToCleanup = [];
            const publishedDirs = [];
            try {
                const resolved = await this.resolveGraphTransaction(rawSource, {
                    baseDir: options.baseDir,
                    allowLocal: true,
                    depth: 0,
                    activeStack: [],
                    seenSources: new Set(),
                    resolvedByCacheKey: new Map(),
                    stagedDirsToCleanup,
                    publishedDirs,
                });
                const rootNode = resolved.nodes[resolved.nodeKey];
                const existingRootKey = currentLock.roots[rootNode.id];
                if (existingRootKey && existingRootKey !== resolved.nodeKey) {
                    const existingNode = currentLock.nodes[existingRootKey];
                    if (existingNode && existingNode.source !== rootNode.source && !options.force) {
                        throw new Error(`Workflow "${rootNode.id}" já está instalado a partir de "${existingNode.source}". Remova antes com \`devx workflow remove ${rootNode.id}\` ou use \`--force\`.`);
                    }
                }
                const mergedLock = {
                    version: LOCKFILE_VERSION,
                    roots: { ...currentLock.roots, [rootNode.id]: resolved.nodeKey },
                    nodes: { ...resolved.nodes, ...currentLock.nodes },
                };
                const { nextLock, orphanStoreDirs } = this.pruneLockAndCollectOrphans(mergedLock);
                await this.writeLockAtomically(nextLock);
                await this.pruneOrphanStoreDirs(nextLock, orphanStoreDirs);
                return {
                    id: rootNode.id,
                    version: rootNode.version,
                    nodeKey: resolved.nodeKey,
                    source: rootNode.source,
                    sourceKind: rootNode.source_kind,
                    ref: rootNode.ref,
                    commit: rootNode.commit,
                    storePath: this.resolveNodeStorePath(rootNode),
                    dependencies: { ...rootNode.deps },
                    requiredMcpServers: Array.from(resolved.mcpServers).sort(),
                };
            }
            catch (err) {
                await this.rollback(currentLock, publishedDirs, stagedDirsToCleanup);
                throw err;
            }
        });
    }
    async update(targetId) {
        return this.withStoreLock(async () => {
            const currentLock = await this.readLock();
            // Uma raiz em conflito não pode impedir a atualização das demais.
            const targetIds = targetId ? [targetId] : Object.keys(currentLock.roots).sort()
                .filter((id) => !this.findBuiltinConflict(currentLock, currentLock.roots[id]));
            if (targetId !== undefined && !Object.hasOwn(currentLock.roots, targetId)) {
                throw new Error(`Workflow instalado "${targetId}" não encontrado.`);
            }
            if (targetId !== undefined && this.reservedBuiltinIds.has(targetId)) {
                throw new Error(`O ID "${targetId}" agora pertence a um workflow embutido do devx. Remova o instalado com \`devx workflow remove ${targetId}\`.`);
            }
            if (targetIds.length === 0)
                return [];
            const stagedDirsToCleanup = [];
            const publishedDirs = [];
            const nextRoots = { ...currentLock.roots };
            const nextNodes = { ...currentLock.nodes };
            const updatedReports = [];
            try {
                const sharedCache = new Map();
                for (const id of targetIds) {
                    const oldKey = currentLock.roots[id];
                    const oldNode = currentLock.nodes[oldKey];
                    if (!oldNode) {
                        throw new Error(`Lockfile inconsistente: nó "${oldKey}" ausente para "${id}".`);
                    }
                    const spec = oldNode.source_kind === "git"
                        ? `${oldNode.source}${oldNode.ref ? `#${oldNode.ref}` : ""}`
                        : oldNode.source;
                    const resolved = await this.resolveGraphTransaction(spec, {
                        baseDir: oldNode.source_kind === "local" ? path.dirname(oldNode.source) : undefined,
                        allowLocal: oldNode.source_kind === "local",
                        expectedId: id,
                        depth: 0,
                        activeStack: [],
                        seenSources: new Set(),
                        resolvedByCacheKey: sharedCache,
                        stagedDirsToCleanup,
                        publishedDirs,
                    });
                    nextRoots[id] = resolved.nodeKey;
                    for (const [key, node] of Object.entries(resolved.nodes))
                        nextNodes[key] ??= node;
                    const rootNode = resolved.nodes[resolved.nodeKey];
                    updatedReports.push({
                        id: rootNode.id,
                        version: rootNode.version,
                        nodeKey: resolved.nodeKey,
                        source: rootNode.source,
                        sourceKind: rootNode.source_kind,
                        ref: rootNode.ref,
                        commit: rootNode.commit,
                        storePath: this.resolveNodeStorePath(rootNode),
                        dependencies: { ...rootNode.deps },
                        requiredMcpServers: Array.from(resolved.mcpServers).sort(),
                    });
                }
                const { nextLock, orphanStoreDirs } = this.pruneLockAndCollectOrphans({
                    version: LOCKFILE_VERSION,
                    roots: nextRoots,
                    nodes: nextNodes,
                });
                await this.writeLockAtomically(nextLock);
                await this.pruneOrphanStoreDirs(nextLock, orphanStoreDirs);
                return updatedReports;
            }
            catch (err) {
                await this.rollback(currentLock, publishedDirs, stagedDirsToCleanup);
                throw err;
            }
        });
    }
    async remove(targetId) {
        return this.withStoreLock(async () => {
            const currentLock = await this.readLock();
            const removedKey = currentLock.roots[targetId];
            if (!Object.hasOwn(currentLock.roots, targetId)) {
                throw new Error(`Workflow instalado "${targetId}" não encontrado.`);
            }
            const nextRoots = { ...currentLock.roots };
            delete nextRoots[targetId];
            // Check which remaining roots still reference this node (as a transitive dependency).
            const stillReferencedBy = [];
            for (const [rootId, rootKey] of Object.entries(nextRoots)) {
                const seen = new Set();
                const stack = [rootKey];
                while (stack.length > 0) {
                    const cur = stack.pop();
                    if (seen.has(cur))
                        continue;
                    seen.add(cur);
                    if (cur === removedKey) {
                        stillReferencedBy.push(rootId);
                        break;
                    }
                    const node = currentLock.nodes[cur];
                    if (node) {
                        for (const dep of Object.values(node.deps)) {
                            if (!dep.startsWith("builtin:"))
                                stack.push(dep);
                        }
                    }
                }
            }
            const { nextLock, orphanStoreDirs } = this.pruneLockAndCollectOrphans({
                version: LOCKFILE_VERSION,
                roots: nextRoots,
                nodes: currentLock.nodes,
            });
            await this.writeLockAtomically(nextLock);
            const prunedStoreDirs = await this.pruneOrphanStoreDirs(nextLock, orphanStoreDirs);
            return {
                removedId: targetId,
                prunedStoreDirs,
                stillReferencedBy: stillReferencedBy.sort(),
            };
        });
    }
    async list() {
        const lock = await this.readLock();
        const rootKeys = new Set(Object.values(lock.roots));
        const entries = [];
        for (const [nodeKey, node] of Object.entries(lock.nodes).sort(([a], [b]) => a.localeCompare(b))) {
            const storePath = this.resolveNodeStorePath(node);
            let missing = false;
            let altered = false;
            try {
                await this.verifyNode(node);
            }
            catch {
                missing = true;
                altered = await lstat(storePath).then(() => true, (err) => err.code !== "ENOENT");
            }
            const builtinConflict = this.findBuiltinConflict(lock, nodeKey);
            entries.push({
                id: node.id,
                nodeKey,
                version: node.version,
                source: node.source,
                sourceKind: node.source_kind,
                ref: node.ref,
                commit: node.commit,
                isRoot: rootKeys.has(nodeKey) && lock.roots[node.id] === nodeKey,
                storePath,
                deps: { ...node.deps },
                ...(missing ? { missing: true } : {}),
                ...(altered ? { altered: true } : {}),
                ...(builtinConflict ? { builtinConflict } : {}),
            });
        }
        return entries;
    }
}
//# sourceMappingURL=workflow-store.js.map