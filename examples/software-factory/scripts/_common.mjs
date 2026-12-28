import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeSync,
  closeSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const PROTECTED_POLICY_FILES = new Set(["factory/risk.json", ".factory-risk.json", "factory/prove.json", ".factory-prove.json"]);

const SECRET_PART_RE =
  /^(?:\.devx|\.env(?:\..+)?|\.npmrc|\.pypirc|\.netrc|\.aws|\.docker|\.kube|\.ssh|\.gnupg|\.gcloud|\.azure|htpasswd|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?)$|(?:^|[._-])(?:secrets?|credentials?|private[_-]?key|api[_-]?key|tokens?|passw(?:or)?d)(?:$|[._-])|\.(?:pem|key|p12|pfx|jks|kdbx|keystore)$/i;

export function isExcludedSecretPath(name) {
  const parts = String(name ?? "").split(/[\\/]/).filter(Boolean);
  if (parts.some((part) => SECRET_PART_RE.test(part))) return true;
  const joined = parts.join("/").toLowerCase();
  return joined === ".config/gh" || joined.startsWith(".config/gh/") || joined.includes("/.config/gh/");
}

export function git(...args) {
  return execFileSync("git", ["--literal-pathspecs", ...args], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0" },
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function gitWithOptions(args, options = {}) {
  return execFileSync("git", ["--literal-pathspecs", ...args], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", ...(options.env ?? {}) },
    maxBuffer: 32 * 1024 * 1024,
    stdio: [options.input !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
    ...(options.input !== undefined ? { input: options.input } : {}),
  });
}

export function optionalGit(...args) {
  try {
    return git(...args).trim();
  } catch {
    return "";
  }
}

export function getEmptyTreeOid() {
  return gitWithOptions(["hash-object", "-t", "tree", "--stdin"], { input: "" }).trim();
}

export function isBaseTreeEmptyStrict(baseHead) {
  if (!baseHead || baseHead === "NONE" || baseHead === "UNBORN") {
    throw new Error("BASE_HEAD inválido para verificar árvore base.");
  }
  if (git("cat-file", "-t", baseHead).trim() !== "commit") {
    throw new Error(`BASE_HEAD "${baseHead}" não é um commit válido.`);
  }
  const commitTree = git("rev-parse", "--verify", `${baseHead}^{tree}`).trim();
  const emptyTree = getEmptyTreeOid();
  return commitTree === emptyTree;
}

export function canonicalPath(filePath) {
  const real = typeof realpathSync.native === "function" ? realpathSync.native(filePath) : realpathSync(filePath);
  if (process.platform === "win32") {
    return real.replace(/^\\\\\?\\/, "").replace(/\\/g, "/").toLowerCase();
  }
  return real;
}

/**
 * Inspeciona o estado Git da pasta atual de forma fail-closed:
 * - Distingue ausência do binário `git` (`no-git-binary`) de ausência de repositório (`no-repo`).
 * - Falha fechado se houver marcador `.git` corrompido/vazio na pasta atual ou em ancestral mais próximo
 *   divergindo da raiz reportada pelo `git rev-parse --show-toplevel`.
 */
export function inspectGitWorkTree(cwd = process.cwd()) {
  let nearestMarkerDir = null;
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    if (lstatSync(join(dir, ".git"), { throwIfNoEntry: false })) {
      nearestMarkerDir = dir;
      break;
    }
    if (dirname(dir) === dir) break;
  }

  try {
    const inside = git("rev-parse", "--is-inside-work-tree").trim();
    if (inside !== "true") {
      throw new Error("O diretório Git não possui árvore de trabalho.");
    }
    const toplevel = git("rev-parse", "--show-toplevel").trim();
    const prefix = git("rev-parse", "--show-prefix").replace(/\r?\n$/, "");
    if (nearestMarkerDir) {
      const resolvedTop = canonicalPath(toplevel);
      const resolvedMarker = canonicalPath(nearestMarkerDir);
      if (resolvedTop !== resolvedMarker) {
        throw new Error(
          `Marcador .git inválido ou corrompido em "${nearestMarkerDir}" (Git resolveu raiz pai "${toplevel}").`,
        );
      }
    }
    return { kind: "git", toplevel, prefix };
  } catch (error) {
    if (error && error.code === "ENOENT") {
      if (nearestMarkerDir) {
        throw new Error(`Repositório Git detectado em "${nearestMarkerDir}", mas o executável git não foi encontrado no PATH.`);
      }
      return { kind: "no-git-binary" };
    }
    if (nearestMarkerDir) throw error;
    if (/not a git repository/i.test(error?.stderr ?? error?.message ?? "")) {
      return { kind: "no-repo" };
    }
    throw error;
  }
}

export function fenceFor(text, lang = "diff") {
  let maxBacktick = 2;
  for (const m of text.matchAll(/`{3,}/g)) {
    if (m[0].length > maxBacktick) maxBacktick = m[0].length;
  }
  let maxTilde = 2;
  for (const m of text.matchAll(/~{3,}/g)) {
    if (m[0].length > maxTilde) maxTilde = m[0].length;
  }
  const useTilde = maxTilde < maxBacktick;
  const fence = (useTilde ? "~" : "`").repeat((useTilde ? maxTilde : maxBacktick) + 1);
  return `${fence}${lang}\n${text}\n${fence}`;
}

export function safeSliceUtf8(text, maxBytes, suffix = "\n[conteúdo truncado por tamanho]") {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return { text, truncated: false };
  const suffixBytes = Buffer.byteLength(suffix, "utf8");
  const budget = Math.max(0, maxBytes - suffixBytes);
  const decoded = new TextDecoder("utf-8", { ignoreBOM: false }).decode(buf.subarray(0, budget), { stream: true });
  return { text: decoded + suffix, truncated: true };
}

export function escapeMarkdownInline(value) {
  return String(value ?? "")
    .replace(/[\x00-\x1f\x7f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`)
    .replaceAll("|", "\\|")
    .replaceAll("`", "\\`");
}

export function posixShellQuote(value) {
  return `'${String(value ?? "").replaceAll("'", "'\\''")}'`;
}

export function assertNoNullOrEscape(relPath, label) {
  if (typeof relPath !== "string" || !relPath.trim() || relPath.includes("\0")) {
    throw new Error(`${label}: caminho inválido ou vazio.`);
  }
  if (isAbsolute(relPath)) {
    throw new Error(`${label}: caminho relativo obrigatório.`);
  }
  const parts = relPath.split(/[\\/]/);
  if (parts.some((p) => !p || p === "." || p === ".." || p.toLowerCase() === ".git")) {
    throw new Error(`${label}: segmento proibido em "${relPath}".`);
  }
}

export function safeWorkspacePath(relPath, label, { rootDir = process.cwd(), mustExist = false, allowDir = false } = {}) {
  assertNoNullOrEscape(relPath, label);
  const root = realpathSync(rootDir);
  const normalizedParts = relPath.split("/").filter(Boolean);
  if (relPath.includes("\\") && process.platform === "win32") {
    throw new Error(`${label}: use "/" como separador relativo.`);
  }
  const abs = resolve(root, relPath);
  const rel = relative(root, abs);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`${label}: caminho escapa da raiz permitida.`);
  }

  let cursor = root;
  const segments = rel.split(sep).filter(Boolean);
  for (let i = 0; i < segments.length; i++) {
    cursor = join(cursor, segments[i]);
    const st = lstatSync(cursor, { throwIfNoEntry: false });
    if (!st) {
      if (mustExist) throw new Error(`${label}: caminho não encontrado "${relPath}".`);
      break;
    }
    if (st.isSymbolicLink()) {
      throw new Error(`${label}: symlink não permitido em "${relPath}".`);
    }
    const isLast = i === segments.length - 1;
    if (!isLast && !st.isDirectory()) {
      throw new Error(`${label}: ancestral não é diretório em "${relPath}".`);
    }
    if (isLast) {
      if (allowDir) {
        if (!st.isDirectory() && !st.isFile()) throw new Error(`${label}: tipo de entrada não suportado.`);
      } else if (!st.isFile() || st.nlink !== 1) {
        throw new Error(`${label}: arquivo regular único obrigatório em "${relPath}".`);
      }
    }
  }

  return { root, abs, rel: normalizedParts.join("/") };
}

export function safeReadTextFile(relPath, label, { rootDir = process.cwd(), maxBytes = 2 * 1024 * 1024 } = {}) {
  const { abs } = safeWorkspacePath(relPath, label, { rootDir, mustExist: true });
  const pre = lstatSync(abs);
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
  const fd = openSync(abs, flags);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1) throw new Error(`${label}: arquivo inseguro.`);
    if (process.platform !== "win32" && (st.dev !== pre.dev || st.ino !== pre.ino)) {
      throw new Error(`${label}: identidade do arquivo alterada durante leitura.`);
    }
    if (st.size > maxBytes) throw new Error(`${label}: arquivo excede ${maxBytes} bytes.`);
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

export function safeWriteTextAtomic(relPath, content, label, { rootDir = process.cwd() } = {}) {
  const { root, abs } = safeWorkspacePath(relPath, label, { rootDir, mustExist: false });
  const parent = dirname(abs);
  mkdirSync(parent, { recursive: true });
  // Revalida cada componente do diretório pai após mkdir
  const relParent = relative(root, parent);
  if (relParent) {
    let cur = root;
    for (const seg of relParent.split(sep).filter(Boolean)) {
      cur = join(cur, seg);
      const st = lstatSync(cur);
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new Error(`${label}: diretório pai redirecionado ou inválido.`);
      }
    }
  }
  const existing = lstatSync(abs, { throwIfNoEntry: false });
  if (existing && (existing.isSymbolicLink() || !existing.isFile() || existing.nlink !== 1)) {
    throw new Error(`${label}: destino existente é symlink ou arquivo inseguro.`);
  }
  const tmp = join(parent, `.${randomUUID()}.tmp`);
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    writeSync(fd, content, 0, "utf8");
  } catch (err) {
    closeSync(fd);
    rmSync(tmp, { force: true });
    throw err;
  }
  closeSync(fd);
  try {
    renameSync(tmp, abs);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      // ignora
    }
    throw err;
  }
  return abs;
}

export function readArtifact(payload, key, { required = false } = {}) {
  const inline = payload.artifacts?.[key];
  if (typeof inline === "string" && inline.trim()) return inline;
  const relPath = payload.artifactPaths?.[key];
  if (typeof relPath === "string" && relPath.trim()) {
    return safeReadTextFile(relPath, `artefato ${key}`);
  }
  if (required) throw new Error(`Artefato obrigatório "${key}" ausente.`);
  return "";
}

export function parseBaseHeadStrict(baselineText) {
  const matches = [...baselineText.matchAll(/^BASE_HEAD:\s*([a-f0-9]{40}|[a-f0-9]{64}|UNBORN|NONE)\s*$/gm)];
  if (matches.length !== 1) return null;
  return matches[0][1];
}

/**
 * Valida estritamente a estrutura de uma baseline Git gerada para árvore vazia (greenfield):
 * exige exatamente uma seção de alterações e uma de não-rastreados, ambas contendo apenas "(nenhum)",
 * sem truncamento, sem cabeçalho de bloqueio e sem VERDICT diferente de "pronto".
 */
export function validateGreenfieldBaselineStrict(baselineText) {
  const lines = String(baselineText ?? "").replace(/\r\n/g, "\n").split("\n");
  if (lines[0] !== "## Baseline" || lines[1] !== "VCS: git" || !/^BRANCH:\s+.+$/.test(lines[2] ?? "")) {
    return { ok: false, reason: "cabeçalho de baseline Git inválido" };
  }
  if (lines.some((l) => /^###\s+Inicialização Git Bloqueada\b/.test(l))) {
    return { ok: false, reason: "baseline corresponde a um relatório de bloqueio" };
  }
  if (lines.some((l) => l.trim() === "[conteúdo truncado por tamanho]")) {
    return { ok: false, reason: "baseline truncada" };
  }
  const verdicts = lines
    .map((l) => l.match(/^VERDICT:\s*([a-z0-9_-]+)\s*$/i)?.[1]?.toLowerCase())
    .filter(Boolean);
  if (verdicts.some((v) => v !== "pronto")) {
    return { ok: false, reason: `baseline contém veredito incompatível (${verdicts.join(", ")})` };
  }
  const dirtyHeaders = lines.reduce((acc, l, i) => (l === "### Alterações pré-existentes" ? [...acc, i] : acc), []);
  const untrackedHeaders = lines.reduce((acc, l, i) => (l === "### Arquivos não rastreados pré-existentes" ? [...acc, i] : acc), []);
  if (dirtyHeaders.length !== 1 || untrackedHeaders.length !== 1 || untrackedHeaders[0] <= dirtyHeaders[0]) {
    return { ok: false, reason: "seções de inventário ausentes ou duplicadas" };
  }
  const dirtyBody = lines
    .slice(dirtyHeaders[0] + 1, untrackedHeaders[0])
    .map((l) => l.trim())
    .filter(Boolean);
  if (dirtyBody.length !== 1 || dirtyBody[0] !== "(nenhum)") {
    return { ok: false, reason: "inventário de alterações pré-existentes não é exatamente (nenhum)" };
  }
  const untrackedBody = lines
    .slice(untrackedHeaders[0] + 1)
    .map((l) => l.trim())
    .filter((l) => Boolean(l) && !/^VERDICT:\s*pronto$/i.test(l));
  if (untrackedBody.length !== 1 || untrackedBody[0] !== "(nenhum)") {
    return { ok: false, reason: "inventário de não-rastreados pré-existentes não é exatamente (nenhum)" };
  }
  return { ok: true };
}

export function isProtectedTestPath(filePath) {
  const norm = filePath.replace(/\\/g, "/");
  return (
    norm.startsWith("tests/") ||
    norm.startsWith("test/") ||
    norm.includes("/__tests__/") ||
    norm.startsWith("__tests__/") ||
    /(?:^|\/)(?:test_[^/]+|[^/]+_test\.(?:go|rs|py|ts|js|mjs|cjs)|[^/]+\.(?:test|spec)\.[^/]+)$/i.test(norm)
  );
}

export function isProtectedFactoryPath(filePath) {
  const norm = filePath.replace(/\\/g, "/");
  return norm === "factory" || norm.startsWith("factory/") || PROTECTED_POLICY_FILES.has(norm);
}

export function stripFencesAndQuotes(text) {
  let fence = null;
  const out = [];
  for (const rawLine of text.replace(/\r\n/g, "\n").split("\n")) {
    const m = rawLine.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (m && !fence) {
      fence = m[1][0];
      continue;
    }
    if (fence) {
      if (m && m[1][0] === fence && !m[2].trim()) fence = null;
      continue;
    }
    if (/^\s*>/.test(rawLine)) continue;
    out.push(rawLine);
  }
  return out.join("\n");
}

export function extractSectionByH2(text, heading) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const target = heading.trim().toLowerCase();
  let fence = null;
  let capturing = false;
  const collected = [];
  for (const line of lines) {
    const m = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (m && !fence) {
      fence = m[1][0];
      if (capturing) collected.push(line);
      continue;
    }
    if (fence) {
      if (m && m[1][0] === fence && !m[2].trim()) fence = null;
      if (capturing) collected.push(line);
      continue;
    }
    const h2 = line.match(/^##\s+(.+?)\s*#*$/);
    if (h2) {
      if (capturing) break;
      if (h2[1].trim().toLowerCase() === target) {
        capturing = true;
      }
      continue;
    }
    if (capturing) collected.push(line);
  }
  return collected.join("\n").trim();
}

export function loadLoopState(artifactsDir) {
  const empty = {
    seenProofFailures: [],
    seenReviewFailures: [],
    proofRounds: 0,
    reviewRounds: 0,
    lastReviewScore: null,
    gitInitProposal: null,
  };
  if (!artifactsDir) return { stateRel: null, state: empty };
  const stateRel = `${artifactsDir.replace(/\/+$/, "")}/loop-state.json`;
  const { abs } = safeWorkspacePath(stateRel, "loop-state", { mustExist: false });
  if (!existsSync(abs)) return { stateRel, state: empty };
  try {
    const raw = safeReadTextFile(stateRel, "loop-state");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      return {
        stateRel,
        state: {
          seenProofFailures: Array.isArray(parsed.seenProofFailures) ? parsed.seenProofFailures : [],
          seenReviewFailures: Array.isArray(parsed.seenReviewFailures) ? parsed.seenReviewFailures : [],
          proofRounds: Number.isInteger(parsed.proofRounds) ? parsed.proofRounds : 0,
          reviewRounds: Number.isInteger(parsed.reviewRounds) ? parsed.reviewRounds : 0,
          lastReviewScore: Number.isInteger(parsed.lastReviewScore) ? parsed.lastReviewScore : null,
          gitInitProposal:
            parsed.gitInitProposal && typeof parsed.gitInitProposal === "object" ? parsed.gitInitProposal : null,
        },
      };
    }
  } catch {
    // recria estado limpo se corrompido
  }
  return { stateRel, state: empty };
}

export function saveLoopState(stateRel, state) {
  if (!stateRel) return;
  safeWriteTextAtomic(stateRel, JSON.stringify(state, null, 2) + "\n", "loop-state");
}
