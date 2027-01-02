import path from "node:path";
import { fileURLToPath } from "node:url";
import { AgentRegistry } from "./core/agent-registry.js";
import { McpRegistry } from "./core/mcp-registry.js";
import { SkillRegistry } from "./core/skill-registry.js";
import { ToolRegistry } from "./core/tool-registry.js";
import { WorkflowRegistry } from "./core/workflow-registry.js";
import { WorkflowStore } from "./core/workflow-store.js";
import { SessionStore } from "./core/session-store.js";
import { WorkflowEngine } from "./core/workflow-engine.js";
import { getGovernanceRedactPatterns, type GovernancePolicy } from "./core/governance.js";
import type { RunObserver } from "./core/observer.js";
import type { AgentRuntime } from "./runtime/agent-runtime.js";
import {
  createDefaultRuntimeRegistry,
  DEFAULT_RUNTIME_ID,
  type RuntimeRegistry,
} from "./runtime/runtime-registry.js";
import { MockScriptExecutor, type ScriptExecutor } from "./core/script-executor.js";
import { LocalSandbox } from "./sandbox/local-sandbox.js";
import type { ExecutionSandbox } from "./sandbox/sandbox.js";
import type { IntegrationProvider } from "./integrations/provider.js";

export * from "./core/types.js";
export * from "./core/version.js";
export * from "./core/redact.js";
export * from "./core/governance.js";
export * from "./core/observer.js";
export * from "./core/live-state.js";
export * from "./core/live-inbox.js";
export * from "./core/live-steer.js";
export * from "./ui/catalog.js";
export * from "./ui/diff.js";
export * from "./ui/supervisor.js";
export * from "./ui/worktree-actions.js";
export * from "./ui/worker.js";
export * from "./ui/server.js";
export * from "./ui/daemon.js";
export * from "./core/attachments.js";
export * from "./core/elicitation.js";
export * from "./core/permissions.js";
export * from "./core/verdict.js";
export * from "./core/for-each.js";
export * from "./core/artifacts.js";
export * from "./core/script-executor.js";
export * from "./core/usage.js";
export * from "./core/schemas.js";
export * from "./core/toml.js";
export * from "./core/config.js";
export * from "./core/project-context.js";
export * from "./core/doctor.js";
export * from "./core/skill-registry.js";
export * from "./core/tool-registry.js";
export * from "./core/mcp-registry.js";
export * from "./core/agent-registry.js";
export * from "./core/workflow-registry.js";
export * from "./core/workflow-store.js";
export * from "./core/jsonl.js";
export * from "./core/session-store.js";
export * from "./core/session-format.js";
export * from "./core/workflow-engine.js";
export * from "./runtime/agent-runtime.js";
export * from "./runtime/copilot-runtime.js";
export * from "./runtime/mock-runtime.js";
export * from "./runtime/replay-runtime.js";
export * from "./runtime/runtime-registry.js";
export * from "./sandbox/sandbox.js";
export * from "./sandbox/local-sandbox.js";
export * from "./sandbox/git-worktree-sandbox.js";
export * from "./sandbox/kubernetes-sandbox.js";
export * from "./integrations/provider.js";
export { runCli, parseCliArgs, type DevxCliExtensions, type ParsedCliArgs } from "./cli.js";

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function resolveDefaultDirectories(_workingDirectory?: string): {
  workflowDirs: string[];
  agentDirs: string[];
  skillDirs: string[];
  toolDirs: string[];
  mcpDirs: string[];
} {
  return {
    workflowDirs: [path.join(PACKAGE_ROOT, "workflows")],
    agentDirs: [path.join(PACKAGE_ROOT, "agents")],
    skillDirs: [path.join(PACKAGE_ROOT, "skills")],
    toolDirs: [path.join(PACKAGE_ROOT, "tools")],
    mcpDirs: [],
  };
}

export interface CreateHarnessOptions {
  workingDirectory: string;
  workflowDirs?: string[];
  agentDirs?: string[];
  skillDirs?: string[];
  toolDirs?: string[];
  mcpDirs?: string[];
  /** Diretórios extras de workflows somados aos padrões (precedência: privado do workflow > extras > built-in). */
  extraWorkflowDirs?: string[];
  /** Diretórios extras de agentes somados aos padrões (precedência: privado do workflow > extras > built-in). */
  extraAgentDirs?: string[];
  /** Diretórios extras de skills somados aos padrões (precedência: privado do workflow > extras > built-in). */
  extraSkillDirs?: string[];
  /** Diretórios extras de tools somados aos padrões (precedência: privado do workflow > extras > built-in). */
  extraToolDirs?: string[];
  /** Observers de telemetria/observabilidade para o ciclo de vida das execuções. */
  observers?: readonly RunObserver[];
  /** Política de governança plugável (modelos, origens de workflow, permissões, orçamento, redação). */
  governance?: GovernancePolicy;
  homeDir?: string;
  /** Diretório explícito de estado live (quando diferente de `<homeDir>/.devx/live`). */
  liveStateDir?: string;
  workflowStore?: WorkflowStore;
  sessionStore?: SessionStore | null;
  runtime?: AgentRuntime;
  runtimeId?: string;
  runtimeRegistry?: RuntimeRegistry;
  scriptExecutor?: ScriptExecutor;
  mock?: boolean;
  sandbox?: ExecutionSandbox;
  integrations?: IntegrationProvider[];
}

export function createHarness(options: CreateHarnessOptions): {
  workflowRegistry: WorkflowRegistry;
  workflowStore: WorkflowStore;
  sessionStore?: SessionStore;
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
  const workflowStore =
    options.workflowStore?.withGovernance(options.governance) ??
    new WorkflowStore({ homeDir: options.homeDir, governance: options.governance });
  const sessionStore =
    options.sessionStore === null
      ? undefined
      : (options.sessionStore ??
          new SessionStore({
            homeDir: options.homeDir,
            extraRedactPatterns: getGovernanceRedactPatterns(options.governance),
          }));
  const resolvedWorkflowDirs = [
    ...(options.workflowDirs ?? defaults.workflowDirs),
    ...(options.extraWorkflowDirs ?? []),
  ];
  const resolvedAgentDirs = [
    ...(options.agentDirs ?? defaults.agentDirs),
    ...(options.extraAgentDirs ?? []),
  ];
  const resolvedSkillDirs = [
    ...(options.skillDirs ?? defaults.skillDirs),
    ...(options.extraSkillDirs ?? []),
  ];
  const resolvedToolDirs = [
    ...(options.toolDirs ?? defaults.toolDirs),
    ...(options.extraToolDirs ?? []),
  ];
  const toolRootsByDir: Record<string, string> = {
    [path.join(PACKAGE_ROOT, "tools")]: PACKAGE_ROOT,
  };
  for (const extraDir of options.extraToolDirs ?? []) {
    const absExtra = path.resolve(extraDir);
    toolRootsByDir[absExtra] = path.dirname(absExtra);
  }
  const workflowRegistry = new WorkflowRegistry(resolvedWorkflowDirs, {
    builtinDirs: defaults.workflowDirs,
    workflowStore: options.workflowDirs ? undefined : workflowStore,
  });
  const agentRegistry = new AgentRegistry(resolvedAgentDirs);
  const skillRegistry = new SkillRegistry(resolvedSkillDirs);
  const toolRegistry = new ToolRegistry(resolvedToolDirs, toolRootsByDir);
  const mcpRegistry = new McpRegistry({
    workingDirectory: options.workingDirectory,
    directories: options.mcpDirs ?? defaults.mcpDirs,
    homeDir: options.homeDir,
  });
  const runtimeRegistry = options.runtimeRegistry ?? createDefaultRuntimeRegistry();
  const resolvedRuntimeId = options.mock ? "mock" : (options.runtimeId ?? DEFAULT_RUNTIME_ID);
  const runtime =
    options.runtime ??
    runtimeRegistry.create(resolvedRuntimeId, { mockDelayMs: 40 });
  const isMockRuntime = options.mock || (!options.runtime && resolvedRuntimeId === "mock");
  const sandbox = options.sandbox ?? new LocalSandbox();

  const engine = new WorkflowEngine({
    homeDir: options.homeDir,
    workflowRegistry,
    agentRegistry,
    skillRegistry,
    toolRegistry,
    mcpRegistry,
    runtime,
    scriptExecutor: options.scriptExecutor ?? (isMockRuntime ? new MockScriptExecutor() : undefined),
    sandbox,
    integrations: options.integrations,
    sessionStore,
    liveStateDir: options.liveStateDir,
    observers: options.observers,
    governance: options.governance,
  });

  return {
    workflowRegistry,
    workflowStore,
    sessionStore,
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
