import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
// Missing shared search paths are optional. A declared private directory must
// remain readable, otherwise a broken override could silently select a base ID.
export async function readResourceDirectory(root, isPrivate) {
    if (isPrivate && !(await lstat(root)).isDirectory()) {
        throw new Error(`Diretório privado inválido ou inseguro: "${root}".`);
    }
    const entries = await readdir(root, { withFileTypes: true }).catch((err) => {
        if (!isPrivate && err.code === "ENOENT")
            return [];
        throw err;
    });
    if (isPrivate) {
        for (const entry of entries) {
            if (entry.isSymbolicLink() || (entry.name.endsWith(".toml") && !entry.isFile())) {
                throw new Error(`Recurso privado inválido ou inseguro: "${path.join(root, entry.name)}".`);
            }
        }
    }
    return entries;
}
//# sourceMappingURL=resource-directory.js.map