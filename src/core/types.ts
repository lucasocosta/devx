export type TaskComplexity = "simple" | "standard" | "complex";

export type GateMode = "none" | "approval";

export type GateKind = "approval" | "optional_stage";

export type OptionalStageDefault = "run" | "skip";

export type GateAction = "approve" | "revise" | "skip" | "abort";

export interface GateDecision {
  action: GateAction;
  feedback?: string;
}

export interface ArtifactRecord {
  key: string;
  content: string;
  path?: string;
  relativePath?: string;
  stageId?: string;
  source: "stage-capture" | "stage-file" | "preloaded";
}

export interface ProducedArtifactRef {
  key: string;
  path?: string;
  relativePath?: string;
}

export interface EventScopeMeta {
  callPath?: string;
  rootStageId?: string;
  parentStageKey?: string;
}

export interface HumanApprovalRequest extends EventScopeMeta {
  kind?: GateKind;
  stageKind?: StageExecutionKind;
  optionalDefault?: OptionalStageDefault;
  workflowId: string;
  stageId: string;
  stageTitle: string;
  agentId: string;
  attempt: number;
  summary: string;
  output: string;
  loadedSkills: string[];
  producedArtifacts?: ProducedArtifactRef[];
}

export type HumanApprovalHandler = (
  request: HumanApprovalRequest,
) => Promise<GateDecision> | GateDecision;

export type StageStatus =
  | "pending"
  | "running"
  | "awaiting_approval"
  | "completed"
  | "failed"
  | "skipped";

export interface LoadedResourceEvent extends EventScopeMeta {
  kind: "agent" | "skill" | "tool" | "mcp";
  id: string;
  stageId: string;
  trigger: "stage-required" | "stage-optional" | "agent-default" | "runtime-on-demand";
  fromCache: boolean;
  sourcePath: string;
  timestamp: string;
}

export type StageExecutionKind = "agent" | "script" | "workflow";

export interface StageExecutionResult extends EventScopeMeta {
  stageId: string;
  stageKind?: StageExecutionKind;
  agentId: string;
  childWorkflowId?: string;
  status: "passed" | "failed" | "skipped" | "aborted";
  output: string;
  attempt: number;
  loadedAgents: string[];
  loadedSkills: string[];
  invokedSkills: string[];
  durationMs: number;
  producedArtifacts?: ProducedArtifactRef[];
  artifactContents?: Record<string, string>;
  gateAction?: GateAction;
  error?: string;
}

export type AiCreditsStatus = "complete" | "partial" | "unavailable";

export interface ToolFileEdit {
  kind: string;
  path: string;
}

export interface ContextWindowUsage {
  currentTokens: number;
  tokenLimit: number;
  systemTokens?: number;
  toolDefinitionsTokens?: number;
  conversationTokens?: number;
  messagesLength?: number;
  compactions?: number;
  estimated?: boolean;
}

export interface UsageMetrics {
  aiCredits: number;
  aiCreditsReportedCalls: number;
  aiCreditsStatus: AiCreditsStatus;
  premiumCost: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  reasoningTokens: number;
  calls: number;
}

export interface ProjectContextSourceRef {
  relativePath: string;
  chars: number;
  originalChars: number;
  truncated: boolean;
  origin: "auto" | "configured";
}

export interface WorkflowRunState {
  runId: string;
  resumedFromRunId?: string;
  task: string;
  workflowId: string;
  workflowName: string;
  complexity: TaskComplexity;
  status: "idle" | "running" | "awaiting_approval" | "completed" | "failed" | "aborted";
  currentStageId?: string;
  stageStatuses: Record<string, StageStatus>;
  stageResults: StageExecutionResult[];
  artifacts: Record<string, string>;
  artifactRecords?: Record<string, ArtifactRecord>;
  artifactsDir?: string;
  projectContextSources?: ProjectContextSourceRef[];
  loadHistory: LoadedResourceEvent[];
  usage?: UsageMetrics;
  startedAt: string;
  finishedAt?: string;
}

export type HarnessEvent =
  | {
      type: "workflow.started";
      timestamp: string;
      runId: string;
      resumedFromRunId?: string;
      workingDirectory?: string;
      runtimeName?: string;
      sandboxKind?: string;
      workflowId: string;
      workflowName: string;
      complexity: TaskComplexity;
      task: string;
      projectContextSources?: ProjectContextSourceRef[];
      stages: Array<{
        id: string;
        title: string;
        agent: string;
        gate: GateMode;
        kind?: StageExecutionKind;
        optional?: boolean;
        optionalDefault?: OptionalStageDefault;
      }>;
    }
  | ({
      type: "stage.started";
      timestamp: string;
      stageId: string;
      stageTitle: string;
      gate?: GateMode;
      stageKind?: StageExecutionKind;
      agentId: string;
      childWorkflowId?: string;
      model?: string;
      reasoningEffort?: string;
      attempt: number;
      requiredSkills: string[];
      optionalSkills: string[];
      customTools?: string[];
      mcpServers?: string[];
      subagents: string[];
    } & EventScopeMeta)
  | ({
      type: "resource.loaded";
      timestamp: string;
      resource: LoadedResourceEvent;
    } & EventScopeMeta)
  | ({
      type: "agent.delta";
      timestamp: string;
      stageId: string;
      agentId: string;
      content: string;
    } & EventScopeMeta)
  | ({
      type: "agent.message";
      timestamp: string;
      stageId: string;
      agentId: string;
      content: string;
    } & EventScopeMeta)
  | ({
      type: "tool.started";
      timestamp: string;
      stageId: string;
      agentId: string;
      toolCallId: string;
      toolName: string;
      toolTitle?: string;
      args?: unknown;
      argsSummary?: string;
      displayCommand?: string;
      readOnly?: boolean;
      mcpServer?: string;
    } & EventScopeMeta)
  | ({
      type: "tool.completed";
      timestamp: string;
      stageId: string;
      agentId: string;
      toolCallId: string;
      toolName: string;
      success: boolean;
      durationMs?: number;
      resultSummary?: string;
      detailedOutput?: string;
      fileEdits?: ToolFileEdit[];
      error?: string;
    } & EventScopeMeta)
  | ({
      type: "context.updated";
      timestamp: string;
      stageId: string;
      agentId: string;
      currentTokens: number;
      tokenLimit: number;
      systemTokens?: number;
      toolDefinitionsTokens?: number;
      conversationTokens?: number;
      messagesLength?: number;
    } & EventScopeMeta)
  | ({
      type: "context.compacted";
      timestamp: string;
      stageId: string;
      agentId: string;
      currentTokens?: number;
      tokenLimit?: number;
      conversationTokens?: number;
      systemTokens?: number;
      success: boolean;
      error?: string;
    } & EventScopeMeta)
  | ({
      type: "skill.invoked";
      timestamp: string;
      stageId: string;
      skillName: string;
      trigger: string;
    } & EventScopeMeta)
  | ({
      type: "subagent.started";
      timestamp: string;
      stageId: string;
      agentName: string;
      toolCallId?: string;
      displayName: string;
    } & EventScopeMeta)
  | ({
      type: "subagent.completed";
      timestamp: string;
      stageId: string;
      agentName: string;
      toolCallId?: string;
      success: boolean;
    } & EventScopeMeta)
  | ({
      type: "gate.requested";
      timestamp: string;
      request: HumanApprovalRequest;
    } & EventScopeMeta)
  | ({
      type: "gate.resolved";
      timestamp: string;
      stageId: string;
      kind?: GateKind;
      decision: GateDecision;
    } & EventScopeMeta)
  | {
      type: "human.intervention";
      timestamp: string;
      stageId?: string;
      message: string;
    }
  | ({
      type: "usage.recorded";
      timestamp: string;
      stageId: string;
      agentId: string;
      model?: string;
      usageId?: string;
      sourceSessionId?: string;
      aiCredits?: number;
      aiCreditsStatus: AiCreditsStatus;
      premiumCost?: number;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      reasoningTokens: number;
    } & EventScopeMeta)
  | {
      type: "artifact.saved";
      timestamp: string;
      stageId?: string;
      key: string;
      path?: string;
      relativePath?: string;
      source: ArtifactRecord["source"];
      content?: string;
    }
  | ({
      type: "stage.completed";
      timestamp: string;
      result: StageExecutionResult;
    } & EventScopeMeta)
  | {
      type: "workflow.completed";
      timestamp: string;
      state: WorkflowRunState;
    };

export type HarnessEventListener = (event: HarnessEvent) => void;
