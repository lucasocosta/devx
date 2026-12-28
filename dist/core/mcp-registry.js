import { readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadDevxConfig } from "./config.js";
import { MCP_ENV_PLACEHOLDER, isValidMcpUrl, McpServerFileSchema, McpServerIdSchema, } from "./schemas.js";
import { parseTomlFile } from "./toml.js";
/**
 * Expands `${VAR}` placeholders using `sourceEnv` at execution time.
 * Fails loudly without leaking secret values when a referenced variable is missing.
 */
export function expandMcpEnvPlaceholders(raw, serverId, fieldLabel, sourceEnv = process.env) {
    return raw.replace(MCP_ENV_PLACEHOLDER, (_match, varName) => {
        const value = Object.hasOwn(sourceEnv, varName) ? sourceEnv[varName] : undefined;
        if (value === undefined) {
            throw new Error(`Servidor MCP "${serverId}" referencia a variável de ambiente ausente "${varName}" em ${fieldLabel}.`);
        }
        return value;
    });
}
/**
 * Translates a declarative MCP server definition into the neutral runtime MCP config
 * shape, expanding `${VAR}` placeholders strictly at session creation time.
 */
export function resolveMcpServerConfig(serverId, definition, options) {
    const sourceEnv = options.sourceEnv ?? process.env;
    const common = {
        ...(definition.tools !== undefined ? { tools: [...definition.tools] } : {}),
        ...(definition.timeout !== undefined ? { timeout: definition.timeout } : {}),
        ...(definition.defer_tools !== undefined ? { deferTools: definition.defer_tools } : {}),
    };
    if ("url" in definition) {
        const url = expandMcpEnvPlaceholders(definition.url, serverId, "url", sourceEnv);
        if (!isValidMcpUrl(url)) {
            throw new Error(`Servidor MCP "${serverId}" resolveu uma URL inválida (esperado http:// ou https://).`);
        }
        const headers = {};
        for (const [k, v] of Object.entries(definition.headers)) {
            headers[k] = expandMcpEnvPlaceholders(v, serverId, `headers.${k}`, sourceEnv);
        }
        const httpConfig = {
            type: definition.type,
            url,
            ...(Object.keys(headers).length > 0 ? { headers } : {}),
            ...common,
        };
        return httpConfig;
    }
    const command = expandMcpEnvPlaceholders(definition.command, serverId, "command", sourceEnv).trim();
    if (!command) {
        throw new Error(`Servidor MCP "${serverId}" resolveu um command vazio.`);
    }
    const args = definition.args.map((arg, index) => expandMcpEnvPlaceholders(arg, serverId, `args[${index}]`, sourceEnv));
    const env = {};
    for (const [k, v] of Object.entries(definition.env)) {
        env[k] = expandMcpEnvPlaceholders(v, serverId, `env.${k}`, sourceEnv);
    }
    const workingDirectory = definition.working_directory
        ? path.resolve(options.workingDirectory, expandMcpEnvPlaceholders(definition.working_directory, serverId, "working_directory", sourceEnv))
        : undefined;
    const stdioConfig = {
        type: definition.type,
        command,
        ...(args.length > 0 ? { args } : {}),
        ...(Object.keys(env).length > 0 ? { env } : {}),
        ...(workingDirectory ? { workingDirectory } : {}),
        ...common,
    };
    return stdioConfig;
}
/** Alias legado de `resolveMcpServerConfig` mantido por compatibilidade. */
export const resolveMcpServerForSdk = resolveMcpServerConfig;
/**
 * Lazy on-demand registry for MCP servers configured in:
 * 1. `~/.devx/config.toml` and `<cwd>/.devx/config.toml` under `[mcp_servers.<id>]`
 * 2. Standalone TOML files in explicitly configured directories (filenames indexed lazily)
 */
export class McpRegistry {
    workingDirectory;
    directories;
    homeDir;
    preconfiguredServers;
    discoveredSources = new Map();
    discoveryErrors = [];
    cache = new Map();
    inflight = new Map();
    loadEvents = [];
    fileDiskReadCount = 0;
    discovered = false;
    discovery;
    constructor(options) {
        this.workingDirectory = path.resolve(options.workingDirectory);
        this.homeDir = options.homeDir ?? os.homedir();
        this.directories = (options.directories ?? []).map((dir) => path.resolve(dir));
        this.preconfiguredServers = options.configServers;
    }
    discover() {
        this.discovery ??= this.scan().finally(() => { this.discovery = undefined; });
        return this.discovery;
    }
    async scan() {
        this.discovered = false;
        await Promise.allSettled(this.inflight.values());
        this.discoveredSources.clear();
        this.discoveryErrors.length = 0;
        this.cache.clear();
        this.inflight.clear();
        if (this.preconfiguredServers) {
            for (const [id, def] of Object.entries(this.preconfiguredServers)) {
                if (!McpServerIdSchema.safeParse(id).success)
                    continue;
                this.discoveredSources.set(id, {
                    kind: "config",
                    definition: def,
                    sourcePath: path.join(this.workingDirectory, ".devx", "config.toml"),
                });
            }
        }
        else {
            const loaded = await loadDevxConfig(this.workingDirectory, this.homeDir);
            for (const [id, def] of Object.entries(loaded.config.mcp_servers)) {
                this.discoveredSources.set(id, {
                    kind: "config",
                    definition: def,
                    sourcePath: loaded.mcpServerSources[id],
                });
            }
        }
        for (const rootDir of this.directories) {
            let entries;
            try {
                entries = await readdir(rootDir, { withFileTypes: true });
            }
            catch (err) {
                const code = err.code;
                if (code !== "ENOENT") {
                    this.discoveryErrors.push(`Não foi possível listar servidores MCP em ${rootDir} (${code}).`);
                }
                continue;
            }
            for (const entry of entries) {
                if (!entry.isFile() || !entry.name.endsWith(".toml"))
                    continue;
                const id = entry.name.slice(0, -".toml".length);
                const filePath = path.join(rootDir, entry.name);
                if (!McpServerIdSchema.safeParse(id).success) {
                    this.discoveryErrors.push(`Arquivo de servidor MCP ignorado (${filePath}): ID "${id}" inválido (use minúsculas, números, '-' ou '_').`);
                    continue;
                }
                this.discoveredSources.set(id, {
                    kind: "file",
                    filePath,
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
        return Array.from(this.discoveredSources.keys()).sort();
    }
    has(id) {
        return this.discoveredSources.has(id);
    }
    getLoadedIds() {
        return Array.from(this.cache.keys()).sort();
    }
    getFileDiskReadCount() {
        return this.fileDiskReadCount;
    }
    getLoadEvents() {
        return [...this.loadEvents];
    }
    getDiscoveryErrors() {
        return [...this.discoveryErrors];
    }
    getSourceInfo(id) {
        const source = this.discoveredSources.get(id);
        if (!source)
            return undefined;
        return source.kind === "file"
            ? { kind: "file", path: source.filePath }
            : { kind: "config", path: source.sourcePath };
    }
    getWorkingDirectory() {
        return this.workingDirectory;
    }
    getHomeDir() {
        return this.homeDir;
    }
    async loadServer(id, context) {
        await this.ensureDiscovered();
        const source = this.discoveredSources.get(id);
        if (!source) {
            const available = this.listAvailableIds().join(", ");
            throw new Error(`Servidor MCP desconhecido "${id}". Disponíveis: ${available || "(nenhum)"}`);
        }
        const sourcePath = source.kind === "file" ? source.filePath : source.sourcePath;
        const emitEvent = (fromCache) => {
            const event = {
                kind: "mcp",
                id,
                stageId: context.stageId,
                trigger: context.trigger ?? "stage-required",
                fromCache,
                sourcePath,
                timestamp: new Date().toISOString(),
            };
            this.loadEvents.push(event);
            context.onLoaded?.(event);
        };
        const cached = this.cache.get(id);
        if (cached) {
            emitEvent(true);
            return cached;
        }
        if (source.kind === "config") {
            this.cache.set(id, source.definition);
            emitEvent(false);
            return source.definition;
        }
        const pending = this.inflight.get(id);
        if (pending) {
            const loaded = await pending;
            emitEvent(true);
            return loaded;
        }
        const loadPromise = (async () => {
            const parsed = await parseTomlFile(source.filePath, McpServerFileSchema);
            this.fileDiskReadCount += 1;
            if (parsed.id && parsed.id !== id) {
                throw new Error(`Incompatibilidade de ID de servidor MCP em ${source.filePath}: nome do arquivo "${id}" != id "${parsed.id}"`);
            }
            const { id: _ignored, ...definition } = parsed;
            this.cache.set(id, definition);
            return definition;
        })();
        this.inflight.set(id, loadPromise);
        try {
            const loaded = await loadPromise;
            emitEvent(false);
            return loaded;
        }
        finally {
            if (this.inflight.get(id) === loadPromise) {
                this.inflight.delete(id);
            }
        }
    }
}
//# sourceMappingURL=mcp-registry.js.map