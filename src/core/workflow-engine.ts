import { statusLabels, complexityLabels } from "./labels.js";
import { accumulateUsage, createEmptyUsageMetrics } from "./usage.js";
import { randomUUID } from "node:crypto";
import type { AgentRegistry } from "./agent-registry.js";
import type { LoadedSkill, ReasoningEffort, AgentDefinition } from "./schemas.js";
import type { SkillRegistry } from "./skill-registry.js";
import type {
  GateDecision,
  HarnessEvent,
  HarnessEventListener,
  HumanApprovalHandler,
  HumanApprovalRequest,
  LoadedResourceEvent,
  StageExecutionResult,
  StageStatus,
  TaskComplexity,
  WorkflowRunState,
} from "./types.js";
import type { WorkflowRegistry } from "./workflow-registry.js";
import type { AgentRuntime, RuntimeModelInfo } from "../runtime/agent-runtime.js";
import type { ExecutionSandbox } from "../sandbox/sandbox.js";
import { LocalSandbox } from "../sandbox/local-sandbox.js";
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

export function renderPromptTemplate(
  template: string,
  context: {
    task: string;
    workflowName: string;
    complexity: TaskComplexity;
    artifacts: Record<string, string>;
    feedback?: string;
    interventions: string[];
  },
): string {
  const fields = {
    task: context.task,
    workflow_name: context.workflowName,
    complexity: context.complexity,
    feedback: context.feedback ?? "",
    interventions: context.interventions.join("\n- "),
  };
  let rendered = template.replace(
    /\{\{(task|workflow_name|complexity|feedback|interventions|artifacts\.([a-zA-Z0-9_-]+))\}\}/g,
    (_, field: keyof typeof fields, artifact?: string) => artifact
      ? Object.hasOwn(context.artifacts, artifact) ? context.artifacts[artifact]! : "(ainda não produzido)"
      : fields[field],
  );

  if (context.feedback && !template.includes("{{feedback}}")) {
    rendered += `\n\n## Feedback de Revisão\n${context.feedback}`;
  }

  if (context.interventions.length > 0 && !template.includes("{{interventions}}")) {
    rendered += `\n\n## Orientações do Desenvolvedor\n- ${context.interventions.join("\n- ")}`;
  }

  return rendered.trim();
}

export class WorkflowEngine {
  private readonly workflowRegistry: WorkflowRegistry;
  private readonly agentRegistry: AgentRegistry;
  private readonly skillRegistry: SkillRegistry;
  private readonly runtime: AgentRuntime;
  private readonly sandbox: ExecutionSandbox;
  private readonly integrations: IntegrationProvider[];
  private readonly listeners = new Set<HarnessEventListener>();
  private readonly pendingInterventions: string[] = [];
  private activeStageId?: string;

  constructor(deps: WorkflowEngineDependencies) {
    this.workflowRegistry = deps.workflowRegistry;
    this.agentRegistry = deps.agentRegistry;
    this.skillRegistry = deps.skillRegistry;
    this.runtime = deps.runtime;
    this.sandbox = deps.sandbox ?? new LocalSandbox();
    this.integrations = deps.integrations ?? [];
  }

  subscribe(listener: HarnessEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Allows a developer to inject mid-run guidance/feedback while a workflow executes.
   */
  intervene(message: string): void {
    const trimmed = message.trim();
    if (!trimmed) return;
    this.pendingInterventions.push(trimmed);
    this.emit({
      type: "human.intervention",
      timestamp: new Date().toISOString(),
      stageId: this.activeStageId,
      message: trimmed,
    });
  }

  private emit(event: HarnessEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  private running = false;

  async run(options: WorkflowRunOptions): Promise<WorkflowRunState> {
    if (this.running) throw new Error("Já existe uma execução em andamento.");
    this.running = true;
    try {
      return await this.runWorkflow(options);
    } finally {
      this.pendingInterventions.length = 0;
      this.running = false;
    }
  }

  private async runWorkflow(options: WorkflowRunOptions): Promise<WorkflowRunState> {
    const runId = `run-${randomUUID().slice(0, 8)}`;
    const startedAt = new Date().toISOString();

    let enrichedTask = options.task;
    if (options.issueId && this.integrations.length > 0) {
      for (const provider of this.integrations) {
        if (!provider.fetchIssue) continue;
        const issue = await provider.fetchIssue(options.issueId);
        enrichedTask = `[${issue.source.toUpperCase()} ${issue.id}] ${issue.title}\n\n${issue.description}\n\nTarefa do desenvolvedor: ${options.task}`;
        break;
      }
    }

    const selection = await this.workflowRegistry.selectWorkflow(enrichedTask, {
      workflowId: options.workflowId,
      complexityOverride: options.complexityOverride,
    });
    const workflow = selection.workflow;

    // Validate references lazily (uses discovered IDs only, without reading full files).
    const refCheck = await this.workflowRegistry.validateReferences(
      workflow,
      this.agentRegistry,
      this.skillRegistry,
    );
    if (!refCheck.valid) {
      throw new Error(
        `Workflow "${workflow.id}" com referências inválidas:\n  - ${refCheck.errors.join("\n  - ")}`,
      );
    }

    const stageStatuses: Record<string, StageStatus> = {};
    for (const stage of workflow.stages) {
      stageStatuses[stage.id] = "pending";
    }

    const state: WorkflowRunState = {
      runId,
      task: enrichedTask,
      workflowId: workflow.id,
      workflowName: workflow.name,
      complexity: selection.complexity,
      status: "running",
      stageStatuses,
      stageResults: [],
      artifacts: {},
      loadHistory: [],
      usage: createEmptyUsageMetrics(),
      startedAt,
    };
    const seenUsageIds = new Set<string>();

    this.emit({
      type: "workflow.started",
      timestamp: startedAt,
      runId,
      workflowId: workflow.id,
      workflowName: workflow.name,
      complexity: selection.complexity,
      task: enrichedTask,
      stages: workflow.stages.map((s) => ({
        id: s.id,
        title: s.title,
        agent: s.agent,
        gate: s.gate,
      })),
    });

    const sandboxCtx = await this.sandbox.prepare(options.workingDirectory);

    const approvalHandler: HumanApprovalHandler =
      options.approvalHandler ??
      (options.autoApprove
        ? () => ({ action: "approve" })
        : () => {
            throw new Error(
              "A etapa exige aprovação humana. Informe approvalHandler ou autoApprove: true.",
            );
          });

    const stageIndexById = new Map<string, number>();
    workflow.stages.forEach((s, idx) => stageIndexById.set(s.id, idx));

    const agentModel = (id: string) => options.agentModelOverrides && Object.hasOwn(options.agentModelOverrides, id)
      ? options.agentModelOverrides[id] : undefined;
    let catalog: RuntimeModelInfo[] | undefined;
    const stageAttempts = new Map<string, number>();
    const feedbackByStage = new Map<string, string>();
    const maxTotalSteps = options.maxTotalSteps ?? 20;
    let totalStepsExecuted = 0;
    let cursor = 0;

    try {
      options.signal?.throwIfAborted();
      await this.runtime.start?.();
      while (cursor < workflow.stages.length) {
        options.signal?.throwIfAborted();
        if (totalStepsExecuted >= maxTotalSteps) {
          state.status = "failed";
          break;
        }

        const stage = workflow.stages[cursor]!;
        this.activeStageId = stage.id;
        state.currentStageId = stage.id;

        if (
          stage.when_complexity &&
          stage.when_complexity.length > 0 &&
          !stage.when_complexity.includes(selection.complexity)
        ) {
          stageStatuses[stage.id] = "skipped";
          const skippedResult: StageExecutionResult = {
            stageId: stage.id,
            agentId: stage.agent,
            status: "skipped",
            output: `Etapa pulada porque a complexidade "${selection.complexity}" não está em [${stage.when_complexity.join(", ")}]`,
            attempt: 0,
            loadedAgents: [],
            loadedSkills: [],
            invokedSkills: [],
            durationMs: 0,
          };
          state.stageResults.push(skippedResult);
          this.emit({
            type: "stage.completed",
            timestamp: new Date().toISOString(),
            result: skippedResult,
          });
          cursor += 1;
          continue;
        }

        totalStepsExecuted += 1;
        const attempt = (stageAttempts.get(stage.id) ?? 0) + 1;
        if (attempt > stage.max_attempts) {
          state.status = "failed";
          stageStatuses[stage.id] = "failed";
          break;
        }
        stageAttempts.set(stage.id, attempt);
        stageStatuses[stage.id] = "running";

        const stageStartMs = Date.now();
        const stageLoadedAgents: string[] = [];
        const stageLoadedSkills: string[] = [];

        const recordLoaded = (event: LoadedResourceEvent) => {
          if (event.kind === "skill" && stageLoadedSkills.includes(event.id)) return;
          state.loadHistory.push(event);
          if (event.kind === "agent" && !stageLoadedAgents.includes(event.id)) {
            stageLoadedAgents.push(event.id);
          }
          if (event.kind === "skill") {
            stageLoadedSkills.push(event.id);
          }
          this.emit({
            type: "resource.loaded",
            timestamp: event.timestamp,
            resource: event,
          });
        };

        // 1. Load primary agent + stage subagents STRICTLY ON DEMAND.
        const primaryAgent = await this.agentRegistry.loadAgent(stage.agent, {
          stageId: stage.id,
          trigger: "stage-required",
          onLoaded: recordLoaded,
        });

        const effectiveModel =
          options.modelOverride ??
          stage.model ??
          workflow.default_model ??
          agentModel(primaryAgent.id) ??
          primaryAgent.model ??
          options.defaultModel;

        const effortFor = async (agent: AgentDefinition, model?: string) => {
          const perAgent = options.agentEffortOverrides;
          const effort = options.reasoningEffortOverride ?? stage.reasoning_effort ??
            workflow.default_reasoning_effort ??
            (perAgent && Object.hasOwn(perAgent, agent.id) ? perAgent[agent.id] : undefined) ??
            agent.reasoning_effort ?? options.defaultReasoningEffort;
          if (!effort || effort === "auto") return undefined;
          // A stage or agent can select a different model from the one in the picker.
          if (model && this.runtime.listModels) {
            catalog ??= await this.runtime.listModels().catch(() => []);
            const info = catalog.find((item) => item.id === model);
            if (info?.supportsReasoningEffort === false ||
                (info?.supportedReasoningEfforts && !info.supportedReasoningEfforts.includes(effort))) {
              return undefined;
            }
          }
          return effort;
        };
        const reasoningEffort = await effortFor(primaryAgent, effectiveModel);
        const loadedSubagents = [];
        for (const subId of stage.subagents) {
          const sub = await this.agentRegistry.loadAgent(subId, {
            stageId: stage.id,
            trigger: "stage-required",
            onLoaded: recordLoaded,
          });
          const model = options.modelOverride ?? agentModel(sub.id) ?? sub.model ?? options.defaultModel;
          loadedSubagents.push({ ...sub, model, reasoning_effort: await effortFor(sub, model ?? effectiveModel) });
        }

        // 2. Load required skills (stage.skills + agent.default_skills) STRICTLY ON DEMAND.
        const requiredSkillIds = Array.from(
          new Set<string>([...stage.skills, ...primaryAgent.default_skills]),
        );
        const requiredSkills: LoadedSkill[] = [];
        for (const skillId of requiredSkillIds) {
          const trigger = stage.skills.includes(skillId) ? "stage-required" : "agent-default";
          const loadedSkill = await this.skillRegistry.loadSkill(skillId, {
            stageId: stage.id,
            trigger,
            onLoaded: recordLoaded,
          });
          requiredSkills.push(loadedSkill);
        }

        // 3. Optional skills stay UNLOADED until the runtime/agent invokes them via SkillProvider!
        const allowedSkillIds = Array.from(
          new Set<string>([
            ...requiredSkillIds,
            ...stage.optional_skills,
            ...loadedSubagents.flatMap((sub) => sub.default_skills),
          ]),
        );

        const skillProvider = this.skillRegistry.createScopedCopilotSkillProvider({
          stageId: stage.id,
          allowedSkillIds,
          requiredSkills,
          onLoaded: recordLoaded,
        });

        this.emit({
          type: "stage.started",
          timestamp: new Date().toISOString(),
          stageId: stage.id,
          stageTitle: stage.title,
          agentId: primaryAgent.id,
          model: effectiveModel,
          reasoningEffort,
          attempt,
          requiredSkills: requiredSkillIds,
          optionalSkills: stage.optional_skills,
          subagents: loadedSubagents.map((s) => s.id),
        });

        const interventionsSnapshot = this.pendingInterventions.splice(0);
        const feedback = feedbackByStage.get(stage.id);
        feedbackByStage.delete(stage.id);

        const prompt = renderPromptTemplate(stage.prompt_template, {
          task: enrichedTask,
          workflowName: workflow.name,
          complexity: selection.complexity,
          artifacts: state.artifacts,
          feedback,
          interventions: interventionsSnapshot,
        });

        options.signal?.throwIfAborted();
        const runtimeResponse = await this.runtime.executeStage({
          signal: options.signal,
          workflowId: workflow.id,
          stageId: stage.id,
          attempt,
          prompt,
          agent: { ...primaryAgent, reasoning_effort: reasoningEffort },
          subagents: loadedSubagents,
          requiredSkills,
          optionalSkillIds: stage.optional_skills,
          skillProvider,
          sandbox: sandboxCtx,
          model: effectiveModel,
          reasoningEffort,
          emit: (event) => {
            if (event.type === "usage.recorded") {
              if (event.usageId) {
                const key = JSON.stringify([event.sourceSessionId, event.usageId]);
                if (seenUsageIds.has(key)) return;
                seenUsageIds.add(key);
              }
              state.usage = accumulateUsage(state.usage ?? createEmptyUsageMetrics(), event);
            }
            this.emit(event);
          },
        });

        options.signal?.throwIfAborted();
        const artifactKey = stage.artifact_key ?? stage.id;
        state.artifacts[artifactKey] = runtimeResponse.output;

        const durationMs = Date.now() - stageStartMs;
        const stageResult: StageExecutionResult = {
          stageId: stage.id,
          agentId: primaryAgent.id,
          status: runtimeResponse.status,
          output: runtimeResponse.output,
          attempt,
          loadedAgents: stageLoadedAgents,
          loadedSkills: stageLoadedSkills,
          invokedSkills: runtimeResponse.invokedSkills,
          durationMs,
          error: runtimeResponse.error,
        };

        // Handle failure transitions (on_fail jump or retry)
        if (runtimeResponse.status === "failed") {
          stageStatuses[stage.id] = "failed";
          state.stageResults.push(stageResult);
          this.emit({
            type: "stage.completed",
            timestamp: new Date().toISOString(),
            result: stageResult,
          });

          if (stage.on_fail && attempt < stage.max_attempts) {
            const targetIdx = stageIndexById.get(stage.on_fail);
            if (targetIdx !== undefined) {
              feedbackByStage.set(
                stage.on_fail,
                `A etapa "${stage.id}" falhou na tentativa ${attempt}:\n${runtimeResponse.error ?? runtimeResponse.output}`,
              );
              cursor = targetIdx;
              continue;
            }
          } else if (attempt < stage.max_attempts) {
            feedbackByStage.set(
              stage.id,
              `A tentativa anterior (${attempt}) falhou:\n${runtimeResponse.error ?? runtimeResponse.output}`,
            );
            continue;
          }

          state.status = "failed";
          break;
        }

        // Handle Human-in-the-loop (HITL) approval gate
        if (stage.gate === "approval") {
          stageStatuses[stage.id] = "awaiting_approval";
          state.status = "awaiting_approval";

          const approvalRequest: HumanApprovalRequest = {
            workflowId: workflow.id,
            stageId: stage.id,
            stageTitle: stage.title,
            agentId: primaryAgent.id,
            attempt,
            summary:
              stage.gate_message ??
              `Revise a saída da etapa "${stage.title}" antes de continuar.`,
            output: runtimeResponse.output,
            loadedSkills: stageLoadedSkills,
          };

          this.emit({
            type: "gate.requested",
            timestamp: new Date().toISOString(),
            request: approvalRequest,
          });

          const decision = await waitForApproval(approvalHandler, approvalRequest, options.signal);

          this.emit({
            type: "gate.resolved",
            timestamp: new Date().toISOString(),
            stageId: stage.id,
            decision,
          });

          state.status = "running";

          if (decision.action === "abort") {
            stageStatuses[stage.id] = "failed";
            const abortedResult: StageExecutionResult = {
              ...stageResult,
              status: "aborted",
              error: decision.feedback ?? "Execução abortada pelo desenvolvedor na aprovação",
            };
            state.stageResults.push(abortedResult);
            this.emit({
              type: "stage.completed",
              timestamp: new Date().toISOString(),
              result: abortedResult,
            });
            state.status = "aborted";
            break;
          }

          if (decision.action === "skip") {
            stageStatuses[stage.id] = "skipped";
            const skippedResult: StageExecutionResult = {
              ...stageResult,
              status: "skipped",
            };
            state.stageResults.push(skippedResult);
            this.emit({
              type: "stage.completed",
              timestamp: new Date().toISOString(),
              result: skippedResult,
            });
            cursor += 1;
            continue;
          }

          if (decision.action === "revise") {
            state.stageResults.push(stageResult);
            this.emit({
              type: "stage.completed",
              timestamp: new Date().toISOString(),
              result: stageResult,
            });
            const targetId = stage.on_reject ?? stage.id;
            const targetIdx = stageIndexById.get(targetId) ?? cursor;
            feedbackByStage.set(
              targetId,
              decision.feedback?.trim() || "O desenvolvedor solicitou ajustes.",
            );
            cursor = targetIdx;
            continue;
          }
        }

        // Stage passed & approved (or no gate)
        stageStatuses[stage.id] = "completed";
        state.stageResults.push(stageResult);
        this.emit({
          type: "stage.completed",
          timestamp: new Date().toISOString(),
          result: stageResult,
        });

        cursor += 1;
      }

      if (state.status === "running") {
        state.status = "completed";
      }
    } finally {
      this.activeStageId = undefined;
      state.currentStageId = undefined;
      state.finishedAt = new Date().toISOString();
      try {
        await this.runtime.stop?.();
      } finally {
        await this.sandbox.dispose(sandboxCtx);
      }
    }

    this.emit({
      type: "workflow.completed",
      timestamp: state.finishedAt,
      state,
    });

    for (const provider of this.integrations) {
      if (!provider.publishWorkflowSummary) continue;
      await provider.publishWorkflowSummary({
        issueId: options.issueId,
        workflowId: workflow.id,
        summary: buildRunSummary(state),
        status:
          state.status === "completed" || state.status === "failed" || state.status === "aborted"
            ? state.status
            : "failed",
        artifacts: state.artifacts,
      });
    }

    return state;
  }
}

async function waitForApproval(
  handler: HumanApprovalHandler,
  request: HumanApprovalRequest,
  signal?: AbortSignal,
): Promise<GateDecision> {
  if (!signal) return handler(request);
  if (signal.aborted) return { action: "abort" };
  let abort!: () => void;
  const cancelled = new Promise<GateDecision>((resolve) => {
    abort = () => resolve({ action: "abort" });
  });
  signal.addEventListener("abort", abort, { once: true });
  try {
    return await Promise.race([cancelled, handler(request)]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

function buildRunSummary(state: WorkflowRunState): string {
  const lines = [
    `Workflow: ${state.workflowName} (${state.workflowId})`,
    `Complexidade: ${complexityLabels[state.complexity]}`,
    `Situação: ${statusLabels[state.status]}`,
    `Etapas executadas: ${state.stageResults.length}`,
  ];
  return lines.join("\n");
}
