import { randomUUID } from "node:crypto";
import type { AgentRegistry } from "./agent-registry.js";
import type { LoadedSkill, WorkflowDefinition, WorkflowStageDefinition } from "./schemas.js";
import type { SkillRegistry } from "./skill-registry.js";
import type {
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
import type { AgentRuntime } from "../runtime/agent-runtime.js";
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
  task: string;
  workingDirectory: string;
  workflowId?: string;
  complexityOverride?: TaskComplexity;
  modelOverride?: string;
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
  let rendered = template
    .replaceAll("{{task}}", context.task)
    .replaceAll("{{workflow_name}}", context.workflowName)
    .replaceAll("{{complexity}}", context.complexity)
    .replaceAll("{{feedback}}", context.feedback ?? "")
    .replaceAll(
      "{{interventions}}",
      context.interventions.length > 0 ? context.interventions.join("\n- ") : "",
    );

  rendered = rendered.replace(/\{\{artifacts\.([a-zA-Z0-9_-]+)\}\}/g, (_match, key: string) => {
    return context.artifacts[key] ?? "(not produced yet)";
  });

  if (context.feedback && !template.includes("{{feedback}}")) {
    rendered += `\n\n## Revision Feedback\n${context.feedback}`;
  }

  if (context.interventions.length > 0 && !template.includes("{{interventions}}")) {
    rendered += `\n\n## Developer Interventions\n- ${context.interventions.join("\n- ")}`;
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

  async run(options: WorkflowRunOptions): Promise<WorkflowRunState> {
    const runId = `run-${randomUUID().slice(0, 8)}`;
    const startedAt = new Date().toISOString();

    let enrichedTask = options.task;
    if (options.issueId && this.integrations.length > 0) {
      for (const provider of this.integrations) {
        if (!provider.fetchIssue) continue;
        const issue = await provider.fetchIssue(options.issueId);
        enrichedTask = `[${issue.source.toUpperCase()} ${issue.id}] ${issue.title}\n\n${issue.description}\n\nDeveloper task: ${options.task}`;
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
        `Workflow "${workflow.id}" failed reference validation:\n  - ${refCheck.errors.join("\n  - ")}`,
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
      startedAt,
    };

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
    await this.runtime.start?.();

    const approvalHandler: HumanApprovalHandler =
      options.approvalHandler ??
      (options.autoApprove
        ? () => ({ action: "approve" })
        : () => {
            throw new Error(
              "Stage requires human approval, but no approvalHandler was supplied (pass approvalHandler or autoApprove: true).",
            );
          });

    const stageIndexById = new Map<string, number>();
    workflow.stages.forEach((s, idx) => stageIndexById.set(s.id, idx));

    const stageAttempts = new Map<string, number>();
    const feedbackByStage = new Map<string, string>();
    const maxTotalSteps = options.maxTotalSteps ?? 20;
    let totalStepsExecuted = 0;
    let cursor = 0;

    try {
      while (cursor < workflow.stages.length) {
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
            output: `Skipped because complexity "${selection.complexity}" is not in [${stage.when_complexity.join(", ")}]`,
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
        stageAttempts.set(stage.id, attempt);
        stageStatuses[stage.id] = "running";

        const stageStartMs = Date.now();
        const stageLoadedAgents: string[] = [];
        const stageLoadedSkills: string[] = [];

        const recordLoaded = (event: LoadedResourceEvent) => {
          state.loadHistory.push(event);
          if (event.kind === "agent" && !stageLoadedAgents.includes(event.id)) {
            stageLoadedAgents.push(event.id);
          }
          if (event.kind === "skill" && !stageLoadedSkills.includes(event.id)) {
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

        const loadedSubagents = [];
        for (const subId of stage.subagents) {
          const sub = await this.agentRegistry.loadAgent(subId, {
            stageId: stage.id,
            trigger: "stage-required",
            onLoaded: recordLoaded,
          });
          loadedSubagents.push(sub);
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
          onLoaded: recordLoaded,
        });

        this.emit({
          type: "stage.started",
          timestamp: new Date().toISOString(),
          stageId: stage.id,
          stageTitle: stage.title,
          agentId: primaryAgent.id,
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

        const runtimeResponse = await this.runtime.executeStage({
          workflowId: workflow.id,
          stageId: stage.id,
          attempt,
          prompt,
          agent: primaryAgent,
          subagents: loadedSubagents,
          requiredSkills,
          optionalSkillIds: stage.optional_skills,
          skillProvider,
          sandbox: sandboxCtx,
          model: options.modelOverride ?? stage.model ?? workflow.default_model,
          emit: (event) => this.emit(event),
        });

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
                `Stage "${stage.id}" failed on attempt ${attempt}:\n${runtimeResponse.error ?? runtimeResponse.output}`,
              );
              cursor = targetIdx;
              continue;
            }
          } else if (attempt < stage.max_attempts) {
            feedbackByStage.set(
              stage.id,
              `Previous attempt ${attempt} failed:\n${runtimeResponse.error ?? runtimeResponse.output}`,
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
              `Review output of stage "${stage.title}" before continuing.`,
            output: runtimeResponse.output,
            loadedSkills: stageLoadedSkills,
          };

          this.emit({
            type: "gate.requested",
            timestamp: new Date().toISOString(),
            request: approvalRequest,
          });

          const decision = await approvalHandler(approvalRequest);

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
              error: decision.feedback ?? "Aborted by developer at approval gate",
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
              decision.feedback?.trim() || "Developer requested revisions.",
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
      await this.runtime.stop?.();
      await this.sandbox.dispose(sandboxCtx);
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

function buildRunSummary(state: WorkflowRunState): string {
  const lines = [
    `Workflow: ${state.workflowName} (${state.workflowId})`,
    `Complexity: ${state.complexity}`,
    `Status: ${state.status}`,
    `Stages executed: ${state.stageResults.length}`,
  ];
  return lines.join("\n");
}
