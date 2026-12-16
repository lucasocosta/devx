import { z } from "zod";
import { type ReasoningEffort } from "./schemas.js";
export declare const DevxConfigSchema: z.ZodObject<{
    default_reasoning_effort: z.ZodOptional<z.ZodEnum<{
        low: "low";
        medium: "medium";
        high: "high";
        xhigh: "xhigh";
    }>>;
    agent_efforts: z.ZodDefault<z.ZodRecord<z.ZodString, z.ZodEnum<{
        low: "low";
        medium: "medium";
        high: "high";
        xhigh: "xhigh";
    }>>>;
    default_model: z.ZodOptional<z.ZodString>;
    agent_models: z.ZodDefault<z.ZodRecord<z.ZodString, z.ZodString>>;
}, z.core.$strict>;
export type DevxConfig = z.infer<typeof DevxConfigSchema>;
export interface LoadedDevxConfig {
    config: DevxConfig;
    userConfigPath: string;
    projectConfigPath: string;
    loadedFrom: string[];
}
export declare function resolveUserConfigPath(homeDir?: string): string;
export declare function resolveProjectConfigPath(workingDirectory: string): string;
/**
 * Loads ~/.devx/config.toml (global defaults) merged with <cwd>/.devx/config.toml (project overrides).
 */
export declare function loadDevxConfig(workingDirectory: string, homeDir?: string): Promise<LoadedDevxConfig>;
export declare function serializeDevxConfigToml(config: DevxConfig): string;
export interface SaveDevxConfigPatch {
    default_reasoning_effort?: ReasoningEffort | null;
    agent_efforts?: Record<string, ReasoningEffort | null>;
    /**
     * Set a string to persist a default model, or `null` to clear it back to auto.
     */
    default_model?: string | null;
    /**
     * Per-agent overrides to merge; set an agent value to `null` to remove it.
     */
    agent_models?: Record<string, string | null>;
}
/**
 * Updates `<workingDirectory>/.devx/config.toml` (or `targetPath` when specified) cleanly.
 */
export declare function saveDevxConfig(workingDirectory: string, patch: SaveDevxConfigPatch, targetPath?: string): Promise<{
    filePath: string;
    config: DevxConfig;
}>;
