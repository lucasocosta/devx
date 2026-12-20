import React from "react";
import type { GateMode, RunAttachmentMetadata, TaskComplexity } from "../../core/types.js";
export interface TuiWorkflowStagePreview {
    id: string;
    title: string;
    gate: GateMode;
    optional?: boolean;
}
export interface TuiWorkflowSummary {
    id: string;
    name: string;
    complexities: TaskComplexity[];
    stageCount: number;
    keywords?: string[];
    priority?: number;
    stages?: TuiWorkflowStagePreview[];
}
export interface ComposeViewProps {
    taskDraft: string;
    workflowChoices: string[];
    columns?: number;
    selectedWorkflowChoice: string;
    selectedModel?: string;
    reasoningEffort?: string;
    modelStatusNote?: string | null;
    agentModelOverrides?: Record<string, string>;
    availableWorkflows: TuiWorkflowSummary[];
    detectedComplexity?: TaskComplexity;
    loadedCount?: number;
    availableAgentsCount: number;
    availableSkillsCount: number;
    initialArtifacts?: Record<string, string | {
        path?: string;
        content?: string;
    }>;
    attachments?: RunAttachmentMetadata[];
    attachmentNote?: {
        text: string;
        isError?: boolean;
    } | null;
    fromStage?: string;
    workingDirectory?: string;
    hasHistory?: boolean;
}
export declare const ComposeView: React.FC<ComposeViewProps>;
