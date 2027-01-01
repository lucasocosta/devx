import React from "react";
import { type DOMElement } from "ink";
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
    hasMcpManager?: boolean;
    uiUrl?: string | null;
    canOpenUi?: boolean;
    uiPendingCount?: number;
    uiAttentionBlink?: boolean;
    uiLinkRef?: React.RefObject<DOMElement>;
    canResume?: boolean;
    resumeAdjustment?: string | null;
    historySession?: {
        runId: string;
        resumableFromStage?: string;
    } | null;
}
export declare const InteractiveComposer: React.FC<InteractiveComposerProps>;
/** Rascunho que segura o teclado enquanto um pedido aguarda resposta. */
export declare const HeldDraft: React.FC<{
    value: string;
}>;
