#!/usr/bin/env node
import { type ReasoningEffort, type TaskComplexity } from "./index.js";
export interface ParsedCliArgs {
    command: "tui" | "run" | "list" | "validate" | "models" | "workflow" | "help";
    subArgs?: string[];
    task?: string;
    workflowId?: string;
    complexity?: TaskComplexity;
    model?: string;
    effort?: ReasoningEffort | "auto";
    cwd: string;
    mock: boolean;
    headless: boolean;
    autoApprove: boolean;
    force: boolean;
    initialArtifacts?: Record<string, string>;
    fromStage?: string;
    recordPath?: string;
    replayPath?: string;
}
export declare function parseCliArgs(argv: string[], defaultCwd?: string): ParsedCliArgs;
export declare function runCli(argv: string[]): Promise<number>;
