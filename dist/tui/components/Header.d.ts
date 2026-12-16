import React from "react";
import type { TaskComplexity } from "../../core/types.js";
export interface HeaderProps {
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
}
export declare function formatDuration(seconds: number): string;
export declare const Header: React.FC<HeaderProps>;
