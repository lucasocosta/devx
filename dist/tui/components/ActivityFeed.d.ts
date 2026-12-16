import React from "react";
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
}
export interface ActivityFeedProps {
    entries: ActivityEntry[];
    streamingText: string;
    activeAgent?: string;
    artifacts?: StageArtifactItem[];
    activeTab?: "feed" | "artifacts";
    scrollOffset?: number;
    maxVisible?: number;
    streamRows?: number;
}
export declare const ActivityFeed: React.FC<ActivityFeedProps>;
