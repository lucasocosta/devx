import { type McpRegistry } from "./mcp-registry.js";
import { type McpServerDefinition } from "./schemas.js";
import type { SessionStore } from "./session-store.js";
import type { WorkflowRegistry } from "./workflow-registry.js";
import type { WorkflowStore } from "./workflow-store.js";
import type { AgentRegistry } from "./agent-registry.js";
import type { SkillRegistry } from "./skill-registry.js";
import type { ToolRegistry } from "./tool-registry.js";
import type { AgentRuntime } from "../runtime/agent-runtime.js";
export type DoctorCheckStatus = "ok" | "warn" | "error";
export interface DoctorCheckItem {
    category: "environment" | "config" | "context" | "workflows" | "mcp" | "scripts" | "runtime" | "sessions";
    id: string;
    label: string;
    status: DoctorCheckStatus;
    message: string;
    hint?: string;
    details?: string[];
}
export interface DoctorReport {
    cliName?: string;
    version?: string;
    ok: boolean;
    workingDirectory: string;
    workflowId?: string;
    checkedAt: string;
    summary: {
        ok: number;
        warn: number;
        error: number;
    };
    checks: DoctorCheckItem[];
}
export interface RunDoctorDependencies {
    cliName?: string;
    version?: string;
    workingDirectory: string;
    workflowId?: string;
    homeDir?: string;
    workflowRegistry: WorkflowRegistry;
    workflowStore: WorkflowStore;
    agentRegistry: AgentRegistry;
    skillRegistry: SkillRegistry;
    toolRegistry: ToolRegistry;
    mcpRegistry: McpRegistry;
    sessionStore?: SessionStore;
    runtime: AgentRuntime;
    mock?: boolean;
    worktree?: boolean;
    checkNetwork?: boolean;
    sourceEnv?: NodeJS.ProcessEnv;
    fetchImpl?: typeof fetch;
}
export declare function extractReferencedEnvVars(definition: McpServerDefinition): Array<{
    varName: string;
    field: string;
}>;
export declare function findExecutableInPath(executable: string, workingDirectory: string, env?: NodeJS.ProcessEnv): Promise<string | undefined>;
export declare function runDoctor(deps: RunDoctorDependencies): Promise<DoctorReport>;
export declare function formatDoctorReportCli(report: DoctorReport): string;
