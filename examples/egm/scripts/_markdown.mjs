import { constants, lstatSync, openSync, closeSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

const NOFOLLOW = constants.O_NOFOLLOW ?? 0;

export function getWorkspaceRoot() {
  return realpathSync(process.cwd());
}

export function assertNoSymlinkComponents(root, relPath) {
  if (typeof relPath !== "string" || !relPath || relPath.includes("\0") || isAbsolute(relPath) || relPath.includes("\\")) {
    throw new Error(`Caminho relativo inválido: "${String(relPath)}".`);
  }
  const parts = relPath.split("/").filter(Boolean);
  if (parts.length === 0 || parts.some((p) => p === "." || p === "..")) {
    throw new Error(`Caminho relativo inseguro: "${relPath}".`);
  }
  let current = root;
  for (const part of parts) {
    current = resolve(current, part);
    const st = lstatSync(current);
    if (st.isSymbolicLink()) {
      throw new Error(`Link simbólico recusado em "${relPath}".`);
    }
  }
  const resolved = realpathSync(current);
  const rel = relative(root, resolved);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`Caminho fora do projeto: "${relPath}".`);
  }
  return resolved;
}

export function readArtifactSafe(payload, key) {
  const inline = payload.artifacts?.[key];
  if (typeof inline === "string" && inline.trim()) return inline;
  const name = payload.artifactPaths?.[key];
  if (typeof name !== "string" || !name.trim()) return "";
  const root = getWorkspaceRoot();
  const target = assertNoSymlinkComponents(root, name.trim());
  const fd = openSync(target, constants.O_RDONLY | NOFOLLOW);
  try {
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

export function normalizeNewlines(text) {
  return String(text ?? "").replace(/\r\n?/g, "\n");
}

function parseFenceOpen(line) {
  const m = line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/);
  if (!m) return null;
  const marker = m[1];
  const info = m[2].trim();
  // CommonMark: backtick info strings cannot contain backticks
  if (marker[0] === "`" && info.includes("`")) return null;
  return { char: marker[0], len: marker.length, lang: info.split(/\s+/)[0] || "" };
}

function isFenceClose(line, fence) {
  const m = line.match(/^\s{0,3}(`{3,}|~{3,})\s*$/);
  if (!m) return false;
  return m[1][0] === fence.char && m[1].length >= fence.len;
}

export function extractFencedBlocks(text) {
  const lines = normalizeNewlines(text).split("\n");
  const blocks = [];
  let fence = null;
  let body = [];
  for (const line of lines) {
    if (!fence) {
      const opened = parseFenceOpen(line);
      if (opened) {
        fence = opened;
        body = [];
      }
      continue;
    }
    if (isFenceClose(line, fence)) {
      blocks.push({ lang: fence.lang.toLowerCase(), body: body.join("\n") });
      fence = null;
      body = [];
    } else {
      body.push(line);
    }
  }
  if (fence) {
    blocks.push({ lang: fence.lang.toLowerCase(), body: body.join("\n") });
  }
  return blocks;
}

export function stripFencesAndQuotes(text) {
  const lines = normalizeNewlines(text).split("\n");
  const out = [];
  let fence = null;
  for (const line of lines) {
    if (!fence) {
      const opened = parseFenceOpen(line);
      if (opened) {
        fence = opened;
        continue;
      }
      if (/^\s{0,3}>/.test(line)) continue;
      out.push(line);
    } else if (isFenceClose(line, fence)) {
      fence = null;
    }
  }
  return out.join("\n");
}

function normalizeHeading(value) {
  return String(value ?? "")
    .trim()
    .replace(/\s+#+\s*$/, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

export function listH2Headings(text) {
  const lines = normalizeNewlines(text).split("\n");
  const headings = [];
  let fence = null;
  for (const line of lines) {
    if (!fence) {
      const opened = parseFenceOpen(line);
      if (opened) {
        fence = opened;
        continue;
      }
      const m = line.match(/^##\s+(.+?)\s*$/);
      if (m) headings.push(m[1].replace(/\s+#+\s*$/, "").trim());
    } else if (isFenceClose(line, fence)) {
      fence = null;
    }
  }
  return headings;
}

export function countSectionsByH2(text, candidateHeadings) {
  const targets = (Array.isArray(candidateHeadings) ? candidateHeadings : [candidateHeadings]).map(normalizeHeading);
  const lines = normalizeNewlines(text).split("\n");
  let fence = null;
  let count = 0;
  for (const line of lines) {
    if (!fence) {
      const opened = parseFenceOpen(line);
      if (opened) {
        fence = opened;
        continue;
      }
      if (/^\s*>/.test(line)) continue;
      const m = line.match(/^ {0,3}##\s+(.+?)\s*$/);
      if (m && targets.includes(normalizeHeading(m[1]))) {
        count += 1;
      }
    } else if (isFenceClose(line, fence)) {
      fence = null;
    }
  }
  return count;
}

/**
 * Extracts full multi-line body of a level-2 Markdown section (`## Heading`),
 * safely ignoring headings inside fenced code blocks and reading until the next
 * `## ` heading or physical EOF.
 */
export function extractSectionByH2(text, candidateHeadings) {
  const targets = (Array.isArray(candidateHeadings) ? candidateHeadings : [candidateHeadings]).map(normalizeHeading);
  const lines = normalizeNewlines(text).split("\n");
  let fence = null;
  let capturing = false;
  const collected = [];

  for (const line of lines) {
    if (!fence) {
      const opened = parseFenceOpen(line);
      if (opened) {
        fence = opened;
        if (capturing) collected.push(line);
        continue;
      }
      const m = line.match(/^ {0,3}##\s+(.+?)\s*$/);
      if (m) {
        const normalized = normalizeHeading(m[1]);
        if (capturing) break;
        if (targets.includes(normalized)) {
          capturing = true;
        }
        continue;
      }
      if (capturing) collected.push(line);
    } else {
      if (capturing) collected.push(line);
      if (isFenceClose(line, fence)) {
        fence = null;
      }
    }
  }

  return collected.join("\n").trim();
}

/**
 * Slices a string to at most `maxBytes` UTF-8 bytes without splitting multi-byte
 * code points (no U+FFFD replacement characters).
 */
export function safeSliceUtf8(text, maxBytes) {
  const str = String(text ?? "");
  const buf = Buffer.from(str, "utf8");
  if (buf.length <= maxBytes) return { text: str, truncated: false };
  let end = Math.max(0, maxBytes);
  // Walk back past UTF-8 continuation bytes (10xxxxxx)
  while (end > 0 && (buf[end] & 0xc0) === 0x80) {
    end -= 1;
  }
  // If we landed on a multi-byte start byte whose full sequence exceeds maxBytes, step back once more
  if (end > 0 && end < buf.length) {
    const lead = buf[end];
    let seqLen = 1;
    if ((lead & 0xe0) === 0xc0) seqLen = 2;
    else if ((lead & 0xf0) === 0xe0) seqLen = 3;
    else if ((lead & 0xf8) === 0xf0) seqLen = 4;
    if (end + seqLen > maxBytes) {
      // end is the start of the incomplete sequence; excluding buf[end..] leaves valid UTF-8
    }
  }
  return { text: buf.subarray(0, end).toString("utf8"), truncated: true };
}

export function normalizeSeverity(raw) {
  const v = String(raw ?? "").trim().toLowerCase();
  if (v === "blocker") return "Blocker";
  if (v === "major") return "Major";
  if (v === "nit") return "Nit";
  return null;
}

const EXPLICIT_NONE_RE =
  /^(?:[-*]\s+)?(?:\*\*)?(?:nenhum(?:\s+achado(?:\s+(?:bloqueante|relevante|de\s+compreensão|estruturado))?(?:\s+(?:ou\s+relevante|registrado|encontrado|identificado))?)?|nenhuma(?:\s+(?:falsa\s+concessão|contradição|falha|lacuna|pendência|divergência)(?:\s+(?:detectada|encontrada|identificada|registrada))?)?|sem\s+achados?(?:\s+(?:bloqueantes|relevantes))?|none|no\s+(?:findings|issues|additional\s+findings)|n\/a|\(nenhum\))\.?(?:\*\*)?$/iu;

const STRUCTURED_FINDING_RE =
  /^\s*(?:[-*]|\d+\.)\s+(?:[🔴🟡🟢]\s*)?(?:\*\*)?\[(Blocker|Major|Nit)\](?:\*\*)?\s*\(([^)]+)\)\s*(?::|—|--|-)\s*(.+)$/iu;

/**
 * Parses `## Achados` strictly:
 * - Accepts well-formed `- [Blocker|Major|Nit] (<escopo/citação>): <descrição>` bullets.
 * - Accepts explicit absence declarations when no findings are present.
 * - Flags ANY malformed finding line (e.g., missing scope parentheses, empty description,
 *   unstructured prose/bullets, or mixing findings with explicit-none) in `malformedLines`
 *   so no Blocker/Major can be silently dropped.
 */
export function parseLensFindingsStrict(text) {
  const clean = stripFencesAndQuotes(text);
  const findings = [];
  const malformedLines = [];
  let explicitNone = false;

  for (const rawLine of clean.split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/^#{3,6}\s+/.test(trimmed) || /^---+$/.test(trimmed) || /^\*\([^)]+\)\*$/.test(trimmed)) {
      continue;
    }
    if (EXPLICIT_NONE_RE.test(trimmed)) {
      explicitNone = true;
      continue;
    }
    const m = trimmed.match(STRUCTURED_FINDING_RE);
    if (!m) {
      malformedLines.push(trimmed);
      continue;
    }
    const severity = normalizeSeverity(m[1]);
    const scope = (m[2] || "").replace(/\s+/g, " ").trim();
    const description = (m[3] || "").replace(/\s+/g, " ").trim();
    if (!severity || !scope || !description) {
      malformedLines.push(trimmed);
      continue;
    }
    if (/^(?:nenhum|nenhuma|none|n\/a|nenhum achado(?:\s+de\s+compreensão)?)\.?\s*$/i.test(description)) {
      malformedLines.push(trimmed);
      continue;
    }
    findings.push({ severity, scope, description });
  }

  if (explicitNone && findings.length > 0) {
    malformedLines.push("Declaração de ausência de achados misturada com achados estruturados.");
  }

  const missingDeclaration = findings.length === 0 && !explicitNone && malformedLines.length === 0;
  return { findings, explicitNone, malformedLines, missingDeclaration };
}

/**
 * Parses structured finding bullets outside fenced code blocks and blockquotes.
 */
export function parseStructuredFindings(text) {
  return parseLensFindingsStrict(text).findings;
}

export function escapeMarkdownCell(value) {
  return String(value ?? "")
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}
