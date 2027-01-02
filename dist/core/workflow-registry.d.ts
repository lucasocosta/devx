import { type WorkflowDefinition } from "./schemas.js";
import type { TaskComplexity } from "./types.js";
import { AgentRegistry } from "./agent-registry.js";
import type { McpRegistry } from "./mcp-registry.js";
import { SkillRegistry } from "./skill-registry.js";
import { ToolRegistry } from "./tool-registry.js";
import type { WorkflowStore } from "./workflow-store.js";
export type WorkflowSourceKind = "builtin" | "installed" | "custom-dir";
export declare const MAX_WORKFLOW_DEPTH = 5;
export interface ResolvedWorkflowEntry {
    workflow: WorkflowDefinition;
    filePath: string;
    rootDir: string;
    isFolderBundle: boolean;
    scriptRoot?: string;
    privateAgentDir?: string;
    privateSkillDir?: string;
    privateToolDir?: string;
    sourceKind: WorkflowSourceKind;
    nodeKey?: string;
    /** Hash SHA-256 calculado sobre o caminho real + bytes exatos lidos no parse (sem TOCTOU). */
    contentRevision?: string;
    /** Exact resolved child entries by dependency ID (populated by WorkflowStore in Fase 3). */
    dependencyEntries?: Record<string, ResolvedWorkflowEntry>;
}
export interface WorkflowReferenceValidationResult {
    valid: boolean;
    errors: string[];
}
/** Aprovação obrigatória encontrada na árvore de sub-workflows. */
export interface MandatoryApproval {
    /** Caminho legível desde a etapa inspecionada, como "aprovar › decidir". */
    path: string;
    /** Mesmo lugar no formato do histórico, sem tentativas nem itens de lote, como "aprovar/filho/decidir". */
    callPath: string;
    stage: WorkflowDefinition["stages"][number];
    /** O que permite concluir a etapa inspecionada sem abrir esta aprovação: etapas opcionais e vereditos "complete" anteriores. */
    bypasses: string[];
    /** Sub-workflow que declara a aprovação. Ausente quando ela é da própria etapa. */
    workflowId?: string;
}
export interface AdaptiveSelectionResult {
    workflow: WorkflowDefinition;
    entry?: ResolvedWorkflowEntry;
    complexity: TaskComplexity;
    reason: string;
}
export interface ScopedWorkflowRegistries {
    agentRegistry: AgentRegistry;
    skillRegistry: SkillRegistry;
    toolRegistry?: ToolRegistry;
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
export interface AutomaticRouteCandidate {
    id: string;
    routing?: {
        complexities: TaskComplexity[];
        keywords?: string[];
        priority?: number;
    };
}
/**
 * Shared automatic workflow selector used by both WorkflowRegistry and ComposeView.
 * Workflows without `routing` (or with empty complexities) are manual-only and excluded.
 */
export declare function selectAutomaticWorkflow<T extends AutomaticRouteCandidate>(candidates: readonly T[], task: string, complexity?: TaskComplexity): {
    selected?: T;
    matchedKeywords: string[];
    score: number;
};
export declare class WorkflowRegistry {
    private readonly directories;
    private readonly builtinDirs;
    private readonly workflowStore?;
    private discovery?;
    private builtins;
    private workflows;
    /** Raízes instaladas ignoradas e o ID embutido com que conflitam. */
    private conflicts;
    private readonly scopedAgents;
    private readonly scopedSkills;
    private readonly scopedTools;
    private discovered;
    constructor(directories: string[], options?: {
        builtinDirs?: string[];
        workflowStore?: WorkflowStore;
    });
    getDirectories(): string[];
    discover(): Promise<void>;
    private scan;
    retainForRun(entry?: ResolvedWorkflowEntry): Promise<(() => Promise<void>) | undefined>;
    ensureDiscovered(): Promise<void>;
    list(): WorkflowDefinition[];
    listEntries(): ResolvedWorkflowEntry[];
    get(id: string): WorkflowDefinition | undefined;
    getEntry(id: string): ResolvedWorkflowEntry | undefined;
    getFilePath(id: string): string | undefined;
    /**
     * Resolves a child workflow referenced by a `kind = "workflow"` stage.
     * Prefers exact edge resolution (`parentEntry.dependencyEntries`) when installed via lockfile,
     * supports `builtin:<id>` declarations, and falls back to active workflows by ID.
     */
    resolveChildWorkflowEntry(parentEntry: ResolvedWorkflowEntry | undefined, childWorkflowId: string): ResolvedWorkflowEntry | undefined;
    /**
     * Checks recursively whether a workflow (or any composed descendant) contains
     * scripts or hooks. Auto-skip also checks interactive and routing stages.
     */
    workflowTreeHasScriptsOrHooks(entry: ResolvedWorkflowEntry | undefined, visited?: Set<string>, includeDecisions?: boolean): boolean;
    /**
     * Lista as aprovações obrigatórias (gate_allow_skip = false) das etapas informadas e dos
     * sub-workflows delas, em qualquer profundidade, que podem abrir em alguma das complexidades.
     */
    findMandatoryApprovals(entry: ResolvedWorkflowEntry | undefined, stages: readonly WorkflowDefinition["stages"][number][], complexities: readonly TaskComplexity[], ancestors?: readonly string[]): MandatoryApproval[];
    /**
     * Returns resource registries scoped to a workflow bundle.
     * When the workflow has no private resource directories, returns the shared base registries
     * directly so lazy caches and telemetry remain intact.
     */
    resolveScopedRegistries(entry: ResolvedWorkflowEntry | undefined, base: ScopedWorkflowRegistries): ScopedWorkflowRegistries;
    /**
     * Validates that every agent, subagent, skill, custom tool, MCP server, and composed sub-workflow
     * referenced in a TOML workflow exists in the discovered registries — without eagerly loading full bodies!
     */
    validateReferences(workflow: WorkflowDefinition, agentRegistry: AgentRegistry, skillRegistry: SkillRegistry, toolRegistry?: ToolRegistry, options?: {
        validateToolDefinitions?: boolean;
        /** Confere também os scripts das etapas e hooks. Os de workflows sem pasta própria ficam neste projeto. */
        scriptsFrom?: string;
        mcpRegistry?: McpRegistry;
        validateMcpDefinitions?: boolean;
        entry?: ResolvedWorkflowEntry;
        _activeStack?: string[];
        _activeLabels?: string[];
        _validatedNodes?: Set<string>;
        _depth?: number;
        _pathPrefix?: string;
        _inForEach?: boolean;
        _projectOutputs?: string[];
    }): Promise<WorkflowReferenceValidationResult>;
    /**
     * Adaptively picks the best TOML workflow for a task, or resolves an explicit workflow ID.
     */
    selectWorkflow(task: string, options?: {
        workflowId?: string;
        complexityOverride?: TaskComplexity;
    }): Promise<AdaptiveSelectionResult>;
}
