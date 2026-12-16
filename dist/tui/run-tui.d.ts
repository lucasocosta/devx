import type { WorkflowEngine, WorkflowRunOptions } from "../core/workflow-engine.js";
import type { WorkflowRunState } from "../core/types.js";
import type { RuntimeModelInfo } from "../runtime/agent-runtime.js";
import { type TuiWorkflowSummary } from "./App.js";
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
    onSaveDefaultModel?: (modelId: string | null) => Promise<void | {
        defaultModel?: string;
    }> | void;
    interactiveLoop?: boolean;
}): Promise<WorkflowRunState | undefined>;
