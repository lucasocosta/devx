import { type ToolDefinition } from "./schemas.js";
import type { LoadedResourceEvent } from "./types.js";
export declare function toolIdError(id: string): string | undefined;
export interface ToolLoadContext {
    stageId: string;
    trigger?: LoadedResourceEvent["trigger"];
    onLoaded?: (event: LoadedResourceEvent) => void;
}
/**
 * Lazy on-demand registry for custom script tools (`tools/<id>.toml`).
 * Discovery indexes filenames only without reading or parsing TOML bodies until a stage needs them.
 */
export declare class ToolRegistry {
    private readonly privateDir?;
    private readonly directories;
    private readonly scriptRootsByDir;
    private readonly discoveredPaths;
    private readonly discoveredScriptRoots;
    private readonly cache;
    private readonly loadEvents;
    private diskReadCount;
    private discovery?;
    private readonly pending;
    private readonly discoveryErrors;
    getDiscoveryErrors(directory?: string): string[];
    constructor(directories: string[], scriptRootsByDir?: Record<string, string>, privateDir?: string | undefined);
    getDirectories(): string[];
    getScriptRootsByDir(): Record<string, string>;
    getScriptRoot(id: string): string | undefined;
    discover(): Promise<void>;
    private discovered;
    private scanDirectories;
    ensureDiscovered(): Promise<void>;
    listAvailableIds(): string[];
    has(id: string): boolean;
    getLoadedIds(): string[];
    getDiskReadCount(): number;
    getLoadEvents(): LoadedResourceEvent[];
    loadTool(id: string, context: ToolLoadContext): Promise<ToolDefinition>;
    private readDefinition;
}
export declare function buildToolJsonSchema(tool: ToolDefinition): Record<string, unknown>;
export declare function validateToolArguments(tool: ToolDefinition, rawArgs: unknown): {
    ok: true;
    value: Record<string, unknown>;
} | {
    ok: false;
    error: string;
};
