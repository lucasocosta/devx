import React from "react";
import { type ModalInput } from "../input.js";
import type { MouseEvent } from "../mouse.js";
export interface ErrorDetailInfo {
    kind: "blocked" | "error";
    reason: string;
    actionRequired?: string;
    stageId?: string;
    callPath?: string;
    diagnosticPaths?: string[];
}
export interface ErrorDetailModalProps {
    detail: ErrorDetailInfo;
    maxContentLines: number;
    modalInput: ModalInput;
    modalMouse: React.MutableRefObject<((ev: MouseEvent) => void) | null>;
    onClose: () => void;
}
export declare const ErrorDetailModal: React.FC<ErrorDetailModalProps>;
