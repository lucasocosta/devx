/**
 * Compila padrões extras de redação de forma segura:
 * - clona cada RegExp sem compartilhar estado `lastIndex` e sem flag sticky (`y`);
 * - garante flag `g` e proteção contra match de comprimento zero (evita loop infinito).
 */
export declare function compileExtraRedactPatterns(patterns?: readonly RegExp[]): RegExp[];
/** Mascara formatos reconhecíveis de credenciais antes de gravar histórico ou cassettes. */
export declare function redactSecrets(text: string): string;
/** Mascara credenciais padrão e padrões extras (ex.: `GovernancePolicy.extraRedactPatterns`). */
export declare function redactSecretsWithPatterns(text: string, extraPatterns?: readonly RegExp[]): string;
/** Campos mantidos como estão: `true` preserva a string e "*" vale para itens de listas e mapas. */
export interface KeepFields {
    [field: string]: true | KeepFields;
}
/**
 * Produz uma cópia JSON com todas as strings ocultadas, inclusive dentro de listas de respostas.
 * `keep` indica, pela posição no documento, campos estruturais que não podem mudar.
 */
export declare function redactSecretsInPayload<T>(data: T, keep?: KeepFields, extraPatterns?: readonly RegExp[], redactText?: (text: string) => string): T;
