import React from "react";
import { type ModalInput } from "../input.js";
import type { WorktreeFinalizeDecision, WorktreeFinalizeRequest } from "../../core/types.js";
export interface WorktreeFinalizePromptProps {
    request: WorktreeFinalizeRequest;
    modalInput?: ModalInput;
    onResolve: (decision: WorktreeFinalizeDecision) => void;
    maxPreviewLines?: number;
}
export declare const WorktreeFinalizePrompt: React.FC<WorktreeFinalizePromptProps>;
