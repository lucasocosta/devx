import React from "react";
import type { WorkflowEngine, WorkflowRunOptions } from "../core/workflow-engine.js";
import type { WorkflowRunState } from "../core/types.js";
import type { RuntimeModelInfo } from "../runtime/agent-runtime.js";
import { type TuiWorkflowStagePreview, type TuiWorkflowSummary } from "./components/ComposeView.js";
export type { TuiWorkflowStagePreview, TuiWorkflowSummary };
export interface HarnessAppProps {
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
    onSaveDefaultModel?: (modelId: string | null) => Promise<void | {
        defaultModel?: string;
    }> | void;
    /**
     * When true, the TUI stays open on completion until the user starts a new task or presses [Esc].
     */
    interactiveLoop?: boolean;
    onComplete?: (state: WorkflowRunState) => void;
    onError?: (error: Error) => void;
}
export declare const HarnessApp: React.FC<HarnessAppProps>;
