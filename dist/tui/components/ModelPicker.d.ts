import React from "react";
import { type ModalInput } from "../input.js";
import { type ReasoningEffort } from "../../core/schemas.js";
import type { RuntimeModelInfo } from "../../runtime/agent-runtime.js";
export interface ModelPickerProps {
    models: RuntimeModelInfo[];
    currentModel?: string;
    currentEffort?: ReasoningEffort;
    loading?: boolean;
    modalInput?: ModalInput;
    onSelect: (modelId: string | undefined, persist: boolean, effort?: ReasoningEffort) => void;
    onCancel: () => void;
}
export declare const ModelPicker: React.FC<ModelPickerProps>;
