import React from "react";
import { type DOMElement } from "ink";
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
export interface PackedComposeStageItem {
    stage: TuiWorkflowStagePreview;
    index: number;
    title: string;
    badge: string;
    arrow: boolean;
}
/** Keep whole stages together whenever possible. Each continuation is scrollable. */
export declare function packComposeStageLines(stages: TuiWorkflowStagePreview[], innerWidth: number): PackedComposeStageItem[][];
export interface ComposeStageViewport {
    compact: boolean;
    minimal: boolean;
    lines: PackedComposeStageItem[][];
    visibleLines: PackedComposeStageItem[][];
    scrollOffset: number;
    maxScrollOffset: number;
    hasOverflow: boolean;
    showInlineHint: boolean;
    firstVisibleStage: number;
    lastVisibleStage: number;
}
export declare function computeComposeStageViewport(params: {
    stages: TuiWorkflowStagePreview[];
    columns?: number;
    rows?: number;
    stageScrollOffset?: number;
    hasAgentModelOverrides?: boolean;
    hasPreloadMarginZero?: boolean;
    hasPreloadRow?: boolean;
    isFullScreen?: boolean;
}): ComposeStageViewport;
export interface ComposeViewProps {
    taskDraft: string;
    workflowChoices: string[];
    columns?: number;
    rows?: number;
    isFullScreen?: boolean;
    stageScrollOffset?: number;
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
    availableMcpCount?: number;
    hasMcpManager?: boolean;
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
    autopilotEnabled?: boolean;
    autopilotNote?: string | null;
    uiUrl?: string | null;
    canOpenUi?: boolean;
    uiPendingCount?: number;
    uiAttentionBlink?: boolean;
    uiLinkRef?: React.RefObject<DOMElement>;
}
export declare function resolveComposeMatchedWorkflow(availableWorkflows: TuiWorkflowSummary[], selectedWorkflowChoice: string, taskDraft: string, detectedComplexity?: TaskComplexity): TuiWorkflowSummary | undefined;
export declare const ComposeView: React.FC<ComposeViewProps>;
