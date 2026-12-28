import { constants as fsConstants } from "node:fs";
import { createHash } from "node:crypto";
import { isUtf8 } from "node:buffer";
import { lstat, opendir, open, realpath } from "node:fs/promises";
import path from "node:path";
export const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_RUN = 10;
export const MAX_BLOB_BYTES = 5 * 1024 * 1024; // 5 MiB
export const MAX_SELECTION_FILE_BYTES = 5 * 1024 * 1024; // 5 MiB
export const MAX_SELECTION_BYTES = 256 * 1024; // 256 KiB
const IMAGE_EXT_TO_MIME = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
};
const SENSITIVE_BASENAMES = new Set([
    ".git", ".ssh", ".aws", ".gnupg", ".devx", ".kube", ".azure", ".docker",
    ".env",
    ".npmrc",
    ".pypirc",
    ".netrc",
    "id_rsa",
    "id_dsa",
    "id_ecdsa",
    "id_ed25519",
]);
const SENSITIVE_EXTENSIONS = new Set([".pem", ".key", ".p12", ".pfx", ".jks"]);
const SAFE_ENV_SUFFIXES = new Set([".example", ".sample", ".template", ".dist"]);
export function isSensitiveAttachmentPath(filePath) {
    const base = path.basename(filePath).toLowerCase();
    if (SENSITIVE_BASENAMES.has(base))
        return true;
    if (base.startsWith(".env.")) {
        const suffix = base.slice(4);
        if (!SAFE_ENV_SUFFIXES.has(suffix))
            return true;
    }
    const ext = path.extname(base);
    if (SENSITIVE_EXTENSIONS.has(ext))
        return true;
    return false;
}
export function detectImageMimeFromMagicBytes(buf) {
    if (buf.length >= 8 &&
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        buf[4] === 0x0d &&
        buf[5] === 0x0a &&
        buf[6] === 0x1a &&
        buf[7] === 0x0a) {
        return "image/png";
    }
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
        return "image/jpeg";
    }
    if (buf.length >= 6) {
        const header6 = buf.subarray(0, 6).toString("latin1");
        if (header6 === "GIF87a" || header6 === "GIF89a") {
            return "image/gif";
        }
    }
    if (buf.length >= 12 &&
        buf.subarray(0, 4).toString("latin1") === "RIFF" &&
        buf.subarray(8, 12).toString("latin1") === "WEBP") {
        return "image/webp";
    }
    return null;
}
export function parseAttachmentSpec(spec) {
    if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(spec))
        throw new Error("Caminho de anexo com caracteres de controle.");
    const trimmed = spec.trim();
    if (!trimmed) {
        throw new Error("Especificação de anexo vazia. Informe um caminho de arquivo, diretório ou arquivo:inicio-fim.");
    }
    const colonIdx = trimmed.lastIndexOf(":");
    // Ignora ":" na posição 1 (ex.: letra de drive Windows "C:\...")
    if (colonIdx > 0) {
        const suffix = trimmed.slice(colonIdx + 1);
        if (/^[-+]?\d*-[-+]?\d*$/.test(suffix)) {
            const match = suffix.match(/^(\d+)-(\d+)$/);
            if (!match) {
                throw new Error(`Intervalo de linhas inválido em "${trimmed}". Use o formato caminho:inicio-fim (ex.: src/app.ts:10-42).`);
            }
            const start = Number(match[1]);
            const end = Number(match[2]);
            if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) {
                throw new Error(`Intervalo de linhas inválido em "${trimmed}": início deve ser >= 1 e fim >= início.`);
            }
            const rawPath = trimmed.slice(0, colonIdx).trim();
            if (!rawPath) {
                throw new Error(`Caminho ausente na especificação de anexo "${trimmed}".`);
            }
            return { rawPath, lineRange: { start, end } };
        }
    }
    return { rawPath: trimmed };
}
function formatBytes(bytes) {
    if (bytes < 1024)
        return `${bytes} B`;
    if (bytes < 1024 * 1024)
        return `${(bytes / 1024).toFixed(1).replace(".", ",")} KiB`;
    return `${(bytes / (1024 * 1024)).toFixed(2).replace(".", ",")} MiB`;
}
function checkPath(root, target) {
    const relative = path.relative(root, target);
    const parts = relative.split(path.sep);
    if (!relative || parts[0] === ".." || path.isAbsolute(relative) || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}:]/u.test(relative)) {
        throw new Error("Anexo inválido ou fora do projeto. Escolha um caminho dentro do projeto.");
    }
    if (parts.some(part => isSensitiveAttachmentPath(part.replace(/[ .]+$/, "")))) {
        throw new Error("Anexo bloqueado por segurança: arquivo sensível/segredo.");
    }
    return parts.join("/");
}
async function inspectDirectory(root) {
    let bytes = 0;
    let count = 0;
    const manifest = [];
    async function visit(dir, depth) {
        if (depth > 32 || await realpath(dir) !== dir)
            throw new Error("Diretório de anexo inválido ou profundo demais.");
        for await (const entry of await opendir(dir)) {
            if (++count > 2000)
                throw new Error("Diretório excede o limite de 2000 entradas.");
            const file = path.join(dir, entry.name);
            const name = checkPath(root, file);
            const stat = await lstat(file);
            if (stat.isDirectory()) {
                manifest.push(name + "/");
                await visit(file, depth + 1);
            }
            else {
                if (!stat.isFile() || stat.nlink !== 1)
                    throw new Error("Diretório contém link ou arquivo especial.");
                bytes += stat.size;
                if (stat.size > MAX_BLOB_BYTES || bytes > MAX_TOTAL_BYTES)
                    throw new Error("Diretório excede o limite de tamanho dos anexos.");
                manifest.push(JSON.stringify([name, stat.size, stat.ctimeMs, stat.ino]));
            }
        }
    }
    await visit(root, 0);
    return { bytes, sha256: createHash("sha256").update(JSON.stringify(manifest.sort())).digest("hex") };
}
export async function resolveRunAttachment(spec, workingDirectory) {
    const parsed = parseAttachmentSpec(spec);
    const baseDir = path.resolve(workingDirectory);
    const candidatePath = path.resolve(baseDir, parsed.rawPath);
    checkPath(baseDir, candidatePath);
    let initialStat;
    try {
        initialStat = await lstat(candidatePath);
    }
    catch (err) {
        const code = err?.code;
        if (code === "ENOENT" || code === "ENOTDIR") {
            throw new Error(`Anexo não encontrado: "${parsed.rawPath}".`);
        }
        throw new Error(`Não foi possível inspecionar o anexo "${parsed.rawPath}": ${err instanceof Error ? err.message : String(err)}`);
    }
    let realTargetPath;
    if (initialStat.isSymbolicLink()) {
        try {
            realTargetPath = await realpath(candidatePath);
        }
        catch {
            throw new Error(`Symlink inválido ou quebrado no anexo: "${parsed.rawPath}".`);
        }
    }
    else {
        if (!initialStat.isFile() && !initialStat.isDirectory()) {
            throw new Error(`Tipo de arquivo não suportado para anexo (dispositivo especial, FIFO ou socket): "${parsed.rawPath}".`);
        }
        try {
            realTargetPath = await realpath(candidatePath);
        }
        catch {
            throw new Error(`Não foi possível resolver o caminho real do anexo: "${parsed.rawPath}".`);
        }
    }
    const targetStat = await lstat(realTargetPath);
    if (!targetStat.isFile() && !targetStat.isDirectory()) {
        throw new Error(`Tipo de arquivo não suportado para anexo (dispositivo especial, FIFO ou socket): "${parsed.rawPath}".`);
    }
    const relativePath = checkPath(await realpath(baseDir), realTargetPath);
    const baseDisplayName = relativePath;
    if (targetStat.isDirectory()) {
        if (parsed.lineRange) {
            throw new Error(`Não é possível usar intervalo de linhas (${parsed.lineRange.start}-${parsed.lineRange.end}) em um diretório: "${parsed.rawPath}".`);
        }
        return {
            kind: "directory",
            ...await inspectDirectory(realTargetPath),
            path: realTargetPath,
            displayName: baseDisplayName,
            ...(relativePath ? { relativePath } : {}),
        };
    }
    // Regular file: open safely with O_NONBLOCK to avoid hanging on special files swapped via TOCTOU
    const handle = await open(realTargetPath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0));
    try {
        const fileStat = await handle.stat();
        if (!fileStat.isFile() || fileStat.nlink !== 1 || fileStat.dev !== targetStat.dev ||
            fileStat.ino !== targetStat.ino || await realpath(realTargetPath) !== realTargetPath) {
            throw new Error(`Tipo de arquivo não suportado para anexo (não é arquivo regular): "${parsed.rawPath}".`);
        }
        if (fileStat.size === 0) {
            throw new Error(`Arquivo vazio não pode ser anexado: "${parsed.rawPath}".`);
        }
        if (fileStat.size > MAX_BLOB_BYTES)
            throw new Error("Arquivo excede o limite máximo de 5 MiB.");
        const buf = Buffer.alloc(fileStat.size);
        let offset = 0;
        while (offset < buf.length) {
            const { bytesRead } = await handle.read(buf, offset, buf.length - offset, offset);
            if (!bytesRead)
                break;
            offset += bytesRead;
        }
        if (offset !== buf.length || (await handle.stat()).ctimeMs !== fileStat.ctimeMs) {
            throw new Error("Anexo alterado durante a leitura.");
        }
        const sha256 = createHash("sha256").update(buf).digest("hex");
        const ext = path.extname(realTargetPath).toLowerCase();
        const expectedImageMime = IMAGE_EXT_TO_MIME[ext];
        if (parsed.lineRange) {
            if (expectedImageMime) {
                throw new Error(`Não é possível selecionar intervalo de linhas em arquivo de imagem: "${parsed.rawPath}".`);
            }
            if (!isUtf8(buf) || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(buf.toString("utf8")) || detectImageMimeFromMagicBytes(buf)) {
                throw new Error(`Arquivo binário não suporta seleção de linhas: "${parsed.rawPath}".`);
            }
            const { start, end } = parsed.lineRange;
            // Percorre o buffer sem criar milhões de strings para arquivos cheios de quebras.
            let line = 1;
            let from = 0;
            let to;
            for (let pos = 0; pos < buf.length; line++) {
                if (line === start)
                    from = pos;
                const next = buf.indexOf(10, pos);
                if (line === end) {
                    to = next < 0 ? buf.length : next;
                    break;
                }
                pos = next < 0 ? buf.length : next + 1;
            }
            if (to === undefined) {
                throw new Error(`Intervalo de linhas ${start}-${end} fora do arquivo "${parsed.rawPath}".`);
            }
            const text = buf.toString("utf8", from, to).replace(/\r(?=\n|$)/g, "");
            const textBytes = Buffer.byteLength(text, "utf8");
            if (textBytes > MAX_SELECTION_BYTES) {
                throw new Error(`Seleção de linhas em "${parsed.rawPath}:${start}-${end}" excede o limite de ${formatBytes(MAX_SELECTION_BYTES)} (${formatBytes(textBytes)}).`);
            }
            return {
                kind: "selection",
                filePath: realTargetPath,
                displayName: `${baseDisplayName}:${start}-${end}`,
                ...(relativePath ? { relativePath } : {}),
                lineRange: { start, end },
                text,
                bytes: textBytes,
                sha256: createHash("sha256").update(text).digest("hex"),
            };
        }
        if (expectedImageMime) {
            const detectedMime = detectImageMimeFromMagicBytes(buf);
            if (!detectedMime || detectedMime !== expectedImageMime) {
                throw new Error(`Arquivo "${parsed.rawPath}" possui extensão "${ext}", mas seus bytes iniciais não correspondem a uma imagem ${expectedImageMime} válida.`);
            }
            return {
                kind: "blob",
                data: buf.toString("base64"),
                mimeType: detectedMime,
                displayName: baseDisplayName,
                ...(relativePath ? { relativePath } : {}),
                bytes: buf.length,
                sha256,
            };
        }
        return {
            kind: "file",
            path: realTargetPath,
            displayName: baseDisplayName,
            ...(relativePath ? { relativePath } : {}),
            bytes: fileStat.size,
            sha256,
        };
    }
    finally {
        await handle.close();
    }
}
export async function resolveRunAttachments(specs, workingDirectory) {
    if (specs.length > MAX_ATTACHMENTS_PER_RUN) {
        throw new Error(`Limite máximo de ${MAX_ATTACHMENTS_PER_RUN} anexos por execução excedido (recebidos: ${specs.length}).`);
    }
    const resolved = [];
    for (const spec of specs) {
        resolved.push(await resolveRunAttachment(spec, workingDirectory));
        checkAttachmentLimits(resolved);
    }
    return resolved;
}
export function checkAttachmentLimits(items) {
    if (items.length > MAX_ATTACHMENTS_PER_RUN || items.reduce((sum, a) => sum + (a.bytes ?? 0), 0) > MAX_TOTAL_BYTES) {
        throw new Error("Limite de 10 anexos ou 20 MiB por execução excedido.");
    }
}
export async function verifyAttachments(items, cwd) {
    const fresh = await resolveRunAttachments(items.map(item => item.displayName), cwd);
    if (JSON.stringify(fresh.map(toAttachmentMetadata)) !== JSON.stringify(items.map(toAttachmentMetadata))) {
        throw new Error("Anexo alterado desde a seleção. Anexe novamente.");
    }
    return fresh;
}
export function toAttachmentMetadata(attachment) {
    switch (attachment.kind) {
        case "file":
            return {
                kind: "file",
                displayName: attachment.displayName,
                sha256: attachment.sha256,
                ...(attachment.relativePath ? { relativePath: attachment.relativePath } : {}),
                bytes: attachment.bytes,
            };
        case "directory":
            return {
                kind: "directory",
                bytes: attachment.bytes,
                displayName: attachment.displayName,
                sha256: attachment.sha256,
                ...(attachment.relativePath ? { relativePath: attachment.relativePath } : {}),
            };
        case "selection":
            return {
                kind: "selection",
                displayName: attachment.displayName,
                sha256: attachment.sha256,
                ...(attachment.relativePath ? { relativePath: attachment.relativePath } : {}),
                bytes: attachment.bytes,
                lineRange: { ...attachment.lineRange },
            };
        case "blob":
            return {
                kind: "blob",
                displayName: attachment.displayName,
                sha256: attachment.sha256,
                ...(attachment.relativePath ? { relativePath: attachment.relativePath } : {}),
                mimeType: attachment.mimeType,
                bytes: attachment.bytes,
            };
    }
}
export function toRuntimeAttachments(attachments) {
    checkAttachmentLimits(attachments);
    return attachments.map((attachment) => {
        switch (attachment.kind) {
            case "file":
                return {
                    type: "file",
                    path: attachment.path,
                    displayName: attachment.displayName,
                };
            case "directory":
                return {
                    type: "directory",
                    path: attachment.path,
                    displayName: attachment.displayName,
                };
            case "selection":
                return {
                    type: "selection",
                    filePath: attachment.filePath,
                    displayName: attachment.displayName,
                    selection: {
                        start: { line: attachment.lineRange.start - 1, character: 0 },
                        end: { line: attachment.lineRange.end - 1, character: attachment.text.length - attachment.text.lastIndexOf("\n") - 1 },
                    },
                    text: attachment.text,
                };
            case "blob": {
                if (attachment.data.length > Math.ceil(MAX_BLOB_BYTES / 3) * 4)
                    throw new Error("Imagem excede o limite máximo.");
                const bytes = Buffer.from(attachment.data, "base64");
                if (bytes.length !== attachment.bytes || bytes.length > MAX_BLOB_BYTES ||
                    bytes.toString("base64") !== attachment.data || detectImageMimeFromMagicBytes(bytes) !== attachment.mimeType) {
                    throw new Error("Dados ou tipo de imagem inválidos.");
                }
                return {
                    type: "blob",
                    data: attachment.data,
                    mimeType: attachment.mimeType,
                    displayName: attachment.displayName,
                };
            }
        }
    });
}
/** Alias legado de `toRuntimeAttachments` mantido por compatibilidade. */
export const toSdkAttachments = toRuntimeAttachments;
export function formatAttachmentBadge(count) {
    if (count <= 0)
        return "";
    return `📎 ${count} ${count === 1 ? "anexo" : "anexos"}`;
}
export function formatAttachmentSummary(meta) {
    const details = [];
    if (meta.kind === "blob" && meta.mimeType)
        details.push(meta.mimeType);
    if (meta.kind === "selection" && meta.lineRange) {
        details.push(`linhas ${meta.lineRange.start}-${meta.lineRange.end}`);
    }
    if (meta.kind === "directory")
        details.push("diretório");
    if (typeof meta.bytes === "number")
        details.push(formatBytes(meta.bytes));
    const detailText = details.length > 0 ? ` (${details.join(", ")})` : "";
    return `${meta.displayName}${detailText}`;
}
//# sourceMappingURL=attachments.js.map