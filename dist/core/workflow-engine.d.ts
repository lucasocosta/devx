import type { AgentRegistry } from "./agent-registry.js";
import type { ReasoningEffort } from "./schemas.js";
import type { SkillRegistry } from "./skill-registry.js";
import type { HarnessEventListener, HumanApprovalHandler, TaskComplexity, WorkflowRunState } from "./types.js";
import type { WorkflowRegistry } from "./workflow-registry.js";
import type { AgentRuntime } from "../runtime/agent-runtime.js";
import type { ExecutionSandbox } from "../sandbox/sandbox.js";
import type { IntegrationProvider } from "../integrations/provider.js";
export interface WorkflowEngineDependencies {
    workflowRegistry: WorkflowRegistry;
    agentRegistry: AgentRegistry;
    skillRegistry: SkillRegistry;
    runtime: AgentRuntime;
    sandbox?: ExecutionSandbox;
    integrations?: IntegrationProvider[];
}
export interface WorkflowRunOptions {
    signal?: AbortSignal;
    task: string;
    workingDirectory: string;
    workflowId?: string;
    complexityOverride?: TaskComplexity;
    modelOverride?: string;
    reasoningEffortOverride?: ReasoningEffort | "auto";
    defaultReasoningEffort?: ReasoningEffort;
    agentEffortOverrides?: Record<string, ReasoningEffort>;
    defaultModel?: string;
    agentModelOverrides?: Record<string, string>;
    approvalHandler?: HumanApprovalHandler;
    autoApprove?: boolean;
    maxTotalSteps?: number;
    issueId?: string;
}
export declare function renderPromptTemplate(template: string, context: {
    task: string;
    workflowName: string;
    complexity: TaskComplexity;
    artifacts: Record<string, string>;
    feedback?: string;
    interventions: string[];
}): string;
export declare class WorkflowEngine {
    private readonly workflowRegistry;
    private readonly agentRegistry;
    private readonly skillRegistry;
    private readonly runtime;
    private readonly sandbox;
    private readonly integrations;
    private readonly listeners;
    private readonly pendingInterventions;
    private activeStageId?;
    constructor(deps: WorkflowEngineDependencies);
    subscribe(listener: HarnessEventListener): () => void;
    /**
     * Allows a developer to inject mid-run guidance/feedback while a workflow executes.
     */
    intervene(message: string): void;
    private emit;
    private running;
    run(options: WorkflowRunOptions): Promise<WorkflowRunState>;
    private runWorkflow;
}
