import { type LoadedSkill, type SkillMetadata } from "./schemas.js";
import type { LoadedResourceEvent } from "./types.js";
export interface RuntimeSkillDescriptor {
    name: string;
    description: string;
    userInvocable?: boolean;
    disableModelInvocation?: boolean;
    argumentHint?: string;
    directory?: string;
}
export interface RuntimeSkillProvider {
    listSkills(options?: {
        signal?: AbortSignal;
    }): Promise<RuntimeSkillDescriptor[]> | RuntimeSkillDescriptor[];
    readSkill(name: string, options?: {
        signal?: AbortSignal;
    }): Promise<string | null> | string | null;
}
export interface DiscoveredSkillEntry {
    id: string;
    directory: string;
    filePath: string;
}
export interface SkillFrontmatterResult {
    metadata: SkillMetadata;
    body: string;
}
export declare function parseSkillMarkdown(rawContent: string, fallbackName: string): SkillFrontmatterResult;
export interface ScopedSkillProvider extends RuntimeSkillProvider {
    announcedNames(): Promise<Map<string, string>>;
}
export declare class SkillRegistry {
    private readonly privateDir?;
    private readonly directories;
    private readonly index;
    private readonly descriptorCache;
    private readonly pendingReads;
    private readonly loadedCache;
    private readonly loadEvents;
    private discovered;
    private discovery?;
    private diskBodyReads;
    constructor(directories: string[], privateDir?: string | undefined);
    getDirectories(): string[];
    /**
     * Discovers skill folders without reading any SKILL.md content.
     * Later directories take precedence over earlier ones (private overrides shared).
     */
    discover(): Promise<void>;
    private scan;
    ensureDiscovered(): Promise<void>;
    listAvailableIds(): string[];
    has(id: string): boolean;
    getEntry(id: string): DiscoveredSkillEntry | undefined;
    getLoadedIds(): string[];
    getDiskBodyReadCount(): number;
    getLoadEvents(): readonly LoadedResourceEvent[];
    /**
     * Loads only lightweight metadata (frontmatter) for catalog listing.
     * Does NOT load or cache the full skill body.
     */
    getDescriptor(id: string): Promise<SkillMetadata>;
    /**
     * Lazily loads the full SKILL.md content from disk on demand and records load telemetry.
     */
    loadSkill(id: string, context: {
        stageId: string;
        trigger: LoadedResourceEvent["trigger"];
        onLoaded?: (event: LoadedResourceEvent) => void;
    }): Promise<LoadedSkill>;
    private readBody;
    /** Ignora entradas ausentes, mas não mascara erros de validação nem IDs ambíguos. */
    private catalog;
    resolveAnnouncedSkillNames(allowedSkillIds: readonly string[]): Promise<Map<string, string>>;
    /** Um único catálogo por sessão, compartilhado entre prompts, listagem e leituras concorrentes. */
    createScopedSkillProvider(options: {
        stageId: string;
        allowedSkillIds: readonly string[];
        requiredSkills?: readonly LoadedSkill[];
        onLoaded?: (event: LoadedResourceEvent) => void;
    }): ScopedSkillProvider;
    /** Alias legado de `createScopedSkillProvider` mantido por compatibilidade. */
    createScopedCopilotSkillProvider(options: {
        stageId: string;
        allowedSkillIds: readonly string[];
        requiredSkills?: readonly LoadedSkill[];
        onLoaded?: (event: LoadedResourceEvent) => void;
    }): ScopedSkillProvider;
}
