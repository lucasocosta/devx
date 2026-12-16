import { readdir } from "node:fs/promises";
import path from "node:path";
import { AgentDefinitionSchema, type AgentDefinition } from "./schemas.js";
import { parseTomlFile } from "./toml.js";
import type { LoadedResourceEvent } from "./types.js";

export interface DiscoveredAgentEntry {
  id: string;
  filePath: string;
}

export class AgentRegistry {
  private readonly directories: string[];
  private readonly index = new Map<string, DiscoveredAgentEntry>();
  private readonly loadedCache = new Map<string, AgentDefinition>();
  private readonly loadEvents: LoadedResourceEvent[] = [];
  private discovered = false;
  private diskReads = 0;

  constructor(directories: string[]) {
    this.directories = directories.map((dir) => path.resolve(dir));
  }

  /**
   * Scans agent directories for `*.toml` files without reading or parsing them eagerly.
   * Later directories override earlier ones (e.g., `.devx/agents` overrides built-in `agents`).
   */
  async discover(): Promise<void> {
    this.loadedCache.clear();
    this.index.clear();
    for (const rootDir of this.directories) {
      let entries;
      try {
        entries = await readdir(rootDir, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith(".toml")) continue;
        const id = entry.name.slice(0, -".toml".length);
        this.index.set(id, {
          id,
          filePath: path.join(rootDir, entry.name),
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
    return Array.from(this.index.keys()).sort();
  }

  has(id: string): boolean {
    return this.index.has(id);
  }

  getLoadedIds(): string[] {
    return Array.from(this.loadedCache.keys()).sort();
  }

  getDiskReadCount(): number {
    return this.diskReads;
  }

  getLoadEvents(): readonly LoadedResourceEvent[] {
    return this.loadEvents;
  }

  /**
   * Lazily parses and caches an agent TOML definition only when requested by a workflow stage.
   */
  async loadAgent(
    id: string,
    context: {
      stageId: string;
      trigger?: LoadedResourceEvent["trigger"];
      onLoaded?: (event: LoadedResourceEvent) => void;
    },
  ): Promise<AgentDefinition> {
    await this.ensureDiscovered();
    const entry = this.index.get(id);
    if (!entry) {
      throw new Error(
        `Agente desconhecido "${id}". Agentes disponíveis: ${this.listAvailableIds().join(", ") || "(nenhum)"}`,
      );
    }

    const trigger = context.trigger ?? "stage-required";
    const cached = this.loadedCache.get(id);
    if (cached) {
      const event: LoadedResourceEvent = {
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
      throw new Error(
        `O arquivo do agente "${entry.filePath}" declara id="${agent.id}" que não corresponde ao nome do arquivo "${id}.toml"`,
      );
    }

    this.loadedCache.set(id, agent);

    const event: LoadedResourceEvent = {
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
