import React from "react";
import { type ModalInput } from "../input.js";
import type { ShellAuthRequest, ShellAuthResponse } from "../../core/types.js";
export interface ShellAuthPromptProps {
    request: ShellAuthRequest;
    modalInput?: ModalInput;
    onResolve: (response: ShellAuthResponse) => void;
}
export declare const ShellAuthPrompt: React.FC<ShellAuthPromptProps>;
