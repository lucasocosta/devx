import React from "react";
import type { GateMode, ProjectContextSourceRef, StageExecutionKind, StageStatus, UsageMetrics } from "../../core/types.js";
export interface StageSummaryItem {
    id: string;
    kind?: StageExecutionKind;
    title: string;
    agent: string;
    model?: string;
    reasoningEffort?: string;
    gate: GateMode;
    status: StageStatus;
    attempt?: number;
    durationMs?: number;
    startedAtMs?: number;
}
export interface StagePipelineProps {
    stages: StageSummaryItem[];
    loadedAgents: string[];
    loadedSkills: string[];
    projectContextSources?: ProjectContextSourceRef[];
    totalAgentsCount?: number;
    totalSkillsCount?: number;
    spinnerFrame?: string;
    nowMs?: number;
    showDetails?: boolean;
    usage?: UsageMetrics;
    detailRows?: number;
}
export declare function pipelineDetails(count: number, limit: number, columns: number, usage?: UsageMetrics): {
    usageLines: string[];
    contextRows: number;
    stageCount: number;
    height: number;
};
export declare const StagePipeline: React.FC<StagePipelineProps>;
