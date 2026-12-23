import React from "react";
import type { ReasoningEffort } from "../core/schemas.js";
import type { WorkflowEngine, WorkflowRunOptions } from "../core/workflow-engine.js";
import { type SessionStore } from "../core/session-store.js";
import type { WorkflowRunState } from "../core/types.js";
import type { RuntimeModelInfo } from "../runtime/agent-runtime.js";
import { type TuiWorkflowStagePreview, type TuiWorkflowSummary } from "./components/ComposeView.js";
export type { TuiWorkflowStagePreview, TuiWorkflowSummary };
export interface HarnessAppProps {
    engine: WorkflowEngine;
    sessionStore?: SessionStore;
    runOptions: Omit<WorkflowRunOptions, "approvalHandler" | "userInputHandler" | "permissionHandler" | "shellAuthHandler" | "task"> & {
        task?: string;
    };
    runtimeName: string;
    sandboxKind: string;
    availableWorkflows?: TuiWorkflowSummary[];
    availableAgentsCount?: number;
    availableSkillsCount?: number;
    availableModels?: RuntimeModelInfo[];
    loadModels?: () => Promise<RuntimeModelInfo[]>;
    onSaveDefaultModel?: (modelId: string | null, effort?: ReasoningEffort) => Promise<void | {
        defaultModel?: string;
        defaultReasoningEffort?: ReasoningEffort;
    }> | void;
    /**
     * When true, the TUI stays open on completion until the user starts a new task or presses [Esc].
     */
    interactiveLoop?: boolean;
    /**
     * When true, the TUI stretches to occupy the entire terminal viewport (width x height).
     */
    fullScreen?: boolean;
    onComplete?: (state: WorkflowRunState) => void;
    onError?: (error: Error) => void;
    /** Ctrl+C durante uma execução, antes de fechar a TUI ou de abortar pelo pedido de permissão. */
    onInterrupt?: () => void;
}
export declare function parseAutopilotCommand(raw: string): "toggle" | "on" | "off" | null;
export declare const HarnessApp: React.FC<HarnessAppProps>;
