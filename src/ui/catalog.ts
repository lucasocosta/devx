import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { LiveRunReader } from "../core/live-state.js";
import type { SessionStore } from "../core/session-store.js";
import { WorkflowRegistry, type WorkflowSourceKind } from "../core/workflow-registry.js";
import { WorkflowStore } from "../core/workflow-store.js";

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const GIT_CHECK_TIMEOUT_MS = 8_000;
const MAX_CATALOG_ENTRIES = 64;
const MAX_SUGGESTED_PROJECTS = 16;

export interface UiCatalogWorkflow {
  id: string;
  name: string;
  description: string;
  stageCount: number;
  sourceKind: WorkflowSourceKind;
  /** Hash SHA-256 canônico (conteúdo do TOML + caminho real) revalidado pelo filho antes de executar. */
  revision: string;
}

export interface UiCatalogProject {
  catalogId: string;
  canonicalRoot: string;
  repoName: string;
  isGit: boolean;
  isClean: boolean;
  workflows: UiCatalogWorkflow[];
  suggested?: boolean;
}

interface InternalWorkflowMeta extends UiCatalogWorkflow {
  filePath: string;
}

interface InternalCatalogEntry {
  catalogId: string;
  canonicalRoot: string;
  repoName: string;
  isGit: boolean;
  isClean: boolean;
  workflows: InternalWorkflowMeta[];
  updatedAt: number;
}

export interface ResolvedLaunchTarget {
  canonicalRoot: string;
  workflowId: string;
  expectedRevision: string;
  workflowFilePath: string;
  isGit: boolean;
  isClean: boolean;
}

function buildSafeGitEnv(cwd: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    "PATH", "Path", "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH",
    "SYSTEMROOT", "SystemRoot", "PROGRAMDATA", "ProgramData",
    "TMP", "TEMP", "TMPDIR", "LANG", "LC_ALL",
  ]) {
    const val = process.env[key];
    if (val !== undefined) env[key] = val;
  }
  // Preserva config de sistema/global (ex.: core.autocrlf no Windows, safe.directory) para que
  // `git status` concorde com o checkout real do repositório; hooks/fsmonitor/filtros seguem bloqueados.
  env.GIT_OPTIONAL_LOCKS = "0";
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_ATTR_NOSYSTEM = "1";
  env.GIT_NO_REPLACE_OBJECTS = "1";
  env.GIT_ALLOW_PROTOCOL = "";
  env.GIT_CEILING_DIRECTORIES = path.dirname(cwd);
  return env;
}

function runShortGit(cwd: string, args: string[]): Promise<{ ok: boolean; stdout: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const chunks: Buffer[] = [];
    let total = 0;
    const child = spawn(
      "git",
      [
        "--no-replace-objects",
        "-c", "core.fsmonitor=false",
        "-c", "core.hooksPath=/dev/null",
        "-c", "core.attributesfile=",
        "-c", "diff.external=",
        "-c", "color.ui=false",
        ...args,
      ],
      {
      cwd,
      env: buildSafeGitEnv(cwd),
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    const finish = (ok: boolean, stdout = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok, stdout });
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish(false);
    }, GIT_CHECK_TIMEOUT_MS);
    timer.unref?.();
    child.stdout?.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      total += buf.length;
      if (total > 64 * 1024) {
        try { child.kill(); } catch {}
        finish(false);
        return;
      }
      chunks.push(buf);
    });
    child.once("error", () => finish(false));
    child.once("close", (code) => {
      if (settled) return;
      finish(code === 0, Buffer.concat(chunks).toString("utf8"));
    });
  });
}

async function hasUntrustedAncestorSymlink(targetPath: string, uid: number | undefined): Promise<boolean> {
  if (process.platform === "win32") return false;
  let cur = path.resolve(targetPath);
  while (true) {
    const st = await lstat(cur).catch(() => undefined);
    if (!st) return true;
    if (st.isSymbolicLink()) {
      if (st.uid !== 0) return true;
    } else if (uid !== undefined && st.uid !== uid && st.uid !== 0) {
      return true;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return false;
}

/**
 * Valida que `rawCwd` é um diretório local real, sem symlinks externos/não confiáveis,
 * pertencente ao usuário atual no POSIX, retornando seu caminho canônico.
 */
export async function validateLocalProjectDir(
  rawCwd: string,
): Promise<{ ok: true; canonicalRoot: string } | { ok: false; error: string }> {
  if (typeof rawCwd !== "string") {
    return { ok: false, error: "Caminho do projeto inválido." };
  }
  const trimmed = rawCwd.trim();
  if (!trimmed || trimmed.includes("\0") || trimmed.length > 1024) {
    return { ok: false, error: "Caminho do projeto inválido." };
  }
  const expanded =
    trimmed === "~"
      ? os.homedir()
      : trimmed.startsWith("~/") || trimmed.startsWith("~\\")
        ? path.join(os.homedir(), trimmed.slice(2))
        : trimmed;
  if (!path.isAbsolute(expanded)) {
    return { ok: false, error: "Informe um caminho absoluto para a pasta do projeto." };
  }
  const resolved = path.resolve(expanded);
  const uid = process.platform !== "win32" && typeof process.getuid === "function" ? process.getuid() : undefined;
  let st;
  try {
    st = await lstat(resolved);
  } catch {
    return { ok: false, error: "Diretório não encontrado." };
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    return { ok: false, error: "O caminho informado não é um diretório válido (symlinks não são aceitos)." };
  }
  if (uid !== undefined && st.uid !== uid) {
    return { ok: false, error: "Diretório pertence a outro usuário." };
  }
  if (await hasUntrustedAncestorSymlink(resolved, uid)) {
    return { ok: false, error: "Caminho contém symlink ou ancestral não confiável." };
  }
  let canonicalRoot: string;
  try {
    canonicalRoot = await realpath(resolved);
  } catch {
    return { ok: false, error: "Não foi possível resolver o caminho canônico do diretório." };
  }
  const canStat = await lstat(canonicalRoot).catch(() => undefined);
  if (!canStat || canStat.isSymbolicLink() || !canStat.isDirectory()) {
    return { ok: false, error: "Caminho canônico inválido." };
  }
  if (uid !== undefined && canStat.uid !== uid) {
    return { ok: false, error: "Diretório canônico pertence a outro usuário." };
  }
  return { ok: true, canonicalRoot };
}

/**
 * Inspeciona `.git/config`, `config.worktree`, `.gitattributes` e `.git/info/attributes`
 * antes de rodar `git status` para evitar execução de filtros clean/smudge/textconv/fsmonitor
 * diretos ou indiretos (`[include]` / `[includeIf]` / `worktreeConfig`).
 */
export async function repoDefinesGitFilters(canonicalRoot: string): Promise<boolean> {
  try {
    const gitEntry = await lstat(path.join(canonicalRoot, ".git"));
    let gitDir = path.join(canonicalRoot, ".git");
    let commonDir = gitDir;
    if (gitEntry.isSymbolicLink()) return true;
    if (gitEntry.isFile() && gitEntry.size <= 4096) {
      const raw = await readFile(gitDir, "utf8");
      const m = /^gitdir:\s*(.+)$/m.exec(raw);
      if (!m) return true;
      gitDir = path.resolve(canonicalRoot, m[1]!.trim());
      const commondirFile = path.join(gitDir, "commondir");
      const commondirRaw = await readFile(commondirFile, "utf8").catch(() => undefined);
      commonDir = commondirRaw ? path.resolve(gitDir, commondirRaw.trim()) : gitDir;
    }

    const inspectConfigFile = async (cfgPath: string, required: boolean): Promise<boolean> => {
      const cfgStat = await lstat(cfgPath).catch(() => undefined);
      if (!cfgStat) return required;
      if (cfgStat.isSymbolicLink() || !cfgStat.isFile() || cfgStat.size > 128 * 1024) return true;
      const cfgText = await readFile(cfgPath, "utf8");
      if (
        /^\s*\[\s*(?:filter|diff|include|includeIf)\b/im.test(cfgText) ||
        /\b(?:clean|smudge|process|textconv|fsmonitor|worktreeConfig)\s*=/i.test(cfgText)
      ) {
        return true;
      }
      return false;
    };

    if (await inspectConfigFile(path.join(commonDir, "config"), true)) return true;
    if (await inspectConfigFile(path.join(gitDir, "config.worktree"), false)) return true;
    if (commonDir !== gitDir && (await inspectConfigFile(path.join(commonDir, "config.worktree"), false))) return true;

    for (const attrPath of [
      path.join(canonicalRoot, ".gitattributes"),
      path.join(commonDir, "info", "attributes"),
      path.join(gitDir, "info", "attributes"),
    ]) {
      const st = await lstat(attrPath).catch(() => undefined);
      if (!st) continue;
      if (st.isSymbolicLink() || !st.isFile() || st.size > 128 * 1024) return true;
      const txt = await readFile(attrPath, "utf8");
      if (/\b(?:filter|diff)\s*=/i.test(txt)) return true;
    }
    return false;
  } catch {
    return true;
  }
}

export async function inspectGitStatusForUi(canonicalRoot: string): Promise<{ isGit: boolean; isClean: boolean }> {
  const rev = await runShortGit(canonicalRoot, ["rev-parse", "--is-inside-work-tree", "--show-toplevel"]);
  if (!rev.ok) return { isGit: false, isClean: false };
  const lines = rev.stdout.trim().split(/\r?\n/);
  if (lines[0]?.trim() !== "true") return { isGit: false, isClean: false };
  // Fail-closed: se .git/config local declara filtros/fsmonitor/textconv, não roda `git status` no catálogo.
  if (await repoDefinesGitFilters(canonicalRoot)) {
    return { isGit: true, isClean: false };
  }
  const status = await runShortGit(canonicalRoot, [
    "status",
    "--porcelain",
  ]);
  if (!status.ok) return { isGit: true, isClean: false };
  return { isGit: true, isClean: status.stdout.trim().length === 0 };
}

function isContainedWithin(baseDir: string, candidatePath: string): boolean {
  const rel = path.relative(baseDir, candidatePath);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Resolve `.devx/workflows` somente se existir como diretório real (não symlink) estritamente contido em `canonicalRoot`.
 */
export async function resolveSafeLocalWorkflowsDir(canonicalRoot: string): Promise<string | undefined> {
  const dotDevx = path.join(canonicalRoot, ".devx");
  const dotSt = await lstat(dotDevx).catch(() => undefined);
  if (!dotSt || dotSt.isSymbolicLink() || !dotSt.isDirectory()) return undefined;
  const localWorkflowsDir = path.join(dotDevx, "workflows");
  const localSt = await lstat(localWorkflowsDir).catch(() => undefined);
  if (!localSt || localSt.isSymbolicLink() || !localSt.isDirectory()) return undefined;
  const localReal = await realpath(localWorkflowsDir).catch(() => undefined);
  if (!localReal || !isContainedWithin(canonicalRoot, localReal)) return undefined;
  return localReal;
}

export async function computeWorkflowRevision(filePath: string): Promise<string | undefined> {
  try {
    const st = await lstat(filePath);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 512 * 1024) return undefined;
    const realFile = await realpath(filePath);
    const bytes = await readFile(realFile);
    return createHash("sha256")
      .update("workflow-rev:v1\0")
      .update(realFile)
      .update("\0")
      .update(bytes)
      .digest("hex");
  } catch {
    return undefined;
  }
}

/**
 * Descoberta estática de metadados de workflows para uma raiz canônica já validada:
 * - Lê apenas TOML (built-ins + store instalado + `.devx/workflows` contido na raiz).
 * - Nunca executa hooks, plugins ou scripts.
 * - Rejeita workflows locais cujo caminho real escape da raiz do projeto via symlink.
 */
export async function discoverStaticWorkflowsForRoot(
  canonicalRoot: string,
  homeDir = os.homedir(),
): Promise<InternalWorkflowMeta[]> {
  const builtinDir = path.join(PACKAGE_ROOT, "workflows");
  const safeLocalDir = await resolveSafeLocalWorkflowsDir(canonicalRoot);
  // Mesma precedência exata de `createHarness`: `[builtinDir, ...extraWorkflowDirs]`
  const dirs: string[] = [builtinDir, ...(safeLocalDir ? [safeLocalDir] : [])];

  const workflowStore = new WorkflowStore({ homeDir });
  const registry = new WorkflowRegistry(dirs, { builtinDirs: [builtinDir], workflowStore });
  try {
    await registry.discover();
  } catch {
    // Se um workflow local falhar no parse, tenta carregar apenas built-ins + store
    const fallback = new WorkflowRegistry([builtinDir], { builtinDirs: [builtinDir], workflowStore });
    await fallback.discover().catch(() => {});
    return collectWorkflowMeta(fallback, canonicalRoot, builtinDir, workflowStore.storeDir);
  }
  return collectWorkflowMeta(registry, canonicalRoot, builtinDir, workflowStore.storeDir);
}

async function collectWorkflowMeta(
  registry: WorkflowRegistry,
  canonicalRoot: string,
  builtinDir: string,
  storeDir: string,
): Promise<InternalWorkflowMeta[]> {
  const builtinReal = await realpath(builtinDir).catch(() => builtinDir);
  const storeReal = await realpath(storeDir).catch(() => storeDir);
  const result: InternalWorkflowMeta[] = [];

  for (const wf of registry.list()) {
    const entry = registry.getEntry(wf.id);
    if (!entry) continue;
    const realFile = await realpath(entry.filePath).catch(() => undefined);
    if (!realFile) continue;

    // Garante contenção: o TOML precisa pertencer ao built-in, ao store global ou à própria raiz do projeto
    const allowed =
      isContainedWithin(builtinReal, realFile) ||
      isContainedWithin(storeReal, realFile) ||
      isContainedWithin(canonicalRoot, realFile);
    if (!allowed) continue;

    const revision = entry.contentRevision ?? (await computeWorkflowRevision(realFile));
    if (!revision) continue;

    result.push({
      id: wf.id,
      name: wf.name,
      description: wf.description ?? "",
      stageCount: wf.stages.length,
      sourceKind: entry.sourceKind,
      revision,
      filePath: realFile,
    });
  }

  result.sort((a, b) => a.id.localeCompare(b.id));
  return result;
}

function toPublicProject(entry: InternalCatalogEntry, suggested = false): UiCatalogProject {
  return {
    catalogId: entry.catalogId,
    canonicalRoot: entry.canonicalRoot,
    repoName: entry.repoName,
    isGit: entry.isGit,
    isClean: entry.isClean,
    workflows: entry.workflows.map(({ filePath: _omit, ...pub }) => pub),
    ...(suggested ? { suggested: true } : {}),
  };
}

/**
 * Catálogo efêmero em memória vinculado à instância do servidor UI:
 * associa cada `(catalogId, workflowId, revision)` à raiz canônica real validada,
 * impedindo execução de caminhos ou revisões arbitrárias não inspecionadas.
 */
export class UiCatalogStore {
  private readonly homeDir: string;
  private readonly byId = new Map<string, InternalCatalogEntry>();
  private readonly idByRoot = new Map<string, string>();

  constructor(homeDir = os.homedir()) {
    this.homeDir = homeDir;
  }

  private upsertEntry(canonicalRoot: string, isGit: boolean, isClean: boolean, workflows: InternalWorkflowMeta[]): InternalCatalogEntry {
    const existingId = this.idByRoot.get(canonicalRoot);
    const catalogId = existingId ?? randomUUID();
    const entry: InternalCatalogEntry = {
      catalogId,
      canonicalRoot,
      repoName: path.basename(canonicalRoot) || canonicalRoot,
      isGit,
      isClean,
      workflows,
      updatedAt: Date.now(),
    };
    this.byId.set(catalogId, entry);
    this.idByRoot.set(canonicalRoot, catalogId);

    // LRU simples limitado a MAX_CATALOG_ENTRIES
    if (this.byId.size > MAX_CATALOG_ENTRIES) {
      let oldestId: string | undefined;
      let oldestAt = Infinity;
      for (const [id, item] of this.byId) {
        if (item.updatedAt < oldestAt) {
          oldestAt = item.updatedAt;
          oldestId = id;
        }
      }
      if (oldestId) {
        const removed = this.byId.get(oldestId);
        this.byId.delete(oldestId);
        if (removed) this.idByRoot.delete(removed.canonicalRoot);
      }
    }
    return entry;
  }

  async resolveProject(
    rawCwd: string,
  ): Promise<{ ok: true; project: UiCatalogProject } | { ok: false; status: 400 | 403; error: string }> {
    const valid = await validateLocalProjectDir(rawCwd);
    if (!valid.ok) {
      return { ok: false, status: 400, error: valid.error };
    }
    const [gitInfo, workflows] = await Promise.all([
      inspectGitStatusForUi(valid.canonicalRoot),
      discoverStaticWorkflowsForRoot(valid.canonicalRoot, this.homeDir),
    ]);
    const entry = this.upsertEntry(valid.canonicalRoot, gitInfo.isGit, gitInfo.isClean, workflows);
    return { ok: true, project: toPublicProject(entry) };
  }

  async listSuggestedProjects(
    sessionStore: SessionStore,
    liveReader: LiveRunReader,
  ): Promise<UiCatalogProject[]> {
    const [active, summaries] = await Promise.all([
      liveReader.listActive().catch(() => []),
      sessionStore.list({ all: true, limit: 30, readOnly: true }).catch(() => []),
    ]);
    const rawDirs = new Set<string>();
    for (const run of active) {
      if (run.workingDirectory) rawDirs.add(run.workingDirectory);
    }
    for (const s of summaries) {
      if (s.workingDirectory) rawDirs.add(s.workingDirectory);
    }

    const projects: UiCatalogProject[] = [];
    const seenRoots = new Set<string>();
    for (const rawDir of rawDirs) {
      if (projects.length >= MAX_SUGGESTED_PROJECTS) break;
      const valid = await validateLocalProjectDir(rawDir);
      if (!valid.ok || seenRoots.has(valid.canonicalRoot)) continue;
      seenRoots.add(valid.canonicalRoot);
      const [gitInfo, workflows] = await Promise.all([
        inspectGitStatusForUi(valid.canonicalRoot),
        discoverStaticWorkflowsForRoot(valid.canonicalRoot, this.homeDir),
      ]);
      const entry = this.upsertEntry(valid.canonicalRoot, gitInfo.isGit, gitInfo.isClean, workflows);
      projects.push(toPublicProject(entry, true));
    }
    return projects;
  }

  getLaunchTarget(
    catalogId: string,
    workflowId: string,
    revision: string,
  ): { ok: true; target: ResolvedLaunchTarget } | { ok: false; status: 400 | 404 | 409; error: string } {
    const entry = this.byId.get(catalogId);
    if (!entry) {
      return { ok: false, status: 404, error: "catalog_not_found" };
    }
    const wf = entry.workflows.find((w) => w.id === workflowId);
    if (!wf) {
      return { ok: false, status: 404, error: "workflow_not_found" };
    }
    if (wf.revision !== revision) {
      return { ok: false, status: 409, error: "workflow_revision_mismatch" };
    }
    return {
      ok: true,
      target: {
        canonicalRoot: entry.canonicalRoot,
        workflowId: wf.id,
        expectedRevision: wf.revision,
        workflowFilePath: wf.filePath,
        isGit: entry.isGit,
        isClean: entry.isClean,
      },
    };
  }
}
