import type { AgentRegistry } from "./agent-registry.js";
import type { ReasoningEffort, StageArtifactInput, StageArtifactOutput } from "./schemas.js";
import type { McpRegistry } from "./mcp-registry.js";
import type { SkillRegistry } from "./skill-registry.js";
import type { ToolRegistry } from "./tool-registry.js";
import type { ArtifactRecord, StageDecisionSnapshot, ElicitationHandler, ForEachStageCheckpoint, HarnessEventListener, RunAttachment, HumanApprovalHandler, InfiniteSessionsConfig, InterventionDelivery, PermissionPolicyConfig, PermissionPromptHandler, PendingReview, ReusableSessionEntry, RuntimeSandboxConfig, ShellAuthHandler, StageStatus, TaskComplexity, UserInputHandler, UserInputRecord, WorkflowRunState, WorktreeFinalizeAction, WorktreeFinalizeHandler } from "./types.js";
import { type WorkflowRegistry } from "./workflow-registry.js";
import type { AgentRuntime } from "../runtime/agent-runtime.js";
import { type ScriptExecutor } from "./script-executor.js";
import { type ExecutionSandbox } from "../sandbox/sandbox.js";
import type { IntegrationProvider } from "../integrations/provider.js";
import { type ProjectContextConfig } from "./config.js";
import { type GovernancePolicy } from "./governance.js";
import { type RunObserver } from "./observer.js";
import { type ResumePlan, type SessionRecord, type SessionStore } from "./session-store.js";
export interface WorkflowEngineDependencies {
    homeDir?: string;
    workflowRegistry: WorkflowRegistry;
    agentRegistry: AgentRegistry;
    skillRegistry: SkillRegistry;
    toolRegistry?: ToolRegistry;
    mcpRegistry?: McpRegistry;
    runtime: AgentRuntime;
    scriptExecutor?: ScriptExecutor;
    sandbox?: ExecutionSandbox;
    integrations?: IntegrationProvider[];
    sessionStore?: SessionStore;
    liveStateDir?: string;
    observers?: readonly RunObserver[];
    governance?: GovernancePolicy;
}
export type InitialArtifactInput = string | {
    path?: string;
    content?: string;
};
export interface WorkflowRunOptions {
    sandboxOverride?: ExecutionSandbox;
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
    /**
     * Pre-existing artifacts keyed by artifact key (file path or inline content).
     */
    initialArtifacts?: Record<string, InitialArtifactInput>;
    /**
     * Optional stage ID to start execution from, skipping earlier stages.
     */
    fromStage?: string;
    /** A resume cursor inferred from history is not an explicit instruction to run an optional stage. */
    automaticResume?: boolean;
    /** ID da etapa raiz que estava bloqueada na sessão de origem (evita pular etapa opcional na retomada). */
    resumeBlockedStageId?: string;
    /** Caminho completo da etapa bloqueada (inclusive em sub-workflows/for_each) para evitar auto-skip na retomada. */
    resumeBlockedCallPath?: string;
    /** ID do item de for_each que bloqueou na sessão de origem (restringe feedback de desbloqueio ao item alvo). */
    resumeBlockedItemId?: string;
    /**
     * Optional stage IDs to run automatically without prompting at the optional pre-gate.
     */
    includeOptionalStages?: string[];
    /**
     * Optional stage IDs to skip automatically without prompting at the optional pre-gate.
     */
    skipOptionalStages?: string[];
    /**
     * When true (default), stages with required outputs all satisfied by
     * `initialArtifacts` are skipped automatically on their first pass.
     */
    skipSatisfiedStages?: boolean;
    approvalHandler?: HumanApprovalHandler;
    userInputHandler?: UserInputHandler;
    elicitationHandler?: ElicitationHandler;
    permissionHandler?: PermissionPromptHandler;
    mcpLoginHandler?: import("../runtime/mcp-oauth.js").LoginPrompt;
    shellAuthHandler?: ShellAuthHandler;
    /** Anexos nativos (arquivo, diretório, seleção de linhas ou imagem) enviados às etapas agent. */
    attachments?: RunAttachment[];
    permissions?: PermissionPolicyConfig;
    /** Callback dinâmico (ex.: toggle "Piloto automático" da TUI) para ativar/desativar aprovação automática de permissões em runtime. */
    isAutopilotEnabled?: () => boolean;
    /** Callback acionado APENAS após vitória do terminal + validação de governança ao escolher `approve_autopilot`. */
    onAutopilotActivated?: () => void;
    sandboxConfig?: RuntimeSandboxConfig;
    autoApprove?: boolean;
    /**
     * Habilita a caixa de entrada interativa da Web UI (`~/.devx/live/inbox/`) em corrida
     * com os handlers do terminal (first valid response wins). Deve ser opt-in explícito
     * apenas em execuções interativas — nunca para handlers programáticos ou `-y`.
     */
    enableWebInbox?: boolean;
    /**
     * Modo interativo exclusivo pela Web UI (para subprocessos supervisionados sem TTY):
     * publica pedidos HITL na caixa de entrada Web sem ler stdin e sem jamais auto-aprovar;
     * pedidos bloqueados para Web (`managedApprovalRequired`, `shell_auth`, OAuth MCP, timeout)
     * encerram/bloqueiam de forma segura e retomável com instrução para o terminal.
     */
    webOnlyInteractive?: boolean;
    /** Timeout (ms) para espera de decisões humanas em modo `webOnlyInteractive`. */
    webOnlyPromptTimeoutMs?: number;
    /** Marca no snapshot live que o processo é supervisionado pela Web UI (habilita botão Parar). */
    supervisedByUi?: boolean;
    /** Token opcional para exigir assinatura HMAC em respostas `.res.json` da Web UI. */
    webInboxAuthToken?: string;
    /** Teto opcional de etapas executadas, incluindo filhos, tentativas e ramos paralelos. */
    maxTotalSteps?: number;
    /** Orçamento agregado máximo de AI credits para esta execução (precedência sobre config.toml e workflow.toml). */
    maxAiCredits?: number;
    /** Orçamento agregado máximo de chamadas LLM para esta execução (precedência sobre config.toml e workflow.toml). */
    maxCalls?: number;
    /** Configuração opcional de compactação/sessões infinitas (repassada ao SDK somente quando definida). */
    infiniteSessions?: InfiniteSessionsConfig;
    issueId?: string;
    /**
     * Optional prior session runId when resuming a previous execution as a new forked run.
     */
    resumedFromRunId?: string;
    /**
     * Optional existing runId to continue in-place (same runId, same session history and artifactsDir).
     */
    continueRunId?: string;
    /**
     * Optional existing artifacts directory to reuse when continuing a run in-place.
     */
    continueArtifactsDir?: string;
    /**
     * Preserved statuses of stages completed before `fromStage` when continuing in-place.
     */
    initialStageStatuses?: Record<string, StageStatus>;
    /**
     * Preserved authoritative stage decisions of stages completed before `fromStage` when continuing in-place.
     */
    initialStageDecisions?: Record<string, StageDecisionSnapshot>;
    initialUserInputs?: UserInputRecord[];
    initialForEachCheckpoints?: Record<string, ForEachStageCheckpoint>;
    initialUsageKeys?: string[];
    initialReusableSessions?: Record<string, ReusableSessionEntry>;
    initialFeedback?: string;
    /** Pareceres internos de sub-workflows que a sessão anterior não chegou a atender. */
    initialPendingReviews?: PendingReview[];
    /**
     * Set false to skip persisting this run to the session history store.
     */
    recordHistory?: boolean;
    /**
     * Optional configuration for automatic project context discovery (`AGENTS.md`,
     * `.devx/instructions.md`, `.github/copilot-instructions.md`, etc.).
     */
    projectContext?: ProjectContextConfig;
    /**
     * Set true to disable automatic project context discovery for this run.
     */
    disableProjectContext?: boolean;
    /** Disposição final da worktree em modo não-interativo (`keep` | `apply` | `discard`; padrão seguro: `keep`). */
    worktreeFinalize?: WorktreeFinalizeAction;
    /** Callback interativo para escolher a disposição final da worktree ao concluir o workflow. */
    worktreeFinalizeHandler?: WorktreeFinalizeHandler;
    /** Ativa rastreamento experimental de alterações do Copilot SDK (`filesystem.trackFileChanges`) fora de `--worktree`. */
    trackFileChanges?: boolean;
}
export declare function collectDeliveredInputKeys(template: string, stageInputs: StageArtifactInput[] | undefined, artifacts: Record<string, string>, artifactRecords?: Record<string, ArtifactRecord>): string[];
export declare function renderPromptTemplate(template: string, context: {
    task: string;
    workflowName: string;
    complexity: TaskComplexity;
    artifacts: Record<string, string>;
    artifactRecords?: Record<string, ArtifactRecord>;
    artifactsDir?: string;
    stageInputs?: StageArtifactInput[];
    stageOutputs?: Array<{
        output: StageArtifactOutput;
        relativePath?: string;
    }>;
    feedback?: string;
    interventions: string[];
    userInputs?: UserInputRecord[];
    verdictHint?: {
        field: string;
        values: string[];
    };
}): string;
export declare class WorkflowEngine {
    private readonly homeDir?;
    private readonly workflowRegistry;
    private readonly agentRegistry;
    private readonly skillRegistry;
    private readonly toolRegistry?;
    private readonly mcpRegistry?;
    private readonly runtime;
    readonly scriptExecutor: ScriptExecutor;
    private readonly sandbox;
    private readonly integrations;
    private readonly sessionStore?;
    private readonly liveStateDir?;
    private readonly observers;
    readonly governance?: GovernancePolicy;
    private readonly extraRedactPatterns;
    private readonly listeners;
    private readonly pendingInterventions;
    private activeStageId?;
    private activeRecorder?;
    private activeObserver?;
    private activeLivePublisher?;
    private activeSecrets?;
    private activeAgentRunCount;
    private activeParallelCount;
    private activeAutopilotSupported;
    private readonly autopilotListeners;
    private activeSteeringTarget?;
    constructor(deps: WorkflowEngineDependencies);
    /**
     * Atualiza o estado de Piloto automático no snapshot live e, quando ativado,
     * libera imediatamente permissões elegíveis aguardando na Web Inbox.
     */
    notifyAutopilotState(enabled: boolean): void;
    subscribe(listener: HarnessEventListener): () => void;
    /**
     * Allows a developer to inject mid-run guidance/feedback while a workflow executes.
     * When a single non-parallel agent stage is actively running and the runtime supports
     * immediate steering, delivers the prompt live in the current turn; otherwise queues it
     * for the next stage/attempt without duplicating or losing messages.
     */
    intervene(message: string, options?: {
        abortIf?: () => boolean;
    }): Promise<InterventionDelivery | undefined>;
    private emit;
    private running;
    private readonly memoryKey;
    private storedKey?;
    /** Resumo das entradas que ainda contêm segredos. As lidas do histórico já vêm mascaradas e ficam de fora. */
    private digestSecretSources;
    run(options: WorkflowRunOptions): Promise<WorkflowRunState>;
    /** A sessão e as que ela retomou, da mais recente para a mais antiga, enquanto estiverem no histórico. */
    private resumeChain;
    /** Etapa que produziu, em alguma sessão da cadeia, o artefato que a retomada carregou. Vazio se o usuário o forneceu. */
    private artifactProducer;
    /**
     * Uma versão antiga que veio de outra retomada não dispensa a etapa que será refeita nem a aprovação dela.
     * Só os achados de uma etapa com veredito também servem às etapas anteriores a ela.
     */
    private isStaleArtifact;
    /** Artefatos do plano de retomada que a execução vai de fato carregar. */
    usableResumeArtifacts(previous: SessionRecord, plan: Pick<ResumePlan, "fromStage" | "loadedArtifacts">, workflowId?: string): Promise<ResumePlan["loadedArtifacts"]>;
    /** Soma a cadeia de retomadas: sessões sem teto não guardam o consumo das anteriores. */
    private accumulatedUsage;
    private runWorkflow;
    /** Confere na sessão retomada se a aprovação obrigatória da etapa já foi decidida. */
    private wasApprovalSettled;
    /** Procura a decisão tomada nesta mesma aprovação e, se ela fica em um lote, em todos os itens dele. */
    private hasRecordedApproval;
    private executeSelection;
    private executeWorkflowFrame;
    private draftCopyPath;
    private runWorkflowFrame;
}
