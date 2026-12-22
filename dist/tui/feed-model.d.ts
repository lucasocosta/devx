import type { ContextWindowUsage, GateMode, PermissionDecisionRecord, ProducedArtifactRef, StageExecutionKind, StageStatus, ToolFileEdit, UsageMetrics } from "../core/types.js";
import type { StageSummaryItem } from "./components/StagePipeline.js";
export interface ToolCallRecord {
    toolCallId: string;
    stageKey: string;
    stageId: string;
    agentId: string;
    toolName: string;
    toolTitle?: string;
    args?: unknown;
    argsSummary?: string;
    displayCommand?: string;
    readOnly?: boolean;
    mcpServer?: string;
    status: "running" | "ok" | "error";
    startedAtMs: number;
    durationMs?: number;
    resultSummary?: string;
    detailedOutput?: string;
    fileEdits?: ToolFileEdit[];
    error?: string;
}
export interface SubagentRunRecord {
    toolCallId?: string;
    name: string;
    displayName: string;
    status: "running" | "ok" | "error";
}
export interface StageRunRecord {
    key: string;
    stageId: string;
    stageTitle: string;
    stageKind?: StageExecutionKind;
    agentId: string;
    attempt: number;
    gate: GateMode;
    model?: string;
    reasoningEffort?: string;
    status: StageStatus;
    startedAtMs: number;
    durationMs?: number;
    requiredSkills: string[];
    optionalSkills: string[];
    customTools?: string[];
    mcpServers?: string[];
    loadedSkills: Array<{
        id: string;
        trigger: string;
        fromCache: boolean;
    }>;
    invokedSkills: string[];
    subagents: SubagentRunRecord[];
    tools: ToolCallRecord[];
    omittedTools?: number;
    /** null after an agent message, undefined for older sessions without event order. */
    lastCompletedToolId?: string | null;
    outputSummary?: string;
    output?: string;
    producedArtifacts?: ProducedArtifactRef[];
    verdict?: string;
    verdictTarget?: string;
    error?: string;
    usage: UsageMetrics;
    compactions?: number;
    lastInputTokens?: number;
    contextWindow?: ContextWindowUsage;
}
export type FeedTimelineItem = 
/** `merged` conta decisões automáticas da mesma etapa que saíram da timeline pelo limite. */
{
    kind: "permission";
    id: string;
    record: PermissionDecisionRecord;
    merged?: number;
} | {
    kind: "stage";
    id: string;
    stageKey: string;
} | {
    kind: "event";
    id: string;
    entryKind: "info" | "decision" | "intervention" | "error";
    label: string;
    detail: string;
    meta?: string;
};
/**
 * Acrescenta um item e, acima do limite, descarta o mais antigo que possa sair.
 * A linha da etapa sempre fica, pois as ferramentas e o progresso dependem dela.
 * Permissões automáticas são somadas à primeira da etapa para manter a contagem.
 */
export declare function appendTimelineItem(timeline: FeedTimelineItem[], item: FeedTimelineItem): FeedTimelineItem[];
export type FeedRow = {
    id: string;
    kind: "stage";
    stageKey: string;
    stage: StageRunRecord;
    expanded: boolean;
    selectable: true;
    summaryText: string;
    badgeText?: string;
    badgeColor?: "gray" | "green" | "yellow" | "red" | "blue" | "magenta";
    durationText: string;
} | {
    id: string;
    kind: "stage_summary";
    stageKey: string;
    text: string;
    isError?: boolean;
    selectable: false;
} | {
    id: string;
    kind: "live_tool";
    stageKey: string;
    text: string;
    selectable: false;
} | {
    id: string;
    kind: "tool";
    stageKey: string;
    toolCallId: string;
    tool: ToolCallRecord;
    verb: string;
    target: string;
    durationText: string;
    expanded: boolean;
    selectable: true;
} | {
    id: string;
    kind: "tool_detail";
    stageKey: string;
    toolCallId: string;
    text: string;
    isHint?: boolean;
    selectable: false;
} | {
    id: string;
    kind: "event";
    entryKind: "info" | "decision" | "intervention" | "error";
    label: string;
    detail: string;
    meta?: string;
    selectable: false;
};
export declare function createStageRunRecord(params: {
    key?: string;
    stageId: string;
    stageTitle: string;
    stageKind?: StageExecutionKind;
    agentId: string;
    attempt: number;
    gate: GateMode;
    model?: string;
    reasoningEffort?: string;
    requiredSkills: string[];
    optionalSkills: string[];
    customTools?: string[];
    mcpServers?: string[];
    startedAtMs?: number;
}): StageRunRecord;
export declare function buildFeedRows(params: {
    timeline: FeedTimelineItem[];
    stageRuns: Record<string, StageRunRecord>;
    expandedStages: ReadonlyMap<string, boolean>;
    showDetails?: boolean;
    expandedTools: ReadonlySet<string>;
    workingDirectory?: string;
    nowMs?: number;
}): FeedRow[];
export interface StageHitRegion {
    stageId: string;
    /** 1-based inclusive start column */
    startCol: number;
    /** 1-based inclusive end column */
    endCol: number;
}
export interface StagePipelineWindow {
    start: number;
    end: number;
    focusIndex: number;
    hasLeftEllipsis: boolean;
    hasRightEllipsis: boolean;
    /** Prefix of an oversized, single visible label, excluding its icon and space. */
    clippedText?: string;
}
export declare function stagePipelineWidth(columns: number): number;
export declare function activeStageIndex(stages: StageSummaryItem[]): number;
export declare function stageElapsedText(stage: StageSummaryItem, nowMs?: number): string;
/**
 * Computes the visible slice of stages in the 1-line StagePipeline stepper,
 * keeping the currently active stage in view when a workflow has many stages.
 */
export declare function computeStagePipelineWindow(stages: StageSummaryItem[], nowMs?: number, width?: number): StagePipelineWindow;
/**
 * Computes exact 1-based terminal column ranges for each stage in the
 * 1-line StagePipeline stepper so mouse clicks open the exact clicked stage.
 */
export declare function computeStagePipelineHitRegions(stages: StageSummaryItem[], nowMs?: number, leftPadding?: number, width?: number): StageHitRegion[];
export declare function withToolHistory(stage: StageRunRecord, tools: ToolCallRecord[], limit?: number): StageRunRecord;
export declare function stageToolSummary(stage: StageRunRecord): string;
