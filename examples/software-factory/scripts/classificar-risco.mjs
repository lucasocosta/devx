import { lstatSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  escapeMarkdownInline,
  git,
  isProtectedTestPath,
  optionalGit,
  parseBaseHeadStrict,
  readArtifact,
  safeReadTextFile,
  safeSliceUtf8,
} from "./_common.mjs";

const DEFAULT_HIGH_KEYWORDS = ["auth", "pay", "migrations", "secret", ".github/", "factory/"];
const DEFAULT_LOW_EXTENSIONS = [".md", ".css", ".txt"];
const DEFAULT_MAX_LINES = 400;
const MAX_NEW_FILE_BYTES = 1024 * 1024;
const MAX_TABLE_ROWS = 120;

function loadPolicyFromBase(baseHead) {
  const fallback = {
    source: "pacote imutável (padrão da fábrica)",
    highKeywords: DEFAULT_HIGH_KEYWORDS,
    lowExtensions: DEFAULT_LOW_EXTENSIONS,
    maxLines: DEFAULT_MAX_LINES,
    error: null,
  };
  if (!baseHead || baseHead === "NONE" || baseHead === "UNBORN") return fallback;

  for (const candidate of ["factory/risk.json", ".factory-risk.json"]) {
    // Primeiro verifica se o arquivo existe na árvore do BASE_HEAD (distingue ausência de erro)
    const existsInBase = optionalGit("cat-file", "-e", `${baseHead}:${candidate}`) === "" &&
      Boolean(optionalGit("ls-tree", "--name-only", baseHead, "--", candidate));
    if (!existsInBase) continue;

    try {
      const raw = git("show", `${baseHead}:${candidate}`);
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { ...fallback, source: `${baseHead.slice(0, 8)}:${candidate}`, error: "política não é um objeto JSON válido" };
      }
      if (parsed.high !== undefined && (!Array.isArray(parsed.high) || !parsed.high.every((x) => typeof x === "string" && x.trim()))) {
        return { ...fallback, source: `${baseHead.slice(0, 8)}:${candidate}`, error: 'campo "high" inválido na política' };
      }
      if (parsed.low !== undefined && (!Array.isArray(parsed.low) || !parsed.low.every((x) => typeof x === "string" && x.trim()))) {
        return { ...fallback, source: `${baseHead.slice(0, 8)}:${candidate}`, error: 'campo "low" inválido na política' };
      }
      if (parsed.max_lines !== undefined && (!Number.isInteger(parsed.max_lines) || parsed.max_lines <= 0)) {
        return { ...fallback, source: `${baseHead.slice(0, 8)}:${candidate}`, error: 'campo "max_lines" inválido na política' };
      }
      // Amplia padrões de alto risco por padrão (ou substitui se explicitamente mode === "replace")
      const replace = parsed.mode === "replace";
      const highKeywords = parsed.high
        ? (replace ? parsed.high : Array.from(new Set([...DEFAULT_HIGH_KEYWORDS, ...parsed.high])))
        : DEFAULT_HIGH_KEYWORDS;
      return {
        source: `git show ${baseHead.slice(0, 8)}:${candidate}`,
        highKeywords,
        lowExtensions: parsed.low ?? DEFAULT_LOW_EXTENSIONS,
        maxLines: parsed.max_lines ?? DEFAULT_MAX_LINES,
        error: null,
      };
    } catch (err) {
      return {
        ...fallback,
        source: `git show ${baseHead.slice(0, 8)}:${candidate}`,
        error: `JSON inválido/ilegível na política da base: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  return fallback;
}

function parseNumstatZ(raw) {
  const rows = [];
  for (const entry of raw.split("\0")) {
    if (!entry) continue;
    const m = entry.match(/^(-|\d+)\t(-|\d+)\t([\s\S]+)$/);
    if (!m) continue;
    const binary = m[1] === "-" || m[2] === "-";
    const added = binary ? 999 : Number.parseInt(m[1], 10);
    const removed = binary ? 999 : Number.parseInt(m[2], 10);
    rows.push({ added, removed, path: m[3], binary, suspicious: false });
  }
  return rows;
}

function inspectNewFile(rawPath) {
  const abs = resolve(process.cwd(), rawPath);
  const st = lstatSync(abs, { throwIfNoEntry: false });
  if (!st) return { added: 0, removed: 0, binary: false, suspicious: false };
  if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_NEW_FILE_BYTES) {
    return { added: 999, removed: 0, binary: true, suspicious: true };
  }
  try {
    const content = safeReadTextFile(rawPath, "arquivo novo", { maxBytes: MAX_NEW_FILE_BYTES });
    if (content.includes("\0")) return { added: 999, removed: 0, binary: true, suspicious: true };
    if (!content) return { added: 0, removed: 0, binary: false, suspicious: false };
    const withoutFinalLf = content.endsWith("\n") ? content.slice(0, -1) : content;
    const lines = withoutFinalLf ? withoutFinalLf.split(/\r?\n/).length : 0;
    return { added: lines, removed: 0, binary: false, suspicious: false };
  } catch {
    return { added: 999, removed: 0, binary: true, suspicious: true };
  }
}

function matchesHighKeyword(filePath, keyword) {
  const normPath = filePath.toLowerCase();
  const normKey = keyword.toLowerCase();
  if (normKey.includes("/")) {
    const trimmed = normKey.replace(/^\/+|\/+$/g, "");
    return normPath === trimmed || normPath.startsWith(`${trimmed}/`) || normPath.includes(`/${trimmed}/`) || normPath.includes(normKey);
  }
  if (normKey === "auth") {
    return /(?:^|[/_.-])(?:auth(?:$|[_.-]|entic|oriz)|oauth)/i.test(normPath);
  }
  if (normKey === "pay") {
    return /(?:^|[/_.-])pay(?:$|[_.-]|ment|ments|out|pal|roll)/i.test(normPath);
  }
  if (normKey === "secret") {
    return /(?:^|[/_.-])secrets?(?:$|[/_.-])/i.test(normPath);
  }
  // Casa segmento ou prefixo/sufixo de nome separado por /, _, -, . (evita falso-positivo trivial ou case mismatch)
  const escaped = normKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[/_.-])${escaped}(?:$|[/_.-]|s\\b)`, "i").test(normPath);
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
  const symlinks = new Set();
  for (let i = 0; i < parts.length - 1; i += 2) {
    const meta = parts[i];
    const filePath = parts[i + 1];
    if (!meta || !filePath || filePath.startsWith(".devx/")) continue;
    const m = meta.match(/^:(\d{6})\s+(\d{6})\s+/);
    if (m && m[2] === "120000") symlinks.add(filePath);
  }
  return symlinks;
}

function classify(rows, policy) {
  if (policy.error) {
    return { level: "high", reason: `high: policy error (${policy.error})`, reviewer: "O dono" };
  }
  if (rows.length === 0) {
    return { level: "low", reason: "low: no tracked changes", reviewer: "Revisão leve" };
  }
  for (const row of rows) {
    if (row.suspicious || row.binary) {
      return { level: "high", reason: `high: symlink, binary or oversized file (${escapeMarkdownInline(row.path)})`, reviewer: "O dono" };
    }
    if (policy.highKeywords.some((word) => matchesHighKeyword(row.path, word))) {
      return { level: "high", reason: `high: ${escapeMarkdownInline(row.path)}`, reviewer: "O dono" };
    }
    if (isProtectedTestPath(row.path) && row.removed > 0) {
      return { level: "high", reason: `high: removed test lines (${escapeMarkdownInline(row.path)})`, reviewer: "O dono" };
    }
  }
  const totalLines = rows.reduce((acc, r) => acc + r.added + r.removed, 0);
  if (totalLines > policy.maxLines) {
    return { level: "high", reason: `high: too big to check (${totalLines} > ${policy.maxLines} linhas)`, reviewer: "O dono" };
  }
  if (rows.every((r) => !r.binary && policy.lowExtensions.some((ext) => r.path.toLowerCase().endsWith(ext.toLowerCase())))) {
    return { level: "low", reason: "low: words and looks only", reviewer: "Revisão rápida / elegível para merge ágil" };
  }
  return { level: "medium", reason: "medium: normal code", reviewer: "Uma pessoa" };
}

try {
  const payload = JSON.parse(readFileSync(0, "utf8").trim() || "{}");
  const baselineText = readArtifact(payload, "baseline", { required: true });
  const baseHead = parseBaseHeadStrict(baselineText);
  if (!baseHead || baseHead === "NONE" || baseHead === "UNBORN" || optionalGit("cat-file", "-t", baseHead) !== "commit") {
    throw new Error("BASE_HEAD ausente ou inválido em baseline.md — não é possível classificar risco de forma segura.");
  }
  const policy = loadPolicyFromBase(baseHead);

  const trackedSymlinks = findTrackedSymlinks(baseHead);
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
  const rows = parseNumstatZ(numstat)
    .filter((r) => !r.path.startsWith(".devx/"))
    .map((r) => (trackedSymlinks.has(r.path) ? { ...r, suspicious: true } : r));

  const trackedSet = new Set(rows.map((r) => r.path));
  const untracked = git("ls-files", "--others", "--exclude-standard", "-z", "--", ".")
    .split("\0")
    .filter(Boolean)
    .filter((p) => !p.startsWith(".devx/") && !trackedSet.has(p));

  for (const file of untracked) {
    const stats = inspectNewFile(file);
    rows.push({ ...stats, path: file });
  }

  const totalAdded = rows.reduce((acc, r) => acc + r.added, 0);
  const totalRemoved = rows.reduce((acc, r) => acc + r.removed, 0);
  const result = classify(rows, policy);

  const visibleRows = rows.slice(0, MAX_TABLE_ROWS);
  const omittedCount = rows.length - visibleRows.length;
  const tableLines =
    rows.length === 0
      ? ["(nenhum arquivo alterado)"]
      : [
          "| Arquivo | Adicionadas | Removidas |",
          "| --- | ---: | ---: |",
          ...visibleRows.map((r) => `| \`${escapeMarkdownInline(r.path)}\` | +${r.added} | -${r.removed} |`),
          ...(omittedCount > 0 ? [`\n_(${omittedCount} arquivo(s) adicional(is) omitido(s) da tabela por limite de tamanho)_`] : []),
        ];

  const output = [
    "## Classificação de Risco",
    `RISK_LEVEL: ${result.level}`,
    `RISK_REASON: ${result.reason}`,
    `WHO_LOOKS: ${result.reviewer}`,
    `POLICY_SOURCE: ${policy.source}`,
    `FILES_CHANGED: ${rows.length}`,
    `LINES_ADDED: ${totalAdded}`,
    `LINES_REMOVED: ${totalRemoved}`,
    "",
    "## Arquivos Avaliados",
    ...tableLines,
  ].join("\n");

  console.log(safeSliceUtf8(output, 240 * 1024).text);
} catch (error) {
  console.error("Falha ao classificar risco:", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
