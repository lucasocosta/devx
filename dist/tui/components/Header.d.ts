import React from "react";
import type { RunBudget, TaskComplexity, UsageMetrics } from "../../core/types.js";
export interface HeaderProps {
    cliName?: string;
    appVersion?: string;
    workflowName: string;
    workflowId: string;
    complexity?: TaskComplexity;
    runtimeName: string;
    modelName?: string;
    reasoningEffort?: string;
    sandboxKind: string;
    status: string;
    task: string;
    elapsedSeconds?: number;
    usage?: UsageMetrics;
    budget?: RunBudget;
    attachmentsCount?: number;
    worktreeBranch?: string;
    autopilotEnabled?: boolean;
    /** Pulsa o badge de status quando há pedido humano pendente. */
    attentionBlink?: boolean;
}
export declare function formatDuration(seconds: number): string;
export declare const Header: React.FC<HeaderProps>;
