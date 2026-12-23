import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
const KEY_BYTES = 32;
async function readKey(file) {
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const stat = await handle.stat();
        return stat.isFile() && stat.size === KEY_BYTES ? await handle.readFile() : undefined;
    }
    finally {
        await handle.close();
    }
}
/**
 * Chave local que permite reconhecer, em outra execução, um texto com segredos sem gravar nada que ajude a
 * adivinhá-los. Fica fora da pasta do histórico. Se não puder ser guardada, vale só para este processo.
 */
export async function loadHistoryKey(homeDir = os.homedir()) {
    const file = path.join(homeDir, ".devx", "history.key");
    const temporary = `${file}.${randomUUID()}.tmp`;
    let missing = false;
    try {
        const existing = await readKey(file).catch((error) => {
            if (error.code !== "ENOENT")
                throw error;
            missing = true;
            return undefined;
        });
        if (existing)
            return existing;
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(temporary, randomBytes(KEY_BYTES), { flag: "wx", mode: 0o600 });
        // Sem substituir a chave que outro processo acabou de criar. Nem todo sistema de arquivos aceita links.
        const created = missing && await link(temporary, file).then(() => true, error => error.code === "EEXIST");
        if (!created)
            await rename(temporary, file);
        return await readKey(file) ?? randomBytes(KEY_BYTES);
    }
    catch {
        return randomBytes(KEY_BYTES);
    }
    finally {
        await rm(temporary, { force: true }).catch(() => { });
    }
}
export function keyedDigest(key, name, text) {
    return createHmac("sha256", key).update(JSON.stringify([name, text])).digest("hex");
}
//# sourceMappingURL=history-key.js.map