import React from "react";
import type { SessionRecord, SessionStore } from "../../core/session-store.js";
import type { ModalMouseHandler } from "./AgentModal.js";
import { type ModalInput } from "../input.js";
export interface SessionHistoryModalProps {
    sessionStore: SessionStore;
    workingDirectory: string;
    modalInput?: ModalInput;
    maxContentLines?: number;
    modalMouse?: React.MutableRefObject<ModalMouseHandler | null>;
    firstListRow?: number;
    onOpenSession: (session: SessionRecord) => void;
    onResumeSession: (session: SessionRecord) => void | Promise<void>;
    onClose: () => void;
}
export declare const SessionHistoryModal: React.FC<SessionHistoryModalProps>;
