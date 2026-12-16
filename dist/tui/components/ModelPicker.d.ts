import React from "react";
import type { RuntimeModelInfo } from "../../runtime/agent-runtime.js";
export interface ModelPickerProps {
    models: RuntimeModelInfo[];
    currentModel?: string;
    loading?: boolean;
    onSelect: (modelId: string | undefined, persist: boolean) => void;
    onCancel: () => void;
}
export declare const ModelPicker: React.FC<ModelPickerProps>;
