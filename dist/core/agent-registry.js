import { readResourceDirectory } from "./resource-directory.js";
import path from "node:path";
import { AgentDefinitionSchema } from "./schemas.js";
import { parseTomlFile } from "./toml.js";
export class AgentRegistry {
    privateDir;
    directories;
    index = new Map();
    loadedCache = new Map();
    loadEvents = [];
    discovered = false;
    discovery;
    diskReads = 0;
    constructor(directories, privateDir) {
        this.privateDir = privateDir;
        this.directories = directories.map((dir) => path.resolve(dir));
    }
    getDirectories() {
        return [...this.directories];
    }
    /**
     * Scans agent directories for `*.toml` files without reading or parsing them eagerly.
     * Later directories override earlier ones (private overrides shared).
     */
    discover() {
        this.discovery ??= this.scan().finally(() => { this.discovery = undefined; });
        return this.discovery;
    }
    async scan() {
        this.discovered = false;
        this.loadedCache.clear();
        this.index.clear();
        for (const rootDir of this.directories) {
            const isPrivate = rootDir === this.privateDir;
            const entries = await readResourceDirectory(rootDir, isPrivate);
            for (const entry of entries) {
                if (!entry.isFile() || !entry.name.endsWith(".toml"))
                    continue;
                const id = entry.name.slice(0, -".toml".length);
                this.index.set(id, {
                    id,
                    filePath: path.join(rootDir, entry.name),
                });
            }
        }
        this.discovered = true;
    }
    async ensureDiscovered() {
        if (!this.discovered) {
            await this.discover();
        }
    }
    listAvailableIds() {
        return Array.from(this.index.keys()).sort();
    }
    has(id) {
        return this.index.has(id);
    }
    getLoadedIds() {
        return Array.from(this.loadedCache.keys()).sort();
    }
    getDiskReadCount() {
        return this.diskReads;
    }
    getLoadEvents() {
        return this.loadEvents;
    }
    /**
     * Lazily parses and caches an agent TOML definition only when requested by a workflow stage.
     */
    async loadAgent(id, context) {
        await this.ensureDiscovered();
        const entry = this.index.get(id);
        if (!entry) {
            throw new Error(`Agente desconhecido "${id}". Agentes disponíveis: ${this.listAvailableIds().join(", ") || "(nenhum)"}`);
        }
        const trigger = context.trigger ?? "stage-required";
        const cached = this.loadedCache.get(id);
        if (cached) {
            const event = {
                kind: "agent",
                id,
                stageId: context.stageId,
                trigger,
                fromCache: true,
                sourcePath: entry.filePath,
                timestamp: new Date().toISOString(),
            };
            this.loadEvents.push(event);
            context.onLoaded?.(event);
            return cached;
        }
        const agent = await parseTomlFile(entry.filePath, AgentDefinitionSchema);
        this.diskReads += 1;
        if (agent.id !== id) {
            throw new Error(`O arquivo do agente "${entry.filePath}" declara id="${agent.id}" que não corresponde ao nome do arquivo "${id}.toml"`);
        }
        this.loadedCache.set(id, agent);
        const event = {
            kind: "agent",
            id,
            stageId: context.stageId,
            trigger,
            fromCache: false,
            sourcePath: entry.filePath,
            timestamp: new Date().toISOString(),
        };
        this.loadEvents.push(event);
        context.onLoaded?.(event);
        return agent;
    }
}
//# sourceMappingURL=agent-registry.js.map