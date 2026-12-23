import { randomUUID } from "node:crypto";
// WinCred allows 2560 bytes per entry. setPassword encodes each JS code unit as UTF-16.
const LIMIT = 1280;
/** Existe o índice, mas falta uma das partes. */
export class IncompleteCredentialError extends Error {
}
export class CredentialTooLargeError extends Error {
}
/** `published` é chamada quando uma credencial gravada passa a valer. Uma falha posterior não a desfaz. */
export function windowsMcpStore(entry, published) {
    const root = entry("");
    function parts(value) {
        const match = /^parts:([a-f0-9-]{36}):(\d{1,4})$/.exec(value ?? "");
        if (!match)
            return [];
        return Array.from({ length: Number(match[2]) }, (_, i) => entry(`.${match[1]}.${i}`));
    }
    async function remove(entries) {
        for (const item of entries)
            await item.deleteCredential();
    }
    return {
        async getPassword() {
            const value = await root.getPassword();
            const items = parts(value);
            if (!items.length)
                return value; // Also reads grants saved by v1.2.0.
            let encoded = "";
            for (const item of items) {
                const chunk = await item.getPassword();
                if (!chunk)
                    throw new IncompleteCredentialError("Credencial MCP incompleta.");
                encoded += chunk;
            }
            return Buffer.from(encoded, "base64").toString("utf8");
        },
        async setPassword(value) {
            const old = parts(await root.getPassword());
            if (value.length <= LIMIT) {
                await root.setPassword(value);
            }
            else {
                // Use ASCII boundaries even when a token contains a surrogate pair.
                const encoded = Buffer.from(value).toString("base64");
                const count = Math.ceil(encoded.length / LIMIT);
                if (count > 9999)
                    throw new CredentialTooLargeError("Credencial MCP muito grande.");
                const index = `parts:${randomUUID()}:${count}`;
                const items = parts(index);
                try {
                    for (const [i, item] of items.entries()) {
                        await item.setPassword(encoded.slice(i * LIMIT, (i + 1) * LIMIT));
                    }
                    // Publish only after every write succeeds so a failed refresh preserves the old grant.
                    await root.setPassword(index);
                }
                catch (error) {
                    await Promise.allSettled(items.map(item => item.deleteCredential()));
                    throw error;
                }
            }
            published?.();
            // A credencial nova já vale: uma parte antiga que não saiu só ocupa espaço.
            await Promise.allSettled(old.map(item => item.deleteCredential()));
        },
        async deleteCredential() {
            await remove(parts(await root.getPassword()));
            return root.deleteCredential();
        },
    };
}
//# sourceMappingURL=windows-mcp-store.js.map