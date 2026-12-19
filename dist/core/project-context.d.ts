import type { ProjectContextConfig } from "./config.js";
export declare const DEFAULT_PROJECT_CONTEXT_FILES: readonly ["AGENTS.md", "CLAUDE.md", ".github/copilot-instructions.md", ".devx/instructions.md"];
export declare const DEFAULT_PROJECT_CONTEXT_MAX_CHARS = 16000;
export interface ProjectContextSourceSummary {
    relativePath: string;
    chars: number;
    originalChars: number;
    truncated: boolean;
    origin: "auto" | "configured";
}
export interface ProjectContextSource extends ProjectContextSourceSummary {
    absolutePath: string;
    content: string;
}
export interface SkippedProjectContextFile {
    relativePath: string;
    reason: string;
    origin: "auto" | "configured";
}
export interface LoadedProjectContext {
    enabled: boolean;
    workingDirectory: string;
    maxChars: number;
    totalChars: number;
    sources: ProjectContextSource[];
    skipped: SkippedProjectContextFile[];
    promptBlock: string;
}
export declare function formatProjectContextBlock(sources: ProjectContextSource[]): string;
/**
 * Discovers project instruction files once per workflow run without enabling SDK
 * auto-discovery or executable hooks. Higher-precedence files (`.devx/instructions.md`
 * and explicitly configured `files`) receive budget priority when truncating.
 */
export declare function discoverProjectContext(workingDirectory: string, config?: ProjectContextConfig): Promise<LoadedProjectContext>;
