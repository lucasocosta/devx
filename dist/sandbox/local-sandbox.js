import { access } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
export class LocalSandbox {
    kind = "local";
    readonlyMode;
    constructor(options = {}) {
        this.readonlyMode = options.readonly ?? false;
    }
    async prepare(workingDirectory) {
        const resolved = path.resolve(workingDirectory);
        await access(resolved);
        return {
            kind: "local",
            sandboxId: `local-${randomUUID().slice(0, 8)}`,
            workingDirectory: resolved,
            originalWorkingDirectory: resolved,
            readonly: this.readonlyMode,
            metadata: {
                platform: process.platform,
                nodeVersion: process.version,
            },
        };
    }
    async dispose(_context) {
        // Local workspace persists on disk; nothing to tear down.
    }
}
//# sourceMappingURL=local-sandbox.js.map