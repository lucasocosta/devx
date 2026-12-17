import path from "node:path";
import { fileURLToPath } from "node:url";
import { AgentRegistry } from "./core/agent-registry.js";
import { McpRegistry } from "./core/mcp-registry.js";
import { SkillRegistry } from "./core/skill-registry.js";
import { ToolRegistry } from "./core/tool-registry.js";
import { WorkflowRegistry } from "./core/workflow-registry.js";
import { WorkflowEngine } from "./core/workflow-engine.js";
import type { AgentRuntime } from "./runtime/agent-runtime.js";
import { CopilotSdkRuntime } from "./runtime/copilot-runtime.js";
import { MockAgentRuntime } from "./runtime/mock-runtime.js";
import { MockScriptExecutor, type ScriptExecutor } from "./core/script-executor.js";
import { LocalSandbox } from "./sandbox/local-sandbox.js";
import type { ExecutionSandbox } from "./sandbox/sandbox.js";
import type { IntegrationProvider } from "./integrations/provider.js";

export * from "./core/types.js";
export * from "./core/artifacts.js";
export * from "./core/script-executor.js";
export * from "./core/usage.js";
export * from "./core/schemas.js";
export * from "./core/toml.js";
export * from "./core/config.js";
export * from "./core/skill-registry.js";
export * from "./core/tool-registry.js";
export * from "./core/mcp-registry.js";
export * from "./core/agent-registry.js";
export * from "./core/workflow-registry.js";
export * from "./core/workflow-engine.js";
export * from "./runtime/agent-runtime.js";
export * from "./runtime/copilot-runtime.js";
export * from "./runtime/mock-runtime.js";
export * from "./runtime/replay-runtime.js";
export * from "./sandbox/sandbox.js";
export * from "./sandbox/local-sandbox.js";
export * from "./sandbox/kubernetes-sandbox.js";
export * from "./integrations/provider.js";

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function resolveDefaultDirectories(workingDirectory: string): {
  workflowDirs: string[];
  agentDirs: string[];
  skillDirs: string[];
  toolDirs: string[];
  mcpDirs: string[];
} {
  const cwd = path.resolve(workingDirectory);
  return {
    workflowDirs: [
      path.join(PACKAGE_ROOT, "workflows"),
      path.join(cwd, "workflows"),
      path.join(cwd, ".devx", "workflows"),
    ],
    agentDirs: [
      path.join(PACKAGE_ROOT, "agents"),
      path.join(cwd, "agents"),
      path.join(cwd, ".devx", "agents"),
    ],
    skillDirs: [
      path.join(PACKAGE_ROOT, "skills"),
      path.join(cwd, "skills"),
      path.join(cwd, ".devx", "skills"),
    ],
    toolDirs: [
      path.join(PACKAGE_ROOT, "tools"),
      path.join(cwd, "tools"),
      path.join(cwd, ".devx", "tools"),
    ],
    mcpDirs: [
      path.join(cwd, "mcp"),
      path.join(cwd, ".devx", "mcp"),
    ],
  };
}

export interface CreateHarnessOptions {
  workingDirectory: string;
  workflowDirs?: string[];
  agentDirs?: string[];
  skillDirs?: string[];
  toolDirs?: string[];
  mcpDirs?: string[];
  homeDir?: string;
  runtime?: AgentRuntime;
  scriptExecutor?: ScriptExecutor;
  mock?: boolean;
  sandbox?: ExecutionSandbox;
  integrations?: IntegrationProvider[];
}

export function createHarness(options: CreateHarnessOptions): {
  workflowRegistry: WorkflowRegistry;
  agentRegistry: AgentRegistry;
  skillRegistry: SkillRegistry;
  toolRegistry: ToolRegistry;
  mcpRegistry: McpRegistry;
  runtime: AgentRuntime;
  scriptExecutor: ScriptExecutor;
  sandbox: ExecutionSandbox;
  engine: WorkflowEngine;
} {
  const defaults = resolveDefaultDirectories(options.workingDirectory);
  const workflowRegistry = new WorkflowRegistry(
    options.workflowDirs ?? defaults.workflowDirs,
  );
  const agentRegistry = new AgentRegistry(options.agentDirs ?? defaults.agentDirs);
  const skillRegistry = new SkillRegistry(options.skillDirs ?? defaults.skillDirs);
  const toolRegistry = new ToolRegistry(options.toolDirs ?? defaults.toolDirs);
  const mcpRegistry = new McpRegistry({
    workingDirectory: options.workingDirectory,
    directories: options.mcpDirs ?? defaults.mcpDirs,
    homeDir: options.homeDir,
  });
  const runtime =
    options.runtime ??
    (options.mock ? new MockAgentRuntime({ defaultDelayMs: 40 }) : new CopilotSdkRuntime());
  const sandbox = options.sandbox ?? new LocalSandbox();

  const engine = new WorkflowEngine({
    workflowRegistry,
    agentRegistry,
    skillRegistry,
    toolRegistry,
    mcpRegistry,
    runtime,
    scriptExecutor: options.scriptExecutor ?? (options.mock ? new MockScriptExecutor() : undefined),
    sandbox,
    integrations: options.integrations,
  });

  return {
    workflowRegistry,
    agentRegistry,
    skillRegistry,
    toolRegistry,
    mcpRegistry,
    runtime,
    scriptExecutor: engine.scriptExecutor,
    sandbox,
    engine,
  };
}
