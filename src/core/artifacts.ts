import { constants, lstat, mkdir, open, unlink } from "node:fs/promises";
import path from "node:path";
import { fenceReadings } from "./markdown.js";

export interface ArtifactPathContext {
  artifactsDir?: string;
  runId: string;
  runSlug: string;
  workflowId: string;
  stageId?: string;
  workingDirectory: string;
}

/**
 * Generates a safe, readable kebab-case slug from a natural-language task.
 */
export function slugifyTask(task: string, fallback: string): string {
  const normalized = task
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  const slug = normalized || fallback.replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 48) || "run";
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(slug) ? `run-${slug}` : slug;
}

/**
 * Formats a POSIX-style relative path when `targetPath` is inside `workingDirectory`,
 * otherwise returns `targetPath`.
 */
export function formatRelativeArtifactPath(targetPath: string, workingDirectory: string): string {
  const root = path.resolve(workingDirectory);
  const abs = path.resolve(root, targetPath);
  const rel = path.relative(root, abs);
  if (rel && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) {
    return rel.replaceAll("\\", "/");
  }
  return abs;
}

function isInsideRoot(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

async function assertPathWithinRoot(rootDir: string, targetPath: string, label: string): Promise<string> {
  const root = path.resolve(rootDir);
  const resolved = path.resolve(root, targetPath);
  if (!isInsideRoot(root, resolved)) {
    throw new Error(
      `Caminho de artefato inválido (${label}): "${targetPath}" escapa do diretório de trabalho.`,
    );
  }

  // Inspect each component, including dangling links whose realpath would return ENOENT.
  let probe = root;
  for (const part of path.relative(root, resolved).split(path.sep).filter(Boolean)) {
    probe = path.join(probe, part);
    try {
      const stat = await lstat(probe);
      if (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink > 1))) {
        throw new Error(`Caminho de artefato inválido (${label}): symlink ou arquivo inseguro em "${probe}".`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      break;
    }
  }

  return resolved;
}

export function interpolateArtifactTemplate(
  template: string,
  context: ArtifactPathContext,
): string {
  const relArtifactsDir = context.artifactsDir
    ? formatRelativeArtifactPath(context.artifactsDir, context.workingDirectory)
    : "";
  return template.replace(
    /\{\{(artifacts_dir|run_slug|run_id|workflow_id|stage_id)\}\}/g,
    (_, token: string) => {
      switch (token) {
        case "artifacts_dir":
          return relArtifactsDir;
        case "run_slug":
          return context.runSlug;
        case "run_id":
          return context.runId;
        case "workflow_id":
          return context.workflowId;
        case "stage_id":
          return context.stageId ?? "";
        default:
          return "";
      }
    },
  );
}

export function isReservedWorkspacePath(value: string): boolean {
  return path.win32.isAbsolute(value) || /[:\x00]/.test(value) ||
    value.split(/[\\/]/).some((part) => part === ".." || (/[. ]$/.test(part) && part !== ".") ||
      /^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(part));
}

/**
 * Resolves a workflow/stage artifact path template strictly inside `workingDirectory`.
 */
export async function resolveWorkspaceArtifactPath(
  template: string,
  context: ArtifactPathContext,
  label = "artefato",
): Promise<{ absolutePath: string; relativePath: string }> {
  const expanded = interpolateArtifactTemplate(template, context).trim();
  if (!expanded) {
    throw new Error(`Caminho de artefato vazio (${label}).`);
  }
  if (isReservedWorkspacePath(expanded)) {
    throw new Error(`Caminho de artefato inválido (${label}): "${expanded}" é reservado ou escapa do diretório de trabalho.`);
  }
  const absolutePath = await assertPathWithinRoot(context.workingDirectory, expanded.replaceAll("\\", "/"), label);
  return {
    absolutePath,
    relativePath: formatRelativeArtifactPath(absolutePath, context.workingDirectory),
  };
}

export async function writeWorkspaceArtifact(
  absolutePath: string,
  workingDirectory: string,
  content: string | Uint8Array,
): Promise<void> {
  const safePath = await assertPathWithinRoot(workingDirectory, absolutePath, path.basename(absolutePath));
  await mkdir(path.dirname(safePath), { recursive: true });
  await assertPathWithinRoot(workingDirectory, safePath, "escrita");
  const file = await open(safePath, constants.O_WRONLY | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1) throw new Error(`Arquivo de artefato inseguro: ${safePath}`);
    await file.truncate();
    await file.writeFile(content, "utf8");
  } finally {
    await file.close();
  }
}

/** Verifica todos os destinos antes da primeira escrita e desfaz o lote em caso de erro. */
export async function publishParallelArtifacts(
  outputs: readonly { absolutePath?: string; content: string }[],
  cwd: string,
  signal?: AbortSignal,
): Promise<void> {
  const files = [];
  for (const { absolutePath, content } of outputs) {
    if (!absolutePath) continue;
    if (outputs.some(other => other.absolutePath?.startsWith(absolutePath + path.sep))) {
      throw new Error(`Saídas paralelas incompatíveis em "${absolutePath}".`);
    }
    const previous = await readArtifactFileIfExists(absolutePath, cwd);
    files.push({ absolutePath, previous, content });
  }
  const written: typeof files = [];
  try {
    for (const file of files) {
      signal?.throwIfAborted();
      written.push(file);
      await writeWorkspaceArtifact(file.absolutePath, cwd, file.content);
    }
    signal?.throwIfAborted();
  } catch (error) {
    const rollback = await Promise.allSettled(written.map(async ({ absolutePath, previous }) => {
      const current = await readArtifactFileIfExists(absolutePath, cwd);
      if (current === previous) return;
      if (previous === undefined) await unlink(absolutePath);
      else await writeWorkspaceArtifact(absolutePath, cwd, previous);
    }));
    const failures = rollback.filter(result => result.status === "rejected");
    if (failures.length) throw new AggregateError([error, ...failures.map(r => r.reason)], "Falha ao restaurar saídas paralelas.");
    throw error;
  }
}

export async function assertRegularFileUnderRoot(
  rootDir: string,
  targetPath: string,
  label = "script",
): Promise<string> {
  if (!targetPath.trim() || isReservedWorkspacePath(targetPath)) {
    throw new Error(`Caminho inválido (${label}): "${targetPath}" deve ser relativo ao diretório raiz.`);
  }
  const root = path.resolve(rootDir);
  const rootStat = await lstat(root);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error(`Diretório raiz inválido ou inseguro (${label}): "${root}".`);
  }
  const safePath = await assertPathWithinRoot(root, targetPath.replaceAll("\\", "/"), label);
  const stat = await lstat(safePath);
  if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink > 1) {
    throw new Error(`Arquivo inválido ou inseguro (${label}): "${targetPath}".`);
  }
  return safePath;
}

export async function assertWorkspaceRegularFile(
  workingDirectory: string,
  targetPath: string,
  label = "script",
): Promise<string> {
  return assertRegularFileUnderRoot(workingDirectory, targetPath, label);
}

export async function readArtifactFileIfExists(filePath: string, workingDirectory: string): Promise<string | undefined> {
  return (await readArtifactBytesIfExists(filePath, workingDirectory))?.toString("utf8");
}

export async function readArtifactBytesIfExists(filePath: string, workingDirectory: string): Promise<Buffer | undefined> {
  const safePath = await assertPathWithinRoot(workingDirectory, filePath, "leitura");
  try {
    const file = await open(safePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.nlink !== 1) throw new Error(`Arquivo de artefato inseguro: ${safePath}`);
      return await file.readFile();
    } finally {
      await file.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Match complete headings outside Markdown code fences, allowing numbering and accents. */
export function findMissingRequiredSections(content: string, requiredSections: string[]): string[] {
  if (!requiredSections.length) return [];
  const normalize = (line: string) => line.trim().normalize("NFD").replace(/\p{M}/gu, "")
    .toLowerCase().replace(/\s+/g, " ").replace(/^(#{1,6} )\d+[.)] +/, "$1").replace(/ +#+$/, "");
  const headings = new Set<string>();
  for (const line of fenceReadings(content).flatMap(({ lines, unclosed }) => unclosed ? [] : lines)) {
    if (!/^( {4}|\t)/.test(line)) headings.add(normalize(line));
  }
  return requiredSections.filter((required) => !headings.has(normalize(required)));
}
