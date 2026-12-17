import React from "react";
import type { FeedRow } from "../feed-model.js";
export interface ActivityEntry {
    id: string;
    kind: "info" | "agent" | "tool" | "skill" | "decision" | "intervention" | "error";
    label: string;
    detail: string;
    meta?: string;
}
export interface StageArtifactItem {
    stageId: string;
    stageTitle: string;
    agentId: string;
    attempt: number;
    content: string;
    paths?: string[];
}
export interface ActivityFeedProps {
    rows: FeedRow[];
    selectedRowId?: string;
    streamingText: string;
    activeAgent?: string;
    spinnerFrame?: string;
    artifacts?: StageArtifactItem[];
    activeTab?: "feed" | "artifacts";
    scrollOffset?: number;
    maxVisible?: number;
    streamRows?: number;
}
export declare function feedTabLabels(tab: "feed" | "artifacts", count: number): string[];
export declare const ActivityFeed: React.FC<ActivityFeedProps>;
