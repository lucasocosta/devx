import { readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadDevxConfig } from "./config.js";
import {
  MCP_ENV_PLACEHOLDER,
  isValidMcpUrl,
  McpServerFileSchema,
  McpServerIdSchema,
  type McpServerDefinition,
} from "./schemas.js";
import { parseTomlFile } from "./toml.js";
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

type DiscoveredMcpSource =
  | { kind: "config"; definition: McpServerDefinition; sourcePath: string }
  | { kind: "file"; filePath: string };

/**
 * Expands `${VAR}` placeholders using `sourceEnv` at execution time.
 * Fails loudly without leaking secret values when a referenced variable is missing.
 */
export function expandMcpEnvPlaceholders(
  raw: string,
  serverId: string,
  fieldLabel: string,
  sourceEnv: NodeJS.ProcessEnv = process.env,
): string {
  return raw.replace(MCP_ENV_PLACEHOLDER, (_match, varName: string) => {
    const value = Object.hasOwn(sourceEnv, varName) ? sourceEnv[varName] : undefined;
    if (value === undefined) {
      throw new Error(
        `Servidor MCP "${serverId}" referencia a variável de ambiente ausente "${varName}" em ${fieldLabel}.`,
      );
    }
    return value;
  });
}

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

export type ResolvedMcpServerConfig =
  | ResolvedMcpHttpServerConfig
  | ResolvedMcpStdioServerConfig;

/**
 * Translates a declarative MCP server definition into the neutral runtime MCP config
 * shape, expanding `${VAR}` placeholders strictly at session creation time.
 */
export function resolveMcpServerConfig(
  serverId: string,
  definition: McpServerDefinition,
  options: {
    workingDirectory: string;
    sourceEnv?: NodeJS.ProcessEnv;
  },
): ResolvedMcpServerConfig {
  const sourceEnv = options.sourceEnv ?? process.env;
  const common: ResolvedMcpBaseConfig = {
    ...(definition.tools !== undefined ? { tools: [...definition.tools] } : {}),
    ...(definition.timeout !== undefined ? { timeout: definition.timeout } : {}),
    ...(definition.defer_tools !== undefined ? { deferTools: definition.defer_tools } : {}),
  };

  if ("url" in definition) {
    const url = expandMcpEnvPlaceholders(definition.url, serverId, "url", sourceEnv);
    if (!isValidMcpUrl(url)) {
      throw new Error(`Servidor MCP "${serverId}" resolveu uma URL inválida (esperado http:// ou https://).`);
    }
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(definition.headers)) {
      headers[k] = expandMcpEnvPlaceholders(v, serverId, `headers.${k}`, sourceEnv);
    }
    const httpConfig: ResolvedMcpHttpServerConfig = {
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
  const args = definition.args.map((arg, index) =>
    expandMcpEnvPlaceholders(arg, serverId, `args[${index}]`, sourceEnv),
  );
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(definition.env)) {
    env[k] = expandMcpEnvPlaceholders(v, serverId, `env.${k}`, sourceEnv);
  }
  const workingDirectory = definition.working_directory
    ? path.resolve(
        options.workingDirectory,
        expandMcpEnvPlaceholders(definition.working_directory, serverId, "working_directory", sourceEnv),
      )
    : undefined;

  const stdioConfig: ResolvedMcpStdioServerConfig = {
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
  private readonly workingDirectory: string;
  private readonly directories: string[];
  private readonly homeDir: string;
  private readonly preconfiguredServers?: Record<string, McpServerDefinition>;
  private readonly discoveredSources = new Map<string, DiscoveredMcpSource>();
  private readonly discoveryErrors: string[] = [];
  private readonly cache = new Map<string, McpServerDefinition>();
  private readonly inflight = new Map<string, Promise<McpServerDefinition>>();
  private readonly loadEvents: LoadedResourceEvent[] = [];
  private fileDiskReadCount = 0;
  private discovered = false;
  private discovery?: Promise<void>;

  constructor(options: McpRegistryOptions) {
    this.workingDirectory = path.resolve(options.workingDirectory);
    this.homeDir = options.homeDir ?? os.homedir();
    this.directories = (options.directories ?? []).map((dir) => path.resolve(dir));
    this.preconfiguredServers = options.configServers;
  }

  discover(): Promise<void> {
    this.discovery ??= this.scan().finally(() => { this.discovery = undefined; });
    return this.discovery;
  }

  private async scan(): Promise<void> {
    this.discovered = false;
    await Promise.allSettled(this.inflight.values());
    this.discoveredSources.clear();
    this.discoveryErrors.length = 0;
    this.cache.clear();
    this.inflight.clear();

    if (this.preconfiguredServers) {
      for (const [id, def] of Object.entries(this.preconfiguredServers)) {
        if (!McpServerIdSchema.safeParse(id).success) continue;
        this.discoveredSources.set(id, {
          kind: "config",
          definition: def,
          sourcePath: path.join(this.workingDirectory, ".devx", "config.toml"),
        });
      }
    } else {
      const loaded = await loadDevxConfig(this.workingDirectory, this.homeDir);
      for (const [id, def] of Object.entries(loaded.config.mcp_servers)) {
        this.discoveredSources.set(id, {
          kind: "config",
          definition: def,
          sourcePath: loaded.mcpServerSources[id]!,
        });
      }
    }

    for (const rootDir of this.directories) {
      let entries;
      try {
        entries = await readdir(rootDir, { withFileTypes: true });
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== "ENOENT") {
          this.discoveryErrors.push(`Não foi possível listar servidores MCP em ${rootDir} (${code}).`);
        }
        continue;
      }
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith(".toml")) continue;
        const id = entry.name.slice(0, -".toml".length);
        const filePath = path.join(rootDir, entry.name);
        if (!McpServerIdSchema.safeParse(id).success) {
          this.discoveryErrors.push(
            `Arquivo de servidor MCP ignorado (${filePath}): ID "${id}" inválido (use minúsculas, números, '-' ou '_').`,
          );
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

  async ensureDiscovered(): Promise<void> {
    if (!this.discovered) {
      await this.discover();
    }
  }

  listAvailableIds(): string[] {
    return Array.from(this.discoveredSources.keys()).sort();
  }

  has(id: string): boolean {
    return this.discoveredSources.has(id);
  }

  getLoadedIds(): string[] {
    return Array.from(this.cache.keys()).sort();
  }

  getFileDiskReadCount(): number {
    return this.fileDiskReadCount;
  }

  getLoadEvents(): LoadedResourceEvent[] {
    return [...this.loadEvents];
  }

  getDiscoveryErrors(): string[] {
    return [...this.discoveryErrors];
  }

  getSourceInfo(id: string): { kind: "config" | "file"; path: string } | undefined {
    const source = this.discoveredSources.get(id);
    if (!source) return undefined;
    return source.kind === "file"
      ? { kind: "file", path: source.filePath }
      : { kind: "config", path: source.sourcePath };
  }

  getWorkingDirectory(): string {
    return this.workingDirectory;
  }

  getHomeDir(): string {
    return this.homeDir;
  }

  async loadServer(id: string, context: McpLoadContext): Promise<McpServerDefinition> {
    await this.ensureDiscovered();
    const source = this.discoveredSources.get(id);
    if (!source) {
      const available = this.listAvailableIds().join(", ");
      throw new Error(
        `Servidor MCP desconhecido "${id}". Disponíveis: ${available || "(nenhum)"}`,
      );
    }

    const sourcePath = source.kind === "file" ? source.filePath : source.sourcePath;
    const emitEvent = (fromCache: boolean) => {
      const event: LoadedResourceEvent = {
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
        throw new Error(
          `Incompatibilidade de ID de servidor MCP em ${source.filePath}: nome do arquivo "${id}" != id "${parsed.id}"`,
        );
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
    } finally {
      if (this.inflight.get(id) === loadPromise) {
        this.inflight.delete(id);
      }
    }
  }
}
