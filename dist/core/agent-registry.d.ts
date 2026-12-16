import { type AgentDefinition } from "./schemas.js";
import type { LoadedResourceEvent } from "./types.js";
export interface DiscoveredAgentEntry {
    id: string;
    filePath: string;
}
export declare class AgentRegistry {
    private readonly directories;
    private readonly index;
    private readonly loadedCache;
    private readonly loadEvents;
    private discovered;
    private diskReads;
    constructor(directories: string[]);
    /**
     * Scans agent directories for `*.toml` files without reading or parsing them eagerly.
     * Later directories override earlier ones (e.g., `.devx/agents` overrides built-in `agents`).
     */
    discover(): Promise<void>;
    ensureDiscovered(): Promise<void>;
    listAvailableIds(): string[];
    has(id: string): boolean;
    getLoadedIds(): string[];
    getDiskReadCount(): number;
    getLoadEvents(): readonly LoadedResourceEvent[];
    /**
     * Lazily parses and caches an agent TOML definition only when requested by a workflow stage.
     */
    loadAgent(id: string, context: {
        stageId: string;
        trigger?: LoadedResourceEvent["trigger"];
        onLoaded?: (event: LoadedResourceEvent) => void;
    }): Promise<AgentDefinition>;
}
