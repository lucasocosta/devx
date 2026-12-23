import { isDeepStrictEqual } from "node:util";

/** Versão do envelope JSON Lines, independente da versão dos dados que ele carrega. */
const JSONL_FORMAT = 1;

type Doc = Record<string, unknown>;

export interface JsonlLayout {
  /** Tipo da primeira linha. Identifica o arquivo. */
  kind: string;
  /** Listas e mapas da raiz gravados com um item por linha, nesta ordem. */
  fields: readonly string[];
}

function isDoc(value: unknown): value is Doc {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// `obj["__proto__"] = x` trocaria o protótipo em vez de criar a chave, ao contrário de JSON.parse.
function setOwn(target: Doc, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true });
}

// JSON permite estes separadores dentro de strings, mas alguns leitores de linhas os tratam como quebra.
function toLine(value: Doc): string {
  return JSON.stringify(value).replace(/[\u0085\u2028\u2029]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/**
 * Serializa um documento JSON como JSON Lines:
 *
 *   {"type":"<kind>","format":1,"data":{...documento com as listas e os mapas de `fields` vazios}}
 *   {"type":"<campo>","data":<item da lista>}
 *   {"type":"<campo>","key":"<chave>","data":<valor do mapa>}
 *   {"type":"end","lines":<total de linhas anteriores>}
 *
 * O documento deve conter apenas valores JSON (sem `undefined`). Nesse domínio,
 * `decodeJsonl(encodeJsonl(doc))` reproduz o documento, inclusive a ordem das chaves.
 */
export function encodeJsonl(doc: object, layout: JsonlLayout): string {
  const source = doc as Doc;
  const header: Doc = {};
  const items: string[] = [];
  for (const [name, value] of Object.entries(source)) {
    const split = layout.fields.includes(name) && typeof value === "object" && value !== null;
    setOwn(header, name, split ? (Array.isArray(value) ? [] : {}) : value);
  }
  for (const type of layout.fields) {
    const value = Object.hasOwn(source, type) ? source[type] : undefined;
    if (Array.isArray(value)) for (const data of value) items.push(toLine({ type, data }));
    else if (isDoc(value)) for (const [key, data] of Object.entries(value)) items.push(toLine({ type, key, data }));
  }
  const lines = [toLine({ type: layout.kind, format: JSONL_FORMAT, data: header }), ...items];
  return `${[...lines, toLine({ type: "end", lines: lines.length })].join("\n")}\n`;
}

/** Lê o formato de `encodeJsonl` e recusa arquivos truncados, com linhas a mais ou fora do contrato. */
export function decodeJsonl(text: string, layout: JsonlLayout): unknown {
  const rows = (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
  // A mensagem original de JSON.parse incluiria um trecho do conteúdo, que pode ser sensível.
  const fail = (index: number) => new Error(`JSON Lines inválido (${layout.kind}) na linha ${index + 1}.`);
  const parsed = rows.map((row, index) => {
    let value: unknown;
    try {
      value = JSON.parse(row);
    } catch {
      throw fail(index);
    }
    if (!isDoc(value)) throw fail(index);
    return value;
  });

  const last = parsed.length - 1;
  const [first] = parsed;
  if (first?.type !== layout.kind || first.format !== JSONL_FORMAT || !isDoc(first.data)) throw fail(0);
  if (last < 1 || parsed[last]!.type !== "end" || parsed[last]!.lines !== last) {
    throw new Error(`JSON Lines incompleto (${layout.kind}): marcador final ausente ou divergente.`);
  }

  const doc = first.data;
  // Itens no cabeçalho não entram na contagem do marcador final.
  for (const name of layout.fields) {
    const value = Object.hasOwn(doc, name) ? doc[name] : undefined;
    if (typeof value === "object" && value !== null && Object.keys(value).length) throw fail(0);
  }
  for (let index = 1; index < last; index++) {
    const { type, key, data } = parsed[index]!;
    const target = typeof type === "string" && layout.fields.includes(type) && Object.hasOwn(doc, type)
      ? doc[type] : undefined;
    if (data === undefined) throw fail(index);
    if (Array.isArray(target) && key === undefined) target.push(data);
    else if (isDoc(target) && typeof key === "string" && !Object.hasOwn(target, key)) setOwn(target, key, data);
    else throw fail(index);
  }
  return doc;
}

/** Diferencia o formato atual de um documento JSON legado pela primeira linha. */
export function isJsonl(text: string, layout: JsonlLayout): boolean {
  const end = text.indexOf("\n");
  try {
    const first: unknown = JSON.parse(end < 0 ? text : text.slice(0, end));
    return isDoc(first) && first.type === layout.kind && first.format !== undefined;
  } catch {
    return false;
  }
}

/** Igualdade exigida antes de descartar ou substituir um documento legado. */
export function sameJsonDocument(a: unknown, b: unknown): boolean {
  return isDeepStrictEqual(a, b) && JSON.stringify(a) === JSON.stringify(b);
}
