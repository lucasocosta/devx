export const RESERVED_TRANSITION_TARGETS = new Set([
  "next",
  "gate",
  "fail",
  "complete",
]);

export type ReservedTransitionTarget = "next" | "gate" | "fail" | "complete";

/**
 * Remove linhas dentro de blocos cercados (``` ou ~~~) e citações Markdown (>),
 * evitando que exemplos, trechos de código ou textos citados disparem falsos
 * positivos de STATUS ou veredito.
 */
export function stripNonDirectiveLines(text: string): string[] {
  const result: string[] = [];
  let fenceChar: "`" | "~" | null = null;
  let fenceLength = 0;

  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    const fenceMatch = rawLine.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      const rest = fenceMatch[2]!.trim();
      const ch = marker[0] as "`" | "~";
      if (!fenceChar) {
        fenceChar = ch;
        fenceLength = marker.length;
        continue;
      }
      if (ch === fenceChar && marker.length >= fenceLength && rest === "") {
        fenceChar = null;
        fenceLength = 0;
        continue;
      }
    }
    if (fenceChar) continue;
    if (/^\s*>/.test(rawLine)) continue;
    if (trimmed && !/^(?: {4}| {0,3}\t)/.test(rawLine)) {
      result.push(trimmed);
    }
  }

  return result;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function unwrapSimpleMarkdown(line: string): string {
  let current = line.trim();
  // Remove marcadores simples de lista (ex.: "- **STATUS: PASS**") ou ênfase envolvente
  current = current.replace(/^[-*]\s+/, "").trim();
  while (
    (current.startsWith("**") && current.endsWith("**") && current.length > 4) ||
    (current.startsWith("__") && current.endsWith("__") && current.length > 4)
  ) {
    current = current.slice(2, -2).trim();
  }
  return current.replace(/^(\*\*|__)([a-zA-Z][a-zA-Z0-9_-]*:)\1/, "$2");
}

/**
 * Extrai o último marcador legado `STATUS: PASS` ou `STATUS: FAIL` em linha própria,
 * ignorando blocos de código cercados e citações Markdown.
 */
export function extractLegacyStatus(text: string): "PASS" | "FAIL" | undefined {
  let found: "PASS" | "FAIL" | undefined;
  for (const line of stripNonDirectiveLines(text)) {
    const clean = unwrapSimpleMarkdown(line);
    const match = clean.match(
      /^(?:\*\*|__)?STATUS(?:\*\*|__)?\s*:\s*(?:\*\*|__)?(PASS|FAIL)(?:\*\*|__)?(?:\s*(?:[-–—:(].*)?)?$/i,
    );
    if (match) {
      found = match[1]!.toUpperCase() as "PASS" | "FAIL";
    }
  }
  return found;
}

export interface ExtractedVerdict {
  raw: string;
  matched?: string;
}

/**
 * Extrai o último marcador `<FIELD>: <valor>` em linha própria fora de blocos de
 * código cercados e citações Markdown. Quando `allowedValues` é informado, resolve
 * a chave canônica de forma insensível a maiúsculas/minúsculas.
 */
export function extractStageVerdict(
  text: string,
  field = "VERDICT",
  allowedValues?: readonly string[],
): ExtractedVerdict | undefined {
  const escapedField = escapeRegExp(field.trim());
  const pattern = new RegExp(
    `^(?:\\*\\*|__)?${escapedField}(?:\\*\\*|__)?\\s*:\\s*(?:(\\*\\*|__))?([a-zA-Z0-9][a-zA-Z0-9_-]*?)\\1$`,
    "i",
  );
  let lastRaw: string | undefined;
  for (const line of stripNonDirectiveLines(text)) {
    const clean = unwrapSimpleMarkdown(line);
    const match = clean.match(pattern);
    if (match) {
      lastRaw = match[2]!;
    }
  }
  if (!lastRaw) return undefined;
  if (!allowedValues || allowedValues.length === 0) {
    return { raw: lastRaw, matched: lastRaw.toLowerCase() };
  }
  const lower = lastRaw.toLowerCase();
  const canonical = allowedValues.find((candidate) => candidate.toLowerCase() === lower);
  return { raw: lastRaw, matched: canonical };
}

/**
 * Escolhe o veredito padrão para execuções simuladas (--mock), priorizando o
 * primeiro destino que avança ou conclui o workflow ("next" / "complete"), depois
 * "gate", e por fim a primeira chave declarada.
 */
export function chooseDefaultMockVerdict(on: Record<string, string>): string {
  const entries = Object.entries(on).map(([key, target]) => [key, target.trim()] as const);
  const advancing = entries.find(([, target]) => target === "next" || target === "complete");
  if (advancing) return advancing[0];
  const gated = entries.find(([, target]) => target === "gate");
  if (gated) return gated[0];
  return entries[0]![0];
}
