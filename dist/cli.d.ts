#!/usr/bin/env node
import { type ReasoningEffort, type TaskComplexity, type WorkflowRunState } from "./index.js";
export interface ParsedCliArgs {
    command: "tui" | "run" | "list" | "validate" | "doctor" | "models" | "workflow" | "history" | "resume" | "help";
    subArgs?: string[];
    task?: string;
    resumeTarget?: string;
    workflowId?: string;
    complexity?: TaskComplexity;
    model?: string;
    effort?: ReasoningEffort | "auto";
    cwd: string;
    explicitCwd?: boolean;
    mock: boolean;
    headless: boolean;
    autoApprove: boolean;
    force: boolean;
    all: boolean;
    json: boolean;
    includeSimulated: boolean;
    realOnly: boolean;
    limit?: number;
    days?: number;
    keep?: number;
    olderThanDays?: number;
    statusFilter?: WorkflowRunState["status"];
    initialArtifacts?: Record<string, string>;
    fromStage?: string;
    includeOptionalStages?: string[];
    skipOptionalStages?: string[];
    maxAiCredits?: number;
    maxCalls?: number;
    noProjectContext?: boolean;
    checkNetwork?: boolean;
    recordPath?: string;
    replayPath?: string;
}
export declare function parseCliArgs(argv: string[], defaultCwd?: string): ParsedCliArgs;
export declare function runCli(argv: string[]): Promise<number>;
