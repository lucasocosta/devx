export interface ForEachItem {
    id: string;
    title?: string;
    dependsOn: string[];
    /** Representação bruta do item original (string ou objeto). */
    raw: unknown;
    /** Conteúdo textual estruturado entregue ao sub-workflow em {{artifacts.item}}. */
    serialized: string;
}
export interface ForEachItemOutput {
    id: string;
    title?: string;
    value: string;
}
export declare function sha256Hex(value: string): string;
/** Forma em que o histórico guarda o texto, estável mesmo quando a ocultação de segredos é reaplicada. */
export declare function persistedText(text: string, redact?: (text: string) => string): string;
/** Hash dos exports de um item na forma persistida, para conferir igual em memória e após a leitura do histórico. */
export declare function hashItemExports(exports: Record<string, string>, redact?: (text: string) => string): string;
/**
 * Chave do checkpoint de um lote, sem as tentativas das etapas chamadoras, que
 * recomeçam em 1 na retomada (`entrega#2/fluxo/lote` → `entrega/fluxo/lote`).
 */
export declare function forEachCheckpointKey(callPath: string): string;
/**
 * Faz o parse estrito, valida unicidade/segurança de IDs, limites e dependências,
 * e retorna os itens em ordenação topológica estável (preservando a ordem original
 * sempre que múltiplos itens estão prontos simultaneamente).
 */
export declare function parseAndOrderForEachItems(rawText: string, options: {
    artifactKey: string;
    maxItems: number;
}): ForEachItem[];
/**
 * Agrega as saídas de cada item concluído de forma determinística.
 * Se `asJson` for true (ex.: saída .json), emite array JSON [{ id, title?, value }];
 * caso contrário, emite Markdown estruturado com cabeçalhos por item.
 */
export declare function aggregateForEachOutputs(entries: readonly ForEachItemOutput[], options?: {
    asJson?: boolean;
}): string;
export declare function formatCompletedItemsSummary(entries: readonly {
    id: string;
    title?: string;
}[]): string;
/**
 * Calcula o fingerprint estável de um lote for_each (independente de runId) para
 * reaproveitamento seguro de itens concluídos na retomada.
 */
export declare function computeForEachFingerprint(params: {
    stageId: string;
    childWorkflowId: string;
    childWorkflowSignature: string;
    items: readonly ForEachItem[];
    parentInputs: Record<string, string>;
}): string;
