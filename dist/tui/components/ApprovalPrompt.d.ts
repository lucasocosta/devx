import React from "react";
import { type ModalInput } from "../input.js";
import type { ModalMouseHandler } from "./AgentModal.js";
import type { GateDecision, HumanApprovalRequest } from "../../core/types.js";
export interface ApprovalPromptProps {
    request: HumanApprovalRequest;
    modalInput?: ModalInput;
    modalMouse?: React.MutableRefObject<ModalMouseHandler | null>;
    onResolve: (decision: GateDecision) => void;
    maxPreviewLines?: number;
    initialFeedbackMode?: boolean;
    initialFeedbackText?: string;
}
export declare const ApprovalPrompt: React.FC<ApprovalPromptProps>;
