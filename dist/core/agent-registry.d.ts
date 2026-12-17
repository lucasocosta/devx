import { type AgentDefinition } from "./schemas.js";
import type { LoadedResourceEvent } from "./types.js";
export interface DiscoveredAgentEntry {
    id: string;
    filePath: string;
}
export declare class AgentRegistry {
    private readonly privateDir?;
    private readonly directories;
    private readonly index;
    private readonly loadedCache;
    private readonly loadEvents;
    private discovered;
    private discovery?;
    private diskReads;
    constructor(directories: string[], privateDir?: string | undefined);
    getDirectories(): string[];
    /**
     * Scans agent directories for `*.toml` files without reading or parsing them eagerly.
     * Later directories override earlier ones (private overrides shared).
     */
    discover(): Promise<void>;
    private scan;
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
