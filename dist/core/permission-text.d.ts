/** Forma típica de credencial, que não se confunde com um programa, caminho ou palavra. */
export declare function looksLikeCredential(value: string): boolean;
/** Um pipeline pode executar só um dos campos de "a:b:c": cada um precisa ter forma de credencial para ser oculto. */
export declare function maskParts(run: string): string;
/**
 * Prepara textos de permissão para tela, eventos e histórico.
 * `kind: "command"` nunca oculta algo que o shell possa executar ou expandir.
 * `kind: "text"` serve a caminhos, URLs e descrições, que não são executados.
 */
export declare function sanitizePermissionText(text: string, redact?: (value: string) => string, kind?: "command" | "text"): string;
