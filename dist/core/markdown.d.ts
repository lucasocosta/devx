export interface FenceReading {
    /** Linhas fora de blocos cercados. */
    lines: string[];
    /** `lines` sem as que continuam o parágrafo de uma citação, mesmo não começando por ">". */
    unquoted: string[];
    /** Uma cerca ficou aberta até o fim do texto. */
    open: boolean;
    /** `lines` inclui o conteúdo de cercas sem fechamento. */
    unclosed?: boolean;
}
/**
 * Leituras possíveis das cercas do texto; a primeira é a de CommonMark. As outras cobrem erros
 * comuns em listas, para que um marcador de falha não suma sem aviso:
 * - Um item termina com a cerca aberta e outra cerca aparece depois. Ela abre um bloco novo, mas
 *   o autor pode ter escrito o conteúdo ou o fechamento do bloco anterior sem recuo.
 * - Nenhum marcador encerra a cerca, e o texto depois dela pode não ser código.
 */
export declare function fenceReadings(text: string): FenceReading[];
