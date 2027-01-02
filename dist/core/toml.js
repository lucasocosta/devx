import { readFile, realpath } from "node:fs/promises";
import { parse as parseTomlRaw } from "smol-toml";
import { z } from "zod";
export class TomlValidationError extends Error {
    filePath;
    issues;
    constructor(message, issues = [], filePath) {
        super(message);
        this.name = "TomlValidationError";
        this.filePath = filePath;
        this.issues = issues;
    }
}
export function parseTomlString(content, schema, filePath) {
    let raw;
    try {
        raw = parseTomlRaw(content);
    }
    catch (err) {
        // O erro do analisador inclui linhas do arquivo, que podem conter credenciais.
        const { line, column } = err;
        const detail = line && column ? `linha ${line}, coluna ${column}` : "verifique a sintaxe";
        throw new TomlValidationError(`Sintaxe TOML inválida${filePath ? ` em ${filePath}` : ""}: ${detail}`, [detail], filePath);
    }
    const parsed = schema.safeParse(raw, { error: z.locales.pt().localeError });
    if (!parsed.success) {
        const issues = parsed.error.issues.map((issue) => {
            const loc = issue.path.length > 0 ? issue.path.join(".") : "<raiz>";
            return `${loc}: ${issue.message}`;
        });
        throw new TomlValidationError(`Erro de validação${filePath ? ` em ${filePath}` : ""}:\n  - ${issues.join("\n  - ")}`, issues, filePath);
    }
    return parsed.data;
}
export async function parseTomlFile(filePath, schema) {
    const content = await readFile(filePath, "utf8");
    return parseTomlString(content, schema, filePath);
}
/**
 * Lê os bytes exatos do arquivo resolvido uma única vez e valida o TOML em memória,
 * devolvendo também `bytes` e `realPath` para cálculo de revisão sem janela de TOCTOU.
 */
export async function parseTomlFileWithBytes(filePath, schema) {
    const realPath = await realpath(filePath);
    const bytes = await readFile(realPath);
    const data = parseTomlString(bytes.toString("utf8"), schema, filePath);
    return { data, bytes, realPath };
}
//# sourceMappingURL=toml.js.map