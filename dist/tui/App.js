import { jsxs as _jsxs, jsx as _jsx, Fragment as _Fragment } from "react/jsx-runtime";
import { statusLabels, decisionLabels, complexityLabels, triggerLabel } from "../core/labels.js";
import { accumulateUsage, createEmptyUsageMetrics, formatAiCreditsBadge } from "../core/usage.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, Text, useApp, useInput } from "ink";
import { classifyTaskComplexity } from "../core/workflow-registry.js";
import { FALLBACK_COPILOT_MODELS } from "../runtime/copilot-runtime.js";
import { eraseLast, useTerminalSize } from "./input.js";
import { Header } from "./components/Header.js";
import { StagePipeline } from "./components/StagePipeline.js";
import { ActivityFeed, } from "./components/ActivityFeed.js";
import { ApprovalPrompt } from "./components/ApprovalPrompt.js";
import { ComposeView, } from "./components/ComposeView.js";
import { InteractiveComposer } from "./components/InteractiveComposer.js";
import { ModelPicker } from "./components/ModelPicker.js";
const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
export const HarnessApp = ({ engine, runOptions, runtimeName, sandboxKind, availableWorkflows = [], availableAgentsCount = 0, availableSkillsCount = 0, availableModels, loadModels, onSaveDefaultModel, interactiveLoop = false, fullScreen = false, onComplete, onError, }) => {
    const { exit } = useApp();
    const hasInitialTask = Boolean(runOptions.task?.trim());
    const [mode, setMode] = useState(hasInitialTask ? "running" : "compose");
    const [taskDraft, setTaskDraft] = useState(runOptions.task ?? "");
    const [activeTask, setActiveTask] = useState(runOptions.task ?? "");
    const workflowChoices = useMemo(() => {
        const ids = availableWorkflows.map((w) => w.id);
        if (runOptions.workflowId && !ids.includes(runOptions.workflowId))
            ids.push(runOptions.workflowId);
        return ["auto", ...ids];
    }, [availableWorkflows, runOptions.workflowId]);
    const initialChoiceIdx = runOptions.workflowId
        ? Math.max(0, workflowChoices.indexOf(runOptions.workflowId))
        : 0;
    const [workflowChoiceIdx, setWorkflowChoiceIdx] = useState(initialChoiceIdx);
    const [workflowId, setWorkflowId] = useState(runOptions.workflowId ?? "auto");
    const [workflowName, setWorkflowName] = useState(hasInitialTask ? "Selecionando workflow..." : "orquestrador interativo");
    const [complexity, setComplexity] = useState(runOptions.complexityOverride);
    const [status, setStatus] = useState(hasInitialTask ? "running" : "idle");
    const [stages, setStages] = useState([]);
    const [loadedAgents, setLoadedAgents] = useState([]);
    const [loadedSkills, setLoadedSkills] = useState([]);
    const [entries, setEntries] = useState([]);
    const [artifacts, setArtifacts] = useState([]);
    const [activeTab, setActiveTab] = useState("feed");
    const [scrollOffset, setScrollOffset] = useState(0);
    const [showDetails, setShowDetails] = useState(false);
    const [streamingText, setStreamingText] = useState("");
    const [activeAgent, setActiveAgent] = useState(undefined);
    const [activeStageModel, setActiveStageModel] = useState(runOptions.modelOverride ?? runOptions.defaultModel);
    const [defaultModel, setDefaultModel] = useState(runOptions.defaultModel);
    // null means an explicit, single-run "auto" choice.
    const [override, setOverride] = useState(runOptions.modelOverride);
    const selectedModel = override === null ? undefined : override ?? defaultModel;
    const [defaultEffort, setDefaultEffort] = useState(runOptions.defaultReasoningEffort);
    const [effortOverride, setEffortOverride] = useState(runOptions.reasoningEffortOverride);
    const selectedEffort = effortOverride === "auto" ? undefined : effortOverride ?? defaultEffort;
    const [activeEffort, setActiveEffort] = useState(selectedEffort);
    const { rows: termRows, columns: termColumns } = useTerminalSize();
    const isFullScreen = Boolean(fullScreen && termRows && termColumns);
    const modalInput = useRef(null);
    const runController = useRef(null);
    const saveVersion = useRef(0);
    const reservedFeedRows = showDetails ? 21 + stages.length : 15;
    const visibleRows = termRows
        ? Math.max(1, Math.min(isFullScreen ? 200 : 12, termRows - (isFullScreen ? reservedFeedRows : showDetails ? 23 + stages.length : 19)))
        : 12;
    const gateRows = termRows
        ? Math.max(1, Math.min(isFullScreen ? 200 : 14, termRows - (isFullScreen ? 12 : 14)))
        : 14;
    const [sessionUsage, setSessionUsage] = useState(() => createEmptyUsageMetrics());
    const seenUsageIdsRef = useRef(new Set());
    const artifactLines = useMemo(() => artifacts.reduce((count, item) => count + item.content.split("\n").length + 2, 0), [artifacts]);
    const maxOffset = Math.max(0, (activeTab === "feed" ? entries.length : artifactLines) - visibleRows);
    const maxOffsetRef = useRef(maxOffset);
    maxOffsetRef.current = maxOffset;
    useEffect(() => {
        setScrollOffset((offset) => Math.min(offset, maxOffset));
    }, [maxOffset]);
    useEffect(() => () => {
        saveVersion.current++;
        runController.current?.abort();
        gateResolverRef.current?.({ action: "abort" });
        gateResolverRef.current = null;
    }, []);
    const [modelPickerOpen, setModelPickerOpen] = useState(false);
    const [modelsCatalog, setModelsCatalog] = useState(availableModels && availableModels.length > 0 ? availableModels : FALLBACK_COPILOT_MODELS);
    const [loadingModels, setLoadingModels] = useState(false);
    const [modelStatusNote, setModelStatusNote] = useState(null);
    const [pendingGate, setPendingGate] = useState(null);
    const [composerInput, setComposerInput] = useState("");
    const [lastSentNote, setLastSentNote] = useState(null);
    const [errorMessage, setErrorMessage] = useState(null);
    const [runStartedAtMs, setRunStartedAtMs] = useState(hasInitialTask ? Date.now() : null);
    const [nowMs, setNowMs] = useState(() => Date.now());
    const [spinnerIdx, setSpinnerIdx] = useState(0);
    const gateResolverRef = useRef(null);
    const entryCounterRef = useRef(0);
    const initialStartedRef = useRef(false);
    const stageTitlesRef = useRef({});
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
    const modelPickerOpenRef = useRef(modelPickerOpen);
    modelPickerOpenRef.current = modelPickerOpen;
    const composerInputRef = useRef(composerInput);
    composerInputRef.current = composerInput;
    const activeTabRef = useRef(activeTab);
    activeTabRef.current = activeTab;
    const artifactsCountRef = useRef(artifacts.length);
    artifactsCountRef.current = artifacts.length;
    // Load live models catalog asynchronously on mount if provided
    useEffect(() => {
        if (!loadModels)
            return;
        let cancelled = false;
        setLoadingModels(true);
        Promise.resolve().then(loadModels)
            .then((list) => {
            if (!cancelled && list.length > 0) {
                setModelsCatalog(list);
            }
        })
            .catch(() => { })
            .finally(() => {
            if (!cancelled)
                setLoadingModels(false);
        });
        return () => {
            cancelled = true;
        };
    }, [loadModels]);
    // Lightweight live timer + spinner while a workflow is running
    useEffect(() => {
        if (mode !== "running")
            return;
        const timer = setInterval(() => {
            setNowMs(Date.now());
            setSpinnerIdx((prev) => (prev + 1) % SPINNER_FRAMES.length);
        }, 180);
        return () => clearInterval(timer);
    }, [mode]);
    const pushEntry = useCallback((kind, label, detail, meta) => {
        const id = `e-${++entryCounterRef.current}`;
        setEntries((prev) => [
            ...prev.slice(-119),
            { id, kind, label, detail, meta },
        ]);
    }, []);
    const startWorkflowRun = useCallback((taskText, explicitWorkflowId) => {
        const trimmed = taskText.trim();
        if (!trimmed)
            return;
        const controller = new AbortController();
        runController.current = controller;
        setActiveStageModel(selectedModel);
        setActiveEffort(selectedEffort);
        setEffortOverride(undefined);
        setActiveAgent(undefined);
        setOverride(undefined);
        setModelStatusNote(null);
        const startedNow = Date.now();
        setActiveTask(trimmed);
        setMode("running");
        setStatus("running");
        setWorkflowId(explicitWorkflowId ?? "auto");
        setWorkflowName("Selecionando workflow...");
        setErrorMessage(null);
        setStages([]);
        setEntries([]);
        setArtifacts([]);
        setActiveTab("feed");
        setScrollOffset(0);
        setStreamingText("");
        setComposerInput("");
        composerInputRef.current = "";
        setLastSentNote(null);
        setRunStartedAtMs(startedNow);
        setNowMs(startedNow);
        engine
            .run({
            ...runOptions,
            task: trimmed,
            workflowId: explicitWorkflowId,
            signal: runOptions.signal ? AbortSignal.any([runOptions.signal, controller.signal]) : controller.signal,
            defaultModel: override === null ? undefined : defaultModel,
            modelOverride: override ?? undefined,
            defaultReasoningEffort: defaultEffort,
            reasoningEffortOverride: effortOverride,
            approvalHandler: async (request) => {
                if (controller.signal.aborted)
                    return { action: "abort" };
                if (runOptions.autoApprove) {
                    return { action: "approve" };
                }
                return new Promise((resolve) => {
                    gateResolverRef.current = resolve;
                    setPendingGate(request);
                });
            },
        })
            .then((finalState) => {
            if (controller.signal.aborted)
                return;
            setNowMs(Date.now());
            setMode("finished");
            onComplete?.(finalState);
        })
            .catch((err) => {
            if (controller.signal.aborted)
                return;
            setStreamingText("");
            setActiveAgent(undefined);
            gateResolverRef.current = null;
            setPendingGate(null);
            const error = err instanceof Error ? err : new Error(String(err));
            setErrorMessage(error.message);
            setStatus("failed");
            setNowMs(Date.now());
            setMode("finished");
            onError?.(error);
        });
    }, [engine, onComplete, onError, runOptions, override, defaultModel, selectedModel, effortOverride, defaultEffort, selectedEffort]);
    const startWorkflowRunRef = useRef(startWorkflowRun);
    startWorkflowRunRef.current = startWorkflowRun;
    const handleGlobalInput = useCallback((input, key) => {
        if (key.ctrl && input === "c") {
            exit();
            return;
        }
        if (pendingGateRef.current || modelPickerOpenRef.current) {
            modalInput.current?.(input, key);
            return;
        }
        if (modeRef.current === "compose") {
            if (key.ctrl && input === "p") {
                modelPickerOpenRef.current = true;
                setModelPickerOpen(true);
                return;
            }
            if (key.tab) {
                const next = (workflowChoiceIdxRef.current + 1) % workflowChoicesRef.current.length;
                workflowChoiceIdxRef.current = next;
                setWorkflowChoiceIdx(next);
                return;
            }
            if (key.escape) {
                exit();
                return;
            }
            if (key.return) {
                const draft = taskDraftRef.current.trim();
                if (!draft)
                    return;
                const selected = workflowChoicesRef.current[workflowChoiceIdxRef.current];
                startWorkflowRunRef.current(draft, selected === "auto" ? undefined : selected);
                return;
            }
            if (key.backspace || key.delete) {
                taskDraftRef.current = eraseLast(taskDraftRef.current);
                setTaskDraft(taskDraftRef.current);
                return;
            }
            if (!key.ctrl && !key.meta && input) {
                taskDraftRef.current += input;
                setTaskDraft(taskDraftRef.current);
            }
            return;
        }
        // Shared navigation shortcuts in running & finished modes
        if (key.ctrl && input === "d") {
            setShowDetails((prev) => !prev);
            return;
        }
        if (key.tab && artifactsCountRef.current > 0) {
            const nextTab = activeTabRef.current === "feed" ? "artifacts" : "feed";
            activeTabRef.current = nextTab;
            setActiveTab(nextTab);
            setScrollOffset(0);
            return;
        }
        if (key.upArrow || key.downArrow || key.pageUp || key.pageDown) {
            const amount = key.pageUp || key.pageDown ? 6 : 1;
            const increase = (key.upArrow || key.pageUp) === (activeTabRef.current === "feed");
            setScrollOffset((prev) => Math.max(0, Math.min(maxOffsetRef.current, prev + (increase ? amount : -amount))));
            return;
        }
        if (modeRef.current === "finished") {
            if (!interactiveLoop)
                return;
            if (key.escape) {
                if (composerInputRef.current.length > 0) {
                    composerInputRef.current = "";
                    setComposerInput("");
                }
                else {
                    exit();
                }
                return;
            }
            if (key.return) {
                const nextTask = composerInputRef.current.trim();
                if (nextTask) {
                    composerInputRef.current = "";
                    setComposerInput("");
                    const selected = workflowChoicesRef.current[workflowChoiceIdxRef.current];
                    startWorkflowRunRef.current(nextTask, selected === "auto" ? undefined : selected);
                }
                return;
            }
            if (key.backspace || key.delete) {
                composerInputRef.current = eraseLast(composerInputRef.current);
                setComposerInput(composerInputRef.current);
                return;
            }
            if (key.ctrl && input === "n") {
                taskDraftRef.current = composerInputRef.current;
                setTaskDraft(taskDraftRef.current);
                setActiveTask("");
                setMode("compose");
                setStatus("idle");
                setWorkflowName("orquestrador interativo");
                return;
            }
            if (!key.ctrl && !key.meta && input) {
                composerInputRef.current += input;
                setComposerInput(composerInputRef.current);
            }
            return;
        }
        // Running mode: always-visible interactive composer (type directly + Enter)
        if (key.escape) {
            composerInputRef.current = "";
            setComposerInput("");
            return;
        }
        if (key.return) {
            const msg = composerInputRef.current.trim();
            if (msg) {
                engine.intervene(msg);
                setLastSentNote(msg);
                composerInputRef.current = "";
                setComposerInput("");
            }
            return;
        }
        if (key.backspace || key.delete) {
            composerInputRef.current = eraseLast(composerInputRef.current);
            setComposerInput(composerInputRef.current);
            return;
        }
        if (!key.ctrl && !key.meta && input) {
            composerInputRef.current += input;
            setComposerInput(composerInputRef.current);
        }
    }, [engine, exit, interactiveLoop]);
    useInput(handleGlobalInput);
    useEffect(() => {
        const unsubscribe = engine.subscribe((event) => {
            switch (event.type) {
                case "workflow.started":
                    setWorkflowId(event.workflowId);
                    setWorkflowName(event.workflowName);
                    setComplexity(event.complexity);
                    setStatus("running");
                    stageTitlesRef.current = Object.fromEntries(event.stages.map((s) => [s.id, s.title]));
                    setStages(event.stages.map((s) => ({
                        ...s,
                        status: "pending",
                    })));
                    pushEntry("info", "workflow", `Iniciado "${event.workflowName}" (${complexityLabels[event.complexity]})`);
                    break;
                case "stage.started": {
                    const startedAtMs = Date.now();
                    setActiveAgent(event.agentId);
                    setActiveStageModel(event.model);
                    setActiveEffort(event.reasoningEffort);
                    setStreamingText("");
                    setStages((prev) => prev.map((s) => s.id === event.stageId
                        ? {
                            ...s,
                            status: "running",
                            model: event.model,
                            reasoningEffort: event.reasoningEffort,
                            attempt: event.attempt,
                            startedAtMs,
                            durationMs: undefined,
                        }
                        : s));
                    pushEntry("info", "etapa", `Iniciando "${event.stageTitle}" com agente ${event.agentId}${event.model ? ` [${event.model}]` : ""} (tentativa #${event.attempt})`);
                    break;
                }
                case "resource.loaded": {
                    const r = event.resource;
                    if (r.kind === "agent") {
                        setLoadedAgents((prev) => (prev.includes(r.id) ? prev : [...prev, r.id]));
                    }
                    else {
                        setLoadedSkills((prev) => (prev.includes(r.id) ? prev : [...prev, r.id]));
                    }
                    pushEntry(r.kind === "skill" ? "skill" : "info", r.kind === "skill" ? "skill" : "agente", `${r.id} (${r.fromCache ? "cache" : "sob demanda"})`, triggerLabel(r.trigger));
                    break;
                }
                case "agent.delta":
                    setStreamingText((prev) => (prev + event.content).slice(-500));
                    break;
                case "agent.message":
                    setStreamingText("");
                    pushEntry("agent", event.agentId, event.content.replace(/\s+/g, " ").slice(0, 110));
                    break;
                case "tool.started":
                    pushEntry("tool", "ferramenta", `${event.toolName} ${event.argsSummary ?? ""}`.trim());
                    break;
                case "tool.completed":
                    pushEntry(event.success ? "tool" : "error", "ferramenta", event.toolName, event.success ? "ok" : `erro: ${event.error ?? "falhou"}`);
                    break;
                case "skill.invoked":
                    setLoadedSkills((prev) => prev.includes(event.skillName) ? prev : [...prev, event.skillName]);
                    pushEntry("skill", "skill", `${event.skillName} invocada`, triggerLabel(event.trigger));
                    break;
                case "subagent.started":
                    pushEntry("info", "subagent", `Delegado para ${event.displayName} (${event.agentName})`);
                    break;
                case "subagent.completed":
                    pushEntry(event.success ? "info" : "error", "subagente", event.agentName, event.success ? "concluído" : "cancelado/falhou");
                    break;
                case "gate.requested":
                    setStatus("awaiting_approval");
                    setStages((prev) => prev.map((s) => s.id === event.request.stageId ? { ...s, status: "awaiting_approval" } : s));
                    pushEntry("decision", "aprovação", `${event.request.stageTitle} aguardando aprovação humana`);
                    break;
                case "gate.resolved":
                    gateResolverRef.current = null;
                    setPendingGate(null);
                    setStatus("running");
                    pushEntry("decision", "aprovação", `${stageTitlesRef.current[event.stageId] ?? event.stageId}: ${decisionLabels[event.decision.action]}${event.decision.feedback ? ` (${event.decision.feedback})` : ""}`);
                    break;
                case "human.intervention":
                    pushEntry("intervention", "você", event.message, "injetado");
                    break;
                case "usage.recorded": {
                    if (event.usageId) {
                        if (seenUsageIdsRef.current.has(event.usageId))
                            break;
                        seenUsageIdsRef.current.add(event.usageId);
                    }
                    setSessionUsage((prev) => accumulateUsage(prev, event));
                    break;
                }
                case "stage.completed":
                    setStages((prev) => prev.map((s) => {
                        if (s.id !== event.result.stageId)
                            return s;
                        const nextStatus = event.result.status === "passed"
                            ? "completed"
                            : event.result.status === "skipped"
                                ? "skipped"
                                : "failed";
                        return {
                            ...s,
                            status: nextStatus,
                            durationMs: event.result.durationMs,
                            attempt: event.result.attempt,
                        };
                    }));
                    if (event.result.error) {
                        pushEntry("error", "etapa", event.result.error);
                        setErrorMessage(event.result.error);
                    }
                    else {
                        setErrorMessage(null);
                    }
                    if (event.result.output.trim()) {
                        const stageTitle = stageTitlesRef.current[event.result.stageId] ?? event.result.stageId;
                        setArtifacts((prev) => [
                            ...prev.filter((a) => a.stageId !== event.result.stageId),
                            {
                                stageId: event.result.stageId,
                                stageTitle,
                                agentId: event.result.agentId,
                                attempt: event.result.attempt,
                                content: event.result.output,
                            },
                        ]);
                    }
                    break;
                case "workflow.completed":
                    setStatus(event.state.status);
                    if (event.state.status === "failed") {
                        const last = event.state.stageResults.at(-1);
                        setErrorMessage(last?.error || (last?.status === "failed" && last.output) ||
                            "Limite de etapas ou tentativas atingido. Revise o workflow e tente novamente.");
                    }
                    setStages((prev) => prev.map((stage) => ({
                        ...stage, status: event.state.stageStatuses[stage.id] ?? stage.status,
                    })));
                    setActiveAgent(undefined);
                    setStreamingText("");
                    pushEntry(event.state.status === "completed" ? "decision" : "error", "workflow", `Finalizado com status: ${statusLabels[event.state.status]}`);
                    break;
            }
        });
        if (hasInitialTask && !initialStartedRef.current) {
            initialStartedRef.current = true;
            startWorkflowRunRef.current(runOptions.task, runOptions.workflowId);
        }
        return () => {
            unsubscribe();
        };
    }, [engine, hasInitialTask, pushEntry, runOptions.task, runOptions.workflowId]);
    const handleResolveGate = (decision) => {
        const resolver = gateResolverRef.current;
        gateResolverRef.current = null;
        setPendingGate(null);
        resolver?.(decision);
    };
    const handleSelectModel = (modelId, persist, effort) => {
        setEffortOverride(persist ? undefined : effort ?? "auto");
        const version = ++saveVersion.current;
        setOverride(persist ? undefined : modelId ?? null);
        modelPickerOpenRef.current = false;
        setModelPickerOpen(false);
        if (persist) {
            setDefaultModel(modelId);
            setDefaultEffort(effort);
        }
        if (persist && onSaveDefaultModel) {
            setModelStatusNote("salvando...");
            Promise.resolve().then(() => effort
                ? onSaveDefaultModel(modelId ?? null, effort)
                : onSaveDefaultModel(modelId ?? null))
                .then((result) => {
                if (version !== saveVersion.current)
                    return;
                if (result) {
                    setDefaultModel(result.defaultModel);
                    setDefaultEffort(result.defaultReasoningEffort);
                }
                setModelStatusNote("salvo em .devx/config.toml");
            })
                .catch(() => {
                if (version === saveVersion.current)
                    setModelStatusNote("falha ao salvar, aplicado nesta sessão");
            });
        }
        else {
            setModelStatusNote(persist ? "aplicado nesta sessão" : "somente esta execução");
        }
    };
    const selectedWorkflowChoice = workflowChoices[workflowChoiceIdx] ?? "auto";
    const adaptivePreview = useMemo(() => {
        if (runOptions.complexityOverride)
            return { complexity: runOptions.complexityOverride };
        if (!taskDraft.trim())
            return null;
        return classifyTaskComplexity(taskDraft);
    }, [taskDraft, runOptions.complexityOverride]);
    const elapsedSeconds = runStartedAtMs !== null ? Math.max(0, Math.floor((nowMs - runStartedAtMs) / 1000)) : undefined;
    const displayedModel = mode === "compose" ? selectedModel ?? "auto" : activeStageModel ?? "auto";
    const rootBoxProps = isFullScreen
        ? {
            width: termColumns,
            height: termRows,
            overflow: "hidden",
            paddingX: 1,
            paddingY: 0,
        }
        : {
            paddingX: 1,
            paddingY: 1,
        };
    if (pendingGate) {
        const gateRootProps = isFullScreen
            ? {
                width: termColumns,
                height: termRows,
                overflow: "hidden",
                paddingX: 1,
                paddingY: 0,
            }
            : {
                paddingX: 1,
                paddingY: 0,
            };
        return (_jsxs(Box, { flexDirection: "column", ...gateRootProps, children: [_jsxs(Box, { justifyContent: "space-between", gap: 2, width: "100%", children: [_jsx(Box, { flexShrink: 1, children: _jsxs(Text, { wrap: "truncate-end", children: [workflowName, " \u00B7 ", displayedModel, activeEffort ? ` (${activeEffort})` : ""] }) }), _jsx(Box, { flexShrink: 0, children: _jsxs(Text, { color: "yellow", bold: true, children: ["\u26A1 ", formatAiCreditsBadge(sessionUsage)] }) })] }), _jsxs(Text, { dimColor: true, wrap: "truncate-end", children: ["Sob demanda: ", pendingGate.loadedSkills.join(", ")] }), _jsx(Box, { flexDirection: "column", flexGrow: isFullScreen ? 1 : 0, overflow: "hidden", children: _jsx(ApprovalPrompt, { modalInput: modalInput, maxPreviewLines: gateRows, request: pendingGate, onResolve: handleResolveGate }) })] }));
    }
    return (_jsxs(Box, { flexDirection: "column", ...rootBoxProps, children: [_jsx(Header, { workflowName: workflowName, workflowId: mode === "compose" ? selectedWorkflowChoice : workflowId, complexity: mode === "compose" ? adaptivePreview?.complexity : complexity, runtimeName: runtimeName, modelName: displayedModel, reasoningEffort: mode === "compose" ? selectedEffort : activeEffort, sandboxKind: sandboxKind, status: status, task: activeTask || taskDraft || "(aguardando tarefa do desenvolvedor)", elapsedSeconds: mode === "compose" ? undefined : elapsedSeconds, usage: sessionUsage }), mode === "compose" ? (_jsx(Box, { flexDirection: "column", flexGrow: isFullScreen ? 1 : 0, overflow: "hidden", children: modelPickerOpen ? (_jsx(ModelPicker, { models: modelsCatalog, modalInput: modalInput, currentEffort: selectedEffort, currentModel: selectedModel, loading: loadingModels, onSelect: handleSelectModel, onCancel: () => {
                        modelPickerOpenRef.current = false;
                        setModelPickerOpen(false);
                    } })) : (_jsx(ComposeView, { taskDraft: taskDraft, workflowChoices: workflowChoices, selectedWorkflowChoice: selectedWorkflowChoice, selectedModel: selectedModel, reasoningEffort: selectedEffort, modelStatusNote: modelStatusNote, agentModelOverrides: runOptions.agentModelOverrides, availableWorkflows: availableWorkflows, detectedComplexity: adaptivePreview?.complexity, loadedCount: loadedAgents.length + loadedSkills.length, availableAgentsCount: availableAgentsCount, availableSkillsCount: availableSkillsCount, workingDirectory: runOptions.workingDirectory })) })) : (_jsxs(_Fragment, { children: [_jsx(StagePipeline, { stages: stages, loadedAgents: loadedAgents, loadedSkills: loadedSkills, totalAgentsCount: availableAgentsCount, totalSkillsCount: availableSkillsCount, spinnerFrame: SPINNER_FRAMES[spinnerIdx], nowMs: nowMs, showDetails: showDetails, usage: sessionUsage }), _jsx(Box, { flexDirection: "column", flexGrow: isFullScreen ? 1 : 0, overflow: "hidden", children: _jsx(ActivityFeed, { maxVisible: visibleRows, entries: entries, streamingText: streamingText, activeAgent: activeAgent, artifacts: artifacts, activeTab: activeTab, scrollOffset: scrollOffset }) }), errorMessage ? (_jsx(Box, { borderStyle: "round", borderColor: "red", paddingX: 1, marginTop: 1, width: "100%", children: _jsxs(Text, { color: "red", wrap: "truncate-end", children: ["Erro: ", errorMessage.replace(/\s+/g, " ")] }) })) : null, _jsx(InteractiveComposer, { mode: mode, value: composerInput, interactiveLoop: interactiveLoop, lastSentNote: lastSentNote, hasArtifacts: artifacts.length > 0, activeTab: activeTab, showDetails: showDetails })] }))] }));
};
//# sourceMappingURL=App.js.map