import { stripVTControlCharacters } from "node:util";

export const TERMINAL_BELL = "\x07";

export function isTerminalBellEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.DEVX_NO_BELL === "1" || env.DEVX_NO_BELL === "true") return false;
  if (env.CI && !["0", "false"].includes(env.CI)) return false;
  return true;
}

/**
 * Formata uma sequência OSC 0 (`ESC ] 0 ; <título> BEL`) segura para atualizar o título
 * da aba/janela do terminal, removendo caracteres de controle que possam injetar sequências ANSI.
 */
export function formatOscWindowTitle(title: string): string {
  const safe = stripVTControlCharacters(title)
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return `\x1b]0;${safe}\x07`;
}

export function writeTerminalBell(
  stdout: Pick<NodeJS.WriteStream, "isTTY" | "write"> = process.stdout,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!stdout.isTTY || !isTerminalBellEnabled(env)) return false;
  try {
    stdout.write(TERMINAL_BELL);
    return true;
  } catch {
    return false;
  }
}

export function writeTerminalTitle(
  title: string,
  stdout: Pick<NodeJS.WriteStream, "isTTY" | "write"> = process.stdout,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!stdout.isTTY || !isTerminalBellEnabled(env)) return false;
  try {
    stdout.write(formatOscWindowTitle(title));
    return true;
  } catch {
    return false;
  }
}
