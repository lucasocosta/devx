import { normalizeContextPath, readWorkspaceText } from "./workspace-text.js";
import path from "node:path";
export const DEFAULT_PROJECT_CONTEXT_FILES = [
    "AGENTS.md",
    "CLAUDE.md",
    ".github/copilot-instructions.md",
    ".devx/instructions.md",
];
export const DEFAULT_PROJECT_CONTEXT_MAX_CHARS = 16_000;
const MAX_READ_BYTES_PER_FILE = 512 * 1024;
export function formatProjectContextBlock(sources) {
    if (sources.length === 0)
        return "";
    const header = [
        "## Contexto e Instruções do Projeto",
        "Siga estas convenções. Em caso de conflito, as últimas seções têm prioridade.",
    ];
    const sections = sources.map((src) => {
        const suffix = src.truncated
            ? `\n\n[... ${src.originalChars - src.chars} caracteres omitidos; leia \`${src.relativePath}\` com \`view\`]`
            : "";
        return `### ${src.relativePath}\n${src.content}${suffix}`;
    });
    return [...header, ...sections].join("\n\n");
}
/**
 * Discovers project instruction files once per workflow run without enabling SDK
 * auto-discovery or executable hooks. Higher-precedence files (`.devx/instructions.md`
 * and explicitly configured `files`) receive budget priority when truncating.
 */
export async function discoverProjectContext(workingDirectory, config) {
    const rootDir = path.resolve(workingDirectory);
    const enabled = config?.enabled ?? true;
    const maxChars = config?.max_chars ?? DEFAULT_PROJECT_CONTEXT_MAX_CHARS;
    if (!enabled) {
        return {
            enabled: false,
            workingDirectory: rootDir,
            maxChars,
            totalChars: 0,
            sources: [],
            skipped: [],
            promptBlock: "",
        };
    }
    const candidates = [
        ...DEFAULT_PROJECT_CONTEXT_FILES.map((raw) => ({ raw, origin: "auto" })),
        ...(config?.files ?? []).map((raw) => ({ raw, origin: "configured" })),
    ];
    const skipped = [];
    const sources = [];
    const seen = new Set();
    let promptBlock = "";
    // Allocate in reverse order, counting the complete rendered block.
    for (const { raw, origin } of candidates.reverse()) {
        const relativePath = normalizeContextPath(raw);
        if (!relativePath) {
            skipped.push({ relativePath: raw.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "?"), origin, reason: "caminho inválido ou fora do repositório" });
            continue;
        }
        let file;
        try {
            file = await readWorkspaceText(rootDir, relativePath, MAX_READ_BYTES_PER_FILE);
        }
        catch (error) {
            const code = error.code;
            if (code === "ENOENT" && origin === "auto")
                continue;
            const reason = code === "ENOENT" ? "arquivo configurado não encontrado"
                : code === "ERR_ENCODING_INVALID_ENCODED_DATA" ? "arquivo binário ou UTF-8 inválido"
                    : code || !(error instanceof Error) ? "falha ao ler arquivo" : error.message;
            skipped.push({ relativePath, origin, reason });
            continue;
        }
        const key = process.platform === "win32" ? file.canonical.toLowerCase() : file.canonical;
        if (seen.has(key))
            continue;
        seen.add(key);
        const content = file.text.replace(/\r\n/g, "\n").trim();
        if (!content) {
            skipped.push({ relativePath, origin, reason: "arquivo vazio" });
            continue;
        }
        const source = {
            relativePath, absolutePath: file.canonical, content, chars: content.length,
            originalChars: content.length, truncated: false, origin,
        };
        let block = formatProjectContextBlock([source, ...sources]);
        if (block.length > maxChars) {
            source.truncated = true;
            source.content = "";
            source.chars = 0;
            const room = maxChars - formatProjectContextBlock([source, ...sources]).length;
            const slice = content.slice(0, Math.max(0, room)).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
            if (!slice) {
                skipped.push({ relativePath, origin, reason: `omitido pelo limite de ${maxChars} caracteres de contexto do projeto` });
                continue;
            }
            source.content = slice;
            source.chars = slice.length;
            block = formatProjectContextBlock([source, ...sources]);
        }
        sources.unshift(source);
        promptBlock = block;
    }
    const totalChars = promptBlock.length;
    return {
        enabled: true,
        workingDirectory: rootDir,
        maxChars,
        totalChars,
        sources,
        skipped,
        promptBlock,
    };
}
//# sourceMappingURL=project-context.js.map