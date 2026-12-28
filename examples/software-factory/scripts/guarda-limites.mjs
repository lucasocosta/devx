import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  escapeMarkdownInline,
  git,
  isProtectedFactoryPath,
  isProtectedTestPath,
  optionalGit,
  parseBaseHeadStrict,
  readArtifact,
} from "./_common.mjs";

const SKIP_DIRECTIVE_RE =
  /^\+[^+]*(?:\b(?:test|it|describe|context|suite)\.(?:skip|todo)\b|\b(?:xit|xdescribe|xtest)\s*\(|@unittest\.skip|@pytest\.mark\.skip|\bt\.Skip\s*\(|\bskip\s*:\s*true\b)/i;

function parseNumstatZ(raw) {
  const rows = [];
  for (const entry of raw.split("\0")) {
    if (!entry) continue;
    const match = entry.match(/^(-|\d+)\t(-|\d+)\t([\s\S]+)$/);
    if (!match) continue;
    const added = match[1] === "-" ? 999 : Number.parseInt(match[1], 10);
    const removed = match[2] === "-" ? 999 : Number.parseInt(match[2], 10);
    rows.push({ added, removed, path: match[3] });
  }
  return rows;
}

function findTrackedSymlinks(baseHead) {
  const raw = git(
    "diff",
    "--relative",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--no-renames",
    "--raw",
    "-z",
    baseHead,
    "--",
    ".",
  );
  const parts = raw.split("\0");
  const symlinks = [];
  for (let i = 0; i < parts.length - 1; i += 2) {
    const meta = parts[i];
    const filePath = parts[i + 1];
    if (!meta || !filePath || filePath.startsWith(".devx/")) continue;
    // Formato: :oldMode newMode oldSha newSha status
    const m = meta.match(/^:(\d{6})\s+(\d{6})\s+/);
    if (m && m[2] === "120000") {
      symlinks.push(filePath);
    }
  }
  return symlinks;
}

export function checkWorkspaceLimits(baseHead) {
  if (!baseHead || baseHead === "NONE" || baseHead === "UNBORN") {
    return ["Commit base Git (BASE_HEAD) ausente ou inválido — não é possível verificar integridade dos limites."];
  }
  if (optionalGit("cat-file", "-t", baseHead) !== "commit") {
    return [`BASE_HEAD "${baseHead}" não existe como commit neste repositório.`];
  }

  const numstat = git(
    "diff",
    "--relative",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--no-renames",
    "--numstat",
    "-z",
    baseHead,
    "--",
    ".",
  );
  const rows = parseNumstatZ(numstat).filter((r) => !r.path.startsWith(".devx/"));
  const violations = [];

  for (const sym of findTrackedSymlinks(baseHead)) {
    violations.push(`Link simbólico introduzido ou alterado no diff: \`${escapeMarkdownInline(sym)}\``);
  }

  for (const row of rows) {
    if (isProtectedFactoryPath(row.path)) {
      violations.push(`Arquivo protegido da fábrica alterado: \`${escapeMarkdownInline(row.path)}\``);
      continue;
    }
    if (isProtectedTestPath(row.path)) {
      if (row.removed > 0) {
        violations.push(
          `Linhas removidas de teste existente (\`${escapeMarkdownInline(row.path)}\`: -${row.removed}). Nunca apague ou afrouxe testes existentes.`,
        );
      }
      const patch = git(
        "diff",
        "--relative",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--no-renames",
        "-U0",
        baseHead,
        "--",
        row.path,
      );
      if (patch.split(/\r?\n/).some((line) => SKIP_DIRECTIVE_RE.test(line))) {
        violations.push(
          `Teste existente desativado com diretiva skip/todo em \`${escapeMarkdownInline(row.path)}\`. Nunca silencie testes existentes.`,
        );
      }
    }
  }

  const untracked = git("ls-files", "--others", "--exclude-standard", "-z", "--", ".").split("\0").filter(Boolean);
  for (const file of untracked) {
    if (file.startsWith(".devx/")) continue;
    if (isProtectedFactoryPath(file)) {
      violations.push(`Arquivo protegido criado em área da fábrica: \`${escapeMarkdownInline(file)}\``);
      continue;
    }
    const st = lstatSync(resolve(process.cwd(), file), { throwIfNoEntry: false });
    if (st?.isSymbolicLink()) {
      violations.push(`Link simbólico novo não permitido: \`${escapeMarkdownInline(file)}\``);
    }
  }

  return violations;
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  try {
    const selfPath = realpathSync.native(fileURLToPath(import.meta.url));
    const entryPath = realpathSync.native(process.argv[1]);
    return process.platform === "win32"
      ? selfPath.toLowerCase() === entryPath.toLowerCase()
      : selfPath === entryPath;
  } catch {
    return false;
  }
}

const isMain = isDirectExecution();
if (isMain) {
  try {
    const payload = JSON.parse(readFileSync(0, "utf8").trim() || "{}");
    const baselineText = readArtifact(payload, "baseline", { required: true });
    const baseHead = parseBaseHeadStrict(baselineText);
    const violations = checkWorkspaceLimits(baseHead);

    if (violations.length > 0) {
      console.log(
        [
          "## Guarda de Limites",
          "Status: RECUSADO",
          "",
          ...violations.map((v) => `- ${v}`),
          "",
          "Corrija ou restaure os arquivos protegidos acima antes de prosseguir.",
          "",
          "VERDICT: violacao",
        ].join("\n"),
      );
    } else {
      console.log(
        [
          "## Guarda de Limites",
          `Status: OK (nenhuma violação contra BASE_HEAD=${baseHead.slice(0, 8)})`,
          "",
          "VERDICT: ok",
        ].join("\n"),
      );
    }
  } catch (error) {
    console.error("Falha na guarda de limites:", error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
