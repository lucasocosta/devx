#!/usr/bin/env node
import { type TaskComplexity } from "./index.js";
export interface ParsedCliArgs {
    command: "tui" | "run" | "list" | "validate" | "models" | "help";
    subArgs?: string[];
    task?: string;
    workflowId?: string;
    complexity?: TaskComplexity;
    model?: string;
    cwd: string;
    mock: boolean;
    headless: boolean;
    autoApprove: boolean;
    recordPath?: string;
    replayPath?: string;
}
export declare function parseCliArgs(argv: string[], defaultCwd?: string): ParsedCliArgs;
export declare function runCli(argv: string[]): Promise<number>;
