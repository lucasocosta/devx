import React from "react";
import type { GateDecision, HumanApprovalRequest } from "../../core/types.js";
export interface ApprovalPromptProps {
    request: HumanApprovalRequest;
    onResolve: (decision: GateDecision) => void;
    maxPreviewLines?: number;
    initialFeedbackMode?: boolean;
    initialFeedbackText?: string;
}
export declare const ApprovalPrompt: React.FC<ApprovalPromptProps>;
