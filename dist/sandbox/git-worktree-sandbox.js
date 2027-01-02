import { assertLockHeld, LockLostError, withFileLock } from "../core/file-lock.js";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, chmod, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rename, rm, rmdir, stat, symlink, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
const execFileAsync = promisify(execFile);
const DEFAULT_MAX_PATCH_BYTES = 16_384;
const GIT_MAX_BUFFER = 50 * 1024 * 1024;
const ANSI_ESCAPE_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
export function resolveWorktreesRoot(homeDir) {
    if (homeDir) {
        return path.join(path.resolve(homeDir), ".devx", "worktrees");
    }
    if (process.env.DEVX_HOME && process.env.DEVX_HOME.trim()) {
        return path.join(path.resolve(process.env.DEVX_HOME.trim()), "worktrees");
    }
    return path.join(path.resolve(os.homedir()), ".devx", "worktrees");
}
export function sanitizeTerminalDiffText(text) {
    return text.replace(ANSI_ESCAPE_RE, "").replace(/[\r\x80-\x9f\u202a-\u202e\u2066-\u2069]/g, "");
}
export function stripDiffForStorage(diff) {
    return {
        filesChanged: diff.filesChanged,
        insertions: diff.insertions,
        deletions: diff.deletions,
        statText: sanitizeTerminalDiffText(diff.statText).slice(0, 8192),
        files: diff.files.slice(0, 200),
    };
}
function buildCleanGitEnv() {
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
        if (/^GIT_/i.test(key))
            delete env[key];
    }
    env.LC_ALL = "C";
    env.GIT_OPTIONAL_LOCKS = "0";
    env.GIT_TERMINAL_PROMPT = "0";
    env.GIT_NO_REPLACE_OBJECTS = "1";
    return env;
}
const gitDefaults = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "color.ui=false",
    "-c", "core.quotePath=false", "-c", "add.ignoreErrors=false"];
const statusArgs = ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"];
const diffArgs = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--find-renames",
    "--ignore-submodules=none", "--submodule=short"];
function checkOid(value) {
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value))
        throw new Error("Identificador de commit inválido.");
}
async function runGit(args, cwd, options) {
    const running = execFileAsync("git", [...gitDefaults, ...args], {
        cwd,
        env: { ...buildCleanGitEnv(), ...(options?.index ? { GIT_INDEX_FILE: options.index } : {}) },
        maxBuffer: options?.maxBuffer ?? GIT_MAX_BUFFER,
        encoding: "utf8",
    });
    if (options?.input !== undefined) {
        running.child.stdin?.on("error", () => { }); // O Git pode encerrar antes de ler toda a entrada.
        running.child.stdin?.end(options.input);
    }
    const result = await running;
    return {
        stdout: result.stdout ?? "",
        stderr: result.stderr ?? "",
    };
}
async function applyPatch(cwd, patch, args = [], index) {
    return new Promise((resolve) => {
        const child = execFile("git", [...gitDefaults, "apply", ...args, "--whitespace=nowarn", "-"], { cwd, env: { ...buildCleanGitEnv(), ...(index ? { GIT_INDEX_FILE: index } : {}) }, encoding: "utf8", maxBuffer: GIT_MAX_BUFFER }, (error, _, stderr) => resolve({ code: error ? 1 : 0, stderr: sanitizeTerminalDiffText(stderr) }));
        child.stdin?.on("error", () => { }); // O Git pode fechar o pipe antes de consumir um patch inválido.
        child.stdin?.end(patch);
    });
}
const GITLINK = "160000";
const FINAL_CHECKPOINT = { stageId: "final", stageName: "Alterações finais", attempt: 1 };
function checkpointMessage(meta) {
    return `devx checkpoint: ${meta.stageId} (tentativa ${meta.attempt})`;
}
async function isFinalCheckpoint({ originalRoot, headCommit }, tip) {
    const log = await runGit(["log", "-1", "--no-show-signature", "--format=%P%n%ae%n%s", tip], originalRoot).then(result => result.stdout.trim(), () => "");
    return log === `${headCommit}\ndevx@local\n${checkpointMessage(FINAL_CHECKPOINT)}`;
}
function parseEntries(stdout) {
    return stdout.split("\0").filter(Boolean).map(line => {
        const tab = line.indexOf("\t");
        const [mode = "", ...rest] = line.slice(0, tab).split(" ");
        return { mode, oid: rest.find(value => value.length >= 40) ?? "", path: line.slice(tab + 1) };
    });
}
// Pastas e gitlinks de uma árvore, sem listar os arquivos comuns.
async function listDirectories(cwd, tree) {
    return parseEntries((await runGit(["ls-tree", "-r", "-d", "-z", tree], cwd)).stdout);
}
async function listGitlinks(cwd, tree) {
    return new Map((await listDirectories(cwd, tree)).filter(entry => entry.mode === GITLINK).map(entry => [entry.path, entry.oid]));
}
async function isRepository(dir) {
    const git = path.join(dir, ".git");
    const info = await stat(git).catch((error) => {
        if (error.code !== "ENOENT" && error.code !== "ENOTDIR")
            throw error;
        return undefined;
    });
    if (info?.isFile())
        return (await readFile(git, "utf8")).startsWith("gitdir:");
    return Boolean(info?.isDirectory() && (await inspectPath(path.join(git, "HEAD")) || await inspectPath(path.join(git, "objects"))));
}
async function innerHead(dir) {
    return runGit(["--git-dir=" + path.join(dir, ".git"), "rev-parse", "--verify", "--quiet", "HEAD"], dir)
        .then(result => result.stdout.trim(), () => undefined);
}
async function treeOf(cwd, commit = "HEAD") {
    return (await runGit(["rev-parse", "--verify", `${commit}^{tree}`], cwd)).stdout.trim();
}
// Sem oid, o caminho sai do índice.
async function editGitlinks(wt, edits, options = {}) {
    if (!edits.length)
        return;
    const zero = "0".repeat(wt.baseCommit.length);
    const input = edits.map(({ path: name, oid }) => `${oid ? GITLINK : "0"} ${oid ?? zero}\t${name}\0`).join("");
    await runGit(["update-index", "-z", "--index-info"], wt.worktreePath, { ...options, input });
}
// Prepara no índice tudo o que está na worktree e devolve a árvore resultante.
async function stageAll(wt, options = {}) {
    const cwd = wt.worktreePath;
    await runGit(["read-tree", "HEAD"], cwd, options);
    const [current, sparse] = await Promise.all([
        listGitlinks(cwd, "HEAD"),
        runGit(["config", "--type=bool", "--get", "core.sparseCheckout"], cwd).then(result => result.stdout.trim() === "true", () => false),
    ]);
    const base = current.size ? await listGitlinks(cwd, wt.baseCommit) : current;
    // O Git também recusa um repositório interno com outro formato de hash.
    const hasCommit = async (name) => (await innerHead(path.join(cwd, name)))?.length === wt.baseCommit.length;
    const unborn = [];
    const removed = [];
    for (const name of current.keys()) {
        if (!await isRepository(path.join(cwd, name))) {
            // Sem o .git interno, o Git ignoraria os arquivos enquanto o gitlink existisse.
            if (!base.has(name))
                removed.push({ path: name });
        }
        else if (!await hasCommit(name))
            unborn.push(name);
    }
    await editGitlinks(wt, removed, options);
    // O Git só lista uma pasta não rastreada com barra final quando ela é outro repositório.
    const others = (await runGit(["ls-files", "--others", "--exclude-standard", "-z"], cwd, options)).stdout.split("\0");
    const added = [];
    for (const name of others.filter(item => item.endsWith("/")).map(item => item.slice(0, -1))) {
        if (await hasCommit(name))
            continue;
        // Um gitlink provisório mostra o repositório sem commits no diff e o preserva nas próximas reversões.
        added.push({ path: name, oid: "1".padStart(wt.baseCommit.length, "0") });
        unborn.push(name);
    }
    await editGitlinks(wt, added, options);
    const add = { ...options, input: [".", ...unborn.map(name => `:(exclude,literal)${name}`)].map(spec => spec + "\0").join("") };
    const pathspec = ["--pathspec-from-file=-", "--pathspec-file-nul"];
    await runGit(["add", "-A", ...pathspec], cwd, add).catch((error) => {
        // Código 1: há arquivos fora do sparse-checkout, incluídos abaixo.
        if (!sparse || error.code !== 1)
            throw error;
    });
    // Fora do sparse-checkout, um arquivo ausente não foi excluído; inclua apenas os presentes.
    if (sparse)
        await runGit(["add", "--sparse", "--ignore-removal", ...pathspec], cwd, add);
    return { tree: (await runGit(["write-tree"], cwd, options)).stdout.trim(), sparse };
}
// Um índice privado inclui novos arquivos sem alterar a área de preparação do usuário.
async function snapshot(wt) {
    const dir = await mkdtemp(path.join(os.tmpdir(), "devx-index-"));
    try {
        return (await stageAll(wt, { index: path.join(dir, "index") })).tree;
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
}
// Submódulos da base com commits, arquivos ou índice que o gitlink original não representa.
async function findDirtySubmodules(wt, base) {
    const dirty = [];
    for (const [name, oid] of base ?? await listGitlinks(wt.worktreePath, wt.baseCommit)) {
        const dir = path.join(wt.worktreePath, name);
        if (!(await inspectPath(dir))?.isDirectory())
            continue;
        if (await isRepository(dir)
            ? await innerHead(dir) !== oid || (await runGit(statusArgs, dir)).stdout.trim()
            : (await readdir(dir)).length)
            dirty.push(name);
    }
    return dirty;
}
// Pastas versionadas que também contêm um .git próprio.
async function findNestedGitDirs(wt, entries) {
    const found = await Promise.all(entries.filter(entry => entry.mode !== GITLINK).map(async ({ path: name }) => await isRepository(path.join(wt.worktreePath, name)) ? name : undefined));
    return found.filter(name => name !== undefined);
}
async function findInnerRepositories(wt, tree) {
    const [base, entries] = await Promise.all([
        listGitlinks(wt.worktreePath, wt.baseCommit),
        listDirectories(wt.worktreePath, tree),
    ]);
    const current = new Map(entries.filter(entry => entry.mode === GITLINK).map(entry => [entry.path, entry.oid]));
    const [gitDirs, dirty] = await Promise.all([findNestedGitDirs(wt, entries), findDirtySubmodules(wt, base)]);
    return {
        gitlinks: [...current.keys()].filter(name => !base.has(name)),
        gitDirs,
        submodules: [...base].filter(([name, oid]) => current.get(name) !== oid || dirty.includes(name)).map(([name]) => name),
    };
}
// Um patch não transporta repositórios internos. Informe o motivo antes de remover a única cópia.
async function describeInnerRepositories(wt, tree, includeNested = false) {
    const { gitlinks, gitDirs, submodules } = await findInnerRepositories(wt, tree);
    const nested = includeNested ? [] : [...gitlinks, ...gitDirs];
    const reasons = [];
    if (nested.length) {
        reasons.push(`Repositório Git aninhado na worktree: ${listPaths(nested)}. ` +
            "O devx não aplica repositórios internos nem os remove, para não perder o conteúdo. " +
            "Remova a pasta .git interna para incluir os arquivos ou mova o repositório para fora da worktree. " +
            "Para aplicar os arquivos como comuns e guardar o histórico interno, execute `devx worktree apply <runId> --include-nested`.");
    }
    if (submodules.length) {
        reasons.push(`Submódulo alterado na worktree: ${listPaths(submodules)}. ` +
            "O devx não aplica mudanças em submódulos. Volte ao commit original dentro do submódulo, sem alterações pendentes, ou integre a branch manualmente.");
    }
    return reasons.length ? reasons.join(" ") : undefined;
}
const listPaths = (names) => names.slice(0, 10).map(displayPath).join(", ") + (names.length > 10 ? ` e mais ${names.length - 10}` : "");
const splitNames = (stdout) => stdout.split("\0").filter(Boolean);
/** Arquivos que o próprio repositório interno versiona ou não ignora. */
async function listNestedFiles(wt, name) {
    const dir = path.join(wt.worktreePath, name);
    const git = path.join(dir, ".git");
    if (await realpath(dir) !== dir || !(await lstat(git)).isDirectory()) {
        throw new Error(`O .git de "${displayPath(name)}" aponta para outro lugar. Integre esse repositório manualmente.`);
    }
    const listFiles = async (...args) => splitNames((await runGit([`--git-dir=${git}`, `--work-tree=${dir}`, "ls-files", "-z", ...args], dir)).stdout);
    const [staged, others, deleted] = await Promise.all([
        listFiles("--stage"), listFiles("--others", "--exclude-standard"), listFiles("--deleted"),
    ]);
    const inner = [...staged.filter(entry => entry.startsWith(GITLINK)).map(entry => entry.slice(entry.indexOf("\t") + 1)), ...others.filter(entry => entry.endsWith("/"))];
    if (inner.length) {
        throw new Error(`O repositório "${displayPath(name)}" contém outros repositórios: ${listPaths(inner)}. Integre-os manualmente.`);
    }
    const missing = new Set(deleted);
    return [...new Set([...staged.map(entry => entry.slice(entry.indexOf("\t") + 1)), ...others])]
        .filter(file => !missing.has(file)).map(file => `${name}/${file}`);
}
const nestedBackupPath = (wt) => `${wt.worktreePath}.git-internos`;
/** Histórico de repositórios internos guardado por --include-nested, inclusive o de uma aplicação interrompida. */
export async function findNestedBackup(wt) {
    const backup = nestedBackupPath(wt);
    return await inspectPath(backup) ? backup : undefined;
}
async function restoreNestedGit(wt, name) {
    const backup = nestedBackupPath(wt);
    try {
        // Quem assumiu a trava pode ter guardado este mesmo .git para remover a worktree em seguida.
        await assertLockHeld();
        await moveDirectory(path.join(backup, name, ".git"), path.join(wt.worktreePath, name, ".git"));
    }
    catch (error) {
        throw new Error(`O histórico de "${displayPath(name)}" não voltou à worktree e está em ${path.join(backup, name, ".git")}: ${sanitizeTerminalDiffText(error.message)}`);
    }
    for (let dir = path.join(backup, name); dir.startsWith(backup); dir = path.dirname(dir))
        await rmdir(dir).catch(() => { });
}
/** Uma queda pode deixar os .git guardados com a worktree aberta. Sem devolvê-los, as verificações não os veriam. */
async function recoverNestedRepositories(wt, name = "") {
    const entries = await readdir(path.join(nestedBackupPath(wt), name)).catch((error) => {
        if (error.code !== "ENOENT")
            throw error;
        return [];
    });
    if (!entries.includes(".git")) {
        for (const entry of entries)
            await recoverNestedRepositories(wt, path.join(name, entry));
        return;
    }
    const dir = path.join(wt.worktreePath, name);
    if (await realpath(dir).catch(() => undefined) === dir && !await inspectPath(path.join(dir, ".git")))
        await restoreNestedGit(wt, name);
}
/**
 * Guarda fora da worktree o .git de cada repositório interno, para que os arquivos passem a ser
 * comuns. Nada muda se algum arquivo ficasse de fora ou se um arquivo ignorado fosse incluído.
 */
async function detachNestedRepositories(wt, tree) {
    const { gitlinks, gitDirs } = await findInnerRepositories(wt, tree);
    const names = [...gitlinks, ...gitDirs];
    const outer = names.find(name => names.some(other => other.startsWith(name + "/")));
    if (outer)
        throw new Error(`O repositório "${displayPath(outer)}" contém outros repositórios. Integre-os manualmente.`);
    const expected = new Set((await Promise.all(names.map(name => listNestedFiles(wt, name)))).flat());
    const listTree = async (id) => splitNames((await runGit(["ls-tree", "-r", "-z", "--name-only", id], wt.worktreePath)).stdout);
    const before = new Set(await listTree(tree));
    const backup = nestedBackupPath(wt);
    const checkpoints = wt.checkpoints.length;
    const moved = [];
    const restore = async () => {
        // Uma reversão a um checkpoint criado nesse meio-tempo não pode apagar o .git, devolvido agora ou na próxima aplicação.
        for (const checkpoint of wt.checkpoints.slice(checkpoints))
            checkpoint.nestedGitDirs = [...new Set([...checkpoint.nestedGitDirs ?? [], ...names])];
        const failed = [];
        for (const name of moved.splice(0).reverse())
            await restoreNestedGit(wt, name).catch((error) => { failed.push(error.message); });
        if (failed.length)
            throw new Error(failed.join(" "));
    };
    try {
        for (const name of names) {
            const target = path.join(backup, name, ".git");
            if (await inspectPath(target))
                throw new Error(`Já existe um histórico guardado em ${target}. Mova-o para outro lugar e tente novamente.`);
            await assertLockHeld();
            await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
            await moveDirectory(path.join(wt.worktreePath, name, ".git"), target);
            moved.push(name);
        }
        const result = await snapshot(wt);
        const after = await listTree(result);
        const present = new Set(after);
        const lost = [...expected].filter(file => !present.has(file));
        if (lost.length) {
            throw new Error(`O projeto ignora arquivos do repositório interno, que se perderiam: ${listPaths(lost)}. ` +
                "Ajuste o .gitignore da worktree ou mova esses arquivos.");
        }
        const exposed = after.filter(file => !before.has(file) && !expected.has(file) && names.some(name => file.startsWith(name + "/")));
        if (exposed.length) {
            throw new Error(`Arquivos ignorados só pelo repositório interno entrariam no projeto: ${listPaths(exposed)}. ` +
                "Inclua-os em um .gitignore ou mova esses arquivos.");
        }
        return { tree: result, restore };
    }
    catch (error) {
        await restore().catch((failure) => { throw joinFailures(error, failure.message); });
        throw error;
    }
}
/** Acrescenta à falha original o que não pôde ser desfeito depois dela. */
function joinFailures(error, ...details) {
    const original = error instanceof Error ? error : new Error(String(error));
    const extra = details.filter(detail => detail && !original.message.includes(detail));
    if (!extra.length)
        return original;
    const message = original.message.trim();
    return new Error([/[.!?]$/.test(message) ? message : message + ".", ...extra].join(" "), { cause: error });
}
async function inspectPath(file) {
    return lstat(file).catch((error) => {
        if (error.code !== "ENOENT")
            throw error;
        return undefined;
    });
}
async function moveDirectory(from, to) {
    for (let attempt = 1;; attempt += 1) {
        try {
            return await rename(from, to);
        }
        catch (error) {
            // No Windows, antivírus e indexadores seguram arquivos recém-gravados por instantes.
            if (process.platform !== "win32" || attempt === 20 || !["EPERM", "EACCES", "EBUSY"].includes(error.code ?? ""))
                throw error;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    }
}
// Um pai que é link ou arquivo não leva ao caminho dentro do repositório.
async function hasPlainParents(root, name) {
    let current = root;
    for (const part of name.split("/").slice(0, -1)) {
        current = path.join(current, part);
        if (!(await inspectPath(current))?.isDirectory())
            return false;
    }
    return true;
}
// Com um pai assim, o destino conta como ausente.
async function inspectTarget(root, name) {
    return await hasPlainParents(root, name) ? inspectPath(path.join(root, name)) : undefined;
}
// O patch só pode trocar uma pasta por um arquivo se excluir tudo o que há nela.
async function isEmptiedByPatch(root, name, deleted) {
    const entries = await readdir(path.join(root, name), { withFileTypes: true });
    for (const entry of entries) {
        const child = `${name}/${entry.name}`;
        if (!(entry.isDirectory() ? await isEmptiedByPatch(root, child, deleted) : deleted.has(child)))
            return false;
    }
    return entries.length > 0;
}
/** Mudanças entre dois commits ou, com um índice, entre um commit e ele. */
async function listChanges(cwd, revisions, index) {
    const fields = (await runGit([...diffArgs, "--no-renames", "--raw", "--no-abbrev", "-z", ...revisions, "--"], cwd, { index })).stdout.split("\0");
    const changes = [];
    for (let i = 0; i + 1 < fields.length; i += 2) {
        const [, mode, , oid, kind] = fields[i].split(" ");
        changes.push(kind === "D" ? { name: fields[i + 1] } : { name: fields[i + 1], mode, oid });
    }
    return changes;
}
/** O que o patch grava. Se o projeto avançou depois da criação da worktree, o resultado não é o da branch. */
async function listPatchChanges(wt, patch) {
    const root = wt.originalRoot;
    const changes = await listChanges(wt.worktreePath, [wt.baseCommit, wt.headCommit]);
    if (await treeOf(root) === await treeOf(root, wt.baseCommit))
        return changes;
    const dir = await mkdtemp(path.join(os.tmpdir(), "devx-index-"));
    try {
        const index = path.join(dir, "index");
        await runGit(["read-tree", "HEAD"], root, { index });
        if ((await applyPatch(root, patch, ["--cached"], index)).code !== 0)
            return changes;
        const written = new Map((await listChanges(root, ["--cached", "HEAD"], index)).map(change => [change.name, change.oid]));
        return changes.map(change => change.oid ? { ...change, oid: written.get(change.name) ?? change.oid } : change);
    }
    finally {
        await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => { });
    }
}
const readTarget = async (file, info) => info.isSymbolicLink() ? Buffer.from(await readlink(file)) : readFile(file);
async function isOriginal(target, current) {
    const { original, file, backup } = target;
    if (!original)
        return false;
    if (current.ino === original.ino && current.ctimeMs === original.ctimeMs)
        return true;
    if (current.isFile() !== original.isFile() || current.isSymbolicLink() !== original.isSymbolicLink())
        return false;
    const [now, before] = await Promise.all([readTarget(file, current), lstat(backup).then(info => readTarget(backup, info))]);
    return now.equals(before);
}
/**
 * Só o que o patch gravou pode ser desfeito: qualquer outro conteúdo é uma edição feita durante a aplicação.
 * O Git pode gravar conforme os atributos e filtros do projeto, e uma falha dele pode deixar um arquivo pela metade.
 */
async function isFromPatch(wt, { name, file, mode, oid }, current, partial) {
    const link = current.isSymbolicLink();
    if (!oid || (link ? mode !== "120000" : !current.isFile()))
        return false;
    const data = await readTarget(file, current);
    if (createHash(oid.length === 64 ? "sha256" : "sha1").update(`blob ${data.length}\0`).update(data).digest("hex") === oid)
        return true;
    const plain = (value) => {
        const text = value.toString("latin1").replaceAll("\r\n", "\n");
        // No Windows, o Git grava o destino do link com barras invertidas.
        return link && process.platform === "win32" ? text.replaceAll("\\", "/") : text;
    };
    const content = plain(data);
    const filtered = ["cat-file", "--filters", `--path=${name}`, oid];
    // O próprio patch pode mudar os atributos: valem os de antes ou os de depois. O Git anterior ao 2.41 só consulta os atuais.
    const sources = [["cat-file", "blob", oid], ...(link ? [] : [["--attr-source=HEAD", ...filtered], [`--attr-source=${wt.headCommit}`, ...filtered], filtered])];
    for (const args of sources) {
        const written = await execFileAsync("git", [...gitDefaults, ...args], { cwd: wt.originalRoot, env: buildCleanGitEnv(), encoding: "buffer", maxBuffer: Infinity }).then(({ stdout }) => plain(stdout), () => undefined);
        if (written !== undefined && (partial ? written.startsWith(content) : written === content))
            return true;
    }
    return false;
}
async function isUntouched(root, targets) {
    for (const target of targets) {
        const current = await inspectTarget(root, target.name);
        if (target.original ? !current || !await isOriginal(target, current) : current && !current.isDirectory())
            return false;
    }
    return true;
}
/** Desfaz o patch arquivo por arquivo. Uma falha não impede os demais, mas perder a trava interrompe tudo. */
async function undoPatch(wt, { targets, oldDirs, newDirs }, partial) {
    const root = wt.originalRoot;
    const failed = [];
    const edited = [];
    let lost;
    const step = async (name, change) => {
        if (lost)
            return;
        try {
            // O novo dono da trava pode já ter gravado o mesmo patch e removido a worktree.
            await assertLockHeld();
            await change();
        }
        catch (error) {
            if (error instanceof LockLostError)
                lost = error;
            else
                failed.push(`${displayPath(name)} (${error.code ?? sanitizeTerminalDiffText(error.message)})`);
        }
    };
    // Tire tudo o que o patch criou antes de restaurar: um arquivo pode estar no lugar de uma pasta, e vice-versa.
    const missing = [];
    for (const target of targets) {
        await step(target.name, async () => {
            const { name, file, original } = target;
            const current = await inspectTarget(root, name);
            if (current && await isOriginal(target, current)) {
                if (current.isFile() && current.mode !== original.mode)
                    await chmod(file, original.mode);
                return;
            }
            if (current && !current.isDirectory()) {
                if (!await isFromPatch(wt, target, current, partial)) {
                    edited.push(name);
                    return;
                }
                await unlink(file);
            }
            if (original)
                missing.push(target);
        });
    }
    // Uma pasta que falte, ou que não possa sair, aparece como falha dos arquivos dela.
    for (const folder of [...newDirs].reverse()) {
        if (!lost && await hasPlainParents(root, folder).catch(() => false))
            await rmdir(path.join(root, folder)).catch(() => { });
    }
    for (const folder of oldDirs.keys()) {
        if (!lost && await hasPlainParents(root, folder).catch(() => false))
            await mkdir(path.join(root, folder), { mode: 0o700 }).catch(() => { });
    }
    for (const target of missing) {
        const { name, file, original, backup } = target;
        await step(name, async () => {
            if (!await hasPlainParents(root, name))
                throw new Error("a pasta não existe mais ou é um link");
            // Onde maiúsculas não diferenciam nomes, outro nome do patch pode já ter devolvido este arquivo.
            const current = await inspectPath(file);
            if (current && await isOriginal(target, current)) {
                if (current.isFile() && current.mode !== original.mode)
                    await chmod(file, original.mode);
                return;
            }
            if (original.isSymbolicLink())
                return symlink(await readlink(backup).catch(() => readFile(backup, "utf8")), file);
            await copyFile(backup, file, constants.COPYFILE_EXCL);
            await chmod(file, original.mode);
        });
    }
    // O Git também pode ter removido e recriado uma pasta, com outras permissões.
    for (const [folder, mode] of [...oldDirs].reverse()) {
        await step(folder, async () => {
            const info = await inspectTarget(root, folder);
            if (info?.isDirectory() && info.mode !== mode)
                await chmod(path.join(root, folder), mode);
        });
    }
    return { failed, edited, lost };
}
/**
 * Falhas de escrita podem ocorrer mesmo após --check. Guarde apenas os destinos do patch, e só apague as
 * cópias quando nada mais depender delas. `operation` chama `written` quando o Git termina de gravar.
 */
async function protectPatchTargets(wt, patch, operation) {
    const root = wt.originalRoot;
    const changes = await listPatchChanges(wt, patch);
    const deleted = new Set(changes.filter(change => !change.oid).map(change => change.name));
    changes.sort((a, b) => a.name < b.name ? -1 : 1); // "a" vem antes de "a/b".
    const dir = await mkdtemp(path.join(os.tmpdir(), "devx-apply-"));
    const targets = [];
    const oldDirs = new Map();
    const newDirs = new Set();
    let disposable = true;
    try {
        for (const change of changes) {
            const { name } = change;
            const file = path.resolve(root, name);
            if (!isPathStrictlyInside(root, file) || name.includes("\ufffd") || name.split("/").some(part => part.toLowerCase() === ".git")) {
                throw new Error("Caminho do patch inválido.");
            }
            let parent = "";
            let missing = false;
            for (const part of name.split("/").slice(0, -1)) {
                parent = parent ? `${parent}/${part}` : part;
                const info = missing ? undefined : await inspectPath(path.join(root, parent));
                if (info?.isDirectory()) {
                    oldDirs.set(parent, info.mode);
                    continue;
                }
                // O patch exclui o arquivo ou link e cria uma pasta no lugar.
                if (info && !deleted.has(parent))
                    throw new Error("Diretório do patch redirecionado ou inválido.");
                missing = true;
                newDirs.add(parent);
            }
            const info = missing ? undefined : await inspectPath(file);
            if (info?.isDirectory()) {
                if (deleted.has(name) || !await isEmptiedByPatch(root, name, deleted)) {
                    throw new Error(`Destino do patch incompatível: a pasta "${displayPath(name)}" tem conteúdo que a worktree não exclui, como arquivos ignorados pelo Git. Mova-o e tente novamente.`);
                }
                oldDirs.set(name, info.mode);
            }
            else if (info && !info.isFile() && !info.isSymbolicLink()) {
                throw new Error("Destino do patch incompatível.");
            }
            const original = info?.isDirectory() ? undefined : info;
            let backup = path.join(dir, name);
            // A pasta temporária pode não diferenciar maiúsculas, e o projeto sim: uma cópia não pode substituir outra.
            if (original && await inspectPath(backup))
                backup = path.join(dir, `mesmo-nome-${targets.length}`, name);
            if (original)
                await mkdir(path.dirname(backup), { recursive: true });
            if (original?.isFile())
                await copyFile(file, backup);
            if (original?.isSymbolicLink()) {
                const link = await readlink(file);
                // Sem permissão para criar links no Windows, guarde o destino como texto, como faz o Git.
                await symlink(link, backup).catch(() => writeFile(backup, link));
            }
            targets.push({ ...change, file, original, backup });
        }
        let partial = true;
        try {
            return await operation(() => { partial = false; });
        }
        catch (error) {
            disposable = false;
            const { failed, edited, lost } = await undoPatch(wt, { targets, oldDirs, newDirs }, partial);
            if (!failed.length && !edited.length && (!lost || await isUntouched(root, targets).catch(() => false))) {
                disposable = true;
                throw joinFailures(error, lost?.message);
            }
            const details = [lost?.message];
            if (failed.length)
                details.push(`Não foi possível desfazer: ${failed.slice(0, 10).join(", ")}${failed.length > 10 ? ` e mais ${failed.length - 10}` : ""}.`);
            if (edited.length)
                details.push(`Estes arquivos mudaram durante a aplicação e ficaram como estão: ${listPaths(edited)}.`);
            details.push(`A versão anterior dos arquivos do patch foi preservada em ${dir}, com os mesmos caminhos do projeto. ` +
                "Compare-a com o projeto, copie de lá o que faltar e só então apague essa pasta. " +
                "Com o projeto sem alterações pendentes, repita `devx worktree apply <runId>`.");
            throw joinFailures(error, ...details);
        }
    }
    finally {
        // Um resto na pasta temporária não muda o resultado da operação.
        if (disposable)
            await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => { });
    }
}
function isPathStrictlyInside(parentDir, candidatePath) {
    const rel = path.relative(parentDir, candidatePath);
    return rel !== "" && rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}
function displayPath(name) {
    const escapes = { "\n": "\\n", "\r": "\\r", "\t": "\\t" };
    return sanitizeTerminalDiffText(name.replace(/[\n\r\t]/g, char => escapes[char]));
}
function parseStatusPaths(stdout) {
    const parts = stdout.split("\0");
    const paths = [];
    for (let i = 0; i < parts.length; i += 1) {
        if (!parts[i])
            continue;
        paths.push(parts[i].slice(3));
        if (/^(?:.[RC]|[RC])/.test(parts[i]))
            i += 1; // O nome antigo vem em seguida.
    }
    return paths;
}
function sanitizeSlug(raw) {
    const cleaned = raw
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 24);
    return cleaned || "run";
}
function truncatePatch(rawPatch, maxBytes) {
    const clean = sanitizeTerminalDiffText(rawPatch);
    const buf = Buffer.from(clean, "utf8");
    if (buf.byteLength <= maxBytes) {
        return { patch: clean, patchTruncated: false };
    }
    const sliced = buf.subarray(0, maxBytes).toString("utf8");
    const lastNewline = sliced.lastIndexOf("\n");
    const safeSlice = lastNewline > maxBytes * 0.5 ? sliced.slice(0, lastNewline) : sliced;
    return {
        patch: `${safeSlice}\n... [diff truncado em ${Math.round(maxBytes / 1024)} KB]`,
        patchTruncated: true,
    };
}
// Com -z, cada renomeação ocupa três campos em --name-status e deixa o caminho vazio em --numstat.
function parseNameStatusAndNumstat(nameStatusOut, numstatOut) {
    const stats = new Map();
    const numbers = numstatOut.split("\0");
    for (let i = 0; i < numbers.length; i += 1) {
        const [, insertions, deletions, name] = numbers[i].match(/^(-|\d+)\t(-|\d+)\t([\s\S]*)$/) ?? [];
        if (insertions === undefined || deletions === undefined)
            continue;
        stats.set(name || numbers[i += 2], [insertions, deletions]);
    }
    const files = [];
    const names = nameStatusOut.split("\0");
    for (let i = 0; i + 1 < names.length; i += 2) {
        const code = names[i];
        const oldPath = /^[RC]/.test(code) ? names[i += 1] : undefined;
        const filePath = names[i + 1];
        const [insertions = "0", deletions = "0"] = stats.get(filePath) ?? [];
        const binary = insertions === "-" || deletions === "-";
        files.push({
            path: filePath,
            status: binary ? "binary"
                : code.startsWith("R") ? "renamed"
                    : code.startsWith("A") || code.startsWith("C") ? "added"
                        : code.startsWith("D") ? "deleted" : "modified",
            ...(oldPath !== undefined && code.startsWith("R") ? { oldPath } : {}),
            insertions: binary ? 0 : Number.parseInt(insertions, 10),
            deletions: binary ? 0 : Number.parseInt(deletions, 10),
        });
    }
    return files;
}
function parseApplyConflicts(stderr) {
    const conflicts = new Set();
    for (const line of stderr.split(/\r?\n/)) {
        const failedMatch = line.match(/error:\s+patch failed:\s+(.+?)(?::\d+)?$/i);
        if (failedMatch?.[1]) {
            conflicts.add(failedMatch[1].trim());
            continue;
        }
        const doesNotApply = line.match(/error:\s+(.+?):\s+(?:patch does not apply|already exists in working directory|No such file or directory)/i);
        if (doesNotApply?.[1]) {
            conflicts.add(doesNotApply[1].trim());
        }
    }
    return Array.from(conflicts);
}
export async function checkGitWorktreeReadiness(workingDirectory) {
    let gitVersion;
    try {
        const res = await runGit(["--version"], workingDirectory);
        gitVersion = res.stdout.trim();
    }
    catch {
        return {
            gitInstalled: false,
            isGitRepo: false,
            hasHeadCommit: false,
            isClean: false,
            dirtyCount: 0,
            error: "Git não encontrado no PATH. Instale o Git para usar --worktree.",
        };
    }
    let repoRoot;
    try {
        const top = await runGit(["rev-parse", "--show-toplevel"], workingDirectory);
        repoRoot = await realpath(top.stdout.trim());
    }
    catch {
        return {
            gitInstalled: true,
            gitVersion,
            isGitRepo: false,
            hasHeadCommit: false,
            isClean: false,
            dirtyCount: 0,
            error: "O diretório atual não pertence a um repositório Git.",
        };
    }
    let headCommit;
    try {
        const head = await runGit(["rev-parse", "--verify", "HEAD"], repoRoot);
        headCommit = head.stdout.trim();
    }
    catch {
        return {
            gitInstalled: true,
            gitVersion,
            isGitRepo: true,
            repoRoot,
            hasHeadCommit: false,
            isClean: false,
            dirtyCount: 0,
            error: "O repositório Git não possui nenhum commit (HEAD inexistente). Faça um commit inicial antes de usar --worktree.",
        };
    }
    if (await realpath(workingDirectory) !== repoRoot) {
        return { gitInstalled: true, gitVersion, isGitRepo: true, repoRoot, hasHeadCommit: true,
            headCommit, isClean: false, dirtyCount: 0, error: `Execute --worktree na raiz do repositório Git: ${repoRoot}` };
    }
    const statusRes = await runGit(statusArgs, repoRoot);
    const dirtyLines = statusRes.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
    if (dirtyLines.length > 0) {
        return {
            gitInstalled: true,
            gitVersion,
            isGitRepo: true,
            repoRoot,
            hasHeadCommit: true,
            headCommit,
            isClean: false,
            dirtyCount: dirtyLines.length,
            error: `A árvore Git possui ${dirtyLines.length} alteração(ões) local(is) não commitada(s). ` +
                `Para isolar com segurança em --worktree, limpe o diretório (git commit ou git stash -u) antes de executar.`,
        };
    }
    return {
        gitInstalled: true,
        gitVersion,
        isGitRepo: true,
        repoRoot,
        hasHeadCommit: true,
        headCommit,
        isClean: true,
        dirtyCount: 0,
    };
}
/** A sessão ainda tem uma worktree a aplicar, manter ou descartar. */
function isOpen(wt) {
    return wt.enabled && ["active", "kept"].includes(wt.status);
}
function missingWorktree(wt) {
    return new Error(`A pasta e a branch "${wt.branch}" da worktree não existem mais. ` +
        "Confira se as alterações já estão no repositório original e encerre a sessão com `devx worktree discard`.");
}
export class GitWorktreeSandbox {
    kind = "git-worktree";
    worktreesRoot;
    worktreesBaseDir;
    worktreesRelativeSegments;
    runSlug;
    runId;
    maxPatchBytes;
    existingWorktree;
    constructor(options = {}) {
        if (options.worktreesRoot !== undefined && (!options.worktreesRoot.trim() || options.worktreesRoot.split(/[\\/]/).includes(".."))) {
            throw new Error("Diretório gerenciado inválido.");
        }
        if (options.worktreesRoot) {
            const resolved = path.resolve(options.worktreesRoot);
            const baseDir = path.dirname(resolved);
            if (baseDir === resolved) {
                throw new Error("Diretório gerenciado inválido.");
            }
            this.worktreesRoot = resolved;
            this.worktreesBaseDir = baseDir;
            this.worktreesRelativeSegments = [path.basename(resolved)];
        }
        else if (options.homeDir) {
            this.worktreesBaseDir = path.resolve(options.homeDir);
            this.worktreesRelativeSegments = [".devx", "worktrees"];
            this.worktreesRoot = path.join(this.worktreesBaseDir, ...this.worktreesRelativeSegments);
        }
        else if (process.env.DEVX_HOME && process.env.DEVX_HOME.trim()) {
            this.worktreesBaseDir = path.resolve(process.env.DEVX_HOME.trim());
            this.worktreesRelativeSegments = ["worktrees"];
            this.worktreesRoot = path.join(this.worktreesBaseDir, ...this.worktreesRelativeSegments);
        }
        else {
            this.worktreesBaseDir = path.resolve(os.homedir());
            this.worktreesRelativeSegments = [".devx", "worktrees"];
            this.worktreesRoot = path.join(this.worktreesBaseDir, ...this.worktreesRelativeSegments);
        }
        this.runSlug = sanitizeSlug(options.runSlug ?? "run");
        this.runId = (options.runId ?? randomUUID())
            .replace(/[^a-zA-Z0-9_-]/g, "")
            .slice(0, 12) || randomUUID().slice(0, 8);
        this.maxPatchBytes = options.maxPatchBytes ?? DEFAULT_MAX_PATCH_BYTES;
        this.existingWorktree = options.existingWorktree;
    }
    async resolveCanonicalWorktreesRoot(createIfMissing) {
        if (createIfMissing) {
            await mkdir(this.worktreesBaseDir, { recursive: true, mode: 0o700 });
        }
        const realBase = await realpath(this.worktreesBaseDir);
        let current = realBase;
        for (const segment of this.worktreesRelativeSegments) {
            current = path.join(current, segment);
            const info = await inspectPath(current);
            if (info) {
                if (info.isSymbolicLink() || !info.isDirectory()) {
                    throw new Error("Raiz de worktrees redirecionada.");
                }
            }
            else if (createIfMissing) {
                try {
                    await mkdir(current, { mode: 0o700 });
                }
                catch (err) {
                    if (err.code !== "EEXIST")
                        throw err;
                    const raced = await inspectPath(current);
                    if (!raced || raced.isSymbolicLink() || !raced.isDirectory()) {
                        throw new Error("Raiz de worktrees redirecionada.");
                    }
                }
            }
            else {
                throw new Error("Raiz de worktrees inexistente.");
            }
        }
        const realRoot = await realpath(current);
        if (realRoot !== current) {
            throw new Error("Raiz de worktrees redirecionada.");
        }
        return realRoot;
    }
    async withRunLock(operation, originalRoot) {
        const branch = this.existingWorktree?.branch ?? `devx/${this.runSlug}-${this.runId}`;
        const key = createHash("sha256").update(branch).digest("hex");
        const original = originalRoot ?? this.existingWorktree?.originalRoot;
        const realOriginal = original ? await realpath(original).catch(() => path.resolve(original)) : undefined;
        if (realOriginal && (this.worktreesRoot === realOriginal || isPathStrictlyInside(realOriginal, this.worktreesRoot))) {
            throw new Error("O diretório gerenciado deve ficar fora do repositório original.");
        }
        const canonicalRoot = await this.resolveCanonicalWorktreesRoot(true);
        if (realOriginal && (canonicalRoot === realOriginal || isPathStrictlyInside(realOriginal, canonicalRoot))) {
            throw new Error("O diretório gerenciado deve ficar fora do repositório original.");
        }
        const locks = path.join(canonicalRoot, ".locks");
        const locksInfo = await inspectPath(locks);
        if (locksInfo && (locksInfo.isSymbolicLink() || !locksInfo.isDirectory())) {
            throw new Error("Diretório de travas redirecionado.");
        }
        await mkdir(locks, { recursive: true, mode: 0o700 });
        if (await realpath(locks) !== locks)
            throw new Error("Diretório de travas redirecionado.");
        return withFileLock(path.join(locks, key), "worktree", operation);
    }
    async prepare(workingDirectory) {
        if (!workingDirectory.trim())
            throw new Error("Diretório de trabalho vazio.");
        if (this.existingWorktree) {
            if (await realpath(workingDirectory) !== this.existingWorktree.originalRoot) {
                throw new Error("Retome a sessão na raiz do repositório original.");
            }
            const ctx = {
                kind: "git-worktree",
                sandboxId: `worktree-${this.runId}`,
                workingDirectory: this.existingWorktree.worktreePath,
                originalWorkingDirectory: this.existingWorktree.originalRoot,
                readonly: false,
                worktree: {
                    ...this.existingWorktree,
                    checkpoints: [...this.existingWorktree.checkpoints],
                },
                metadata: {
                    branch: this.existingWorktree.branch,
                    baseCommit: this.existingWorktree.baseCommit,
                    originalRoot: this.existingWorktree.originalRoot,
                },
            };
            const validation = await this.validateExisting(ctx);
            if (!validation.ok) {
                throw new Error(validation.reason ??
                    "A worktree da sessão anterior não está mais válida para retomada.");
            }
            delete ctx.worktree.pendingTree;
            return ctx;
        }
        const resolvedInput = path.resolve(workingDirectory);
        await access(resolvedInput);
        const readiness = await checkGitWorktreeReadiness(resolvedInput);
        if (!readiness.gitInstalled) {
            throw new Error(readiness.error);
        }
        if (!readiness.isGitRepo || !readiness.repoRoot) {
            throw new Error(`Não é possível usar --worktree: "${resolvedInput}" não é um repositório Git.`);
        }
        if (!readiness.hasHeadCommit || !readiness.headCommit) {
            throw new Error(readiness.error);
        }
        if (!readiness.isClean) {
            throw new Error(readiness.error);
        }
        const originalRoot = readiness.repoRoot;
        const baseCommit = readiness.headCommit;
        const projectHash = createHash("sha256").update(originalRoot).digest("hex").slice(0, 12);
        if (this.worktreesRoot === originalRoot || isPathStrictlyInside(originalRoot, this.worktreesRoot)) {
            throw new Error("O diretório gerenciado deve ficar fora do repositório original.");
        }
        const canonicalRoot = await this.resolveCanonicalWorktreesRoot(true);
        if (canonicalRoot === originalRoot || isPathStrictlyInside(originalRoot, canonicalRoot)) {
            throw new Error("O diretório gerenciado deve ficar fora do repositório original.");
        }
        let branch = `devx/${this.runSlug}-${this.runId}`;
        let worktreePath = path.join(canonicalRoot, projectHash, `${this.runSlug}-${this.runId}`);
        // Avoid branch/path collision if same runId is reused.
        try {
            await runGit(["rev-parse", "--verify", `refs/heads/${branch}`], originalRoot);
            const suffix = randomUUID().slice(0, 6);
            branch = `devx/${this.runSlug}-${this.runId}-${suffix}`;
            worktreePath = path.join(canonicalRoot, projectHash, `${this.runSlug}-${this.runId}-${suffix}`);
        }
        catch {
            // Branch does not exist yet — expected.
        }
        const parent = path.dirname(worktreePath);
        const parentInfo = await inspectPath(parent);
        if (parentInfo && (parentInfo.isSymbolicLink() || !parentInfo.isDirectory())) {
            throw new Error("Destino de worktree existente ou redirecionado.");
        }
        await mkdir(parent, { recursive: true, mode: 0o700 });
        if (await realpath(parent) !== parent || await inspectPath(worktreePath)) {
            throw new Error("Destino de worktree existente ou redirecionado.");
        }
        await runGit(["worktree", "add", "-b", branch, "--", worktreePath, baseCommit], originalRoot);
        const canonicalWorktreePath = await realpath(worktreePath);
        const worktreeState = {
            enabled: true,
            originalRoot,
            worktreePath: canonicalWorktreePath,
            branch,
            baseCommit,
            headCommit: baseCommit,
            status: "active",
            checkpoints: [],
        };
        return {
            kind: "git-worktree",
            sandboxId: `worktree-${this.runId}`,
            workingDirectory: canonicalWorktreePath,
            originalWorkingDirectory: originalRoot,
            readonly: false,
            worktree: worktreeState,
            metadata: {
                branch,
                baseCommit,
                originalRoot,
            },
        };
    }
    /**
     * Em modo worktree, dispose() NUNCA apaga uma worktree ativa ou mantida —
     * falhas, abortos e suspensões preservam o trabalho para inspeção ou `devx resume`.
     */
    async dispose(_context) {
        // Worktree lifecycle is explicitly governed by applyToOriginal / keepBranch / discard.
    }
    async assertSafeWorktree(context) {
        const wt = context.worktree;
        if (!wt || !wt.enabled || !["active", "kept"].includes(wt.status)) {
            throw new Error("Contexto de sandbox não possui metadados de worktree Git.");
        }
        checkOid(wt.baseCommit);
        checkOid(wt.headCommit);
        if (!/^devx\/[a-z0-9_-]+$/i.test(wt.branch) || !wt.originalRoot || !wt.worktreePath ||
            context.workingDirectory !== wt.worktreePath || context.originalWorkingDirectory !== wt.originalRoot) {
            throw new Error("Metadados de worktree inválidos.");
        }
        const [realRoot, realOriginal, realWorktree] = await Promise.all([
            this.resolveCanonicalWorktreesRoot(false),
            realpath(wt.originalRoot),
            realpath(wt.worktreePath),
        ]);
        const projectHash = createHash("sha256").update(realOriginal).digest("hex").slice(0, 12);
        if (realOriginal !== wt.originalRoot || realWorktree !== wt.worktreePath ||
            realWorktree !== path.join(realRoot, projectHash, wt.branch.slice(5)) ||
            isPathStrictlyInside(realOriginal, realWorktree) || isPathStrictlyInside(realWorktree, realOriginal)) {
            throw new Error("Operação bloqueada: caminho ou branch fora da worktree gerenciada.");
        }
        if (realWorktree === realOriginal) {
            throw new Error("Operação bloqueada por segurança: o caminho da worktree coincide com o repositório original.");
        }
        if (!isPathStrictlyInside(realRoot, realWorktree)) {
            throw new Error(`Operação bloqueada por segurança: worktree "${realWorktree}" está fora do diretório gerenciado "${realRoot}".`);
        }
        try {
            await this.assertGitLink(wt, realOriginal, realWorktree);
        }
        catch (error) {
            const detail = error instanceof Error ? sanitizeTerminalDiffText(error.message).trim().split("\n").at(-1) : "erro desconhecido";
            throw new Error(`A pasta "${realWorktree}" não pode ser usada como a worktree da sessão, e o devx não a alterou. ${detail} ` +
                `Se não for possível corrigir o vínculo, mova a pasta para outro lugar e execute \`devx worktree apply\` ou \`discard\`: o devx usará o último checkpoint, na branch "${wt.branch}".`);
        }
        return wt;
    }
    async assertGitLink(wt, realOriginal, realWorktree) {
        const topRes = await runGit(["rev-parse", "--show-toplevel"], realWorktree);
        const realTop = await realpath(topRes.stdout.trim());
        if (realTop !== realWorktree) {
            throw new Error(`Operação bloqueada por segurança: "${realWorktree}" não é a raiz de uma worktree Git válida.`);
        }
        const [origin, common, gitDir, branch, originalBranch, worktreeCommon] = await Promise.all([
            runGit(["rev-parse", "--show-toplevel"], realOriginal),
            runGit(["rev-parse", "--path-format=absolute", "--git-common-dir"], realOriginal),
            runGit(["rev-parse", "--absolute-git-dir"], realWorktree),
            runGit(["symbolic-ref", "HEAD"], realWorktree),
            runGit(["rev-parse", "--symbolic-full-name", "HEAD"], realOriginal),
            runGit(["rev-parse", "--path-format=absolute", "--git-common-dir"], realWorktree),
        ]);
        const admin = await realpath(gitDir.stdout.trim());
        if (!(await lstat(path.join(admin, "HEAD"))).isFile())
            throw new Error("Referência HEAD redirecionada.");
        if (await inspectPath(path.join(admin, "locked")))
            throw new Error("A worktree está bloqueada pelo Git.");
        const commonPath = await realpath(common.stdout.trim());
        const [realOriginTop, realAdminGitdir, realWorktreeGitFile] = await Promise.all([
            realpath(origin.stdout.trim()),
            realpath((await readFile(path.join(admin, "gitdir"), "utf8")).trim()),
            realpath(path.join(realWorktree, ".git")),
        ]);
        if (!(await lstat(path.join(realWorktree, ".git"))).isFile() || realOriginTop !== realOriginal ||
            path.dirname(admin) !== path.join(commonPath, "worktrees") || await realpath(worktreeCommon.stdout.trim()) !== commonPath ||
            originalBranch.stdout.trim() === branch.stdout.trim() ||
            realAdminGitdir !== realWorktreeGitFile ||
            branch.stdout.trim() !== "refs/heads/" + wt.branch) {
            throw new Error("Vínculo da worktree com o repositório ou a branch foi alterado externamente.");
        }
    }
    /** Aceita como último checkpoint o commit "final" que uma queda impediu de registrar na sessão. */
    async adoptFinalCheckpoint(wt, tip) {
        if (tip === wt.headCommit)
            return true;
        if (!await isFinalCheckpoint(wt, tip))
            return false;
        wt.headCommit = tip;
        return true;
    }
    async getHeadCommit(context) {
        const wt = await this.assertSafeWorktree(context);
        const res = await runGit(["rev-parse", "--verify", "HEAD"], wt.worktreePath);
        return res.stdout.trim();
    }
    async createCheckpoint(context, meta) {
        const wt = await this.assertSafeWorktree(context);
        const beforeCommit = meta.beforeCommit ?? wt.headCommit;
        if (beforeCommit !== wt.headCommit || (await runGit(["rev-parse", "HEAD"], wt.worktreePath)).stdout.trim() !== beforeCommit) {
            throw new Error("HEAD diverge do último checkpoint salvo.");
        }
        const { tree, sparse } = await stageAll(wt);
        if (sparse) {
            // Depois de preparar tudo, só falta no disco o que está fora do sparse-checkout.
            const missing = (await runGit(["ls-files", "--deleted", "-z"], wt.worktreePath, { maxBuffer: Infinity })).stdout;
            if (missing)
                await runGit(["update-index", "--skip-worktree", "-z", "--stdin"], wt.worktreePath, { input: missing });
        }
        const { gitDirs: nestedGitDirs, submodules } = await findInnerRepositories(wt, tree);
        const now = new Date().toISOString();
        if (tree === await treeOf(wt.worktreePath)) {
            const checkpoint = {
                stageId: meta.stageId,
                stageName: meta.stageName,
                ...(meta.callPath ? { callPath: meta.callPath } : {}),
                attempt: meta.attempt,
                beforeCommit,
                afterCommit: beforeCommit,
                filesChanged: 0,
                insertions: 0,
                deletions: 0,
                createdAt: now,
                nestedGitDirs,
            };
            if (submodules.length)
                wt.pendingTree = tree;
            wt.headCommit = beforeCommit;
            wt.checkpoints.push(checkpoint);
            return checkpoint;
        }
        const [nameStatusRes, numstatRes] = await Promise.all([
            runGit([...diffArgs, "--name-status", "-z", beforeCommit, tree, "--"], wt.worktreePath),
            runGit([...diffArgs, "--numstat", "-z", beforeCommit, tree, "--"], wt.worktreePath),
        ]);
        const files = parseNameStatusAndNumstat(nameStatusRes.stdout, numstatRes.stdout);
        const insertions = files.reduce((acc, f) => acc + f.insertions, 0);
        const deletions = files.reduce((acc, f) => acc + f.deletions, 0);
        const commitMsg = checkpointMessage(meta);
        await assertLockHeld();
        await runGit([
            "-c",
            "user.name=devx",
            "-c",
            "user.email=devx@local",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "core.hooksPath=/dev/null",
            "commit",
            "--no-verify",
            "-m",
            commitMsg,
        ], wt.worktreePath);
        const afterCommit = await this.getHeadCommit(context);
        const checkpoint = {
            stageId: meta.stageId,
            stageName: meta.stageName,
            ...(meta.callPath ? { callPath: meta.callPath } : {}),
            attempt: meta.attempt,
            beforeCommit,
            afterCommit,
            filesChanged: files.length,
            insertions,
            deletions,
            createdAt: now,
            nestedGitDirs,
        };
        if (submodules.length)
            wt.pendingTree = tree;
        else
            delete wt.pendingTree;
        wt.headCommit = afterCommit;
        wt.checkpoints.push(checkpoint);
        return checkpoint;
    }
    async getStageDiff(context, fromCommit, toCommit) {
        const wt = await this.assertSafeWorktree(context);
        return this.computeDiff(wt, fromCommit, toCommit);
    }
    async getCumulativeDiff(context) {
        const tip = await this.findBranchWithoutFolder(context);
        if (tip !== undefined) {
            const wt = context.worktree;
            if (!tip)
                throw new Error(`A pasta e a branch "${wt.branch}" da worktree não existem mais.`);
            return this.computeDiff({ ...wt, worktreePath: wt.originalRoot }, wt.baseCommit, tip);
        }
        const wt = await this.assertSafeWorktree(context);
        return this.computeDiff(wt, wt.baseCommit);
    }
    async computeDiff(wt, fromCommit, toCommit) {
        const { worktreePath } = wt;
        checkOid(fromCommit);
        if (toCommit !== undefined)
            checkOid(toCommit);
        const target = toCommit ?? await snapshot(wt);
        const rangeArgs = [fromCommit, target, "--"];
        const warning = toCommit === undefined ? await describeInnerRepositories(wt, target) : undefined;
        const [nameStatusRes, numstatRes, patchRes] = await Promise.all([
            runGit([...diffArgs, "--name-status", "-z", ...rangeArgs], worktreePath),
            runGit([...diffArgs, "--numstat", "-z", ...rangeArgs], worktreePath),
            runGit([...diffArgs, ...rangeArgs], worktreePath),
        ]);
        const files = parseNameStatusAndNumstat(nameStatusRes.stdout, numstatRes.stdout);
        const insertions = files.reduce((acc, f) => acc + f.insertions, 0);
        const deletions = files.reduce((acc, f) => acc + f.deletions, 0);
        const { patch, patchTruncated } = truncatePatch(patchRes.stdout, this.maxPatchBytes);
        const summaryLine = files.length === 0
            ? "Nenhuma alteração detectada."
            : `${files.length} ${files.length === 1 ? "arquivo alterado" : "arquivos alterados"}, +${insertions} -${deletions}`;
        const statText = [summaryLine, ...(warning ? [`Aviso: ${warning}`] : []), ...files.map(file => {
                const name = file.oldPath ? `${displayPath(file.oldPath)} → ${displayPath(file.path)}` : displayPath(file.path);
                return `${name} | ${file.status === "binary" ? "binário" : `+${file.insertions} -${file.deletions}`}`;
            })].join("\n");
        return {
            filesChanged: files.length,
            insertions,
            deletions,
            statText,
            files,
            ...(patch ? { patch, patchTruncated } : {}),
        };
    }
    async restoreCheckpoint(context, commit) {
        const wt = await this.assertSafeWorktree(context);
        checkOid(commit);
        if ((await runGit(["rev-parse", "HEAD"], wt.worktreePath)).stdout.trim() !== wt.headCommit) {
            throw new Error("HEAD diverge do último checkpoint salvo.");
        }
        if (commit !== wt.baseCommit && !wt.checkpoints.some(cp => cp.afterCommit === commit)) {
            throw new Error("Commit fora dos checkpoints da sessão.");
        }
        await runGit(["merge-base", "--is-ancestor", commit, "HEAD"], wt.worktreePath);
        // Os repositórios internos do checkpoint ficam; os criados depois deixam o índice para que o clean os remova.
        const entries = await listDirectories(wt.worktreePath, commit);
        const gitlinks = new Map(entries.filter(entry => entry.mode === GITLINK).map(entry => [entry.path, entry.oid]));
        const staged = (await runGit([...diffArgs, "--no-renames", "--cached", "--raw", "--no-abbrev", "-z", commit, "--"], wt.worktreePath)).stdout.split("\0");
        const created = [];
        for (let i = 0; i + 1 < staged.length; i += 2) {
            if (staged[i].split(" ")[1] === GITLINK && !gitlinks.has(staged[i + 1]))
                created.push({ path: staged[i + 1] });
        }
        await assertLockHeld();
        await editGitlinks(wt, [...created, ...[...gitlinks].map(([name, oid]) => ({ path: name, oid }))]);
        // Limpe antes de restaurar .gitignore, preservando arquivos ignorados durante a etapa.
        await assertLockHeld();
        await runGit(["clean", "-ffd", "--", "."], wt.worktreePath);
        await this.assertSafeWorktree(context);
        await assertLockHeld();
        await runGit(["reset", "--hard", commit, "--"], wt.worktreePath);
        const checkpoint = wt.checkpoints.findLast(cp => cp.afterCommit === commit);
        // Sessões antigas não registram nestedGitDirs; nelas, preserve o .git encontrado.
        const known = checkpoint ? checkpoint.nestedGitDirs : [];
        if (known) {
            for (const name of await findNestedGitDirs(wt, entries)) {
                const dir = path.join(wt.worktreePath, name);
                if (!known.includes(name) && await realpath(dir) === dir)
                    await rm(path.join(dir, ".git"), { recursive: true, force: true, maxRetries: 3 });
            }
        }
        delete wt.pendingTree;
        wt.headCommit = commit;
    }
    /** Com `includeNested`, os arquivos de repositórios internos são aplicados como comuns, e cada .git é guardado fora da worktree. */
    async applyToOriginal(context, options = {}) {
        const wt = context.worktree;
        if (!wt || !isOpen(wt))
            await this.assertSafeWorktree(context);
        // Outra aplicação da mesma sessão pode estar removendo a pasta: antes da trava, só confira os caminhos.
        const parent = await this.managedParent(wt);
        if (await realpath(parent).catch(() => parent) !== parent)
            throw new Error("Destino de worktree existente ou redirecionado.");
        if (await this.findBranchWithoutFolder(context) === null) {
            const error = missingWorktree(wt);
            // A queda pode ter ocorrido antes de o comando informar onde guardou o histórico.
            const backup = await findNestedBackup(wt);
            if (backup)
                error.message += ` O histórico dos repositórios internos está em ${backup}.`;
            throw error;
        }
        return withFileLock(path.join(parent, ".apply.lock"), "aplicação da worktree", async () => {
            if (!isOpen(wt) || await this.findBranchWithoutFolder(context) === null) {
                return { applied: false, reason: "Outra operação simultânea já aplicou ou descartou a worktree desta sessão. Confira as alterações no repositório original." };
            }
            if (options.expectedOriginalHead) {
                const curOrigHead = (await runGit(["rev-parse", "HEAD"], wt.originalRoot).catch(() => ({ stdout: "" }))).stdout.trim();
                if (!curOrigHead || curOrigHead !== options.expectedOriginalHead) {
                    return {
                        applied: false,
                        reason: "O HEAD do repositório original mudou antes da aplicação. Recarregue o diff e revise antes de aplicar.",
                    };
                }
            }
            if (options.expectedHeadCommit) {
                const branchOnlyTip = await this.findBranchWithoutFolder(context);
                if (branchOnlyTip !== undefined && branchOnlyTip !== options.expectedHeadCommit) {
                    return {
                        applied: false,
                        reason: "A branch da worktree divergiu do commit revisado. Recarregue o diff e inspecione no terminal.",
                    };
                }
            }
            await this.recreateFromBranch(context);
            const result = await this.applyLocked(context, await this.assertSafeWorktree(context), options.includeNested, options.expectedHeadCommit);
            const nestedBackup = result.applied ? await findNestedBackup(wt) : undefined;
            return nestedBackup ? { ...result, nestedBackup } : result;
        });
    }
    async applyLocked(context, wt, includeNested, expectedHeadCommit) {
        await recoverNestedRepositories(wt);
        const liveHead = await this.getHeadCommit(context);
        if (expectedHeadCommit) {
            if (liveHead !== expectedHeadCommit || wt.headCommit !== expectedHeadCommit) {
                return { applied: false, reason: "O HEAD da worktree divergiu do commit revisado. Recarregue o diff." };
            }
        }
        else if (!await this.adoptFinalCheckpoint(wt, liveHead)) {
            return { applied: false, reason: "HEAD diverge do último checkpoint salvo." };
        }
        // Ensure original repo is still clean before applying.
        const origStatus = await runGit([...statusArgs, "-z"], wt.originalRoot);
        if (origStatus.stdout) {
            return {
                applied: false,
                reason: "O repositório original possui alterações locais não commitadas. Faça commit ou stash antes de aplicar as mudanças da worktree.",
                conflicts: parseStatusPaths(origStatus.stdout).map(displayPath),
            };
        }
        if (expectedHeadCommit) {
            const wtStatus = await runGit([...statusArgs, "-z"], wt.worktreePath);
            if (wtStatus.stdout) {
                return {
                    applied: false,
                    reason: "A worktree recebeu alterações locais não revisadas durante a aplicação. Resolva no terminal.",
                };
            }
        }
        const tree = await snapshot(wt);
        if (expectedHeadCommit && tree !== await treeOf(wt.worktreePath)) {
            return {
                applied: false,
                reason: "A worktree recebeu alterações locais não revisadas durante a aplicação. Resolva no terminal.",
            };
        }
        const blocked = await describeInnerRepositories(wt, tree, includeNested);
        if (blocked)
            return { applied: false, reason: blocked };
        if (!includeNested)
            return this.applyTree(context, wt, tree, expectedHeadCommit);
        let nested;
        try {
            nested = await detachNestedRepositories(wt, tree);
        }
        catch (error) {
            return { applied: false, reason: error instanceof Error ? error.message : String(error) };
        }
        let result;
        try {
            result = await this.applyTree(context, wt, nested.tree, expectedHeadCommit);
        }
        catch (error) {
            await nested.restore().catch((failure) => { throw joinFailures(error, failure.message); });
            throw error;
        }
        if (result.applied)
            return result;
        // O motivo informa se o patch já foi gravado: não o troque pela falha ao devolver o .git.
        return nested.restore().then(() => result, (error) => ({ ...result, reason: `${result.reason} ${error.message}` }));
    }
    async applyTree(context, wt, tree, expectedHeadCommit) {
        // Commit any remaining uncommitted changes in the worktree so baseCommit..HEAD is complete,
        // EXCEPT when bound to an explicit reviewed expectedHeadCommit (fail-closed instead of mutating!).
        if (tree !== await treeOf(wt.worktreePath)) {
            if (expectedHeadCommit) {
                return { applied: false, reason: "A worktree possui alterações locais não revisadas. Resolva no terminal." };
            }
            await this.createCheckpoint(context, FINAL_CHECKPOINT);
        }
        const headCommit = await this.getHeadCommit(context);
        const changed = (await runGit(statusArgs, wt.worktreePath)).stdout && await snapshot(wt) !== await treeOf(wt.worktreePath);
        if (headCommit !== wt.headCommit || (expectedHeadCommit && headCommit !== expectedHeadCommit) || changed) {
            return { applied: false, reason: "A worktree mudou durante a aplicação. Revise as alterações." };
        }
        const { stdout: patch } = await execFileAsync("git", [...gitDefaults, ...diffArgs, "--binary",
            "--src-prefix=a/", "--dst-prefix=b/", wt.baseCommit, headCommit, "--"], { cwd: wt.worktreePath, env: buildCleanGitEnv(), encoding: "buffer", maxBuffer: GIT_MAX_BUFFER });
        if (!patch.length) {
            try {
                await this.removeWorktreeAndBranch(wt, {
                    deleteBranch: true,
                    ...(expectedHeadCommit ? { expectedTip: expectedHeadCommit } : {}),
                });
            }
            catch (error) {
                const detail = error instanceof Error ? sanitizeTerminalDiffText(error.message) : "erro desconhecido";
                return { applied: false, reason: `Não há alterações a aplicar, mas a worktree não foi removida: ${detail}` };
            }
            wt.status = "applied";
            return { applied: true };
        }
        // Dry-run check first so we never leave partial changes on conflict.
        const checkRes = await applyPatch(wt.originalRoot, patch, ["--check"]);
        if (checkRes.code !== 0) {
            const conflicts = parseApplyConflicts(checkRes.stderr);
            return {
                applied: false,
                reason: "Conflito ao aplicar o patch da worktree no repositório original. " +
                    "O repositório original não foi modificado e a branch/worktree foi preservada para revisão manual.",
                conflicts: conflicts.length > 0 ? conflicts : undefined,
            };
        }
        let conflicts;
        let lost;
        try {
            await protectPatchTargets(wt, patch, async (written) => {
                await assertLockHeld();
                const result = await applyPatch(wt.originalRoot, patch);
                if (result.code !== 0) {
                    conflicts = parseApplyConflicts(result.stderr);
                    throw new Error("O Git não conseguiu gravar o patch.");
                }
                written();
                try {
                    await this.removeWorktreeAndBranch(wt, {
                        deleteBranch: true,
                        ...(expectedHeadCommit ? { expectedTip: expectedHeadCommit } : {}),
                    });
                }
                catch (error) {
                    // Desfazer o patch agora poderia apagar o que o novo dono da trava fez no repositório.
                    if (!(error instanceof LockLostError))
                        throw error;
                    lost = error;
                }
            });
        }
        catch (error) {
            const detail = error instanceof Error ? sanitizeTerminalDiffText(error.message) : "erro desconhecido";
            return { applied: false, reason: `Falha ao aplicar alterações no repositório original: ${detail}`, conflicts };
        }
        if (lost)
            return { applied: false, reason: `As alterações foram gravadas no repositório original, mas a worktree foi mantida: ${lost.message}` };
        wt.status = "applied";
        return { applied: true };
    }
    async keepBranch(context, options) {
        await this.recreateFromBranch(context);
        const wt = await this.assertSafeWorktree(context);
        await this.adoptFinalCheckpoint(wt, await this.getHeadCommit(context));
        // Commit any pending changes in worktree before removing directory so branch has everything.
        const tree = await snapshot(wt);
        const blocked = options?.removeWorktreeDir ? await describeInnerRepositories(wt, tree) : undefined;
        if (blocked)
            throw new Error(blocked);
        if (tree !== await treeOf(wt.worktreePath)) {
            await this.createCheckpoint(context, FINAL_CHECKPOINT);
        }
        if (options?.removeWorktreeDir) {
            await this.removeWorktreeAndBranch(wt, { deleteBranch: false });
        }
        wt.status = "kept";
    }
    async discard(context, options = {}) {
        const branchOnlyTip = await this.findBranchWithoutFolder(context);
        if (branchOnlyTip === null) {
            // Uma queda pode ter ocorrido depois da limpeza e antes de a sessão ser salva.
            context.worktree.status = "discarded";
            return;
        }
        if (options.expectedHeadCommit && branchOnlyTip !== undefined && branchOnlyTip !== options.expectedHeadCommit) {
            throw new Error("A branch da worktree divergiu do commit revisado. Resolva no terminal.");
        }
        await this.recreateFromBranch(context);
        const wt = await this.assertSafeWorktree(context);
        if (options.expectedHeadCommit) {
            const liveHead = await this.getHeadCommit(context);
            if (liveHead !== options.expectedHeadCommit) {
                throw new Error("O HEAD real da worktree divergiu do commit revisado. Resolva no terminal.");
            }
            const wtStatus = await runGit([...statusArgs, "-z"], wt.worktreePath);
            if (wtStatus.stdout) {
                throw new Error("A worktree possui alterações locais não commitadas. Resolva no terminal.");
            }
        }
        await this.removeWorktreeAndBranch(wt, {
            deleteBranch: true,
            ...(options.expectedHeadCommit ? { expectedTip: options.expectedHeadCommit } : {}),
        });
        wt.status = "discarded";
    }
    // A pasta pode sumir com a branch intacta (queda durante a limpeza ou opção de manter só a branch).
    async recreateFromBranch(context) {
        const tip = await this.findBranchWithoutFolder(context);
        if (tip === undefined)
            return;
        const wt = context.worktree;
        if (tip === null)
            throw missingWorktree(wt);
        if (!await this.adoptFinalCheckpoint(wt, tip)) {
            throw new Error(`A pasta da worktree não existe mais e a branch "${wt.branch}" diverge do último checkpoint salvo. ` +
                "Integre a branch manualmente ou, para descartá-la, apague-a com o Git e repita `devx worktree discard`.");
        }
        const parent = path.dirname(wt.worktreePath);
        await mkdir(parent, { recursive: true, mode: 0o700 });
        if (await realpath(parent) !== parent)
            throw new Error("Destino de worktree existente ou redirecionado.");
        await assertLockHeld();
        await runGit(["worktree", "add", "--force", "--", wt.worktreePath, wt.branch], wt.originalRoot);
    }
    /** Commit da branch quando a pasta não existe, null sem a branch, ou undefined quando a pasta existe. */
    async findBranchWithoutFolder(context) {
        const wt = context.worktree;
        if (!wt || !isOpen(wt) || !wt.worktreePath || await inspectPath(wt.worktreePath))
            return undefined;
        checkOid(wt.headCommit);
        await this.managedParent(wt);
        const refs = await runGit(["for-each-ref", "--format=%(objectname)", "refs/heads/" + wt.branch], wt.originalRoot);
        return refs.stdout.trim() || null;
    }
    /** Pasta que contém a worktree, conferida pelos metadados da sessão mesmo se a worktree não existir. */
    async managedParent(wt) {
        if (!wt.originalRoot)
            throw new Error("Metadados de worktree inválidos.");
        const [realRoot, realOriginal] = await Promise.all([this.resolveCanonicalWorktreesRoot(false), realpath(wt.originalRoot)]);
        const parent = path.join(realRoot, createHash("sha256").update(realOriginal).digest("hex").slice(0, 12));
        if (realOriginal !== wt.originalRoot || !/^devx\/[a-z0-9_-]+$/i.test(wt.branch) || wt.worktreePath !== path.join(parent, wt.branch.slice(5))) {
            throw new Error("Operação bloqueada: caminho ou branch fora da worktree gerenciada.");
        }
        return parent;
    }
    async removeWorktreeAndBranch(wt, options) {
        await this.assertSafeWorktree(createExistingWorktreeContext(wt));
        const parent = path.dirname(wt.worktreePath);
        const common = (await runGit(["rev-parse", "--path-format=absolute", "--git-common-dir"], wt.worktreePath)).stdout.trim();
        const gitDir = "--git-dir=" + common;
        const ref = "refs/heads/" + wt.branch;
        if (options.deleteBranch) {
            for (const lock of [path.join(common, ref + ".lock"), path.join(common, "packed-refs.lock")]) {
                if (await inspectPath(lock)) {
                    throw new Error(`A branch da worktree está bloqueada pelo Git (${lock}). Aguarde o outro processo ou remova a trava e tente novamente.`);
                }
            }
        }
        // Tire a pasta do caminho antes de apagar: até a última etapa, uma falha devolve tudo ao lugar.
        const trash = path.join(parent, `.remover-${randomUUID().slice(0, 8)}`);
        await assertLockHeld();
        await moveDirectory(wt.worktreePath, trash);
        try {
            const tip = options.deleteBranch
                ? (options.expectedTip ?? (await runGit([gitDir, "rev-parse", "--verify", ref], parent)).stdout.trim())
                : undefined;
            // Quando `expectedTip` é fornecido, `update-ref -d <ref> <expectedTip>` falha atomicamente
            // se qualquer commit novo tiver movido a branch concorrentemente, devolvendo a pasta intacta!
            if (tip)
                await runGit([gitDir, "update-ref", "-d", ref, tip], parent);
            try {
                await runGit([gitDir, "worktree", "remove", "--force", "--", wt.worktreePath], parent);
            }
            catch (error) {
                if (tip) {
                    await runGit([gitDir, "update-ref", ref, tip], parent).catch((failure) => {
                        throw joinFailures(error, `A branch da worktree não foi recriada: ${failure.message.trim()}. Recrie-a com \`git branch ${wt.branch} ${tip}\` e tente novamente.`);
                    });
                }
                throw error;
            }
        }
        catch (error) {
            await moveDirectory(trash, wt.worktreePath).catch((failure) => {
                throw joinFailures(error, `A worktree não voltou ao lugar e está em ${trash}: ${failure.message}. Mova essa pasta para ${wt.worktreePath} e tente novamente.`);
            });
            throw error;
        }
        if (options.deleteBranch)
            await runGit([gitDir, "config", "--local", "--remove-section", "branch." + wt.branch], parent).catch(() => { });
        // Neste ponto a worktree já não existe para o Git; um resto em disco não invalida a operação.
        await rm(trash, { recursive: true, force: true, maxRetries: 3 }).catch(() => { });
    }
    async recordPendingChanges(context) {
        const wt = await this.assertSafeWorktree(context);
        delete wt.pendingTree;
        const tree = await snapshot(wt);
        if (tree !== await treeOf(wt.worktreePath) || (await findDirtySubmodules(wt)).length)
            wt.pendingTree = tree;
    }
    async validateExisting(context) {
        const wt = context.worktree;
        if (!wt || !wt.enabled) {
            return { ok: false, reason: "A sessão não possui metadados de worktree." };
        }
        if (wt.status !== "active") {
            const statusLabel = wt.status === "applied"
                ? "já foi aplicada ao repositório original"
                : wt.status === "discarded"
                    ? "já foi descartada"
                    : "foi finalizada como mantida";
            return {
                ok: false,
                reason: `Não é possível retomar: a worktree da sessão (${wt.branch}) ${statusLabel}.`,
            };
        }
        try {
            await access(wt.worktreePath);
        }
        catch {
            return {
                ok: false,
                reason: `Não é possível retomar: o diretório da worktree "${wt.worktreePath}" não existe mais no disco. ` +
                    `Inicie uma nova execução com --worktree.`,
            };
        }
        try {
            await this.assertSafeWorktree(context);
        }
        catch (err) {
            return {
                ok: false,
                reason: err instanceof Error ? err.message : String(err),
            };
        }
        let currentBranch;
        let currentHead;
        try {
            const [branchRes, headRes] = await Promise.all([
                runGit(["rev-parse", "--abbrev-ref", "HEAD"], wt.worktreePath),
                runGit(["rev-parse", "--verify", "HEAD"], wt.worktreePath),
            ]);
            currentBranch = branchRes.stdout.trim();
            currentHead = headRes.stdout.trim();
        }
        catch {
            return {
                ok: false,
                reason: `A worktree "${wt.worktreePath}" está corrompida ou sem HEAD válido.`,
            };
        }
        if (currentBranch !== wt.branch) {
            return {
                ok: false,
                reason: `A worktree foi alterada externamente: esperado branch "${wt.branch}", encontrado "${currentBranch}". ` +
                    `Restaure a branch ou inicie uma nova execução.`,
                currentHead,
            };
        }
        if (currentHead !== wt.headCommit) {
            return {
                ok: false,
                reason: `A worktree foi alterada externamente: HEAD atual (${currentHead.slice(0, 8)}) diverge do último checkpoint salvo (${wt.headCommit.slice(0, 8)}). ` +
                    `Inspecione com \`devx worktree diff\` ou restaure o commit antes de retomar.`,
                currentHead,
            };
        }
        if (await snapshot(wt) !== (wt.pendingTree ?? await treeOf(wt.worktreePath)) ||
            (!wt.pendingTree && (await findDirtySubmodules(wt)).length)) {
            return { ok: false, reason: "Alterações locais inesperadas na worktree desde a interrupção.", currentHead };
        }
        return { ok: true, currentHead };
    }
}
/** Sem a pasta e sem a branch, não resta nada a aplicar ou descartar. */
export async function isWorktreeGone(wt) {
    if (await inspectPath(wt.worktreePath))
        return false;
    return runGit(["for-each-ref", "--format=%(objectname)", "refs/heads/" + wt.branch], wt.originalRoot)
        .then(({ stdout }) => !stdout.trim(), () => false);
}
/** Alterações que só existem na branch: com a pasta ausente, `apply` e `discard` a recriam a partir dela. */
export async function hasRecoverableBranch(wt) {
    const tip = await runGit(["rev-parse", "--verify", "--quiet", "refs/heads/" + wt.branch], wt.originalRoot)
        .then(({ stdout }) => stdout.trim(), () => "");
    if (!tip)
        return false;
    return tip === wt.headCommit ? tip !== wt.baseCommit : isFinalCheckpoint(wt, tip);
}
export function createExistingWorktreeContext(worktree) {
    return {
        kind: "git-worktree",
        sandboxId: `worktree-existing-${randomUUID().slice(0, 8)}`,
        workingDirectory: worktree.worktreePath,
        originalWorkingDirectory: worktree.originalRoot,
        readonly: false,
        worktree: {
            ...worktree,
            checkpoints: [...worktree.checkpoints],
        },
        metadata: {
            branch: worktree.branch,
            baseCommit: worktree.baseCommit,
            originalRoot: worktree.originalRoot,
        },
    };
}
//# sourceMappingURL=git-worktree-sandbox.js.map