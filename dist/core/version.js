import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
let cachedVersion;
/** Retorna a versão atual do pacote `devx` lida do `package.json`. */
export function getDevxVersion() {
    if (cachedVersion !== undefined)
        return cachedVersion;
    try {
        const pkg = require("../../package.json");
        cachedVersion = typeof pkg.version === "string" && pkg.version.trim() ? pkg.version.trim() : "?";
    }
    catch {
        cachedVersion = "?";
    }
    return cachedVersion;
}
//# sourceMappingURL=version.js.map