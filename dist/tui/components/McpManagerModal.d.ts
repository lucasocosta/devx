import React from "react";
import { type ModalInput } from "../input.js";
import type { McpRegistry } from "../../core/mcp-registry.js";
import { type McpServerDefinition } from "../../core/schemas.js";
import { type McpServerStatusItem, type McpTestResult } from "../../runtime/mcp-oauth.js";
export interface McpManagerOperations {
    inspect: (signal: AbortSignal) => Promise<{
        items: McpServerStatusItem[];
        discoveryErrors: string[];
    }>;
    test: (id: string, signal: AbortSignal, options?: {
        allowUntrustedNetwork?: boolean;
    }) => Promise<McpTestResult>;
    login: (id: string, signal: AbortSignal, onStatus: (msg: string) => void, options?: {
        allowUntrustedNetwork?: boolean;
    }) => Promise<{
        ok: boolean;
        tokenPresent: boolean;
        message: string;
    }>;
    logout: (id: string, signal: AbortSignal) => Promise<{
        removed: boolean;
        message: string;
    }>;
    save: (input: {
        id: string;
        definition: McpServerDefinition;
        scope: "global" | "project";
    }) => Promise<{
        filePath: string;
    }>;
    remove: (id: string, scope: "global" | "project", signal: AbortSignal) => Promise<{
        filePath: string;
        credentialRemoved: boolean;
    }>;
}
export interface McpManagerModalProps {
    mcpRegistry?: McpRegistry;
    workingDirectory: string;
    homeDir?: string;
    modalInput?: ModalInput;
    maxContentLines?: number;
    ops?: Partial<McpManagerOperations>;
    onCountChange?: (count: number) => void;
    onClose: () => void;
}
/**
 * Divide um comando stdio simples respeitando aspas simples/duplas sem shell,
 * preservando barras invertidas literais de caminhos Windows (`C:\Users\...`).
 */
export declare function splitCommandArgs(raw: string): {
    command: string;
    args: string[];
} | undefined;
export declare const McpManagerModal: React.FC<McpManagerModalProps>;
