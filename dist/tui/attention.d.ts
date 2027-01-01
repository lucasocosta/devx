export declare const TERMINAL_BELL = "\u0007";
export declare function isTerminalBellEnabled(env?: NodeJS.ProcessEnv): boolean;
/**
 * Formata uma sequência OSC 0 (`ESC ] 0 ; <título> BEL`) segura para atualizar o título
 * da aba/janela do terminal, removendo caracteres de controle que possam injetar sequências ANSI.
 */
export declare function formatOscWindowTitle(title: string): string;
export declare function writeTerminalBell(stdout?: Pick<NodeJS.WriteStream, "isTTY" | "write">, env?: NodeJS.ProcessEnv): boolean;
export declare function writeTerminalTitle(title: string, stdout?: Pick<NodeJS.WriteStream, "isTTY" | "write">, env?: NodeJS.ProcessEnv): boolean;
