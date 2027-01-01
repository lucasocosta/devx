import { type ChildProcess, type SpawnOptions } from "node:child_process";
export declare const TERMINAL_BELL = "\u0007";
export type TerminalTaskbarState = "clear" | "error" | "indeterminate" | "paused";
type SpawnFn = (command: string, args: readonly string[], options: SpawnOptions) => Pick<ChildProcess, "once" | "kill" | "unref">;
export declare function isTerminalBellEnabled(env?: NodeJS.ProcessEnv): boolean;
/**
 * Resolve o caminho absoluto confiável do Windows PowerShell em `%SystemRoot%\System32\...`
 * para nunca depender de busca no diretório de trabalho atual (CWD) ou PATH no Windows.
 */
export declare function resolveTrustedWindowsPowerShellPath(env?: NodeJS.ProcessEnv): string;
/**
 * Formata uma sequência OSC 0 (`ESC ] 0 ; <título> BEL`) segura para atualizar o título
 * da aba/janela do terminal, removendo caracteres de controle que possam injetar sequências ANSI.
 */
export declare function formatOscWindowTitle(title: string): string;
/**
 * Formata sequência OSC 9;4 (ConEmu / Windows Terminal / WezTerm / Ghostty / Konsole)
 * para acender ou limpar o indicador de atenção no ícone da barra de tarefas do Windows.
 */
export declare function formatOscTaskbarState(state: TerminalTaskbarState): string;
export declare function writeTerminalBell(stdout?: Pick<NodeJS.WriteStream, "isTTY" | "write">, env?: NodeJS.ProcessEnv): boolean;
export declare function writeTerminalTitle(title: string, stdout?: Pick<NodeJS.WriteStream, "isTTY" | "write">, env?: NodeJS.ProcessEnv): boolean;
export declare function writeTerminalTaskbarState(state: TerminalTaskbarState, stdout?: Pick<NodeJS.WriteStream, "isTTY" | "write">, env?: NodeJS.ProcessEnv): boolean;
export declare function clearTerminalTaskbarStateIfActive(stdout?: Pick<NodeJS.WriteStream, "isTTY" | "write">, env?: NodeJS.ProcessEnv): boolean;
/**
 * No Windows nativo (`win32`), chama `user32.dll::FlashWindowEx(FLASHW_ALL | FLASHW_TIMERNOFG)`
 * na janela do terminal/editor pai via PowerShell por caminho absoluto confiável.
 * Assíncrono, não bloqueante, coalescido (single-flight) e silencioso se indisponível.
 */
export declare function flashWindowsTaskbar(active: boolean, options?: {
    stdout?: Pick<NodeJS.WriteStream, "isTTY">;
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    pid?: number;
    spawnFn?: SpawnFn;
}): boolean;
/**
 * Inicia alerta piscante no terminal (BEL único + título OSC 0 + barra de tarefas OSC 9;4 + FlashWindowEx)
 * para prompts interativos fora da TUI (`devx run --no-tui`), garantindo limpeza inclusive em `process.exit`.
 */
export declare function startCliPromptAttention(label: string, baseTitle: string, stdout?: Pick<NodeJS.WriteStream, "isTTY" | "write">, env?: NodeJS.ProcessEnv): () => void;
export {};
