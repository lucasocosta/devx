import type { SkillProvider } from "@microsoft/copilot-sdk";
import { type LoadedSkill, type SkillMetadata } from "./schemas.js";
import type { LoadedResourceEvent } from "./types.js";
export interface DiscoveredSkillEntry {
    id: string;
    directory: string;
    filePath: string;
}
export interface SkillFrontmatterResult {
    metadata: SkillMetadata;
    body: string;
}
/**
 * Parses a SKILL.md document with optional YAML-style frontmatter (`--- ... ---`).
 * Supports simple key: value and YAML arrays (`[a, b]` or `- item`) without extra dependencies.
 */
export declare function parseSkillMarkdown(rawContent: string, fallbackName: string): SkillFrontmatterResult;
export declare class SkillRegistry {
    private readonly privateDir?;
    private readonly directories;
    private readonly index;
    private readonly descriptorCache;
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
    /**
     * Computes the unique (case-insensitive) announced name for each skill folder ID
     * within a stage's allowed skill set. Uses the frontmatter `name` unless it collides
     * with another allowed folder ID or an earlier announced name.
     */
    resolveAnnouncedSkillNames(allowedSkillIds: readonly string[]): Promise<Map<string, string>>;
    /**
     * Builds a Microsoft Copilot SDK 2.0 SkillProvider scoped strictly to the skills
     * allowed for a specific workflow stage.
     *
     * - `listSkills()` returns lightweight descriptors without loading full skill bodies.
     * - `readSkill(name)` loads the full SKILL.md on demand when the agent/model invokes it,
     *   accepting either the announced name (case-insensitive) or the folder ID, and renders
     *   canonical frontmatter guaranteed to match the catalog descriptor.
     */
    createScopedCopilotSkillProvider(options: {
        stageId: string;
        allowedSkillIds: readonly string[];
        requiredSkills?: readonly LoadedSkill[];
        onLoaded?: (event: LoadedResourceEvent) => void;
    }): SkillProvider;
}
