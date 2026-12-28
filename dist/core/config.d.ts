import { z } from "zod";
import { type McpServerDefinition, type ReasoningEffort } from "./schemas.js";
import type { InfiniteSessionsConfig } from "./types.js";
export declare const ProjectContextConfigSchema: z.ZodObject<{
    enabled: z.ZodOptional<z.ZodBoolean>;
    max_chars: z.ZodOptional<z.ZodNumber>;
    files: z.ZodOptional<z.ZodArray<z.ZodString>>;
}, z.core.$strict>;
export type ProjectContextConfig = z.infer<typeof ProjectContextConfigSchema>;
export declare const ContextCompactionConfigSchema: z.ZodObject<{
    infinite_sessions: z.ZodOptional<z.ZodBoolean>;
    compaction_threshold: z.ZodOptional<z.ZodNumber>;
    buffer_exhaustion_threshold: z.ZodOptional<z.ZodNumber>;
}, z.core.$strict>;
export type ContextCompactionConfig = z.infer<typeof ContextCompactionConfigSchema>;
export declare function resolveInfiniteSessionsConfig(context?: ContextCompactionConfig): InfiniteSessionsConfig | undefined;
export declare const PermissionPolicyModeSchema: z.ZodEnum<{
    ask: "ask";
    rules: "rules";
    "approve-all": "approve-all";
}>;
export declare const SandboxModeSchema: z.ZodEnum<{
    required: "required";
    auto: "auto";
    off: "off";
}>;
export declare const WorktreeFinalizeSchema: z.ZodEnum<{
    apply: "apply";
    keep: "keep";
    discard: "discard";
}>;
export declare const SandboxSectionConfigSchema: z.ZodObject<{
    worktree_finalize: z.ZodOptional<z.ZodEnum<{
        apply: "apply";
        keep: "keep";
        discard: "discard";
    }>>;
    track_file_changes: z.ZodOptional<z.ZodBoolean>;
}, z.core.$strict>;
export type SandboxSectionConfig = z.infer<typeof SandboxSectionConfigSchema>;
export declare const PermissionsConfigSchema: z.ZodObject<{
    mode: z.ZodOptional<z.ZodEnum<{
        ask: "ask";
        rules: "rules";
        "approve-all": "approve-all";
    }>>;
    allow_read: z.ZodOptional<z.ZodArray<z.ZodString>>;
    allow_write: z.ZodOptional<z.ZodArray<z.ZodString>>;
    allow_shell: z.ZodOptional<z.ZodArray<z.ZodString>>;
    allow_url: z.ZodOptional<z.ZodArray<z.ZodString>>;
    allow_mcp: z.ZodOptional<z.ZodArray<z.ZodString>>;
    allow_scripts: z.ZodOptional<z.ZodArray<z.ZodString>>;
    trusted_workflows: z.ZodOptional<z.ZodArray<z.ZodString>>;
    secret_env: z.ZodOptional<z.ZodArray<z.ZodString>>;
    sandbox: z.ZodOptional<z.ZodEnum<{
        required: "required";
        auto: "auto";
        off: "off";
    }>>;
    sandbox_mcp_servers: z.ZodOptional<z.ZodBoolean>;
}, z.core.$strict>;
export type PermissionsConfig = z.infer<typeof PermissionsConfigSchema>;
export declare const DevxConfigSchema: z.ZodObject<{
    runtime: z.ZodOptional<z.ZodString>;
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
    mcp_servers: z.ZodDefault<z.ZodPipe<z.ZodUnknown, z.ZodRecord<z.ZodString, z.ZodUnion<readonly [z.ZodObject<{
        tools: z.ZodOptional<z.ZodArray<z.ZodString>>;
        timeout: z.ZodOptional<z.ZodNumber>;
        defer_tools: z.ZodOptional<z.ZodEnum<{
            never: "never";
            auto: "auto";
        }>>;
        type: z.ZodEnum<{
            http: "http";
            sse: "sse";
        }>;
        url: z.ZodString;
        headers: z.ZodDefault<z.ZodPipe<z.ZodUnknown, z.ZodRecord<z.ZodString, z.ZodString>>>;
    }, z.core.$strict>, z.ZodObject<{
        tools: z.ZodOptional<z.ZodArray<z.ZodString>>;
        timeout: z.ZodOptional<z.ZodNumber>;
        defer_tools: z.ZodOptional<z.ZodEnum<{
            never: "never";
            auto: "auto";
        }>>;
        type: z.ZodDefault<z.ZodEnum<{
            stdio: "stdio";
            local: "local";
        }>>;
        command: z.ZodString;
        args: z.ZodDefault<z.ZodArray<z.ZodString>>;
        env: z.ZodDefault<z.ZodPipe<z.ZodUnknown, z.ZodRecord<z.ZodString, z.ZodString>>>;
        working_directory: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>]>>>>;
    project_context: z.ZodOptional<z.ZodObject<{
        enabled: z.ZodOptional<z.ZodBoolean>;
        max_chars: z.ZodOptional<z.ZodNumber>;
        files: z.ZodOptional<z.ZodArray<z.ZodString>>;
    }, z.core.$strict>>;
    budget: z.ZodOptional<z.ZodObject<{
        max_ai_credits: z.ZodOptional<z.ZodNumber>;
        max_calls: z.ZodOptional<z.ZodNumber>;
    }, z.core.$strict>>;
    context: z.ZodOptional<z.ZodObject<{
        infinite_sessions: z.ZodOptional<z.ZodBoolean>;
        compaction_threshold: z.ZodOptional<z.ZodNumber>;
        buffer_exhaustion_threshold: z.ZodOptional<z.ZodNumber>;
    }, z.core.$strict>>;
    permissions: z.ZodOptional<z.ZodObject<{
        mode: z.ZodOptional<z.ZodEnum<{
            ask: "ask";
            rules: "rules";
            "approve-all": "approve-all";
        }>>;
        allow_read: z.ZodOptional<z.ZodArray<z.ZodString>>;
        allow_write: z.ZodOptional<z.ZodArray<z.ZodString>>;
        allow_shell: z.ZodOptional<z.ZodArray<z.ZodString>>;
        allow_url: z.ZodOptional<z.ZodArray<z.ZodString>>;
        allow_mcp: z.ZodOptional<z.ZodArray<z.ZodString>>;
        allow_scripts: z.ZodOptional<z.ZodArray<z.ZodString>>;
        trusted_workflows: z.ZodOptional<z.ZodArray<z.ZodString>>;
        secret_env: z.ZodOptional<z.ZodArray<z.ZodString>>;
        sandbox: z.ZodOptional<z.ZodEnum<{
            required: "required";
            auto: "auto";
            off: "off";
        }>>;
        sandbox_mcp_servers: z.ZodOptional<z.ZodBoolean>;
    }, z.core.$strict>>;
    sandbox: z.ZodOptional<z.ZodObject<{
        worktree_finalize: z.ZodOptional<z.ZodEnum<{
            apply: "apply";
            keep: "keep";
            discard: "discard";
        }>>;
        track_file_changes: z.ZodOptional<z.ZodBoolean>;
    }, z.core.$strict>>;
}, z.core.$strict>;
export type DevxConfig = z.infer<typeof DevxConfigSchema>;
export interface LoadedDevxConfig {
    config: DevxConfig;
    userConfigPath: string;
    projectConfigPath: string;
    loadedFrom: string[];
    mcpServerSources: Record<string, string>;
    ignoredLocalModelKeys?: string[];
}
export declare function resolveUserConfigPath(homeDir?: string): string;
export declare function resolveProjectConfigPath(workingDirectory: string): string;
/**
 * Loads ~/.devx/config.toml (global defaults) merged with <cwd>/.devx/config.toml (project overrides).
 */
export declare function loadDevxConfig(workingDirectory: string, homeDir?: string): Promise<LoadedDevxConfig>;
export declare function serializeDevxConfigToml(config: DevxConfig): string;
export interface SaveDevxConfigPatch {
    runtime?: string | null;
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
    /**
     * Optional MCP server updates; set an entry to `null` to remove it.
     */
    mcp_servers?: Record<string, McpServerDefinition | null>;
}
/**
 * Updates `~/.devx/config.toml` (global user config) cleanly.
 */
export declare function saveUserDevxConfig(patch: SaveDevxConfigPatch, homeDir?: string): Promise<{
    filePath: string;
    config: DevxConfig;
}>;
/**
 * Updates `<workingDirectory>/.devx/config.toml` (or `targetPath` when specified) cleanly.
 */
export declare function saveDevxConfig(workingDirectory: string, patch: SaveDevxConfigPatch, targetPath?: string): Promise<{
    filePath: string;
    config: DevxConfig;
}>;
