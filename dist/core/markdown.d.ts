/**
 * Linhas fora de blocos cercados, pelas regras de CommonMark. A info string de uma cerca de
 * crases não contém crases: uma linha como "```npm test```" é código inline e não abre bloco.
 * A cerca aberta na linha de um item de lista ("- ```bash") termina, no máximo, com o item.
 */
export declare function linesOutsideFences(text: string): string[];
