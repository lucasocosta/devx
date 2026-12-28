import { type McpServerDefinition } from "./schemas.js";
import type { LoadedResourceEvent } from "./types.js";
export interface McpLoadContext {
    stageId: string;
    trigger?: LoadedResourceEvent["trigger"];
    onLoaded?: (event: LoadedResourceEvent) => void;
}
export interface McpRegistryOptions {
    workingDirectory: string;
    directories?: string[];
    homeDir?: string;
    /**
     * Optional pre-supplied config servers (primarily for tests); when omitted,
     * discover() reads `[mcp_servers.<id>]` from ~/.devx/config.toml + <cwd>/.devx/config.toml.
     */
    configServers?: Record<string, McpServerDefinition>;
}
/**
 * Expands `${VAR}` placeholders using `sourceEnv` at execution time.
 * Fails loudly without leaking secret values when a referenced variable is missing.
 */
export declare function expandMcpEnvPlaceholders(raw: string, serverId: string, fieldLabel: string, sourceEnv?: NodeJS.ProcessEnv): string;
export interface ResolvedMcpBaseConfig {
    tools?: string[];
    timeout?: number;
    deferTools?: "auto" | "always" | "never";
}
export interface ResolvedMcpHttpServerConfig extends ResolvedMcpBaseConfig {
    type: "http" | "sse";
    url: string;
    headers?: Record<string, string>;
}
export interface ResolvedMcpStdioServerConfig extends ResolvedMcpBaseConfig {
    type: "local" | "stdio";
    command: string;
    args?: string[];
    env?: Record<string, string>;
    workingDirectory?: string;
}
export type ResolvedMcpServerConfig = ResolvedMcpHttpServerConfig | ResolvedMcpStdioServerConfig;
/**
 * Translates a declarative MCP server definition into the neutral runtime MCP config
 * shape, expanding `${VAR}` placeholders strictly at session creation time.
 */
export declare function resolveMcpServerConfig(serverId: string, definition: McpServerDefinition, options: {
    workingDirectory: string;
    sourceEnv?: NodeJS.ProcessEnv;
}): ResolvedMcpServerConfig;
/** Alias legado de `resolveMcpServerConfig` mantido por compatibilidade. */
export declare const resolveMcpServerForSdk: typeof resolveMcpServerConfig;
/**
 * Lazy on-demand registry for MCP servers configured in:
 * 1. `~/.devx/config.toml` and `<cwd>/.devx/config.toml` under `[mcp_servers.<id>]`
 * 2. Standalone TOML files in explicitly configured directories (filenames indexed lazily)
 */
export declare class McpRegistry {
    private readonly workingDirectory;
    private readonly directories;
    private readonly homeDir;
    private readonly preconfiguredServers?;
    private readonly discoveredSources;
    private readonly discoveryErrors;
    private readonly cache;
    private readonly inflight;
    private readonly loadEvents;
    private fileDiskReadCount;
    private discovered;
    private discovery?;
    constructor(options: McpRegistryOptions);
    discover(): Promise<void>;
    private scan;
    ensureDiscovered(): Promise<void>;
    listAvailableIds(): string[];
    has(id: string): boolean;
    getLoadedIds(): string[];
    getFileDiskReadCount(): number;
    getLoadEvents(): LoadedResourceEvent[];
    getDiscoveryErrors(): string[];
    getSourceInfo(id: string): {
        kind: "config" | "file";
        path: string;
    } | undefined;
    getWorkingDirectory(): string;
    getHomeDir(): string;
    loadServer(id: string, context: McpLoadContext): Promise<McpServerDefinition>;
}
