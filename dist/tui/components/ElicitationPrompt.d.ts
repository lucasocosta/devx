import React from "react";
import { type ModalInput } from "../input.js";
import type { ElicitationRequest, ElicitationResponse } from "../../core/types.js";
export interface ElicitationPromptProps {
    request: ElicitationRequest;
    modalInput?: ModalInput;
    onResolve: (response: ElicitationResponse) => void;
}
export declare const ElicitationPrompt: React.FC<ElicitationPromptProps>;
