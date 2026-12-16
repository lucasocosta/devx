import { randomUUID } from "node:crypto";
import { access, mkdir, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { parseTomlFile } from "./toml.js";
import { ModelIdSchema, AgentIdSchema, ReasoningEffortSchema, type ReasoningEffort } from "./schemas.js";

export const DevxConfigSchema = z.strictObject({
  default_reasoning_effort: ReasoningEffortSchema.optional(),
  agent_efforts: z.record(AgentIdSchema, ReasoningEffortSchema).default({}),
  default_model: ModelIdSchema.optional(),
  agent_models: z.record(AgentIdSchema, ModelIdSchema).default({}),
});

export type DevxConfig = z.infer<typeof DevxConfigSchema>;

export interface LoadedDevxConfig {
  config: DevxConfig;
  userConfigPath: string;
  projectConfigPath: string;
  loadedFrom: string[];
}

export function resolveUserConfigPath(homeDir = os.homedir()): string {
  return path.join(path.resolve(homeDir), ".devx", "config.toml");
}

export function resolveProjectConfigPath(workingDirectory: string): string {
  return path.join(path.resolve(workingDirectory), ".devx", "config.toml");
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return false;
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

  let merged: DevxConfig = {
    agent_models: {},
    agent_efforts: {},
  };

  const uniquePaths = Array.from(new Set([userConfigPath, projectConfigPath]));

  for (const cfgPath of uniquePaths) {
    if (!(await fileExists(cfgPath))) {
      continue;
    }
    const parsed = await parseTomlFile(cfgPath, DevxConfigSchema);
    loadedFrom.push(cfgPath);
    merged = {
      default_reasoning_effort: parsed.default_reasoning_effort ?? merged.default_reasoning_effort,
      agent_efforts: { ...merged.agent_efforts, ...parsed.agent_efforts },
      default_model: parsed.default_model ?? merged.default_model,
      agent_models: {
        ...merged.agent_models,
        ...parsed.agent_models,
      },
    };
  }

  return {
    config: merged,
    userConfigPath,
    projectConfigPath,
    loadedFrom,
  };
}

function escapeTomlString(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

export function serializeDevxConfigToml(config: DevxConfig): string {
  config = DevxConfigSchema.parse(config);
  const lines: string[] = [
    "# Configuração local do devx (gerada automaticamente)",
  ];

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

  return `${lines.join("\n")}\n`;
}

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

const pendingWrites = new Map<string, Promise<unknown>>();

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
  let current: DevxConfig = { agent_models: {}, agent_efforts: {} };
  if (await fileExists(filePath)) {
    current = await parseTomlFile(filePath, DevxConfigSchema);
  }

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
  const nextEffort = patch.default_reasoning_effort === undefined
    ? current.default_reasoning_effort : patch.default_reasoning_effort;
  const nextConfig: DevxConfig = DevxConfigSchema.parse({
    ...(nextEffort != null ? { default_reasoning_effort: nextEffort } : {}),
    agent_efforts: efforts,
    ...(nextDefaultModel ? { default_model: nextDefaultModel } : {}),
    agent_models: nextAgentModels,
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
