import React from "react";
import type { InterventionDelivery } from "../../core/types.js";
export interface SentNoteInfo {
    text: string;
    delivery?: InterventionDelivery;
}
export interface InteractiveComposerProps {
    mode: "running" | "finished";
    value: string;
    interactiveLoop?: boolean;
    lastSentNote?: SentNoteInfo | string | null;
    hasArtifacts?: boolean;
    activeTab?: "feed" | "artifacts";
    showDetails?: boolean;
    mouseEnabled?: boolean;
    autopilotEnabled?: boolean;
    hasHistory?: boolean;
    historySession?: {
        runId: string;
        resumableFromStage?: string;
    } | null;
}
export declare const InteractiveComposer: React.FC<InteractiveComposerProps>;
