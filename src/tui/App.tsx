import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, Text, useApp, useInput } from "ink";
import type { WorkflowEngine, WorkflowRunOptions } from "../core/workflow-engine.js";
import type {
  GateDecision,
  HarnessEvent,
  HumanApprovalRequest,
  TaskComplexity,
  WorkflowRunState,
} from "../core/types.js";
import { classifyTaskComplexity } from "../core/workflow-registry.js";
import { Header } from "./components/Header.js";
import { StagePipeline, type StageSummaryItem } from "./components/StagePipeline.js";
import { ActivityFeed, type ActivityEntry } from "./components/ActivityFeed.js";
import { ApprovalPrompt } from "./components/ApprovalPrompt.js";

export interface TuiWorkflowSummary {
  id: string;
  name: string;
  complexities: TaskComplexity[];
  stageCount: number;
}

export interface HarnessAppProps {
  engine: WorkflowEngine;
  runOptions: Omit<WorkflowRunOptions, "approvalHandler" | "task"> & {
    task?: string;
  };
  runtimeName: string;
  sandboxKind: string;
  availableWorkflows?: TuiWorkflowSummary[];
  availableAgentsCount?: number;
  availableSkillsCount?: number;
  /**
   * When true, the TUI stays open on completion until the user presses [n] (new task) or [q] (quit).
   */
  interactiveLoop?: boolean;
  onComplete?: (state: WorkflowRunState) => void;
  onError?: (error: Error) => void;
}

export const HarnessApp: React.FC<HarnessAppProps> = ({
  engine,
  runOptions,
  runtimeName,
  sandboxKind,
  availableWorkflows = [],
  availableAgentsCount = 0,
  availableSkillsCount = 0,
  interactiveLoop = false,
  onComplete,
  onError,
}) => {
  const { exit } = useApp();
  const hasInitialTask = Boolean(runOptions.task?.trim());

  const [mode, setMode] = useState<"compose" | "running" | "finished">(
    hasInitialTask ? "running" : "compose",
  );
  const [taskDraft, setTaskDraft] = useState(runOptions.task ?? "");
  const [activeTask, setActiveTask] = useState(runOptions.task ?? "");
  const workflowChoices = useMemo(
    () => ["auto", ...availableWorkflows.map((w) => w.id)],
    [availableWorkflows],
  );
  const initialChoiceIdx = runOptions.workflowId
    ? Math.max(0, workflowChoices.indexOf(runOptions.workflowId))
    : 0;
  const [workflowChoiceIdx, setWorkflowChoiceIdx] = useState(initialChoiceIdx);

  const [workflowId, setWorkflowId] = useState(runOptions.workflowId ?? "auto");
  const [workflowName, setWorkflowName] = useState(
    hasInitialTask ? "Selecting workflow..." : "Ready — enter a task",
  );
  const [complexity, setComplexity] = useState<TaskComplexity | undefined>(
    runOptions.complexityOverride,
  );
  const [status, setStatus] = useState<string>(hasInitialTask ? "running" : "idle");
  const [stages, setStages] = useState<StageSummaryItem[]>([]);
  const [loadedAgents, setLoadedAgents] = useState<string[]>([]);
  const [loadedSkills, setLoadedSkills] = useState<string[]>([]);
  const [entries, setEntries] = useState<ActivityEntry[]>([]);
  const [streamingText, setStreamingText] = useState<string>("");
  const [activeAgent, setActiveAgent] = useState<string | undefined>(undefined);
  const [pendingGate, setPendingGate] = useState<HumanApprovalRequest | null>(null);
  const [interventionMode, setInterventionMode] = useState(false);
  const [interventionInput, setInterventionInput] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const gateResolverRef = useRef<((decision: GateDecision) => void) | null>(null);
  const entryCounterRef = useRef(0);
  const initialStartedRef = useRef(false);

  // Refs for stable useInput handler (avoids Ink 5 listener detach/reattach races)
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const taskDraftRef = useRef(taskDraft);
  taskDraftRef.current = taskDraft;
  const workflowChoiceIdxRef = useRef(workflowChoiceIdx);
  workflowChoiceIdxRef.current = workflowChoiceIdx;
  const workflowChoicesRef = useRef(workflowChoices);
  workflowChoicesRef.current = workflowChoices;
  const pendingGateRef = useRef(pendingGate);
  pendingGateRef.current = pendingGate;
  const interventionModeRef = useRef(interventionMode);
  interventionModeRef.current = interventionMode;
  const interventionInputRef = useRef(interventionInput);
  interventionInputRef.current = interventionInput;

  const pushEntry = useCallback(
    (kind: ActivityEntry["kind"], label: string, detail: string) => {
      entryCounterRef.current += 1;
      setEntries((prev) => [
        ...prev.slice(-40),
        { id: `e-${entryCounterRef.current}`, kind, label, detail },
      ]);
    },
    [],
  );

  const startWorkflowRun = useCallback(
    (taskText: string, explicitWorkflowId?: string) => {
      const trimmed = taskText.trim();
      if (!trimmed) return;

      setActiveTask(trimmed);
      setMode("running");
      setStatus("running");
      setWorkflowId(explicitWorkflowId ?? "auto");
      setWorkflowName("Selecting workflow...");
      setErrorMessage(null);
      setStages([]);
      setEntries([]);
      setStreamingText("");

      engine
        .run({
          ...runOptions,
          task: trimmed,
          workflowId: explicitWorkflowId,
          approvalHandler: async (request) => {
            if (runOptions.autoApprove) {
              return { action: "approve" };
            }
            return new Promise<GateDecision>((resolve) => {
              gateResolverRef.current = resolve;
              setPendingGate(request);
            });
          },
        })
        .then((finalState) => {
          setMode("finished");
          onComplete?.(finalState);
        })
        .catch((err: unknown) => {
          const error = err instanceof Error ? err : new Error(String(err));
          setErrorMessage(error.message);
          setStatus("failed");
          setMode("finished");
          onError?.(error);
        });
    },
    [engine, onComplete, onError, runOptions],
  );

  const startWorkflowRunRef = useRef(startWorkflowRun);
  startWorkflowRunRef.current = startWorkflowRun;

  const handleGlobalInput = useCallback(
    (
      input: string,
      key: {
        escape: boolean;
        return: boolean;
        tab: boolean;
        backspace: boolean;
        delete: boolean;
        ctrl: boolean;
        meta: boolean;
      },
    ) => {
      if (pendingGateRef.current) {
        return;
      }

      if (modeRef.current === "compose") {
        if (key.tab) {
          const next = (workflowChoiceIdxRef.current + 1) % workflowChoicesRef.current.length;
          workflowChoiceIdxRef.current = next;
          setWorkflowChoiceIdx(next);
          return;
        }
        if (key.escape || (key.ctrl && input === "c")) {
          exit();
          return;
        }
        if (key.return) {
          const draft = taskDraftRef.current.trim();
          if (!draft) return;
          const selected = workflowChoicesRef.current[workflowChoiceIdxRef.current];
          startWorkflowRunRef.current(draft, selected === "auto" ? undefined : selected);
          return;
        }
        if (key.backspace || key.delete) {
          taskDraftRef.current = taskDraftRef.current.slice(0, -1);
          setTaskDraft(taskDraftRef.current);
          return;
        }
        if (!key.ctrl && !key.meta && input) {
          taskDraftRef.current += input;
          setTaskDraft(taskDraftRef.current);
        }
        return;
      }

      if (modeRef.current === "finished") {
        const lower = input.toLowerCase();
        if (lower === "q" || key.escape) {
          exit();
        } else if (lower === "n") {
          taskDraftRef.current = "";
          setTaskDraft("");
          setMode("compose");
          setStatus("idle");
          setWorkflowName("Ready — enter a task");
        }
        return;
      }

      // Running mode: mid-run developer intervention
      if (interventionModeRef.current) {
        if (key.escape) {
          interventionInputRef.current = "";
          interventionModeRef.current = false;
          setInterventionInput("");
          setInterventionMode(false);
          return;
        }
        if (key.return) {
          engine.intervene(interventionInputRef.current);
          interventionInputRef.current = "";
          interventionModeRef.current = false;
          setInterventionInput("");
          setInterventionMode(false);
          return;
        }
        if (key.backspace || key.delete) {
          interventionInputRef.current = interventionInputRef.current.slice(0, -1);
          setInterventionInput(interventionInputRef.current);
          return;
        }
        if (!key.ctrl && !key.meta && input) {
          interventionInputRef.current += input;
          setInterventionInput(interventionInputRef.current);
        }
        return;
      }

      if (input.toLowerCase() === "i") {
        interventionModeRef.current = true;
        setInterventionMode(true);
      }
    },
    [engine, exit],
  );

  useInput(handleGlobalInput, { isActive: !pendingGate });

  useEffect(() => {
    const unsubscribe = engine.subscribe((event: HarnessEvent) => {
      switch (event.type) {
        case "workflow.started":
          setWorkflowId(event.workflowId);
          setWorkflowName(event.workflowName);
          setComplexity(event.complexity);
          setStatus("running");
          setStages(
            event.stages.map((s) => ({
              ...s,
              status: "pending",
            })),
          );
          pushEntry(
            "info",
            "workflow",
            `Started "${event.workflowName}" (${event.complexity})`,
          );
          break;

        case "stage.started":
          setActiveAgent(event.agentId);
          setStreamingText("");
          setStages((prev) =>
            prev.map((s) => (s.id === event.stageId ? { ...s, status: "running" } : s)),
          );
          pushEntry(
            "info",
            `stage:${event.stageId}`,
            `Running with agent "${event.agentId}" (attempt ${event.attempt})`,
          );
          break;

        case "resource.loaded": {
          const r = event.resource;
          if (r.kind === "agent") {
            setLoadedAgents((prev) => (prev.includes(r.id) ? prev : [...prev, r.id]));
          } else {
            setLoadedSkills((prev) => (prev.includes(r.id) ? prev : [...prev, r.id]));
          }
          pushEntry(
            r.kind === "skill" ? "skill" : "info",
            `load:${r.kind}`,
            `${r.id} (${r.trigger}${r.fromCache ? ", cached" : ", on-demand"})`,
          );
          break;
        }

        case "agent.delta":
          setStreamingText((prev) => prev + event.content);
          break;

        case "agent.message":
          setStreamingText("");
          pushEntry(
            "agent",
            event.agentId,
            event.content.replace(/\s+/g, " ").slice(0, 110),
          );
          break;

        case "tool.started":
          pushEntry(
            "tool",
            `tool:${event.toolName}`,
            event.argsSummary ?? "executing...",
          );
          break;

        case "tool.completed":
          pushEntry(
            event.success ? "tool" : "error",
            `tool:${event.toolName}`,
            event.success ? "completed" : `failed: ${event.error ?? "error"}`,
          );
          break;

        case "skill.invoked":
          setLoadedSkills((prev) =>
            prev.includes(event.skillName) ? prev : [...prev, event.skillName],
          );
          pushEntry("skill", `skill:${event.skillName}`, `invoked (${event.trigger})`);
          break;

        case "subagent.started":
          pushEntry("info", `subagent:${event.agentName}`, `delegated (${event.displayName})`);
          break;

        case "subagent.completed":
          pushEntry(
            event.success ? "info" : "error",
            `subagent:${event.agentName}`,
            event.success ? "finished" : "cancelled/failed",
          );
          break;

        case "gate.requested":
          setStatus("awaiting_approval");
          setStages((prev) =>
            prev.map((s) =>
              s.id === event.request.stageId ? { ...s, status: "awaiting_approval" } : s,
            ),
          );
          pushEntry(
            "decision",
            `gate:${event.request.stageId}`,
            "Awaiting developer approval",
          );
          break;

        case "gate.resolved":
          setStatus("running");
          pushEntry(
            "decision",
            `gate:${event.stageId}`,
            `Decision: ${event.decision.action}${event.decision.feedback ? ` (${event.decision.feedback})` : ""}`,
          );
          break;

        case "human.intervention":
          pushEntry("intervention", "developer", event.message);
          break;

        case "stage.completed":
          setStages((prev) =>
            prev.map((s) => {
              if (s.id !== event.result.stageId) return s;
              const nextStatus =
                event.result.status === "passed"
                  ? "completed"
                  : event.result.status === "skipped"
                    ? "skipped"
                    : "failed";
              return { ...s, status: nextStatus };
            }),
          );
          break;

        case "workflow.completed":
          setStatus(event.state.status);
          setActiveAgent(undefined);
          setStreamingText("");
          pushEntry(
            event.state.status === "completed" ? "decision" : "error",
            "workflow",
            `Finished with status: ${event.state.status}`,
          );
          break;
      }
    });

    if (hasInitialTask && !initialStartedRef.current) {
      initialStartedRef.current = true;
      startWorkflowRun(runOptions.task!, runOptions.workflowId);
    }

    return () => {
      unsubscribe();
    };
  }, [engine, hasInitialTask, pushEntry, runOptions.task, runOptions.workflowId, startWorkflowRun]);

  const handleResolveGate = (decision: GateDecision) => {
    const resolver = gateResolverRef.current;
    gateResolverRef.current = null;
    setPendingGate(null);
    resolver?.(decision);
  };

  const selectedWorkflowChoice = workflowChoices[workflowChoiceIdx] ?? "auto";
  const adaptivePreview = useMemo(() => {
    if (!taskDraft.trim()) return null;
    return classifyTaskComplexity(taskDraft);
  }, [taskDraft]);

  return (
    <Box flexDirection="column" padding={1}>
      <Header
        workflowName={workflowName}
        workflowId={mode === "compose" ? selectedWorkflowChoice : workflowId}
        complexity={mode === "compose" ? adaptivePreview?.complexity : complexity}
        runtimeName={runtimeName}
        sandboxKind={sandboxKind}
        status={status}
        task={activeTask || taskDraft || "(waiting for developer task)"}
      />

      {mode === "compose" ? (
        <Box flexDirection="column" marginTop={1}>
          <Box flexDirection="column" borderStyle="double" borderColor="cyan" paddingX={1}>
            <Text bold color="cyan">
              Descreva a tarefa em linguagem natural (Enter para iniciar):
            </Text>
            <Box marginY={1}>
              <Text>{`> ${taskDraft}▌`}</Text>
            </Box>
            <Text dimColor>
              Workflow selecionado:{" "}
              <Text bold color="yellow">
                {selectedWorkflowChoice}
              </Text>
              {selectedWorkflowChoice === "auto" && adaptivePreview
                ? ` (complexidade detectada: ${adaptivePreview.complexity})`
                : ""}{" "}
              | [Tab] trocar workflow | [Esc] sair
            </Text>
          </Box>

          <Box flexDirection="column" borderStyle="single" borderColor="gray" paddingX={1} marginTop={1}>
            <Text bold>TOML Workflows disponíveis (agentes e skills carregados sob demanda)</Text>
            {availableWorkflows.map((wf) => (
              <Text key={wf.id}>
                {selectedWorkflowChoice === wf.id ? (
                  <Text color="yellow" bold>
                    ▶ {wf.id}
                  </Text>
                ) : (
                  <Text>  {wf.id}</Text>
                )}{" "}
                — {wf.name}{" "}
                <Text dimColor>
                  [{wf.complexities.join(", ")}, {wf.stageCount} stages]
                </Text>
              </Text>
            ))}
            <Box marginTop={1}>
              <Text dimColor>
                Descobertos (lazy, 0 carregados em memória): {availableAgentsCount} agentes |{" "}
                {availableSkillsCount} skills
              </Text>
            </Box>
          </Box>
        </Box>
      ) : (
        <>
          <StagePipeline
            stages={stages}
            loadedAgents={loadedAgents}
            loadedSkills={loadedSkills}
          />

          <ActivityFeed
            entries={entries}
            streamingText={streamingText}
            activeAgent={activeAgent}
          />

          {pendingGate ? (
            <ApprovalPrompt request={pendingGate} onResolve={handleResolveGate} />
          ) : null}

          {interventionMode ? (
            <Box
              flexDirection="column"
              borderStyle="round"
              borderColor="cyan"
              paddingX={1}
              marginTop={1}
            >
              <Text color="cyan">Developer intervention (Enter to send, Esc to cancel):</Text>
              <Text>{`> ${interventionInput}▌`}</Text>
            </Box>
          ) : null}

          {errorMessage ? (
            <Box borderStyle="single" borderColor="red" paddingX={1} marginTop={1}>
              <Text color="red">Error: {errorMessage}</Text>
            </Box>
          ) : null}

          {!pendingGate && !interventionMode && mode === "running" ? (
            <Box marginTop={1}>
              <Text dimColor>Press [i] anytime to send developer guidance/intervention.</Text>
            </Box>
          ) : null}

          {mode === "finished" && interactiveLoop ? (
            <Box marginTop={1}>
              <Text bold color="green">
                Done! Press [n] for a new task or [q] to quit.
              </Text>
            </Box>
          ) : null}
        </>
      )}
    </Box>
  );
};
