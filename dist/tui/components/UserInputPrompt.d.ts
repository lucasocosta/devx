import React from "react";
import { type ModalInput } from "../input.js";
import type { UserInputRequest, UserInputResponse } from "../../core/types.js";
export interface UserInputPromptProps {
    request: UserInputRequest;
    modalInput?: ModalInput;
    onResolve: (response: UserInputResponse) => void;
}
export declare const UserInputPrompt: React.FC<UserInputPromptProps>;
