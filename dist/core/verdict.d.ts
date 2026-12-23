export declare const RESERVED_TRANSITION_TARGETS: Set<string>;
export type ReservedTransitionTarget = "next" | "gate" | "block" | "fail" | "complete";
/**
 * Remove linhas dentro de blocos cercados (``` ou ~~~) e citações Markdown (>),
 * evitando que exemplos, trechos de código ou textos citados disparem falsos
 * positivos de STATUS ou veredito. Uma linha sem ">" que continua o parágrafo de uma citação é
 * mantida: aqui ela só serve para descrever um erro.
 */
export declare function stripNonDirectiveLines(text: string): string[];
/**
 * Extrai o último marcador legado `STATUS: PASS` ou `STATUS: FAIL` em linha própria,
 * ignorando blocos de código cercados e citações Markdown. Se o texto admite mais de uma leitura
 * (cercas ou continuação de uma citação), FAIL em qualquer uma prevalece.
 */
export declare function extractLegacyStatus(text: string): "PASS" | "FAIL" | undefined;
export interface ExtractedVerdict {
    raw: string;
    matched?: string;
}
/** Marcadores de todas as leituras do texto, em minúsculas, mesmo quando elas divergem e nenhum é aceito. */
export declare function possibleVerdicts(text: string, field?: string): Set<string>;
/**
 * Extrai o último marcador `<FIELD>: <valor>` em linha própria fora de blocos de
 * código cercados e citações Markdown. Quando `allowedValues` é informado, resolve
 * a chave canônica de forma insensível a maiúsculas/minúsculas. Se o texto admite
 * leituras com vereditos diferentes, nenhum é aceito.
 *
 * Uma linha logo abaixo de uma citação, sem ">", ainda faz parte dela em CommonMark, mas o autor
 * pode tê-la escrito como veredito. Sozinha ela não vale, e também não pode contradizer o aceito.
 */
export declare function extractStageVerdict(text: string, field?: string, allowedValues?: readonly string[]): ExtractedVerdict | undefined;
/**
 * Escolhe o veredito padrão para execuções simuladas (--mock), priorizando o
 * primeiro destino que avança ou conclui o workflow ("next" / "complete"), depois
 * "gate", e por fim a primeira chave declarada.
 */
export declare function chooseDefaultMockVerdict(on: Record<string, string>): string;
