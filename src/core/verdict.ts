import { fenceReadings } from "./markdown.js";

export const RESERVED_TRANSITION_TARGETS = new Set([
  "next",
  "gate",
  "block",
  "fail",
  "complete",
]);

export type ReservedTransitionTarget = "next" | "gate" | "block" | "fail" | "complete";

/**
 * Remove linhas dentro de blocos cercados (``` ou ~~~) e citações Markdown (>),
 * evitando que exemplos, trechos de código ou textos citados disparem falsos
 * positivos de STATUS ou veredito. Uma linha sem ">" que continua o parágrafo de uma citação é
 * mantida: aqui ela só serve para descrever um erro.
 */
export function stripNonDirectiveLines(text: string): string[] {
  return directiveLines(fenceReadings(text)[0]!.lines);
}

function directiveLines(lines: string[]): string[] {
  const result: string[] = [];
  for (const line of lines) {
    if (/^\s*>/.test(line)) continue;
    const trimmed = line.trim();
    if (trimmed && !/^(?: {4}| {0,3}\t)/.test(line)) {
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
 * ignorando blocos de código cercados e citações Markdown. Se o texto admite mais de uma leitura
 * (cercas ou continuação de uma citação), FAIL em qualquer uma prevalece.
 */
export function extractLegacyStatus(text: string): "PASS" | "FAIL" | undefined {
  const found = fenceReadings(text).flatMap(({ unquoted, lines }) => [unquoted, lines].map(lastLegacyStatus));
  return found.includes("FAIL") ? "FAIL" : found[0];
}

function lastLegacyStatus(lines: string[]): "PASS" | "FAIL" | undefined {
  let found: "PASS" | "FAIL" | undefined;
  for (const line of directiveLines(lines)) {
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

/** Lê o último marcador `<FIELD>: <valor>` de uma das leituras do texto. */
function markerReader(field: string): (lines: string[]) => string | undefined {
  const escapedField = escapeRegExp(field.trim());
  const pattern = new RegExp(
    `^(?:\\*\\*|__)?${escapedField}(?:\\*\\*|__)?\\s*:\\s*(?:(\\*\\*|__))?([a-zA-Z0-9][a-zA-Z0-9_-]*?)\\1$`,
    "i",
  );
  return (lines) => {
    let raw: string | undefined;
    for (const line of directiveLines(lines)) {
      const match = unwrapSimpleMarkdown(line).match(pattern);
      if (match) raw = match[2]!;
    }
    return raw;
  };
}

/** Marcadores de todas as leituras do texto, em minúsculas, mesmo quando elas divergem e nenhum é aceito. */
export function possibleVerdicts(text: string, field = "VERDICT"): Set<string> {
  const markers = fenceReadings(text).flatMap(({ unquoted, lines }) => [unquoted, lines]).map(markerReader(field));
  return new Set(markers.flatMap(marker => marker?.toLowerCase() ?? []));
}

/**
 * Extrai o último marcador `<FIELD>: <valor>` em linha própria fora de blocos de
 * código cercados e citações Markdown. Quando `allowedValues` é informado, resolve
 * a chave canônica de forma insensível a maiúsculas/minúsculas. Se o texto admite
 * leituras com vereditos diferentes, nenhum é aceito.
 *
 * Uma linha logo abaixo de uma citação, sem ">", ainda faz parte dela em CommonMark, mas o autor
 * pode tê-la escrito como veredito. Sozinha ela não vale, e também não pode contradizer o aceito.
 */
export function extractStageVerdict(
  text: string,
  field = "VERDICT",
  allowedValues?: readonly string[],
): ExtractedVerdict | undefined {
  const lastMarker = markerReader(field);
  const [strict, ...others] = fenceReadings(text);
  // Um fechamento sem o recuo do item abriria outro bloco até o fim e esconderia o veredito.
  const closed = strict!.open ? others.find(({ open }) => !open) : undefined;
  const lastRaw = lastMarker(strict!.unquoted) ?? (closed && lastMarker(closed.unquoted));
  if (!lastRaw) return undefined;
  // Outra leitura não conta se só ela deixa uma cerca aberta até o fim.
  const plausible = others.filter(({ open }) => strict!.open || !open);
  const differs = (marker?: string) => marker?.toLowerCase() !== lastRaw.toLowerCase();
  if (plausible.some(({ unquoted, lines }) => differs(lastMarker(unquoted)) || differs(lastMarker(lines)))) return undefined;
  if (differs(lastMarker(strict!.lines) ?? lastRaw)) return undefined;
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
