import { readFile, realpath } from "node:fs/promises";
import { parse as parseTomlRaw } from "smol-toml";
import { z } from "zod";

export class TomlValidationError extends Error {
  readonly filePath?: string;
  readonly issues: string[];

  constructor(message: string, issues: string[] = [], filePath?: string) {
    super(message);
    this.name = "TomlValidationError";
    this.filePath = filePath;
    this.issues = issues;
  }
}

export function parseTomlString<T>(
  content: string,
  schema: z.ZodType<T>,
  filePath?: string,
): T {
  let raw: unknown;
  try {
    raw = parseTomlRaw(content);
  } catch (err) {
    // O erro do analisador inclui linhas do arquivo, que podem conter credenciais.
    const { line, column } = err as { line?: number; column?: number };
    const detail = line && column ? `linha ${line}, coluna ${column}` : "verifique a sintaxe";
    throw new TomlValidationError(
      `Sintaxe TOML inválida${filePath ? ` em ${filePath}` : ""}: ${detail}`,
      [detail],
      filePath,
    );
  }

  const parsed = schema.safeParse(raw, { error: z.locales.pt().localeError });
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => {
      const loc = issue.path.length > 0 ? issue.path.join(".") : "<raiz>";
      return `${loc}: ${issue.message}`;
    });
    throw new TomlValidationError(
      `Erro de validação${filePath ? ` em ${filePath}` : ""}:\n  - ${issues.join("\n  - ")}`,
      issues,
      filePath,
    );
  }

  return parsed.data;
}

export async function parseTomlFile<T>(
  filePath: string,
  schema: z.ZodType<T>,
): Promise<T> {
  const content = await readFile(filePath, "utf8");
  return parseTomlString(content, schema, filePath);
}

/**
 * Lê os bytes exatos do arquivo resolvido uma única vez e valida o TOML em memória,
 * devolvendo também `bytes` e `realPath` para cálculo de revisão sem janela de TOCTOU.
 */
export async function parseTomlFileWithBytes<T>(
  filePath: string,
  schema: z.ZodType<T>,
): Promise<{ data: T; bytes: Buffer; realPath: string }> {
  const realPath = await realpath(filePath);
  const bytes = await readFile(realPath);
  const data = parseTomlString(bytes.toString("utf8"), schema, filePath);
  return { data, bytes, realPath };
}
