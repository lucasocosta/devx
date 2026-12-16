import React from "react";
import { type ModalInput } from "../input.js";
import { type StageRunRecord } from "../feed-model.js";
import { type MouseEvent } from "../mouse.js";
export type AgentModalTab = "overview" | "actions" | "output";
export type ModalMouseHandler = (event: MouseEvent) => void;
export interface AgentModalProps {
    stageRun: StageRunRecord;
    initialTab?: AgentModalTab;
    initialToolCallId?: string;
    workingDirectory?: string;
    spinnerFrame?: string;
    nowMs?: number;
    maxContentLines?: number;
    modalInput?: ModalInput;
    modalMouse?: React.MutableRefObject<ModalMouseHandler | null>;
    /** 1-based row where this modal box begins (used for mouse hit-testing). */
    topRow?: number;
    onClose: () => void;
}
export declare const AgentModal: React.FC<AgentModalProps>;
