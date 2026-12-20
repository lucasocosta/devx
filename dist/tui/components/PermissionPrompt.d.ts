import React from "react";
import { type ModalInput } from "../input.js";
import type { PermissionPromptRequest, PermissionPromptResponse } from "../../core/types.js";
export interface PermissionPromptProps {
    request: PermissionPromptRequest;
    modalInput?: ModalInput;
    onResolve: (response: PermissionPromptResponse) => void;
    onEnableAutopilot?: () => void;
}
export declare const PermissionPrompt: React.FC<PermissionPromptProps>;
