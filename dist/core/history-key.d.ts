/**
 * Chave local que permite reconhecer, em outra execução, um texto com segredos sem gravar nada que ajude a
 * adivinhá-los. Fica fora da pasta do histórico. Se não puder ser guardada, vale só para este processo.
 */
export declare function loadHistoryKey(homeDir?: string): Promise<Buffer>;
export declare function keyedDigest(key: Buffer, name: string, text: string): string;
