/**
 * Prepara textos de permissão para tela, eventos e histórico.
 * `kind: "command"` nunca oculta algo que o shell possa executar ou expandir.
 * `kind: "text"` serve a caminhos, URLs e descrições, que não são executados.
 */
export declare function sanitizePermissionText(text: string, redact?: (value: string) => string, kind?: "command" | "text"): string;
