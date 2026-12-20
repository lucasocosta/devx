/** Mascara formatos reconhecíveis de credenciais antes de gravar histórico ou cassettes. */
export declare function redactSecrets(text: string): string;
/** Produz uma cópia JSON, incluindo strings dentro de listas de respostas. */
export declare function redactSecretsInPayload<T>(data: T): T;
