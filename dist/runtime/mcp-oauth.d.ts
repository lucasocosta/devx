import type { McpRegistry } from "../core/mcp-registry.js";
export type LoginPrompt = (server: string, origin: string, signal: AbortSignal) => Promise<boolean>;
type Store = {
    getPassword(signal?: AbortSignal): Promise<string | null>;
    setPassword(value: string, signal?: AbortSignal): Promise<void>;
    deleteCredential(signal?: AbortSignal): Promise<boolean>;
};
type Options = {
    signal?: AbortSignal;
    prompt?: LoginPrompt;
    store?: Store;
    browser?: (url: string) => Promise<void>;
};
export declare function authorize(id: string, url: URL, options?: Options): Promise<string | undefined>;
export declare function mcpCommand(registry: McpRegistry, args: string[]): Promise<void>;
export {};
