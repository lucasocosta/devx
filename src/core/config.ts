import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { normalizeContextPath, readWorkspaceText } from "./workspace-text.js";
import { z } from "zod";
import { parseTomlString } from "./toml.js";
import {
  BudgetConfigSchema,
  ModelIdSchema,
  AgentIdSchema,
  EnvVarNameSchema,
  McpServerIdSchema,
  McpServerDefinitionSchema,
  ReasoningEffortSchema,
  RuntimeIdSchema,
  type BudgetConfig,
  type McpServerDefinition,
  type ReasoningEffort,
} from "./schemas.js";
import type { InfiniteSessionsConfig } from "./types.js";

const McpServersRecordSchema = z
  .unknown()
  .refine(
    (value) =>
      !value ||
      typeof value !== "object" ||
      !["__proto__", "constructor", "prototype"].some((k) => Object.hasOwn(value, k)),
    "ID de servidor MCP reservado.",
  )
  .pipe(z.record(McpServerIdSchema, McpServerDefinitionSchema));

export const ProjectContextConfigSchema = z.strictObject({
  enabled: z.boolean().optional(),
  max_chars: z.number().int().min(500).max(200_000).optional(),
  files: z.array(z.string().refine(value => !!normalizeContextPath(value), "Caminho de contexto inválido.")).max(20).optional(),
});

export type ProjectContextConfig = z.infer<typeof ProjectContextConfigSchema>;

export const ContextCompactionConfigSchema = z
  .strictObject({
    infinite_sessions: z.boolean().optional(),
    compaction_threshold: z
      .number()
      .finite()
      .min(0.5, "compaction_threshold deve estar entre 0.5 e 0.95.")
      .max(0.95, "compaction_threshold deve estar entre 0.5 e 0.95.")
      .optional(),
    buffer_exhaustion_threshold: z
      .number()
      .finite()
      .min(0.5, "buffer_exhaustion_threshold deve estar entre 0.5 e 0.99.")
      .max(0.99, "buffer_exhaustion_threshold deve estar entre 0.5 e 0.99.")
      .optional(),
  })
  .superRefine((cfg, ctx) => {
    if (
      cfg.compaction_threshold !== undefined &&
      cfg.buffer_exhaustion_threshold !== undefined &&
      cfg.compaction_threshold >= cfg.buffer_exhaustion_threshold
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["compaction_threshold"],
        message: "compaction_threshold deve ser menor que buffer_exhaustion_threshold.",
      });
    }
  });

export type ContextCompactionConfig = z.infer<typeof ContextCompactionConfigSchema>;

export function resolveInfiniteSessionsConfig(
  context?: ContextCompactionConfig,
): InfiniteSessionsConfig | undefined {
  if (!context) return undefined;
  const resolved: InfiniteSessionsConfig = {};
  if (context.infinite_sessions !== undefined) resolved.enabled = context.infinite_sessions;
  if (context.compaction_threshold !== undefined) {
    resolved.backgroundCompactionThreshold = context.compaction_threshold;
  }
  if (context.buffer_exhaustion_threshold !== undefined) {
    resolved.bufferExhaustionThreshold = context.buffer_exhaustion_threshold;
  }
  return Object.keys(resolved).length > 0 ? resolved : undefined;
}

export const PermissionPolicyModeSchema = z.enum(["ask", "rules", "approve-all"]);
export const SandboxModeSchema = z.enum(["off", "auto", "required"]);
export const WorktreeFinalizeSchema = z.enum(["keep", "apply", "discard"]);

export const SandboxSectionConfigSchema = z.strictObject({
  worktree_finalize: WorktreeFinalizeSchema.optional(),
  track_file_changes: z.boolean().optional(),
});

export type SandboxSectionConfig = z.infer<typeof SandboxSectionConfigSchema>;

const PermissionRuleListSchema = z.array(z.string().trim().min(1, "Regra de permissão não pode ser vazia.")).max(200);

export const PermissionsConfigSchema = z.strictObject({
  mode: PermissionPolicyModeSchema.optional(),
  allow_read: PermissionRuleListSchema.optional(),
  allow_write: PermissionRuleListSchema.optional(),
  allow_shell: PermissionRuleListSchema.optional(),
  allow_url: PermissionRuleListSchema.optional(),
  allow_mcp: PermissionRuleListSchema.optional(),
  allow_scripts: PermissionRuleListSchema.optional(),
  trusted_workflows: PermissionRuleListSchema.optional(),
  secret_env: z.array(EnvVarNameSchema).max(200).optional(),
  sandbox: SandboxModeSchema.optional(),
  sandbox_mcp_servers: z.boolean().optional(),
});

export type PermissionsConfig = z.infer<typeof PermissionsConfigSchema>;

export const DevxConfigSchema = z.strictObject({
  runtime: RuntimeIdSchema.optional(),
  default_reasoning_effort: ReasoningEffortSchema.optional(),
  agent_efforts: z.record(AgentIdSchema, ReasoningEffortSchema).default({}),
  default_model: ModelIdSchema.optional(),
  agent_models: z.record(AgentIdSchema, ModelIdSchema).default({}),
  mcp_servers: McpServersRecordSchema.default({}),
  project_context: ProjectContextConfigSchema.optional(),
  budget: BudgetConfigSchema.optional(),
  context: ContextCompactionConfigSchema.optional(),
  permissions: PermissionsConfigSchema.optional(),
  sandbox: SandboxSectionConfigSchema.optional(),
});

export type DevxConfig = z.infer<typeof DevxConfigSchema>;

export interface LoadedDevxConfig {
  config: DevxConfig;
  userConfigPath: string;
  projectConfigPath: string;
  loadedFrom: string[];
  mcpServerSources: Record<string, string>;
  ignoredLocalModelKeys?: string[];
}

export function resolveUserConfigPath(homeDir = os.homedir()): string {
  return path.join(path.resolve(homeDir), ".devx", "config.toml");
}

export function resolveProjectConfigPath(workingDirectory: string): string {
  return path.join(path.resolve(workingDirectory), ".devx", "config.toml");
}

const modelKeys = ["default_model", "default_reasoning_effort", "agent_models", "agent_efforts"] as const;

async function readConfig(filePath: string, ignoredLocalModelKeys?: string[]): Promise<DevxConfig | undefined> {
  try {
    const dir = path.dirname(filePath);
    const root = path.basename(dir) === ".devx" ? path.dirname(dir) : dir;
    const { text } = await readWorkspaceText(root, path.relative(root, filePath).split(path.sep).join("/"), 1024 * 1024);
    if (!ignoredLocalModelKeys) return parseTomlString(text, DevxConfigSchema, filePath);
    // Preferências legadas podem usar valores que o esquema atual já não aceita.
    const projectSchema = z.preprocess(raw => {
      const project = { ...raw as Record<string, unknown> };
      for (const key of modelKeys) {
        if (Object.hasOwn(project, key)) ignoredLocalModelKeys.push(key);
        delete project[key];
      }
      return project;
    }, DevxConfigSchema);
    return parseTomlString(text, projectSchema, filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

/**
 * Loads ~/.devx/config.toml (global defaults) merged with <cwd>/.devx/config.toml (project overrides).
 */
export async function loadDevxConfig(
  workingDirectory: string,
  homeDir = os.homedir(),
): Promise<LoadedDevxConfig> {
  const userConfigPath = resolveUserConfigPath(homeDir);
  const projectConfigPath = resolveProjectConfigPath(workingDirectory);
  const loadedFrom: string[] = [];
  const mcpServerSources: Record<string, string> = {};
  const ignoredLocalModelKeys: string[] = [];

  let merged: DevxConfig = {
    agent_models: {},
    agent_efforts: {},
    mcp_servers: {},
  };

  const uniquePaths = Array.from(new Set([userConfigPath, projectConfigPath]));

  for (const cfgPath of uniquePaths) {
    const isUserConfig = cfgPath === userConfigPath;
    const parsed = await readConfig(cfgPath, isUserConfig ? undefined : ignoredLocalModelKeys);
    if (!parsed) continue;
    loadedFrom.push(cfgPath);
    for (const id of Object.keys(parsed.mcp_servers)) mcpServerSources[id] = cfgPath;
    merged = {
      // Only ~/.devx/config.toml may select the default runtime.
      runtime: isUserConfig ? (parsed.runtime ?? merged.runtime) : merged.runtime,
      default_reasoning_effort: parsed.default_reasoning_effort ?? merged.default_reasoning_effort,
      agent_efforts: { ...merged.agent_efforts, ...parsed.agent_efforts },
      default_model: parsed.default_model ?? merged.default_model,
      agent_models: { ...merged.agent_models, ...parsed.agent_models },
      // Replace each MCP server definition wholesale by ID so project overrides never mix global headers/env with local URL/command.
      mcp_servers: {
        ...merged.mcp_servers,
        ...parsed.mcp_servers,
      },
      ...(parsed.project_context || merged.project_context
        ? {
            project_context: {
              ...merged.project_context,
              ...parsed.project_context,
            },
          }
        : {}),
      ...(parsed.budget || merged.budget
        ? {
            budget: {
              ...merged.budget,
              ...parsed.budget,
            } as BudgetConfig,
          }
        : {}),
      ...(parsed.context || merged.context
        ? {
            context: {
              ...merged.context,
              ...parsed.context,
            },
          }
        : {}),
      // Only the user's file may grant trust or change sandbox policy.
      permissions: isUserConfig ? parsed.permissions : merged.permissions,
      // Only ~/.devx/config.toml may define worktree_finalize (project config cannot force apply/discard).
      ...(parsed.sandbox || merged.sandbox
        ? {
            sandbox: isUserConfig
              ? { ...merged.sandbox, ...parsed.sandbox }
              : {
                  ...merged.sandbox,
                  ...(parsed.sandbox?.track_file_changes !== undefined
                    ? { track_file_changes: parsed.sandbox.track_file_changes }
                    : {}),
                },
          }
        : {}),
    };
  }

  return {
    config: DevxConfigSchema.parse(merged),
    userConfigPath,
    projectConfigPath,
    loadedFrom,
    mcpServerSources,
    ...(ignoredLocalModelKeys.length > 0 ? { ignoredLocalModelKeys } : {}),
  };
}

function escapeTomlString(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")
    .replaceAll("\t", "\\t")
    .replace(/[\x00-\x1f\x7f]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

function formatTomlKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : `"${escapeTomlString(key)}"`;
}

function formatTomlStringArray(values: string[]): string {
  return `[${values.map((v) => `"${escapeTomlString(v)}"`).join(", ")}]`;
}

function serializeMcpServerToml(id: string, server: McpServerDefinition): string[] {
  const out: string[] = [`[mcp_servers.${formatTomlKey(id)}]`];
  out.push(`type = "${escapeTomlString(server.type)}"`);
  if ("url" in server) {
    out.push(`url = "${escapeTomlString(server.url)}"`);
  } else {
    out.push(`command = "${escapeTomlString(server.command)}"`);
    if (server.args.length > 0) {
      out.push(`args = ${formatTomlStringArray(server.args)}`);
    }
    if (server.working_directory) {
      out.push(`working_directory = "${escapeTomlString(server.working_directory)}"`);
    }
  }
  if (server.tools !== undefined) {
    out.push(`tools = ${formatTomlStringArray(server.tools)}`);
  }
  if (server.timeout !== undefined) {
    out.push(`timeout = ${server.timeout}`);
  }
  if (server.defer_tools !== undefined) {
    out.push(`defer_tools = "${server.defer_tools}"`);
  }
  if ("url" in server) {
    const headerEntries = Object.entries(server.headers).sort(([a], [b]) => a.localeCompare(b));
    if (headerEntries.length > 0) {
      out.push("", `[mcp_servers.${formatTomlKey(id)}.headers]`);
      for (const [k, v] of headerEntries) {
        out.push(`${formatTomlKey(k)} = "${escapeTomlString(v)}"`);
      }
    }
  } else {
    const envEntries = Object.entries(server.env).sort(([a], [b]) => a.localeCompare(b));
    if (envEntries.length > 0) {
      out.push("", `[mcp_servers.${formatTomlKey(id)}.env]`);
      for (const [k, v] of envEntries) {
        out.push(`${formatTomlKey(k)} = "${escapeTomlString(v)}"`);
      }
    }
  }
  return out;
}

export function serializeDevxConfigToml(config: DevxConfig): string {
  config = DevxConfigSchema.parse(config);
  const lines: string[] = [
    "# Configuração do devx (gerada automaticamente)",
  ];

  if (config.runtime) {
    lines.push(`runtime = "${escapeTomlString(config.runtime)}"`);
  }

  if (config.default_model) {
    lines.push(`default_model = "${escapeTomlString(config.default_model)}"`);
  }

  if (config.default_reasoning_effort) {
    lines.push(`default_reasoning_effort = "${config.default_reasoning_effort}"`);
  }
  if (Object.keys(config.agent_efforts).length) {
    lines.push("", "[agent_efforts]");
    for (const id of Object.keys(config.agent_efforts).sort()) {
      lines.push(`${id} = "${config.agent_efforts[id]}"`);
    }
  }

  const agentEntries = Object.entries(config.agent_models)
    .filter(([, model]) => Boolean(model.trim()))
    .sort(([a], [b]) => a.localeCompare(b));

  if (agentEntries.length > 0) {
    if (lines.length > 1) lines.push("");
    lines.push("[agent_models]");
    for (const [agentId, modelId] of agentEntries) {
      lines.push(`${agentId} = "${escapeTomlString(modelId)}"`);
    }
  }

  const mcpEntries = Object.entries(config.mcp_servers).sort(([a], [b]) => a.localeCompare(b));
  for (const [serverId, server] of mcpEntries) {
    if (lines.length > 1) lines.push("");
    lines.push(...serializeMcpServerToml(serverId, server));
  }

  if (config.project_context) {
    if (lines.length > 1) lines.push("");
    lines.push("[project_context]");
    if (config.project_context.enabled !== undefined) {
      lines.push(`enabled = ${config.project_context.enabled}`);
    }
    if (config.project_context.max_chars !== undefined) {
      lines.push(`max_chars = ${config.project_context.max_chars}`);
    }
    if (config.project_context.files !== undefined) {
      lines.push(`files = ${formatTomlStringArray(config.project_context.files)}`);
    }
  }

  if (config.budget) {
    if (lines.length > 1) lines.push("");
    lines.push("[budget]");
    if (config.budget.max_ai_credits !== undefined) {
      lines.push(`max_ai_credits = ${config.budget.max_ai_credits}`);
    }
    if (config.budget.max_calls !== undefined) {
      lines.push(`max_calls = ${config.budget.max_calls}`);
    }
  }

  if (config.context) {
    if (lines.length > 1) lines.push("");
    lines.push("[context]");
    if (config.context.infinite_sessions !== undefined) {
      lines.push(`infinite_sessions = ${config.context.infinite_sessions}`);
    }
    if (config.context.compaction_threshold !== undefined) {
      lines.push(`compaction_threshold = ${config.context.compaction_threshold}`);
    }
    if (config.context.buffer_exhaustion_threshold !== undefined) {
      lines.push(`buffer_exhaustion_threshold = ${config.context.buffer_exhaustion_threshold}`);
    }
  }

  if (config.permissions) {
    if (lines.length > 1) lines.push("");
    lines.push("[permissions]");
    if (config.permissions.mode !== undefined) {
      lines.push(`mode = "${config.permissions.mode}"`);
    }
    if (config.permissions.allow_read !== undefined) {
      lines.push(`allow_read = ${formatTomlStringArray(config.permissions.allow_read)}`);
    }
    if (config.permissions.allow_write !== undefined) {
      lines.push(`allow_write = ${formatTomlStringArray(config.permissions.allow_write)}`);
    }
    if (config.permissions.allow_shell !== undefined) {
      lines.push(`allow_shell = ${formatTomlStringArray(config.permissions.allow_shell)}`);
    }
    if (config.permissions.allow_url !== undefined) {
      lines.push(`allow_url = ${formatTomlStringArray(config.permissions.allow_url)}`);
    }
    if (config.permissions.allow_mcp !== undefined) {
      lines.push(`allow_mcp = ${formatTomlStringArray(config.permissions.allow_mcp)}`);
    }
    if (config.permissions.allow_scripts !== undefined) {
      lines.push(`allow_scripts = ${formatTomlStringArray(config.permissions.allow_scripts)}`);
    }
    if (config.permissions.trusted_workflows !== undefined) {
      lines.push(`trusted_workflows = ${formatTomlStringArray(config.permissions.trusted_workflows)}`);
    }
    if (config.permissions.secret_env !== undefined) {
      lines.push(`secret_env = ${formatTomlStringArray(config.permissions.secret_env)}`);
    }
    if (config.permissions.sandbox !== undefined) {
      lines.push(`sandbox = "${config.permissions.sandbox}"`);
    }
    if (config.permissions.sandbox_mcp_servers !== undefined) {
      lines.push(`sandbox_mcp_servers = ${config.permissions.sandbox_mcp_servers}`);
    }
  }

  if (config.sandbox) {
    if (lines.length > 1) lines.push("");
    lines.push("[sandbox]");
    if (config.sandbox.worktree_finalize !== undefined) {
      lines.push(`worktree_finalize = "${config.sandbox.worktree_finalize}"`);
    }
    if (config.sandbox.track_file_changes !== undefined) {
      lines.push(`track_file_changes = ${config.sandbox.track_file_changes}`);
    }
  }

  return `${lines.join("\n")}\n`;
}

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

const pendingWrites = new Map<string, Promise<unknown>>();

/**
 * Updates `~/.devx/config.toml` (global user config) cleanly.
 */
export async function saveUserDevxConfig(
  patch: SaveDevxConfigPatch,
  homeDir = os.homedir(),
): Promise<{ filePath: string; config: DevxConfig }> {
  return saveDevxConfig(homeDir, patch, resolveUserConfigPath(homeDir));
}

/**
 * Updates `<workingDirectory>/.devx/config.toml` (or `targetPath` when specified) cleanly.
 */
export async function saveDevxConfig(
  workingDirectory: string,
  patch: SaveDevxConfigPatch,
  targetPath?: string,
): Promise<{ filePath: string; config: DevxConfig }> {
  const filePath = path.resolve(targetPath ?? resolveProjectConfigPath(workingDirectory));
  const previous = pendingWrites.get(filePath);
  const write = Promise.resolve(previous).catch(() => {}).then(() => updateConfig(filePath, patch));
  pendingWrites.set(filePath, write);
  try {
    return await write;
  } finally {
    if (pendingWrites.get(filePath) === write) pendingWrites.delete(filePath);
  }
}

async function updateConfig(filePath: string, patch: SaveDevxConfigPatch) {
  const current: DevxConfig = await readConfig(filePath) ?? { agent_models: {}, agent_efforts: {}, mcp_servers: {} };

  const nextDefaultModel =
    patch.default_model === undefined
      ? current.default_model
      : patch.default_model === null || !patch.default_model.trim()
        ? undefined
        : patch.default_model.trim();

  const nextAgentModels: Record<string, string> = { ...current.agent_models };
  if (patch.agent_models) {
    for (const [agentId, modelId] of Object.entries(patch.agent_models)) {
      AgentIdSchema.parse(agentId);
      if (modelId === null || !modelId.trim()) {
        delete nextAgentModels[agentId];
      } else {
        nextAgentModels[agentId] = modelId.trim();
      }
    }
  }

  const efforts = { ...current.agent_efforts };
  for (const [id, effort] of Object.entries(patch.agent_efforts ?? {})) {
    AgentIdSchema.parse(id);
    if (effort === null) delete efforts[id];
    else efforts[id] = effort;
  }

  const nextMcpServers: Record<string, McpServerDefinition> = { ...current.mcp_servers };
  if (patch.mcp_servers) {
    for (const [serverId, serverDef] of Object.entries(patch.mcp_servers)) {
      McpServerIdSchema.parse(serverId);
      if (serverDef === null) {
        delete nextMcpServers[serverId];
      } else {
        nextMcpServers[serverId] = McpServerDefinitionSchema.parse(serverDef);
      }
    }
  }

  const nextRuntime =
    patch.runtime === undefined
      ? current.runtime
      : patch.runtime === null || !patch.runtime.trim()
        ? undefined
        : RuntimeIdSchema.parse(patch.runtime);

  const nextEffort = patch.default_reasoning_effort === undefined
    ? current.default_reasoning_effort : patch.default_reasoning_effort;
  const nextConfig: DevxConfig = DevxConfigSchema.parse({
    ...(nextRuntime ? { runtime: nextRuntime } : {}),
    ...(nextEffort != null ? { default_reasoning_effort: nextEffort } : {}),
    agent_efforts: efforts,
    ...(nextDefaultModel ? { default_model: nextDefaultModel } : {}),
    agent_models: nextAgentModels,
    mcp_servers: nextMcpServers,
    ...(current.project_context ? { project_context: current.project_context } : {}),
    ...(current.budget ? { budget: current.budget } : {}),
    ...(current.context ? { context: current.context } : {}),
    ...(current.permissions ? { permissions: current.permissions } : {}),
    ...(current.sandbox ? { sandbox: current.sandbox } : {}),
  });

  await mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, serializeDevxConfigToml(nextConfig), { flag: "wx", mode: 0o600 });
    await rename(temporary, filePath);
  } finally {
    await rm(temporary, { force: true });
  }

  return { filePath, config: nextConfig };
}
