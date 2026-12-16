import type { ContextWindowUsage, ToolFileEdit } from "../core/types.js";
export type ToolCategory = "read" | "search" | "edit" | "command" | "other";
export interface FormattableTool {
    toolName: string;
    toolTitle?: string;
    args?: unknown;
    argsSummary?: string;
    displayCommand?: string;
    readOnly?: boolean;
    mcpServer?: string;
    status: "running" | "ok" | "error";
    durationMs?: number;
    resultSummary?: string;
    detailedOutput?: string;
    fileEdits?: ToolFileEdit[];
    error?: string;
}
export interface FormattedToolAction {
    category: ToolCategory;
    verb: string;
    target: string;
    liveText: string;
}
export declare function classifyToolCategory(toolName: string, readOnly?: boolean): ToolCategory;
export declare function relativizePath(rawPath: string, workingDirectory?: string): string;
export declare function formatToolAction(tool: FormattableTool, workingDirectory?: string): FormattedToolAction;
export declare function summarizeToolCounts(tools: FormattableTool[]): string;
export declare function formatDurationMs(ms?: number): string;
export declare function formatContextBadge(ctx?: ContextWindowUsage): {
    text: string;
    percent: number;
    color: "gray" | "green" | "yellow" | "red";
} | undefined;
export declare function renderContextBar(percent: number, width?: number): string;
export declare function formatContextBreakdown(ctx: ContextWindowUsage): string | undefined;
export declare function buildToolPreviewLines(tool: FormattableTool, workingDirectory?: string, maxLines?: number): string[];
