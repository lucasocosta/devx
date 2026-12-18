import React from "react";
export interface InteractiveComposerProps {
    mode: "running" | "finished";
    value: string;
    interactiveLoop?: boolean;
    lastSentNote?: string | null;
    hasArtifacts?: boolean;
    activeTab?: "feed" | "artifacts";
    showDetails?: boolean;
    mouseEnabled?: boolean;
    hasHistory?: boolean;
    historySession?: {
        runId: string;
        resumableFromStage?: string;
    } | null;
}
export declare const InteractiveComposer: React.FC<InteractiveComposerProps>;
