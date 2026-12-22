import React from "react";
import { type ModalInput } from "../input.js";
import type { ShellAuthRequest, ShellAuthResponse } from "../../core/types.js";
export interface ShellAuthPromptProps {
    request: ShellAuthRequest;
    modalInput?: ModalInput;
    /** O teclado ainda está em outro campo; não convida a digitar a credencial. */
    paused?: boolean;
    onResolve: (response: ShellAuthResponse) => void;
}
export declare const ShellAuthPrompt: React.FC<ShellAuthPromptProps>;
