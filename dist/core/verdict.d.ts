export declare const RESERVED_TRANSITION_TARGETS: Set<string>;
export type ReservedTransitionTarget = "next" | "gate" | "fail" | "complete";
/**
 * Remove linhas dentro de blocos cercados (``` ou ~~~) e citações Markdown (>),
 * evitando que exemplos, trechos de código ou textos citados disparem falsos
 * positivos de STATUS ou veredito.
 */
export declare function stripNonDirectiveLines(text: string): string[];
/**
 * Extrai o último marcador legado `STATUS: PASS` ou `STATUS: FAIL` em linha própria,
 * ignorando blocos de código cercados e citações Markdown. Se as cercas admitem mais de uma
 * leitura, FAIL em qualquer uma prevalece.
 */
export declare function extractLegacyStatus(text: string): "PASS" | "FAIL" | undefined;
export interface ExtractedVerdict {
    raw: string;
    matched?: string;
}
/**
 * Extrai o último marcador `<FIELD>: <valor>` em linha própria fora de blocos de
 * código cercados e citações Markdown. Quando `allowedValues` é informado, resolve
 * a chave canônica de forma insensível a maiúsculas/minúsculas. Se as cercas admitem
 * leituras com vereditos diferentes, nenhum é aceito.
 */
export declare function extractStageVerdict(text: string, field?: string, allowedValues?: readonly string[]): ExtractedVerdict | undefined;
/**
 * Escolhe o veredito padrão para execuções simuladas (--mock), priorizando o
 * primeiro destino que avança ou conclui o workflow ("next" / "complete"), depois
 * "gate", e por fim a primeira chave declarada.
 */
export declare function chooseDefaultMockVerdict(on: Record<string, string>): string;
