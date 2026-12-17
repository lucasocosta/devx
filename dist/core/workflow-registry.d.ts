import { type WorkflowDefinition } from "./schemas.js";
import type { TaskComplexity } from "./types.js";
import type { AgentRegistry } from "./agent-registry.js";
import type { McpRegistry } from "./mcp-registry.js";
import type { SkillRegistry } from "./skill-registry.js";
import { type ToolRegistry } from "./tool-registry.js";
export interface WorkflowReferenceValidationResult {
    valid: boolean;
    errors: string[];
}
export interface AdaptiveSelectionResult {
    workflow: WorkflowDefinition;
    complexity: TaskComplexity;
    reason: string;
}
export declare function classifyTaskComplexity(task: string): {
    complexity: TaskComplexity;
    reason: string;
};
export declare function scoreRoute(task: string, complexity: TaskComplexity, routing: {
    complexities: TaskComplexity[];
    keywords?: string[];
    priority?: number;
}): {
    score: number;
    matchedKeywords: string[];
};
export declare class WorkflowRegistry {
    private readonly directories;
    private readonly workflows;
    private discovered;
    constructor(directories: string[]);
    discover(): Promise<void>;
    ensureDiscovered(): Promise<void>;
    list(): WorkflowDefinition[];
    get(id: string): WorkflowDefinition | undefined;
    getFilePath(id: string): string | undefined;
    /**
     * Validates that every agent, subagent, skill, custom tool, and MCP server referenced in a TOML workflow
     * exists in the discovered registries — without eagerly loading their full bodies!
     */
    validateReferences(workflow: WorkflowDefinition, agentRegistry: AgentRegistry, skillRegistry: SkillRegistry, toolRegistry?: ToolRegistry, options?: {
        validateToolDefinitions?: boolean;
        mcpRegistry?: McpRegistry;
        validateMcpDefinitions?: boolean;
    }): Promise<WorkflowReferenceValidationResult>;
    /**
     * Adaptively picks the best TOML workflow for a task, or resolves an explicit workflow ID.
     */
    selectWorkflow(task: string, options?: {
        workflowId?: string;
        complexityOverride?: TaskComplexity;
    }): Promise<AdaptiveSelectionResult>;
}
