import { AgentRegistry } from "./core/agent-registry.js";
import { SkillRegistry } from "./core/skill-registry.js";
import { WorkflowRegistry } from "./core/workflow-registry.js";
import { WorkflowEngine } from "./core/workflow-engine.js";
import type { AgentRuntime } from "./runtime/agent-runtime.js";
import type { ExecutionSandbox } from "./sandbox/sandbox.js";
import type { IntegrationProvider } from "./integrations/provider.js";
export * from "./core/types.js";
export * from "./core/artifacts.js";
export * from "./core/usage.js";
export * from "./core/schemas.js";
export * from "./core/toml.js";
export * from "./core/config.js";
export * from "./core/skill-registry.js";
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
export declare function resolveDefaultDirectories(workingDirectory: string): {
    workflowDirs: string[];
    agentDirs: string[];
    skillDirs: string[];
};
export interface CreateHarnessOptions {
    workingDirectory: string;
    workflowDirs?: string[];
    agentDirs?: string[];
    skillDirs?: string[];
    runtime?: AgentRuntime;
    mock?: boolean;
    sandbox?: ExecutionSandbox;
    integrations?: IntegrationProvider[];
}
export declare function createHarness(options: CreateHarnessOptions): {
    workflowRegistry: WorkflowRegistry;
    agentRegistry: AgentRegistry;
    skillRegistry: SkillRegistry;
    runtime: AgentRuntime;
    sandbox: ExecutionSandbox;
    engine: WorkflowEngine;
};
