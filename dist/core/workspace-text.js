import { constants, lstat, open, readlink, realpath } from "node:fs/promises";
import path from "node:path";
import { isReservedWorkspacePath } from "./artifacts.js";
export function normalizeContextPath(raw) {
    if (!raw || raw !== raw.trim() || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>|"*?]/u.test(raw) ||
        isReservedWorkspacePath(raw))
        return;
    const parts = raw.replaceAll("\\", "/").split("/");
    if (parts.some(part => !part || part === "."))
        return;
    return parts.join("/");
}
// Callers supply a normalized relative path. Check identity again after open,
// including on platforms without O_NOFOLLOW. Never read through a second open.
export async function readWorkspaceText(root, relative, limit) {
    const base = await realpath(root);
    let file = base;
    const parts = relative.split("/");
    for (const part of parts.slice(0, -1)) {
        file = path.join(file, part);
        const dir = await lstat(file);
        if (dir.isSymbolicLink() || !dir.isDirectory())
            throw new Error("diretório inválido ou symlink");
    }
    file = path.join(file, parts.at(-1));
    const before = await lstat(file, { bigint: true });
    if (before.isSymbolicLink())
        throw new Error("symlink ignorado por segurança");
    if (!before.isFile() || before.nlink !== 1n)
        throw new Error("arquivo irregular ou hardlink");
    if (before.size > limit)
        throw new Error(`arquivo excede ${limit / 1024} KiB`);
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
        const opened = await handle.stat({ bigint: true });
        const canonical = await realpath(file);
        // On Linux, also resolve the descriptor itself to catch parent swaps.
        if (process.platform === "linux") {
            // procfs may be unavailable in isolated environments.
            const target = await readlink(`/proc/self/fd/${handle.fd}`).catch(() => undefined);
            if (target !== undefined && target !== canonical) {
                throw new Error("arquivo aberto fora do caminho verificado");
            }
        }
        if (!opened.isFile() || opened.nlink !== 1n || opened.size > limit ||
            before.dev !== opened.dev || before.ino !== opened.ino || path.relative(file, canonical) !== "") {
            throw new Error("caminho inseguro ou alterado");
        }
        const buf = Buffer.alloc(Number(opened.size) + 1);
        let offset = 0;
        while (offset < buf.length) {
            const { bytesRead } = await handle.read(buf, offset, buf.length - offset, offset);
            if (!bytesRead)
                break;
            offset += bytesRead;
        }
        const after = await handle.stat({ bigint: true });
        if (offset !== Number(opened.size) || after.ctimeNs !== opened.ctimeNs || after.nlink !== 1n) {
            throw new Error("arquivo alterado durante a leitura");
        }
        const text = new TextDecoder("utf-8", { fatal: true }).decode(buf.subarray(0, offset));
        if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text))
            throw new Error("arquivo binário ignorado");
        return { text, canonical };
    }
    finally {
        await handle.close();
    }
}
//# sourceMappingURL=workspace-text.js.map