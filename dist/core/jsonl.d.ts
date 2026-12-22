export interface JsonlLayout {
    /** Tipo da primeira linha. Identifica o arquivo. */
    kind: string;
    /** Listas e mapas da raiz gravados com um item por linha, nesta ordem. */
    fields: readonly string[];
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
export declare function encodeJsonl(doc: object, layout: JsonlLayout): string;
/** Lê o formato de `encodeJsonl` e recusa arquivos truncados, com linhas a mais ou fora do contrato. */
export declare function decodeJsonl(text: string, layout: JsonlLayout): unknown;
/** Diferencia o formato atual de um documento JSON legado pela primeira linha. */
export declare function isJsonl(text: string, layout: JsonlLayout): boolean;
/** Igualdade exigida antes de descartar ou substituir um documento legado. */
export declare function sameJsonDocument(a: unknown, b: unknown): boolean;
