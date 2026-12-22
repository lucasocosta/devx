import { withFileLock } from "../core/file-lock.js";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { access, chmod, copyFile, lstat, mkdir, mkdtemp, readFile, readlink, realpath, rename, rm, rmdir, symlink, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  SessionWorktreeState,
  WorktreeApplyResult,
  WorktreeCheckpoint,
  WorktreeDiffFile,
  WorktreeDiffStats,
  WorktreeDiffSummary,
} from "../core/types.js";
import type {
  CheckpointableSandbox,
  CheckpointMeta,
  SandboxContext,
  WorktreeValidationResult,
} from "./sandbox.js";

const execFileAsync = promisify(execFile);

const DEFAULT_MAX_PATCH_BYTES = 16_384;
const GIT_MAX_BUFFER = 50 * 1024 * 1024;
const ANSI_ESCAPE_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;

export interface GitWorktreeSandboxOptions {
  homeDir?: string;
  worktreesRoot?: string;
  runSlug?: string;
  runId?: string;
  maxPatchBytes?: number;
  existingWorktree?: SessionWorktreeState;
}

export interface GitWorktreeReadiness {
  gitInstalled: boolean;
  gitVersion?: string;
  isGitRepo: boolean;
  repoRoot?: string;
  hasHeadCommit: boolean;
  headCommit?: string;
  isClean: boolean;
  dirtyCount: number;
  error?: string;
}

export function resolveWorktreesRoot(homeDir?: string): string {
  if (homeDir) {
    return path.join(path.resolve(homeDir), ".devx", "worktrees");
  }
  if (process.env.DEVX_HOME && process.env.DEVX_HOME.trim()) {
    return path.join(path.resolve(process.env.DEVX_HOME.trim()), "worktrees");
  }
  return path.join(path.resolve(os.homedir()), ".devx", "worktrees");
}

export function sanitizeTerminalDiffText(text: string): string {
  return text.replace(ANSI_ESCAPE_RE, "").replace(/[\r\x80-\x9f\u202a-\u202e\u2066-\u2069]/g, "");
}

export function stripDiffForStorage(diff: WorktreeDiffSummary): WorktreeDiffStats {
  return {
    filesChanged: diff.filesChanged,
    insertions: diff.insertions,
    deletions: diff.deletions,
    statText: sanitizeTerminalDiffText(diff.statText).slice(0, 8192),
    files: diff.files.slice(0, 200),
  };
}

function buildCleanGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^GIT_/i.test(key)) delete env[key];
  }
  env.LC_ALL = "C";
  env.GIT_OPTIONAL_LOCKS = "0";
  env.GIT_TERMINAL_PROMPT = "0";
  return env;
}

const gitDefaults = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "color.ui=false",
  "-c", "core.quotePath=false"];
const statusArgs = ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"];
const diffArgs = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--find-renames"];

function checkOid(value: string): void {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)) throw new Error("Identificador de commit inválido.");
}

async function runGit(
  args: string[],
  cwd: string,
  options?: { index?: string },
): Promise<{ stdout: string; stderr: string }> {
  const result = await execFileAsync("git", [...gitDefaults, ...args], {
    cwd,
    env: { ...buildCleanGitEnv(), ...(options?.index ? { GIT_INDEX_FILE: options.index } : {}) },
    maxBuffer: GIT_MAX_BUFFER,
    encoding: "utf8",
  });
  return {
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

async function applyPatch(cwd: string, patch: Buffer, check: boolean) {
  return new Promise<{ code: number; stderr: string }>((resolve) => {
    const child = execFile("git", [...gitDefaults, "apply", ...(check ? ["--check"] : []), "--whitespace=nowarn", "-"],
      { cwd, env: buildCleanGitEnv(), encoding: "utf8", maxBuffer: GIT_MAX_BUFFER },
      (error, _, stderr) => resolve({ code: error ? 1 : 0, stderr: sanitizeTerminalDiffText(stderr) }));
    child.stdin?.on("error", () => {}); // O Git pode fechar o pipe antes de consumir um patch inválido.
    child.stdin?.end(patch);
  });
}

// Um índice privado inclui novos arquivos sem alterar a área de preparação do usuário.
async function snapshot(cwd: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "devx-index-"));
  try {
    const options = { index: path.join(dir, "index") };
    await runGit(["read-tree", "HEAD"], cwd, options);
    await runGit(["add", "-A", "--", "."], cwd, options);
    return (await runGit(["write-tree"], cwd, options)).stdout.trim();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function inspectPath(file: string) {
  return lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
}

async function moveDirectory(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await rename(from, to);
    } catch (error) {
      // No Windows, antivírus e indexadores seguram arquivos recém-gravados por instantes.
      if (process.platform !== "win32" || attempt === 20 || !["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
}

// Falhas de escrita podem ocorrer mesmo após --check. Guarde apenas os destinos do patch.
async function protectPatchTargets<T>(wt: SessionWorktreeState, operation: () => Promise<T>): Promise<T> {
  const names = await runGit([...diffArgs, "--no-renames", "--name-only", "-z", wt.baseCommit, wt.headCommit, "--"], wt.worktreePath);
  const dir = await mkdtemp(path.join(os.tmpdir(), "devx-apply-"));
  const restore: Array<() => Promise<void>> = [];
  const newDirs = new Set<string>();
  try {
    for (const name of names.stdout.split("\0").filter(Boolean)) {
      const file = path.resolve(wt.originalRoot, name);
      if (!isPathStrictlyInside(wt.originalRoot, file) || name.includes("\ufffd") || name.split("/").some(part => part.toLowerCase() === ".git")) {
        throw new Error("Caminho do patch inválido.");
      }
      let parent = wt.originalRoot;
      for (const part of name.split("/").slice(0, -1)) {
        parent = path.join(parent, part);
        const info = await inspectPath(parent);
        if (!info) newDirs.add(parent);
        else if (!info.isDirectory()) throw new Error("Diretório do patch redirecionado ou inválido.");
      }
      const info = await inspectPath(file);
      const backup = path.join(dir, String(restore.length));
      if (info?.isFile()) await copyFile(file, backup);
      else if (info && !info.isSymbolicLink()) throw new Error("Destino do patch incompatível.");
      const link = info?.isSymbolicLink() ? await readlink(file) : undefined;
      restore.push(async () => {
        const current = await inspectPath(file);
        if (current && info && current.ino === info.ino && current.ctimeMs === info.ctimeMs) return;
        if (current) await unlink(file);
        if (info) {
          await mkdir(path.dirname(file), { recursive: true });
          if (link !== undefined) await symlink(link, file);
          else {
            await copyFile(backup, file);
            await chmod(file, info.mode);
          }
        }
      });
    }
    try {
      return await operation();
    } catch (error) {
      for (const undo of restore.reverse()) await undo();
      for (const folder of [...newDirs].reverse()) await rmdir(folder).catch(() => {});
      throw error;
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function isPathStrictlyInside(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(parentDir, candidatePath);
  return rel !== "" && rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}

function displayPath(name: string): string {
  const escapes: Record<string, string> = { "\n": "\\n", "\r": "\\r", "\t": "\\t" };
  return sanitizeTerminalDiffText(name.replace(/[\n\r\t]/g, char => escapes[char]!));
}

function parseStatusPaths(stdout: string): string[] {
  const parts = stdout.split("\0");
  const paths: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    if (!parts[i]) continue;
    paths.push(parts[i]!.slice(3));
    if (/^(?:.[RC]|[RC])/.test(parts[i]!)) i += 1; // O nome antigo vem em seguida.
  }
  return paths;
}

function sanitizeSlug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 24);
  return cleaned || "run";
}

function truncatePatch(
  rawPatch: string,
  maxBytes: number,
): { patch: string; patchTruncated: boolean } {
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
function parseNameStatusAndNumstat(
  nameStatusOut: string,
  numstatOut: string,
): WorktreeDiffFile[] {
  const stats = new Map<string, [insertions: string, deletions: string]>();
  const numbers = numstatOut.split("\0");
  for (let i = 0; i < numbers.length; i += 1) {
    const [, insertions, deletions, name] = numbers[i]!.match(/^(-|\d+)\t(-|\d+)\t([\s\S]*)$/) ?? [];
    if (insertions === undefined || deletions === undefined) continue;
    stats.set(name || numbers[i += 2]!, [insertions, deletions]);
  }

  const files: WorktreeDiffFile[] = [];
  const names = nameStatusOut.split("\0");
  for (let i = 0; i + 1 < names.length; i += 2) {
    const code = names[i]!;
    const oldPath = /^[RC]/.test(code) ? names[i += 1] : undefined;
    const filePath = names[i + 1]!;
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

function parseApplyConflicts(stderr: string): string[] {
  const conflicts = new Set<string>();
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

export async function checkGitWorktreeReadiness(
  workingDirectory: string,
): Promise<GitWorktreeReadiness> {
  let gitVersion: string | undefined;
  try {
    const res = await runGit(["--version"], workingDirectory);
    gitVersion = res.stdout.trim();
  } catch {
    return {
      gitInstalled: false,
      isGitRepo: false,
      hasHeadCommit: false,
      isClean: false,
      dirtyCount: 0,
      error: "Git não encontrado no PATH. Instale o Git para usar --worktree.",
    };
  }

  let repoRoot: string;
  try {
    const top = await runGit(["rev-parse", "--show-toplevel"], workingDirectory);
    repoRoot = await realpath(top.stdout.trim());
  } catch {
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

  let headCommit: string;
  try {
    const head = await runGit(["rev-parse", "--verify", "HEAD"], repoRoot);
    headCommit = head.stdout.trim();
  } catch {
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
      error:
        `A árvore Git possui ${dirtyLines.length} alteração(ões) local(is) não commitada(s). ` +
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

export class GitWorktreeSandbox implements CheckpointableSandbox {
  readonly kind = "git-worktree" as const;
  private readonly worktreesRoot: string;
  private readonly worktreesBaseDir: string;
  private readonly worktreesRelativeSegments: string[];
  private readonly runSlug: string;
  private readonly runId: string;
  private readonly maxPatchBytes: number;
  private readonly existingWorktree?: SessionWorktreeState;

  constructor(options: GitWorktreeSandboxOptions = {}) {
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
    } else if (options.homeDir) {
      this.worktreesBaseDir = path.resolve(options.homeDir);
      this.worktreesRelativeSegments = [".devx", "worktrees"];
      this.worktreesRoot = path.join(this.worktreesBaseDir, ...this.worktreesRelativeSegments);
    } else if (process.env.DEVX_HOME && process.env.DEVX_HOME.trim()) {
      this.worktreesBaseDir = path.resolve(process.env.DEVX_HOME.trim());
      this.worktreesRelativeSegments = ["worktrees"];
      this.worktreesRoot = path.join(this.worktreesBaseDir, ...this.worktreesRelativeSegments);
    } else {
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

  private async resolveCanonicalWorktreesRoot(createIfMissing: boolean): Promise<string> {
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
      } else if (createIfMissing) {
        try {
          await mkdir(current, { mode: 0o700 });
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
          const raced = await inspectPath(current);
          if (!raced || raced.isSymbolicLink() || !raced.isDirectory()) {
            throw new Error("Raiz de worktrees redirecionada.");
          }
        }
      } else {
        throw new Error("Raiz de worktrees inexistente.");
      }
    }
    const realRoot = await realpath(current);
    if (realRoot !== current) {
      throw new Error("Raiz de worktrees redirecionada.");
    }
    return realRoot;
  }

  async withRunLock<T>(operation: () => Promise<T>, originalRoot?: string): Promise<T> {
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
    if (await realpath(locks) !== locks) throw new Error("Diretório de travas redirecionado.");
    return withFileLock(path.join(locks, key), "worktree", operation);
  }

  async prepare(workingDirectory: string): Promise<SandboxContext> {
    if (!workingDirectory.trim()) throw new Error("Diretório de trabalho vazio.");
    if (this.existingWorktree) {
      if (await realpath(workingDirectory) !== this.existingWorktree.originalRoot) {
        throw new Error("Retome a sessão na raiz do repositório original.");
      }
      const ctx: SandboxContext = {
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
        throw new Error(
          validation.reason ??
            "A worktree da sessão anterior não está mais válida para retomada.",
        );
      }
      delete ctx.worktree!.pendingTree;
      return ctx;
    }

    const resolvedInput = path.resolve(workingDirectory);
    await access(resolvedInput);

    const readiness = await checkGitWorktreeReadiness(resolvedInput);
    if (!readiness.gitInstalled) {
      throw new Error(readiness.error!);
    }
    if (!readiness.isGitRepo || !readiness.repoRoot) {
      throw new Error(
        `Não é possível usar --worktree: "${resolvedInput}" não é um repositório Git.`,
      );
    }
    if (!readiness.hasHeadCommit || !readiness.headCommit) {
      throw new Error(readiness.error!);
    }
    if (!readiness.isClean) {
      throw new Error(readiness.error!);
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
    } catch {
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

    const worktreeState: SessionWorktreeState = {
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
  async dispose(_context: SandboxContext): Promise<void> {
    // Worktree lifecycle is explicitly governed by applyToOriginal / keepBranch / discard.
  }

  private async assertSafeWorktree(context: SandboxContext): Promise<SessionWorktreeState> {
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
      throw new Error(
        "Operação bloqueada por segurança: o caminho da worktree coincide com o repositório original.",
      );
    }
    if (!isPathStrictlyInside(realRoot, realWorktree)) {
      throw new Error(
        `Operação bloqueada por segurança: worktree "${realWorktree}" está fora do diretório gerenciado "${realRoot}".`,
      );
    }
    const topRes = await runGit(["rev-parse", "--show-toplevel"], realWorktree);
    const realTop = await realpath(topRes.stdout.trim());
    if (realTop !== realWorktree) {
      throw new Error(
        `Operação bloqueada por segurança: "${realWorktree}" não é a raiz de uma worktree Git válida.`,
      );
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
    if (!(await lstat(path.join(admin, "HEAD"))).isFile()) throw new Error("Referência HEAD redirecionada.");
    if (await inspectPath(path.join(admin, "locked"))) throw new Error("A worktree está bloqueada pelo Git.");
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
    return wt;
  }

  async getHeadCommit(context: SandboxContext): Promise<string> {
    const wt = await this.assertSafeWorktree(context);
    const res = await runGit(["rev-parse", "--verify", "HEAD"], wt.worktreePath);
    return res.stdout.trim();
  }

  async createCheckpoint(
    context: SandboxContext,
    meta: CheckpointMeta,
  ): Promise<WorktreeCheckpoint | null> {
    const wt = await this.assertSafeWorktree(context);
    const beforeCommit = meta.beforeCommit ?? wt.headCommit;
    if (beforeCommit !== wt.headCommit || (await runGit(["rev-parse", "HEAD"], wt.worktreePath)).stdout.trim() !== beforeCommit) {
      throw new Error("HEAD diverge do último checkpoint salvo.");
    }
    await runGit(["read-tree", "HEAD"], wt.worktreePath);
    const statusRes = await runGit(statusArgs, wt.worktreePath);
    const now = new Date().toISOString();

    if (!statusRes.stdout.trim()) {
      const checkpoint: WorktreeCheckpoint = {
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
      };
      wt.headCommit = beforeCommit;
      wt.checkpoints.push(checkpoint);
      return checkpoint;
    }

    await runGit(["add", "-A", "--", "."], wt.worktreePath);

    const [nameStatusRes, numstatRes] = await Promise.all([
      runGit([...diffArgs, "--cached", "--name-status", "-z"], wt.worktreePath),
      runGit([...diffArgs, "--cached", "--numstat", "-z"], wt.worktreePath),
    ]);
    const files = parseNameStatusAndNumstat(nameStatusRes.stdout, numstatRes.stdout);
    const insertions = files.reduce((acc, f) => acc + f.insertions, 0);
    const deletions = files.reduce((acc, f) => acc + f.deletions, 0);

    const commitMsg = `devx checkpoint: ${meta.stageId} (tentativa ${meta.attempt})`;
    await runGit(
      [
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
      ],
      wt.worktreePath,
    );

    const afterCommit = await this.getHeadCommit(context);
    const checkpoint: WorktreeCheckpoint = {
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
    };
    delete wt.pendingTree;
    wt.headCommit = afterCommit;
    wt.checkpoints.push(checkpoint);
    return checkpoint;
  }

  async getStageDiff(
    context: SandboxContext,
    fromCommit: string,
    toCommit?: string,
  ): Promise<WorktreeDiffSummary> {
    const wt = await this.assertSafeWorktree(context);
    return this.computeDiff(wt.worktreePath, fromCommit, toCommit);
  }

  async getCumulativeDiff(context: SandboxContext): Promise<WorktreeDiffSummary> {
    const wt = await this.assertSafeWorktree(context);
    return this.computeDiff(wt.worktreePath, wt.baseCommit);
  }

  private async computeDiff(
    worktreePath: string,
    fromCommit: string,
    toCommit?: string,
  ): Promise<WorktreeDiffSummary> {
    checkOid(fromCommit);
    if (toCommit !== undefined) checkOid(toCommit);
    const rangeArgs = [fromCommit, toCommit ?? await snapshot(worktreePath), "--"];

    const [nameStatusRes, numstatRes, patchRes] = await Promise.all([
      runGit([...diffArgs, "--name-status", "-z", ...rangeArgs], worktreePath),
      runGit([...diffArgs, "--numstat", "-z", ...rangeArgs], worktreePath),
      runGit([...diffArgs, ...rangeArgs], worktreePath),
    ]);

    const files = parseNameStatusAndNumstat(nameStatusRes.stdout, numstatRes.stdout);
    const insertions = files.reduce((acc, f) => acc + f.insertions, 0);
    const deletions = files.reduce((acc, f) => acc + f.deletions, 0);
    const { patch, patchTruncated } = truncatePatch(patchRes.stdout, this.maxPatchBytes);

    const summaryLine =
      files.length === 0
        ? "Nenhuma alteração detectada."
        : `${files.length} ${files.length === 1 ? "arquivo alterado" : "arquivos alterados"}, +${insertions} -${deletions}`;

    const statText = [summaryLine, ...files.map(file => {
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

  async restoreCheckpoint(context: SandboxContext, commit: string): Promise<void> {
    const wt = await this.assertSafeWorktree(context);
    checkOid(commit);
    if ((await runGit(["rev-parse", "HEAD"], wt.worktreePath)).stdout.trim() !== wt.headCommit) {
      throw new Error("HEAD diverge do último checkpoint salvo.");
    }
    if (commit !== wt.baseCommit && !wt.checkpoints.some(cp => cp.afterCommit === commit)) {
      throw new Error("Commit fora dos checkpoints da sessão.");
    }
    await runGit(["merge-base", "--is-ancestor", commit, "HEAD"], wt.worktreePath);
    // Limpe antes de restaurar .gitignore, preservando arquivos ignorados durante a etapa.
    await runGit(["clean", "-fd", "--", "."], wt.worktreePath);
    await this.assertSafeWorktree(context);
    await runGit(["reset", "--hard", commit, "--"], wt.worktreePath);
    delete wt.pendingTree;
    wt.headCommit = commit;
  }

  async applyToOriginal(context: SandboxContext): Promise<WorktreeApplyResult> {
    await this.recreateFromBranch(context);
    const wt = await this.assertSafeWorktree(context);

    return withFileLock(path.join(path.dirname(wt.worktreePath), ".apply.lock"), "aplicação da worktree",
      () => this.applyLocked(context, wt));
  }

  private async applyLocked(context: SandboxContext, wt: SessionWorktreeState): Promise<WorktreeApplyResult> {
    if (await this.getHeadCommit(context) !== wt.headCommit) {
      return { applied: false, reason: "HEAD diverge do último checkpoint salvo." };
    }
    // Ensure original repo is still clean before applying.
    const origStatus = await runGit([...statusArgs, "-z"], wt.originalRoot);
    if (origStatus.stdout) {
      return {
        applied: false,
        reason:
          "O repositório original possui alterações locais não commitadas. Faça commit ou stash antes de aplicar as mudanças da worktree.",
        conflicts: parseStatusPaths(origStatus.stdout).map(displayPath),
      };
    }

    // Commit any remaining uncommitted changes in the worktree so baseCommit..HEAD is complete.
    const wtStatus = await runGit(statusArgs, wt.worktreePath);
    if (wtStatus.stdout.trim()) {
      await this.createCheckpoint(context, {
        stageId: "final",
        stageName: "Alterações finais",
        attempt: 1,
      });
    }

    const headCommit = await this.getHeadCommit(context);
    if (headCommit !== wt.headCommit || (await runGit(statusArgs, wt.worktreePath)).stdout.trim()) {
      return { applied: false, reason: "A worktree mudou durante a aplicação. Revise as alterações." };
    }

    const { stdout: patch } = await execFileAsync("git", [...gitDefaults, ...diffArgs, "--binary",
      "--src-prefix=a/", "--dst-prefix=b/", wt.baseCommit, headCommit, "--"],
      { cwd: wt.worktreePath, env: buildCleanGitEnv(), encoding: "buffer", maxBuffer: GIT_MAX_BUFFER });

    if (!patch.length) {
      try {
        await this.removeWorktreeAndBranch(wt, { deleteBranch: true });
      } catch (error) {
        const detail = error instanceof Error ? sanitizeTerminalDiffText(error.message) : "erro desconhecido";
        return { applied: false, reason: `Não há alterações a aplicar, mas a worktree não foi removida: ${detail}` };
      }
      wt.status = "applied";
      return { applied: true };
    }

    // Dry-run check first so we never leave partial changes on conflict.
    const checkRes = await applyPatch(wt.originalRoot, patch, true);
    if (checkRes.code !== 0) {
      const conflicts = parseApplyConflicts(checkRes.stderr);
      return {
        applied: false,
        reason:
          "Conflito ao aplicar o patch da worktree no repositório original. " +
          "O repositório original não foi modificado e a branch/worktree foi preservada para revisão manual.",
        conflicts: conflicts.length > 0 ? conflicts : undefined,
      };
    }

    let conflicts: string[] | undefined;
    try {
      await protectPatchTargets(wt, async () => {
        const result = await applyPatch(wt.originalRoot, patch, false);
        if (result.code !== 0) {
          conflicts = parseApplyConflicts(result.stderr);
          throw new Error("O Git não conseguiu gravar o patch.");
        }
        await this.removeWorktreeAndBranch(wt, { deleteBranch: true });
      });
    } catch (error) {
      const detail = error instanceof Error ? sanitizeTerminalDiffText(error.message) : "erro desconhecido";
      return { applied: false, reason: `Falha ao aplicar alterações no repositório original: ${detail}`, conflicts };
    }
    wt.status = "applied";
    return { applied: true };
  }

  async keepBranch(
    context: SandboxContext,
    options?: { removeWorktreeDir?: boolean },
  ): Promise<void> {
    await this.recreateFromBranch(context);
    const wt = await this.assertSafeWorktree(context);
    // Commit any pending changes in worktree before removing directory so branch has everything.
    const wtStatus = await runGit(statusArgs, wt.worktreePath);
    if (wtStatus.stdout.trim()) {
      await this.createCheckpoint(context, {
        stageId: "final",
        stageName: "Alterações finais",
        attempt: 1,
      });
    }
    if (options?.removeWorktreeDir) {
      await this.removeWorktreeAndBranch(wt, { deleteBranch: false });
    }
    wt.status = "kept";
  }

  async discard(context: SandboxContext): Promise<void> {
    await this.recreateFromBranch(context);
    const wt = await this.assertSafeWorktree(context);
    await this.removeWorktreeAndBranch(wt, { deleteBranch: true });
    wt.status = "discarded";
  }

  // A pasta pode sumir com a branch intacta (queda durante a limpeza ou opção de manter só a branch).
  private async recreateFromBranch(context: SandboxContext): Promise<void> {
    const wt = context.worktree;
    if (!wt?.enabled || !["active", "kept"].includes(wt.status) || !wt.worktreePath || await inspectPath(wt.worktreePath)) return;
    checkOid(wt.headCommit);
    const [realRoot, realOriginal] = await Promise.all([this.resolveCanonicalWorktreesRoot(false), realpath(wt.originalRoot)]);
    const parent = path.join(realRoot, createHash("sha256").update(realOriginal).digest("hex").slice(0, 12));
    if (realOriginal !== wt.originalRoot || !/^devx\/[a-z0-9_-]+$/i.test(wt.branch) || wt.worktreePath !== path.join(parent, wt.branch.slice(5))) {
      throw new Error("Operação bloqueada: caminho ou branch fora da worktree gerenciada.");
    }
    const tip = await runGit(["rev-parse", "--verify", "--quiet", "refs/heads/" + wt.branch], realOriginal)
      .then(result => result.stdout.trim(), () => undefined);
    if (!tip) throw new Error(`A pasta e a branch "${wt.branch}" da worktree não existem mais.`);
    if (tip !== wt.headCommit) {
      throw new Error(`A pasta da worktree não existe mais e a branch "${wt.branch}" diverge do último checkpoint salvo.`);
    }
    await mkdir(parent, { recursive: true, mode: 0o700 });
    if (await realpath(parent) !== parent) throw new Error("Destino de worktree existente ou redirecionado.");
    await runGit(["worktree", "add", "--force", "--", wt.worktreePath, wt.branch], realOriginal);
  }

  private async removeWorktreeAndBranch(
    wt: SessionWorktreeState,
    options: { deleteBranch: boolean },
  ): Promise<void> {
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
    await moveDirectory(wt.worktreePath, trash);
    try {
      const tip = options.deleteBranch ? (await runGit([gitDir, "rev-parse", "--verify", ref], parent)).stdout.trim() : undefined;
      if (tip) await runGit([gitDir, "update-ref", "-d", ref, tip], parent);
      try {
        await runGit([gitDir, "worktree", "remove", "--force", "--", wt.worktreePath], parent);
      } catch (error) {
        if (tip) await runGit([gitDir, "update-ref", ref, tip], parent);
        throw error;
      }
    } catch (error) {
      await moveDirectory(trash, wt.worktreePath);
      throw error;
    }
    if (options.deleteBranch) await runGit([gitDir, "config", "--local", "--remove-section", "branch." + wt.branch], parent).catch(() => {});
    // Neste ponto a worktree já não existe para o Git; um resto em disco não invalida a operação.
    await rm(trash, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }

  async recordPendingChanges(context: SandboxContext): Promise<void> {
    const wt = await this.assertSafeWorktree(context);
    delete wt.pendingTree;
    if ((await runGit(statusArgs, wt.worktreePath)).stdout.trim()) wt.pendingTree = await snapshot(wt.worktreePath);
  }

  async validateExisting(context: SandboxContext): Promise<WorktreeValidationResult> {
    const wt = context.worktree;
    if (!wt || !wt.enabled) {
      return { ok: false, reason: "A sessão não possui metadados de worktree." };
    }
    if (wt.status !== "active") {
      const statusLabel =
        wt.status === "applied"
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
    } catch {
      return {
        ok: false,
        reason:
          `Não é possível retomar: o diretório da worktree "${wt.worktreePath}" não existe mais no disco. ` +
          `Inicie uma nova execução com --worktree.`,
      };
    }

    try {
      await this.assertSafeWorktree(context);
    } catch (err: unknown) {
      return {
        ok: false,
        reason: err instanceof Error ? err.message : String(err),
      };
    }

    let currentBranch: string;
    let currentHead: string;
    try {
      const [branchRes, headRes] = await Promise.all([
        runGit(["rev-parse", "--abbrev-ref", "HEAD"], wt.worktreePath),
        runGit(["rev-parse", "--verify", "HEAD"], wt.worktreePath),
      ]);
      currentBranch = branchRes.stdout.trim();
      currentHead = headRes.stdout.trim();
    } catch {
      return {
        ok: false,
        reason: `A worktree "${wt.worktreePath}" está corrompida ou sem HEAD válido.`,
      };
    }

    if (currentBranch !== wt.branch) {
      return {
        ok: false,
        reason:
          `A worktree foi alterada externamente: esperado branch "${wt.branch}", encontrado "${currentBranch}". ` +
          `Restaure a branch ou inicie uma nova execução.`,
        currentHead,
      };
    }

    if (currentHead !== wt.headCommit) {
      return {
        ok: false,
        reason:
          `A worktree foi alterada externamente: HEAD atual (${currentHead.slice(0, 8)}) diverge do último checkpoint salvo (${wt.headCommit.slice(0, 8)}). ` +
          `Inspecione com \`devx worktree diff\` ou restaure o commit antes de retomar.`,
        currentHead,
      };
    }

    const dirty = (await runGit(statusArgs, wt.worktreePath)).stdout.trim();
    if (dirty || wt.pendingTree) {
      if (!wt.pendingTree || await snapshot(wt.worktreePath) !== wt.pendingTree) {
        return { ok: false, reason: "Alterações locais inesperadas na worktree desde a interrupção.", currentHead };
      }
    }
    return { ok: true, currentHead };
  }
}

export function createExistingWorktreeContext(
  worktree: SessionWorktreeState,
): SandboxContext {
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
