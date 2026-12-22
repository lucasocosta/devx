export interface ArtifactPathContext {
    artifactsDir?: string;
    runId: string;
    runSlug: string;
    workflowId: string;
    stageId?: string;
    workingDirectory: string;
}
/**
 * Generates a safe, readable kebab-case slug from a natural-language task.
 */
export declare function slugifyTask(task: string, fallback: string): string;
/**
 * Formats a POSIX-style relative path when `targetPath` is inside `workingDirectory`,
 * otherwise returns `targetPath`.
 */
export declare function formatRelativeArtifactPath(targetPath: string, workingDirectory: string): string;
export declare function interpolateArtifactTemplate(template: string, context: ArtifactPathContext): string;
export declare function isReservedWorkspacePath(value: string): boolean;
/**
 * Resolves a workflow/stage artifact path template strictly inside `workingDirectory`.
 */
export declare function resolveWorkspaceArtifactPath(template: string, context: ArtifactPathContext, label?: string): Promise<{
    absolutePath: string;
    relativePath: string;
}>;
export declare function writeWorkspaceArtifact(absolutePath: string, workingDirectory: string, content: string | Uint8Array): Promise<void>;
/** Verifica todos os destinos antes da primeira escrita e desfaz o lote em caso de erro. */
export declare function publishParallelArtifacts(outputs: readonly {
    absolutePath?: string;
    content: string;
}[], cwd: string, signal?: AbortSignal): Promise<void>;
export declare function assertRegularFileUnderRoot(rootDir: string, targetPath: string, label?: string): Promise<string>;
export declare function assertWorkspaceRegularFile(workingDirectory: string, targetPath: string, label?: string): Promise<string>;
export declare function readArtifactFileIfExists(filePath: string, workingDirectory: string): Promise<string | undefined>;
export declare function readArtifactBytesIfExists(filePath: string, workingDirectory: string): Promise<Buffer | undefined>;
/** Match complete headings outside Markdown code fences, allowing numbering and accents. */
export declare function findMissingRequiredSections(content: string, requiredSections: string[]): string[];
