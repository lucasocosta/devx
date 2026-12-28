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
      const m = line.match(/^##\s+(.+?)\s*$/);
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

/**
 * Parses structured finding bullets outside fenced code blocks and blockquotes:
 *   - [Blocker] (Escopo): Descrição
 *   - **[Major]** (Escopo): Descrição
 *   - 🔴 [Blocker] (Escopo) — Descrição
 * Deliberately ignores prose such as "Nenhum Blocker encontrado."
 */
export function parseStructuredFindings(text) {
  const clean = stripFencesAndQuotes(text);
  const findings = [];
  const lineRe =
    /^\s*(?:[-*]|\d+\.)\s+(?:[🔴🟡🟢]\s*)?(?:\*\*)?\[(Blocker|Major|Nit)\](?:\*\*)?\s*(?:\(([^)]+)\)\s*(?::|—|--|-)?\s*|(?::|—|--)\s*)(.+)$/iu;

  for (const rawLine of clean.split("\n")) {
    const m = rawLine.match(lineRe);
    if (!m) continue;
    const severity = normalizeSeverity(m[1]);
    if (!severity) continue;
    const scope = (m[2] || "Geral").replace(/\s+/g, " ").trim();
    const description = m[3].replace(/\s+/g, " ").trim();
    if (!description) continue;
    // Ignora apenas placeholders literalmente vazios (NUNCA frases reais como "Nenhuma proteção contra...")
    if (/^(?:nenhum|nenhuma|none|n\/a|nenhum achado(?:\s+de\s+compreensão)?)\.?\s*$/i.test(description)) continue;
    findings.push({ severity, scope, description });
  }
  return findings;
}

export function escapeMarkdownCell(value) {
  return String(value ?? "")
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}
