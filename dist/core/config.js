import { randomUUID } from "node:crypto";
import { access, mkdir, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { parseTomlFile } from "./toml.js";
import { ModelIdSchema, AgentIdSchema } from "./schemas.js";
export const DevxConfigSchema = z.strictObject({
    default_model: ModelIdSchema.optional(),
    agent_models: z.record(AgentIdSchema, ModelIdSchema).default({}),
});
export function resolveUserConfigPath(homeDir = os.homedir()) {
    return path.join(path.resolve(homeDir), ".devx", "config.toml");
}
export function resolveProjectConfigPath(workingDirectory) {
    return path.join(path.resolve(workingDirectory), ".devx", "config.toml");
}
async function fileExists(filePath) {
    try {
        await access(filePath);
        return true;
    }
    catch (error) {
        if (error.code !== "ENOENT")
            throw error;
        return false;
    }
}
/**
 * Loads ~/.devx/config.toml (global defaults) merged with <cwd>/.devx/config.toml (project overrides).
 */
export async function loadDevxConfig(workingDirectory, homeDir = os.homedir()) {
    const userConfigPath = resolveUserConfigPath(homeDir);
    const projectConfigPath = resolveProjectConfigPath(workingDirectory);
    const loadedFrom = [];
    let merged = {
        agent_models: {},
    };
    const uniquePaths = Array.from(new Set([userConfigPath, projectConfigPath]));
    for (const cfgPath of uniquePaths) {
        if (!(await fileExists(cfgPath))) {
            continue;
        }
        const parsed = await parseTomlFile(cfgPath, DevxConfigSchema);
        loadedFrom.push(cfgPath);
        merged = {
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
function escapeTomlString(value) {
    return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}
export function serializeDevxConfigToml(config) {
    config = DevxConfigSchema.parse(config);
    const lines = [
        "# Configuração local do devx (gerada automaticamente)",
    ];
    if (config.default_model) {
        lines.push(`default_model = "${escapeTomlString(config.default_model)}"`);
    }
    const agentEntries = Object.entries(config.agent_models)
        .filter(([, model]) => Boolean(model.trim()))
        .sort(([a], [b]) => a.localeCompare(b));
    if (agentEntries.length > 0) {
        if (lines.length > 1)
            lines.push("");
        lines.push("[agent_models]");
        for (const [agentId, modelId] of agentEntries) {
            lines.push(`${agentId} = "${escapeTomlString(modelId)}"`);
        }
    }
    return `${lines.join("\n")}\n`;
}
const pendingWrites = new Map();
/**
 * Updates `<workingDirectory>/.devx/config.toml` (or `targetPath` when specified) cleanly.
 */
export async function saveDevxConfig(workingDirectory, patch, targetPath) {
    const filePath = path.resolve(targetPath ?? resolveProjectConfigPath(workingDirectory));
    const previous = pendingWrites.get(filePath);
    const write = Promise.resolve(previous).catch(() => { }).then(() => updateConfig(filePath, patch));
    pendingWrites.set(filePath, write);
    try {
        return await write;
    }
    finally {
        if (pendingWrites.get(filePath) === write)
            pendingWrites.delete(filePath);
    }
}
async function updateConfig(filePath, patch) {
    let current = { agent_models: {} };
    if (await fileExists(filePath)) {
        current = await parseTomlFile(filePath, DevxConfigSchema);
    }
    const nextDefaultModel = patch.default_model === undefined
        ? current.default_model
        : patch.default_model === null || !patch.default_model.trim()
            ? undefined
            : patch.default_model.trim();
    const nextAgentModels = { ...current.agent_models };
    if (patch.agent_models) {
        for (const [agentId, modelId] of Object.entries(patch.agent_models)) {
            AgentIdSchema.parse(agentId);
            if (modelId === null || !modelId.trim()) {
                delete nextAgentModels[agentId];
            }
            else {
                nextAgentModels[agentId] = modelId.trim();
            }
        }
    }
    const nextConfig = DevxConfigSchema.parse({
        ...(nextDefaultModel ? { default_model: nextDefaultModel } : {}),
        agent_models: nextAgentModels,
    });
    await mkdir(path.dirname(filePath), { recursive: true });
    const temporary = `${filePath}.${randomUUID()}.tmp`;
    try {
        await writeFile(temporary, serializeDevxConfigToml(nextConfig), { flag: "wx", mode: 0o600 });
        await rename(temporary, filePath);
    }
    finally {
        await rm(temporary, { force: true });
    }
    return { filePath, config: nextConfig };
}
//# sourceMappingURL=config.js.map