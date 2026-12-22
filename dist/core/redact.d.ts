/** Mascara formatos reconhecíveis de credenciais antes de gravar histórico ou cassettes. */
export declare function redactSecrets(text: string): string;
/** Campos mantidos como estão: `true` preserva a string e "*" vale para itens de listas e mapas. */
export interface KeepFields {
    [field: string]: true | KeepFields;
}
/**
 * Produz uma cópia JSON com todas as strings ocultadas, inclusive dentro de listas de respostas.
 * `keep` indica, pela posição no documento, campos estruturais que não podem mudar.
 */
export declare function redactSecretsInPayload<T>(data: T, keep?: KeepFields): T;
