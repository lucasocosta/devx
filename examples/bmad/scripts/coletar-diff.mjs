import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, closeSync, existsSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const MAX_DIFF_BYTES = 140_000;
const MAX_NEW_FILE_BYTES = 64 * 1024;
const MAX_NO_VCS_FILES = 2000;
const MAX_STREAM_HASH_BYTES = 16 * 1024 * 1024;
const MAX_INVENTORY_BYTES = 115_000;
const MAX_UNBORN_LIST_BYTES = 70_000;
const MAX_OUTPUT_BYTES = 250 * 1024;

const SECRET_PART_RE =
  /^(?:\.devx|\.env(?:\..+)?|\.npmrc|\.pypirc|\.netrc|\.aws|\.docker|\.kube|\.ssh|\.gnupg|\.gcloud|\.azure|htpasswd|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?)$|(?:^|[._-])(?:secrets?|credentials?|private[_-]?key|api[_-]?key|tokens?|passw(?:or)?d)(?:$|[._-])|\.(?:pem|key|p12|pfx|jks|kdbx|keystore)$/i;

// Filtre nomes antes de pedir conteúdo. Cabeçalhos de patch podem conter
// aspas, escapes, renomes e prefixos configurados pelo projeto.
function excluded(name) {
  const parts = String(name ?? "").split(/[\\/]/).filter(Boolean);
  if (parts.some(part => SECRET_PART_RE.test(part))) return true;
  const joined = parts.join("/").toLowerCase();
  return joined === ".config/gh" || joined.startsWith(".config/gh/") || joined.includes("/.config/gh/");
}

function git(...args) {
  return execFileSync("git", ["--literal-pathspecs", ...args], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0" },
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function canonicalPath(filePath) {
  const real = typeof realpathSync.native === "function" ? realpathSync.native(filePath) : realpathSync(filePath);
  if (process.platform === "win32") {
    return real.replace(/^\\\\\?\\/, "").replace(/\\/g, "/").toLowerCase();
  }
  return real;
}

function inspectGitWorkTree() {
  let nearestMarkerDir = null;
  for (let dir = resolve(process.cwd()); ; dir = dirname(dir)) {
    if (lstatSync(join(dir, ".git"), { throwIfNoEntry: false })) {
      nearestMarkerDir = dir;
      break;
    }
    if (dirname(dir) === dir) break;
  }

  try {
    if (git("rev-parse", "--is-inside-work-tree").trim() !== "true") {
      throw Error("O diretório Git não possui árvore de trabalho.");
    }
    const toplevel = git("rev-parse", "--show-toplevel").trim();
    const prefix = git("rev-parse", "--show-prefix").replace(/\r?\n$/, "");
    if (nearestMarkerDir) {
      const resolvedTop = canonicalPath(toplevel);
      const resolvedMarker = canonicalPath(nearestMarkerDir);
      if (resolvedTop !== resolvedMarker) {
        throw Error(`Marcador .git inválido ou corrompido em "${nearestMarkerDir}" (Git resolveu raiz pai "${toplevel}").`);
      }
    }
    return { hasGit: true, toplevel, prefix, noGitBinary: false };
  } catch (error) {
    if (error && error.code === "ENOENT") {
      if (nearestMarkerDir) throw Error("Repositório Git detectado, mas executável git não encontrado no PATH.");
      return { hasGit: false, toplevel: "", prefix: "", noGitBinary: true };
    }
    if (nearestMarkerDir) throw error;
    if (/not a git repository/i.test(error.stderr ?? error.message ?? "")) {
      return { hasGit: false, toplevel: "", prefix: "", noGitBinary: false };
    }
    throw error;
  }
}

function optionalGit(...args) {
  try { return git(...args).trim(); } catch { return ""; }
}

function baseline(payload) {
  if (payload.artifacts?.baseline) return payload.artifacts.baseline;
  const name = payload.artifactPaths?.baseline;
  if (!name) return "";
  const root = realpathSync(".");
  const file = realpathSync(resolve(root, name));
  const rel = relative(root, file);
  if (isAbsolute(name) || isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) throw Error("Baseline fora do projeto.");
  return readFileSync(file, "utf8");
}

function sliceUtf8(text, bytes) {
  const data = Buffer.from(text, "utf8");
  if (data.length <= bytes) return { text, truncated: false };
  const suffix = "\n[conteúdo truncado por tamanho]";
  const budget = Math.max(0, bytes - Buffer.byteLength(suffix, "utf8"));
  const decoded = new TextDecoder("utf-8", { ignoreBOM: false }).decode(data.subarray(0, budget), { stream: true });
  return { text: decoded + suffix, truncated: true };
}

function fenceFor(text, lang = "diff") {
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

function buildBoundedFencedDiff(rawPatch, maxDiffBytes) {
  if (!rawPatch) return { fenced: "", truncated: false };
  let patch = rawPatch;
  let truncated = false;
  const estimateFenceOverhead = (text) => {
    let maxBt = 2;
    for (const m of text.matchAll(/`{3,}/g)) if (m[0].length > maxBt) maxBt = m[0].length;
    let maxTl = 2;
    for (const m of text.matchAll(/~{3,}/g)) if (m[0].length > maxTl) maxTl = m[0].length;
    return 2 * (Math.min(maxBt, maxTl) + 1) + 16;
  };
  let overhead = estimateFenceOverhead(patch);
  if (Buffer.byteLength(patch, "utf8") + overhead > maxDiffBytes) {
    const budget = Math.max(1024, maxDiffBytes - overhead);
    patch = sliceUtf8(patch, budget).text;
    truncated = true;
    overhead = estimateFenceOverhead(patch);
    if (Buffer.byteLength(patch, "utf8") + overhead > maxDiffBytes) {
      patch = sliceUtf8(patch, Math.max(1024, Math.floor(maxDiffBytes / 3))).text;
    }
  }
  return { fenced: fenceFor(patch, "diff"), truncated };
}

function list(names, bytes) {
  return sliceUtf8(names.map(name => "- " + JSON.stringify(name)).join("\n") || "(nenhum)", bytes);
}

/**
 * Valida caminho na árvore de trabalho:
 * - Remoção física real: `{ ok: true, deleted: true }`
 * - Arquivo regular único (`nlink === 1`, sem symlinks): `{ ok: true, deleted: false }`
 * - Hardlink (`nlink !== 1`) ou symlink: `{ ok: false }`
 */
function checkSafeWorkingTreeFile(relPath) {
  const root = realpathSync(".");
  const abs = resolve(root, relPath);
  const rel = relative(root, abs);
  if (!rel || isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) return { ok: false };
  let cursor = root;
  const segments = rel.split(sep).filter(Boolean);
  for (let i = 0; i < segments.length; i++) {
    cursor = join(cursor, segments[i]);
    const st = lstatSync(cursor, { throwIfNoEntry: false });
    if (!st) {
      return { ok: true, deleted: true };
    }
    if (st.isSymbolicLink()) return { ok: false };
    if (i === segments.length - 1) {
      if (!st.isFile() || st.nlink !== 1) return { ok: false };
      return { ok: true, deleted: false, size: st.size };
    }
    if (!st.isDirectory()) return { ok: false };
  }
  return { ok: false };
}

function openSafeRegularFile(relPath, maxBytes) {
  const root = realpathSync(".");
  const abs = resolve(root, relPath);
  const rel = relative(root, abs);
  if (!rel || isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) return { kind: "skip", size: 0 };
  let cursor = root;
  const segments = rel.split(sep).filter(Boolean);
  let preStat = null;
  for (let i = 0; i < segments.length; i++) {
    cursor = join(cursor, segments[i]);
    const st = lstatSync(cursor, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink()) return { kind: "skip", size: 0 };
    if (i === segments.length - 1) preStat = st;
  }
  if (!preStat || !preStat.isFile()) return { kind: "skip", size: 0 };
  if (preStat.nlink !== 1) return { kind: "hardlink", size: preStat.size };
  if (preStat.size > maxBytes) return { kind: "oversized", size: preStat.size };

  let fd;
  try {
    fd = openSync(abs, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch {
    return { kind: "skip", size: 0 };
  }
  const st = fstatSync(fd);
  if (!st.isFile() || st.nlink !== 1 || (process.platform !== "win32" && (st.dev !== preStat.dev || st.ino !== preStat.ino))) {
    closeSync(fd);
    return { kind: "hardlink", size: st.size };
  }
  if (st.size > maxBytes) {
    closeSync(fd);
    return { kind: "oversized", size: st.size };
  }
  return { kind: "ok", fd, size: st.size };
}

function hashFileStreaming(relPath) {
  const opened = openSafeRegularFile(relPath, MAX_STREAM_HASH_BYTES);
  if (opened.kind === "hardlink") return { kind: "hardlink" };
  if (opened.kind === "oversized") return { kind: "ok", sig: `oversized:${opened.size}` };
  if (opened.kind !== "ok") return { kind: "skip" };
  const hash = createHash("sha256");
  const chunk = Buffer.allocUnsafe(64 * 1024);
  try {
    let totalRead = 0;
    while (true) {
      const n = readSync(opened.fd, chunk, 0, chunk.length, null);
      if (n <= 0) break;
      totalRead += n;
      if (totalRead > MAX_STREAM_HASH_BYTES) return { kind: "ok", sig: `oversized:${totalRead}` };
      hash.update(chunk.subarray(0, n));
    }
    return { kind: "ok", sig: hash.digest("hex").slice(0, 16) };
  } finally {
    closeSync(opened.fd);
  }
}

function scanNoVcsFiles() {
  const files = new Map();
  let omittedCount = 0;
  let truncated = false;
  const root = realpathSync(".");
  const walk = (dir, relDir) => {
    if (files.size >= MAX_NO_VCS_FILES) {
      truncated = true;
      return;
    }
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.name === ".git" || entry.name === ".devx" || entry.name === "node_modules") continue;
      if (excluded(relPath)) {
        omittedCount += 1;
        continue;
      }
      if (entry.isSymbolicLink()) continue;
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, relPath);
        if (truncated) return;
      } else if (entry.isFile()) {
        if (files.size >= MAX_NO_VCS_FILES) {
          truncated = true;
          return;
        }
        const hashed = hashFileStreaming(relPath);
        if (hashed.kind === "hardlink") {
          omittedCount += 1;
        } else if (hashed.kind === "ok") {
          files.set(relPath, hashed.sig);
        }
      }
    }
  };
  walk(root, "");
  return { files, omittedCount, truncated };
}

function appendFileSnippets(relPaths, initialPatch, label = "new file") {
  let patch = initialPatch;
  let truncated = false;
  let omittedHardlinks = 0;
  for (const file of relPaths) {
    if (excluded(file)) continue;
    const used = Buffer.byteLength(patch, "utf8");
    if (used >= MAX_DIFF_BYTES) {
      truncated = true;
      break;
    }
    const opened = openSafeRegularFile(file, MAX_NEW_FILE_BYTES);
    if (opened.kind === "hardlink") {
      omittedHardlinks += 1;
      continue;
    }
    if (opened.kind === "oversized") {
      const note = `diff --git a/${file} b/${file}\n${label} (conteúdo omitido: ${opened.size} bytes > limite de 64 KiB)\n`;
      if (used + Buffer.byteLength(note, "utf8") <= MAX_DIFF_BYTES) patch += note;
      else truncated = true;
      continue;
    }
    if (opened.kind !== "ok") continue;
    let buf;
    try {
      buf = readFileSync(opened.fd);
    } finally {
      closeSync(opened.fd);
    }
    if (buf.includes(0)) {
      const note = `diff --git a/${file} b/${file}\nBinary file (${label})\n`;
      if (used + Buffer.byteLength(note, "utf8") <= MAX_DIFF_BYTES) patch += note;
      else truncated = true;
      continue;
    }
    const text = buf.toString("utf8").replace(/\r\n/g, "\n");
    const lines = text.split("\n");
    if (lines.length > 0 && lines.at(-1) === "") lines.pop();
    const block = [
      `diff --git a/${file} b/${file}`,
      label,
      "--- /dev/null",
      `+++ b/${file}`,
      `@@ -0,0 +1,${lines.length} @@`,
      ...lines.map(line => `+${line}`),
      "",
    ].join("\n");
    if (used + Buffer.byteLength(block, "utf8") > MAX_DIFF_BYTES) {
      patch = sliceUtf8(patch + block, MAX_DIFF_BYTES).text;
      truncated = true;
      break;
    }
    patch += block;
  }
  return { patch, truncated, omittedHardlinks };
}

const NO_VCS_HEADER = "## Baseline\nVCS: NO_VCS\nBASE_HEAD: NONE";

function isNoVcsBaseline(text) {
  const normalized = text.replace(/\r\n/g, "\n").trimEnd();
  return normalized === NO_VCS_HEADER || normalized.startsWith(`${NO_VCS_HEADER}\n`);
}

function parseNoVcsBaseline(previous) {
  const lines = previous.replace(/\r\n/g, "\n").trimEnd().split("\n");
  const idx = lines.indexOf("### Arquivos pré-existentes (NO_VCS)");
  if (idx < 0) return { valid: false, complete: false, map: new Map() };
  const headerLines = lines.slice(0, idx);
  const versions = headerLines.filter(l => /^MANIFEST_VERSION:/.test(l));
  const completes = headerLines.filter(l => /^COMPLETE:/.test(l));
  const counts = headerLines.filter(l => /^COUNT:/.test(l));
  if (versions.length !== 1 || completes.length !== 1 || counts.length !== 1) {
    return { valid: false, complete: false, map: new Map() };
  }
  if (versions[0].trim() !== "MANIFEST_VERSION: 2") {
    return { valid: false, complete: false, map: new Map() };
  }
  if (!/^COMPLETE:\s*(true|false)$/.test(completes[0]) || !/^COUNT:\s*\d+$/.test(counts[0])) {
    return { valid: false, complete: false, map: new Map() };
  }
  const complete = completes[0].endsWith("true");
  const expectedCount = Number.parseInt(counts[0].split(":")[1].trim(), 10);
  const map = new Map();
  for (const line of lines.slice(idx + 1)) {
    if (line === "(nenhum)") continue;
    const m = line.match(/^- ("(?:[^"\\]|\\.)*"):\s*([a-f0-9]{16}|oversized:\d+)$/);
    if (!m) return { valid: false, complete: false, map: new Map() };
    try {
      map.set(JSON.parse(m[1]), m[2]);
    } catch {
      return { valid: false, complete: false, map: new Map() };
    }
  }
  if (!complete || map.size !== expectedCount) {
    return { valid: true, complete: false, map };
  }
  return { valid: true, complete: true, map };
}

function parseGitBaseline(previous, head) {
  if (isNoVcsBaseline(previous)) {
    throw Error("Baseline NO_VCS incompatível com o repositório Git atual. Confira a origem antes de reiniciar.");
  }
  const lines = previous.trimEnd().split("\n");
  const base = lines[3]?.match(/^BASE_HEAD: ([a-f0-9]{40}|[a-f0-9]{64}|UNBORN)$/)?.[1];
  const inventory = lines.indexOf("### Arquivos não rastreados pré-existentes");
  const dirtyIdx = lines.indexOf("### Alterações pré-existentes");
  if (lines[0] !== "## Baseline" || lines[1] !== "VCS: git" || !/^BRANCH: .+/.test(lines[2] ?? "") ||
      !base || dirtyIdx < 4 || inventory <= dirtyIdx || inventory === lines.length - 1 ||
      lines.slice(4).some(line => line.startsWith("BASE_HEAD:"))) {
    throw Error("Baseline Git ausente ou inválida. Restaure a baseline original da execução.");
  }
  if (base !== "UNBORN" && (head === "UNBORN" || base.length !== head.length ||
      optionalGit("cat-file", "-t", base) !== "commit")) {
    throw Error("Baseline incompatível com o repositório atual. O commit de origem não está disponível.");
  }
  const unbornCompleteLine = lines.slice(4, dirtyIdx).find(l => /^UNBORN_COMPLETE:\s*(true|false)$/.test(l));
  const unbornCompleteFlag = unbornCompleteLine ? unbornCompleteLine.endsWith("true") : base !== "UNBORN";
  const unbornHashesIdx = lines.indexOf("### Hashes não rastreados (UNBORN)");
  const oldLines = unbornHashesIdx > inventory ? lines.slice(inventory + 1, unbornHashesIdx) : lines.slice(inventory + 1);
  const oldTruncated = oldLines.includes("[conteúdo truncado por tamanho]");
  const oldNameSet = new Set();
  let unbornConsistent = true;
  for (const line of oldLines) {
    if (!line.trim() || line === "(nenhum)" || line === "[conteúdo truncado por tamanho]") continue;
    if (!/^- "(?:[^"\\]|\\.)*"$/.test(line)) {
      unbornConsistent = false;
      continue;
    }
    try {
      const parsed = JSON.parse(line.slice(2));
      if (typeof parsed !== "string" || oldNameSet.has(parsed)) {
        unbornConsistent = false;
      } else {
        oldNameSet.add(parsed);
      }
    } catch {
      unbornConsistent = false;
    }
  }
  const unbornHashes = new Map();
  let hashesTruncated = false;
  if (unbornHashesIdx > inventory) {
    for (const line of lines.slice(unbornHashesIdx + 1)) {
      if (!line.trim() || line === "(nenhum)") continue;
      if (line === "[conteúdo truncado por tamanho]") {
        hashesTruncated = true;
        continue;
      }
      const m = line.match(/^- ("(?:[^"\\]|\\.)*"):\s*([a-f0-9]{16}|oversized:\d+)$/);
      if (!m) {
        unbornConsistent = false;
        continue;
      }
      try {
        const parsed = JSON.parse(m[1]);
        if (typeof parsed !== "string" || unbornHashes.has(parsed)) {
          unbornConsistent = false;
        } else {
          unbornHashes.set(parsed, m[2]);
        }
      } catch {
        unbornConsistent = false;
      }
    }
  } else if (base === "UNBORN" && oldNameSet.size > 0) {
    unbornConsistent = false;
  }
  const hashesMatchOld =
    base !== "UNBORN" ||
    (unbornConsistent && oldNameSet.size === unbornHashes.size && [...oldNameSet].every(name => unbornHashes.has(name)));
  return {
    base,
    old: oldNameSet,
    unbornHashes,
    unbornComplete: unbornCompleteFlag && !oldTruncated && !hashesTruncated && hashesMatchOld,
  };
}

function formatOmittedNotice(count) {
  return count > 0
    ? `Omitidos por política de segurança/sigilo ou hardlink: ${count} arquivo(s) (nomes ocultados).`
    : "(nenhum)";
}

function collect(payload, initial) {
  const gitState = inspectGitWorkTree();
  const hasGit = gitState.hasGit;
  const previous = initial ? "" : baseline(payload).replace(/\r\n/g, "\n");
  if (!initial && !hasGit && !isNoVcsBaseline(previous)) {
    throw Error("Baseline inválida ou repositório Git indisponível. Confira o diretório da execução.");
  }
  if (!hasGit) {
    const scan = scanNoVcsFiles();
    if (initial) {
      const entries = [...scan.files.entries()].map(([name, sig]) => `- ${JSON.stringify(name)}: ${sig}`);
      const serialized = sliceUtf8(entries.join("\n") || "(nenhum)", MAX_INVENTORY_BYTES);
      const complete = !scan.truncated && !serialized.truncated;
      return [
        NO_VCS_HEADER,
        "MANIFEST_VERSION: 2",
        `COMPLETE: ${complete ? "true" : "false"}`,
        `COUNT: ${scan.files.size}`,
        "### Arquivos pré-existentes (NO_VCS)",
        complete ? serialized.text : "(inventário excedeu o limite seguro)",
      ].join("\n");
    }
    const prev = parseNoVcsBaseline(previous);
    if (!prev.valid || !prev.complete || scan.truncated) {
      return [
        "## Resumo do Diff",
        "VCS: NO_VCS (inventário incompleto ou legado — comparação automática indisponível) · DIFF_TRUNCADO=sim",
        "## Diff Completo",
        "(comparação automática dispensada porque a baseline ou a varredura atual está incompleta/legada; revise os arquivos diretamente)",
        "## Arquivos Novos",
        "(indisponível com inventário parcial)",
        "## Arquivos Omitidos",
        formatOmittedNotice(scan.omittedCount),
      ].join("\n\n");
    }
    const created = [];
    const modified = [];
    const deleted = [];
    const oversized = [];
    for (const [name, sig] of scan.files.entries()) {
      if (sig.startsWith("oversized:")) oversized.push(name);
      if (!prev.map.has(name)) created.push(name);
      else if (prev.map.get(name) !== sig) modified.push(name);
    }
    for (const name of prev.map.keys()) {
      if (!scan.files.has(name)) {
        // Distingue omissão por hardlink/symlink de remoção física real
        const st = lstatSync(resolve(process.cwd(), name), { throwIfNoEntry: false });
        if (!st) deleted.push(name);
      }
    }
    let patch = "";
    let truncated = false;
    let omittedHardlinks = 0;
    if (created.length > 0) {
      const r = appendFileSnippets(created, patch, "new file (NO_VCS)");
      patch = r.patch;
      truncated = truncated || r.truncated;
      omittedHardlinks += r.omittedHardlinks;
    }
    if (modified.length > 0 && !truncated) {
      const r = appendFileSnippets(modified, patch, "modified file (NO_VCS)");
      patch = r.patch;
      truncated = truncated || r.truncated;
      omittedHardlinks += r.omittedHardlinks;
    }
    if (deleted.length > 0 && !truncated) {
      const delNotes = deleted.map(f => `diff --git a/${f} b/${f}\ndeleted file (NO_VCS)\n`).join("");
      const merged = sliceUtf8(patch + delNotes, MAX_DIFF_BYTES);
      patch = merged.text;
      truncated = truncated || merged.truncated;
    }
    const fencedResult = buildBoundedFencedDiff(patch, MAX_DIFF_BYTES);
    truncated = truncated || fencedResult.truncated;

    const createdList = list(created, 25_000);
    const modifiedList = list(modified, 15_000);
    const deletedList = list(deleted, 15_000);
    const anyTruncated = truncated || createdList.truncated || modifiedList.truncated || deletedList.truncated;
    const totalOmitted = scan.omittedCount + omittedHardlinks;
    const summaryLines = [
      `VCS: NO_VCS (projeto sem Git${gitState.noGitBinary ? " · binário git ausente" : ""} · inventário local v2)`,
      `Criados: ${created.length} · Modificados: ${modified.length} · Removidos: ${deleted.length} · Omitidos: ${totalOmitted}${oversized.length > 0 ? ` · Grandes (>16 MiB, não verificáveis por hash): ${oversized.length}` : ""}${anyTruncated ? " · DIFF_TRUNCADO=sim" : ""}`,
    ];
    if (modified.length > 0) summaryLines.push(`Arquivos modificados:\n${modifiedList.text}`);
    if (deleted.length > 0) summaryLines.push(`Arquivos removidos:\n${deletedList.text}`);
    const diffBody = fencedResult.fenced
      ? fencedResult.fenced
      : created.length > 0 || modified.length > 0 || deleted.length > 0
        ? "(conteúdo omitido por limite ou filtro de segurança; consulte o resumo acima)"
        : oversized.length > 0
          ? "(arquivos acima de 16 MiB não podem ser verificados automaticamente por hash; revise-os diretamente)"
          : "(nenhuma alteração detectada em relação à baseline NO_VCS)";
    return [
      "## Resumo do Diff",
      summaryLines.join("\n"),
      "## Diff Completo",
      diffBody,
      "## Arquivos Novos",
      createdList.text,
      "## Arquivos Omitidos",
      formatOmittedNotice(totalOmitted),
    ].join("\n\n");
  }

  const head = optionalGit("rev-parse", "--verify", "HEAD") || "UNBORN";
  const branch = optionalGit("symbolic-ref", "--short", "HEAD") || "detached";
  const omittedSet = new Set();
  const include = name => {
    if (excluded(name)) {
      omittedSet.add(name);
      return false;
    }
    if (!checkSafeWorkingTreeFile(name).ok) {
      omittedSet.add(name);
      return false;
    }
    return true;
  };
  const dirty = [], untracked = [];
  const prefix = gitState.prefix;
  for (const entry of git("status", "--porcelain=v1", "-z", "--no-renames", "-uall", "--", ".").split("\0")) {
    if (!entry) continue;
    const rawName = entry.slice(3);
    const name = prefix && rawName.startsWith(prefix) ? rawName.slice(prefix.length) : rawName;
    if (!include(name)) continue;
    if (entry.startsWith("??")) untracked.push(name);
    else dirty.push(entry.slice(0, 3) + name);
  }
  if (initial) {
    const dirtyRes = list(dirty, MAX_UNBORN_LIST_BYTES);
    const untrackedRes = list(untracked, MAX_UNBORN_LIST_BYTES);
    const sections = ["## Baseline", "VCS: git", "BRANCH: " + branch, "BASE_HEAD: " + head];
    if (head === "UNBORN") {
      const hashEntries = [];
      for (const name of untracked) {
        const hashed = hashFileStreaming(name);
        if (hashed.kind === "ok") hashEntries.push(`- ${JSON.stringify(name)}: ${hashed.sig}`);
      }
      const hashesRes = sliceUtf8(hashEntries.join("\n") || "(nenhum)", MAX_UNBORN_LIST_BYTES);
      const unbornComplete = !dirtyRes.truncated && !untrackedRes.truncated && !hashesRes.truncated;
      sections.push(
        `UNBORN_COMPLETE: ${unbornComplete ? "true" : "false"}`,
        "### Alterações pré-existentes", dirtyRes.text,
        "### Arquivos não rastreados pré-existentes", untrackedRes.text,
        "### Hashes não rastreados (UNBORN)", unbornComplete ? hashesRes.text : "(inventário excedeu o limite seguro)",
      );
      return sections.join("\n");
    }
    sections.push(
      "### Alterações pré-existentes", dirtyRes.text,
      "### Arquivos não rastreados pré-existentes", untrackedRes.text,
    );
    return sections.join("\n");
  }

  const { base, old, unbornHashes, unbornComplete } = parseGitBaseline(previous, head);
  const unbornPartial = base === "UNBORN" && !unbornComplete;
  const fresh = unbornPartial ? [] : untracked.filter(name => !old.has(name));
  const existing = unbornPartial ? [] : untracked.filter(name => old.has(name));
  const modifiedPreExisting = [];
  const deletedPreExisting = [];
  const unbornOversized = [];
  if (base === "UNBORN" && unbornComplete && unbornHashes.size > 0) {
    const currentSet = new Set(untracked);
    for (const [name, oldSig] of unbornHashes.entries()) {
      if (oldSig.startsWith("oversized:")) unbornOversized.push(name);
      if (!currentSet.has(name)) {
        // Só registra exclusão se a entrada física realmente não existir mais (lstatSync não segue symlink quebrado)
        if (!lstatSync(resolve(process.cwd(), name), { throwIfNoEntry: false })) {
          deletedPreExisting.push(name);
        }
      } else {
        const hashed = hashFileStreaming(name);
        if (hashed.kind === "ok") {
          if (hashed.sig.startsWith("oversized:") && !unbornOversized.includes(name)) unbornOversized.push(name);
          if (hashed.sig !== oldSig) modifiedPreExisting.push(name);
        }
      }
    }
  }
  const tree = base === "UNBORN" ? execFileSync("git", ["--literal-pathspecs", "hash-object", "-t", "tree", "--stdin"], {
    input: "", encoding: "utf8", env: { ...process.env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0" }, stdio: ["pipe", "pipe", "pipe"],
  }).trim() : base;
  const args = ["diff", "--relative", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames"];
  const files = git(...args, "--name-only", "-z", tree, "--", ".").split("\0").filter(Boolean).filter(include);
  let patch = "";
  let patchTruncated = unbornPartial;
  for (let i = 0; i < files.length; i += 32) {
    if (Buffer.byteLength(patch, "utf8") >= MAX_DIFF_BYTES) {
      patchTruncated = true;
      break;
    }
    patch += git(...args, tree, "--", ...files.slice(i, i + 32));
  }
  const limitedPatch = sliceUtf8(patch, MAX_DIFF_BYTES);
  patch = limitedPatch.text;
  patchTruncated = patchTruncated || limitedPatch.truncated;

  let omittedHardlinks = 0;
  if (fresh.length > 0 && !patchTruncated) {
    const r = appendFileSnippets(fresh, patch, "new file (untracked)");
    patch = r.patch;
    patchTruncated = patchTruncated || r.truncated;
    omittedHardlinks += r.omittedHardlinks;
  }
  if (modifiedPreExisting.length > 0 && !patchTruncated) {
    const r = appendFileSnippets(modifiedPreExisting, patch, "modified pre-existing file (UNBORN)");
    patch = r.patch;
    patchTruncated = patchTruncated || r.truncated;
    omittedHardlinks += r.omittedHardlinks;
  }
  if (deletedPreExisting.length > 0 && !patchTruncated) {
    const delNotes = deletedPreExisting.map(f => `diff --git a/${f} b/${f}\ndeleted pre-existing file (UNBORN)\n`).join("");
    const merged = sliceUtf8(patch + delNotes, MAX_DIFF_BYTES);
    patch = merged.text;
    patchTruncated = patchTruncated || merged.truncated;
  }

  const fencedResult = buildBoundedFencedDiff(patch, MAX_DIFF_BYTES);
  patchTruncated = patchTruncated || fencedResult.truncated;

  const freshList = list(fresh, 25_000);
  const existingList = list(existing, 15_000);
  const anyTruncated = patchTruncated || freshList.truncated || existingList.truncated;
  const totalOmitted = omittedSet.size + omittedHardlinks;
  const diffBody = fencedResult.fenced
    ? fencedResult.fenced
    : unbornPartial
      ? "(comparação de não-rastreados em UNBORN suspensa porque a baseline excedeu o limite seguro; revise os arquivos diretamente)"
      : files.length > 0 || fresh.length > 0 || modifiedPreExisting.length > 0 || deletedPreExisting.length > 0
        ? "(conteúdo omitido por limite ou filtro de segurança; consulte a lista de arquivos)"
        : unbornOversized.length > 0
          ? "(arquivos acima de 16 MiB não podem ser verificados automaticamente por hash; revise-os diretamente)"
          : "(nenhuma alteração rastreada em relação à base)";

  return [
    "## Resumo do Diff",
    [
      `VCS: git · branch=${branch} · BASE=${base} · HEAD=${head}`,
      `Rastreados alterados: ${files.length} · Novos não rastreados: ${fresh.length}${modifiedPreExisting.length ? ` · Pré-existentes alterados: ${modifiedPreExisting.length}` : ""}${deletedPreExisting.length ? ` · Pré-existentes removidos: ${deletedPreExisting.length}` : ""}${unbornOversized.length ? ` · Grandes (>16 MiB, não verificáveis por hash): ${unbornOversized.length}` : ""} · Omitidos: ${totalOmitted}${anyTruncated ? " · DIFF_TRUNCADO=sim" : ""}`,
    ].join("\n"),
    "## Diff Completo", diffBody,
    "## Arquivos Novos", unbornPartial ? "(indisponível com inventário UNBORN parcial)" : freshList.text,
    "### Pré-existentes", unbornPartial ? "(indisponível com inventário UNBORN parcial)" : existingList.text,
    "## Arquivos Omitidos", formatOmittedNotice(totalOmitted),
  ].join("\n\n");
}

try {
  const raw = collect(JSON.parse(readFileSync(0, "utf8").trim() || "{}"), process.argv[2] === "baseline");
  console.log(sliceUtf8(raw, MAX_OUTPUT_BYTES).text);
} catch (error) {
  console.error("Falha ao coletar evidência:", error.message);
  process.exitCode = 1;
}
