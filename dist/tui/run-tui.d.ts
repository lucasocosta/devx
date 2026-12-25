import React from "react";
import type { WorkflowEngine, WorkflowRunOptions } from "../core/workflow-engine.js";
import type { McpRegistry } from "../core/mcp-registry.js";
import type { SessionStore } from "../core/session-store.js";
import type { WorkflowRunState } from "../core/types.js";
import type { RuntimeModelInfo } from "../runtime/agent-runtime.js";
import { type HarnessAppProps, type TuiWorkflowSummary } from "./App.js";
export declare function enterFullScreen(stdout?: NodeJS.WriteStream): () => void;
export declare function renderTui(view: (finish: () => void) => React.ReactElement, fullScreen: boolean, exitOnCtrlC?: boolean): Promise<void>;
export declare function runHarnessTui(options: {
    engine: WorkflowEngine;
    sessionStore?: SessionStore;
    mcpRegistry?: McpRegistry;
    appVersion?: string;
    runOptions: Omit<WorkflowRunOptions, "approvalHandler" | "task"> & {
        task?: string;
    };
    runtimeName: string;
    sandboxKind: string;
    availableWorkflows?: TuiWorkflowSummary[];
    availableAgentsCount?: number;
    availableSkillsCount?: number;
    availableMcpCount?: number;
    availableModels?: RuntimeModelInfo[];
    loadModels?: () => Promise<RuntimeModelInfo[]>;
    onSaveDefaultModel?: HarnessAppProps["onSaveDefaultModel"];
    interactiveLoop?: boolean;
    fullScreen?: boolean;
}): Promise<WorkflowRunState | undefined>;
