import React from "react";
import type { WorkflowEngine, WorkflowRunOptions } from "../core/workflow-engine.js";
import type { WorkflowRunState } from "../core/types.js";
import type { RuntimeModelInfo } from "../runtime/agent-runtime.js";
import { type HarnessAppProps, type TuiWorkflowSummary } from "./App.js";
export declare function enterFullScreen(stdout?: NodeJS.WriteStream): () => void;
export declare function renderTui(view: (finish: () => void) => React.ReactElement, fullScreen: boolean): Promise<void>;
export declare function runHarnessTui(options: {
    engine: WorkflowEngine;
    runOptions: Omit<WorkflowRunOptions, "approvalHandler" | "task"> & {
        task?: string;
    };
    runtimeName: string;
    sandboxKind: string;
    availableWorkflows?: TuiWorkflowSummary[];
    availableAgentsCount?: number;
    availableSkillsCount?: number;
    availableModels?: RuntimeModelInfo[];
    loadModels?: () => Promise<RuntimeModelInfo[]>;
    onSaveDefaultModel?: HarnessAppProps["onSaveDefaultModel"];
    interactiveLoop?: boolean;
    fullScreen?: boolean;
}): Promise<WorkflowRunState | undefined>;
