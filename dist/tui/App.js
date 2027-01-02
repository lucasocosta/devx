import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { GitWorktreeSandbox, sanitizeTerminalDiffText } from "../sandbox/git-worktree-sandbox.js";
import path from "node:path";
import { statusLabels, decisionLabels, optionalDecisionLabels } from "../core/labels.js";
import { accumulateUsage, createEmptyUsageMetrics, mergeUsageMetrics, formatAiCreditsBadge } from "../core/usage.js";
import { useCallback, useEffect, useMemo, useLayoutEffect, useRef, useState } from "react";
import stringWidth from "string-width";
import { Box, useApp, useInput, useStdin, useStdout } from "ink";
import { Text } from "./components/Text.js";
import { buildResumePlan, computeResumePoint, uniqueStageKey, normalizeWorkingDirectory, } from "../core/session-store.js";
import { classifyTaskComplexity } from "../core/workflow-registry.js";
import { DEFAULT_FALLBACK_MODELS } from "../runtime/agent-runtime.js";
import { feedLayout, frameHeight, eraseLast, useTerminalSize } from "./input.js";
import { activeStageIndex, appendTimelineItem, buildFeedRows, computeStagePipelineHitRegions, stagePipelineWidth, createStageRunRecord, withToolHistory, } from "./feed-model.js";
import { clickedLabel, createMouseInput, writeMouseTracking } from "./mouse.js";
import { flashWindowsTaskbar, writeTerminalBell, writeTerminalTaskbarState, writeTerminalTitle, } from "./attention.js";
import { Header } from "./components/Header.js";
import { StagePipeline, pipelineDetails } from "./components/StagePipeline.js";
import { ActivityFeed, feedTabLabels, } from "./components/ActivityFeed.js";
import { AgentModal, } from "./components/AgentModal.js";
import { ErrorDetailModal } from "./components/ErrorDetailModal.js";
import { ApprovalPrompt } from "./components/ApprovalPrompt.js";
import { WorktreeFinalizePrompt } from "./components/WorktreeFinalizePrompt.js";
import { UserInputPrompt } from "./components/UserInputPrompt.js";
import { ElicitationPrompt } from "./components/ElicitationPrompt.js";
import { PermissionPrompt } from "./components/PermissionPrompt.js";
import { ShellAuthPrompt } from "./components/ShellAuthPrompt.js";
import { MAX_ATTACHMENTS_PER_RUN, checkAttachmentLimits, resolveRunAttachment, toAttachmentMetadata, } from "../core/attachments.js";
import { resolveFallbackPermissionMode, resolvePermissionPolicy, } from "../core/permissions.js";
import { ComposeView, computeComposeStageViewport, resolveComposeMatchedWorkflow, } from "./components/ComposeView.js";
import { HeldDraft, InteractiveComposer } from "./components/InteractiveComposer.js";
import { isModelAllowedByGovernance, isPermissionModeBlockedByGovernance } from "../core/governance.js";
import { ModelPicker } from "./components/ModelPicker.js";
import { McpManagerModal } from "./components/McpManagerModal.js";
import { SessionHistoryModal } from "./components/SessionHistoryModal.js";
// Quem estava digitando quando um pedido abriu não pode respondê-lo sem perceber.
const RECENT_TYPING_MS = 1000;
const IGNORED_TYPING_MS = 400;
const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
export function parseAutopilotCommand(raw) {
    const normalized = raw.trim().toLowerCase().replace(/\s+/g, " ");
    if (normalized === "/piloto" || normalized === "/autopilot")
        return "toggle";
    if (normalized === "/piloto on" || normalized === "/autopilot on")
        return "on";
    if (normalized === "/piloto off" || normalized === "/autopilot off")
        return "off";
    return null;
}
function summarizeMessageText(content) {
    const cleaned = sanitizeTerminalDiffText(content)
        .split("\n")
        .map((l) => l.trim().replace(/^#+\s*/, ""))
        .find((l) => l.length > 0);
    if (!cleaned)
        return undefined;
    return cleaned.length > 130 ? `${cleaned.slice(0, 127)}...` : cleaned;
}
export const HarnessApp = ({ engine, sessionStore, mcpRegistry, mcpManagerOps, cliName, appVersion, runOptions, runtimeName, sandboxKind, availableWorkflows = [], availableAgentsCount = 0, availableSkillsCount = 0, availableMcpCount = 0, availableModels, loadModels, onSaveDefaultModel, onOpenUi, uiServerUrl, resolveUiUrl, resolveUiStatus, interactiveLoop = false, fullScreen = false, onRun, onComplete, onError, onInterrupt, }) => {
    const { exit } = useApp();
    const { stdout } = useStdout();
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
    const [lastVerdict, setLastVerdict] = useState(null);
    const currentRunIdRef = useRef();
    const resumeAdjustmentRef = useRef(null);
    const [resumeAdjustment, setResumeAdjustment] = useState(null);
    const [status, setStatus] = useState(hasInitialTask ? "running" : "idle");
    const [stages, setStages] = useState([]);
    const [loadedAgents, setLoadedAgents] = useState([]);
    const [loadedSkills, setLoadedSkills] = useState([]);
    const [projectContextSources, setProjectContextSources] = useState([]);
    const [recordedRuns, setStageRuns] = useState({});
    const [timeline, setTimeline] = useState([]);
    const [expandedStages, setExpandedStages] = useState(() => new Map());
    const [expandedTools, setExpandedTools] = useState(() => new Set());
    const [selectedRowId, setSelectedRowId] = useState(undefined);
    const [inspectedAgent, setInspectedAgent] = useState(null);
    const [mouseEnabled, setMouseEnabled] = useState(Boolean(fullScreen));
    const [artifacts, setArtifacts] = useState([]);
    const [activeTab, setActiveTab] = useState("feed");
    const [scrollOffset, setScrollOffset] = useState(0);
    const [composeStageScroll, setComposeStageScroll] = useState(0);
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
    const modalMouse = useRef(null);
    const runController = useRef(null);
    /** Execução cancelada no login MCP: a TUI continua aberta e mostra o resultado. */
    const cancelledAtLogin = useRef(null);
    const saveVersion = useRef(0);
    const [errorMessage, setErrorMessage] = useState(null);
    const [errorDetail, setErrorDetail] = useState(null);
    const errorDetailRef = useRef(null);
    const [errorModalOpen, setErrorModalOpen] = useState(false);
    const errorModalOpenRef = useRef(false);
    const setErrorBanner = useCallback((message, detail) => {
        setErrorMessage(message);
        const nextDetail = detail !== undefined
            ? detail
            : message
                ? { kind: "error", reason: message }
                : null;
        errorDetailRef.current = nextDetail;
        setErrorDetail(nextDetail);
        if (!nextDetail) {
            errorModalOpenRef.current = false;
            setErrorModalOpen(false);
        }
    }, []);
    const [liveUsage, setSessionUsage] = useState(() => createEmptyUsageMetrics());
    // O teto vale por execução; o total acima soma todas as tarefas abertas nesta TUI.
    const [runUsage, setRunUsage] = useState(() => createEmptyUsageMetrics());
    const [liveBudget, setLiveBudget] = useState(() => runOptions.maxAiCredits !== undefined || runOptions.maxCalls !== undefined
        ? {
            ...(runOptions.maxAiCredits !== undefined ? { maxAiCredits: runOptions.maxAiCredits } : {}),
            ...(runOptions.maxCalls !== undefined ? { maxCalls: runOptions.maxCalls } : {}),
        }
        : undefined);
    const [modelPickerOpen, setModelPickerOpen] = useState(false);
    const [historyOpen, setHistoryOpen] = useState(false);
    const [mcpManagerOpen, setMcpManagerOpen] = useState(false);
    const [mcpCount, setMcpCount] = useState(availableMcpCount);
    const hasMcpManager = Boolean(mcpRegistry || mcpManagerOps);
    const [viewingHistorySession, setViewingHistorySession] = useState(null);
    const sessionUsage = viewingHistorySession?.usage ?? liveUsage;
    const sessionBudget = viewingHistorySession ? viewingHistorySession.budget : liveBudget;
    const displayedUsage = !viewingHistorySession && liveBudget ? runUsage : sessionUsage;
    const [modelsCatalog, setModelsCatalog] = useState(availableModels && availableModels.length > 0 ? availableModels : DEFAULT_FALLBACK_MODELS);
    const [loadingModels, setLoadingModels] = useState(false);
    const [modelStatusNote, setModelStatusNote] = useState(null);
    const [pendingGate, setPendingGate] = useState(null);
    const [pendingWorktreeFinalize, setPendingWorktreeFinalize] = useState(null);
    const [worktreeBranch, setWorktreeBranch] = useState(undefined);
    const [pendingUserInput, setPendingUserInput] = useState(null);
    const [pendingElicitation, setPendingElicitation] = useState(null);
    const [pendingPermission, setPendingPermission] = useState(null);
    /** Logins ainda sem conclusão. Sem `confirm`, o navegador já foi aberto. */
    const [logins, setLogins] = useState([]);
    const [resolvedUiUrl, setResolvedUiUrl] = useState(uiServerUrl ?? null);
    const [uiPending, setUiPending] = useState({ count: 0, signature: "" });
    const uiPendingCount = uiPending.count;
    const uiPendingSignature = uiPending.signature;
    const [attentionBlink, setAttentionBlink] = useState(false);
    const uiLinkRef = useRef(null);
    const [pendingShellAuth, setPendingShellAuth] = useState(null);
    const autopilotBlockedByGovernance = isPermissionModeBlockedByGovernance(engine.governance, "approve-all");
    const [autopilotEnabled, setAutopilotEnabled] = useState(() => !autopilotBlockedByGovernance && runOptions.permissions?.mode === "approve-all");
    const [autopilotNote, setAutopilotNote] = useState(null);
    const fallbackPolicyMode = useMemo(() => {
        const resolved = resolvePermissionPolicy(runOptions.permissions, runOptions.workingDirectory);
        return resolveFallbackPermissionMode(resolved);
    }, [runOptions.permissions, runOptions.workingDirectory]);
    const [attachments, setAttachments] = useState(() => [...(runOptions.attachments ?? [])]);
    const [attachmentNote, setAttachmentNote] = useState(null);
    const [composerInput, setComposerInput] = useState("");
    const [lastSentNote, setLastSentNote] = useState(null);
    const [runStartedAtMs, setRunStartedAtMs] = useState(hasInitialTask ? Date.now() : null);
    const [nowMs, setNowMs] = useState(() => Date.now());
    const [spinnerIdx, setSpinnerIdx] = useState(0);
    const activeGateEntryRef = useRef(null);
    const worktreeFinalizeResolverRef = useRef(null);
    const pendingWorktreeFinalizeRef = useRef(pendingWorktreeFinalize);
    pendingWorktreeFinalizeRef.current = pendingWorktreeFinalize;
    const userInputQueueRef = useRef([]);
    const activeUserInputEntryRef = useRef(null);
    const elicitationQueueRef = useRef([]);
    const activeElicitationEntryRef = useRef(null);
    const permissionQueueRef = useRef([]);
    const activePermissionEntryRef = useRef(null);
    const shellAuthQueueRef = useRef([]);
    const activeShellAuthEntryRef = useRef(null);
    const entryCounterRef = useRef(0);
    const initialStartedRef = useRef(false);
    const unmounted = useRef(false);
    const stageTitlesRef = useRef({});
    const stageGatesRef = useRef({});
    const latestStageKeyByIdRef = useRef({});
    const stageKeyByBaseRef = useRef(new Map());
    const stageRunKeysRef = useRef(new Set());
    const resumeCountRef = useRef(0);
    const countedRuns = useRef(new Set());
    const seenUsage = useRef(new Set());
    const activeAgentKeys = useRef(new Set());
    const activeStageKeys = useRef(new Map());
    const pendingStageSkillsRef = useRef({});
    // The model catalogue may finish loading after the first usage event.
    const stageRuns = useMemo(() => {
        const runs = { ...recordedRuns };
        for (const stage of Object.values(runs)) {
            if (!stage.lastInputTokens || stage.contextWindow)
                continue;
            const limit = modelsCatalog.find((model) => model.id === stage.model)?.maxContextWindowTokens;
            if (limit && limit > 0) {
                runs[stage.key] = { ...stage, contextWindow: {
                        currentTokens: stage.lastInputTokens, tokenLimit: limit,
                        compactions: stage.compactions ?? 0, estimated: true,
                    } };
            }
        }
        return runs;
    }, [modelsCatalog, recordedRuns]);
    // Inline mode can opt into tracking with Ctrl+T.
    useEffect(() => {
        if (!mouseEnabled || !stdout.isTTY)
            return;
        writeMouseTracking(true, stdout);
        const cleanup = () => writeMouseTracking(false, stdout);
        process.prependListener("exit", cleanup);
        return () => {
            process.off("exit", cleanup);
            writeMouseTracking(false, stdout);
        };
    }, [mouseEnabled, stdout]);
    const bounded = Boolean(termRows && termColumns);
    const showVerdict = mode === "finished" && status !== "completed" && lastVerdict;
    const layout = feedLayout((termRows || 24) - (isFullScreen ? 0 : 2) - (showVerdict ? 1 : 0), stages.length, showDetails, activeTab === "feed" && !!streamingText, !!errorMessage);
    const visibleRows = isFullScreen ? layout.visibleRows : bounded ? Math.min(12, layout.visibleRows) : 12;
    const detailRows = bounded ? layout.detailRows : stages.length + 4;
    const details = pipelineDetails(stages.length, detailRows, termColumns || 80, displayedUsage, sessionBudget, activeStageIndex(stages));
    const gateRows = termRows
        ? Math.max(1, isFullScreen ? frameHeight(termRows) - 12 : Math.min(14, termRows - 14))
        : 14;
    const agentModalRows = termRows
        ? Math.max(1, isFullScreen ? frameHeight(termRows) - 10 : Math.min(16, termRows - 13))
        : 14;
    const displayedDirectory = viewingHistorySession?.workingDirectory ?? runOptions.workingDirectory;
    const feedRows = useMemo(() => buildFeedRows({
        timeline,
        stageRuns,
        expandedStages,
        showDetails,
        expandedTools,
        workingDirectory: displayedDirectory,
        nowMs,
    }), [timeline, stageRuns, showDetails, expandedStages, expandedTools, displayedDirectory, nowMs]);
    const artifactLines = useMemo(() => artifacts.reduce((count, item) => count + item.content.split("\n").length + 2, 0), [artifacts]);
    const maxOffset = Math.max(0, (activeTab === "feed" ? feedRows.length : artifactLines) - visibleRows);
    const maxOffsetRef = useRef(maxOffset);
    maxOffsetRef.current = maxOffset;
    useEffect(() => {
        setScrollOffset((offset) => Math.min(offset, maxOffset));
    }, [maxOffset]);
    useEffect(() => () => {
        unmounted.current = true;
        saveVersion.current++;
        cancelledAtLogin.current = null;
        runController.current?.abort();
        worktreeFinalizeResolverRef.current?.({ action: "keep" });
        worktreeFinalizeResolverRef.current = null;
        activeGateEntryRef.current?.cleanup?.();
        activeGateEntryRef.current?.resolve({ action: "abort" });
        activeGateEntryRef.current = null;
        const cancelResponse = { answer: "", wasFreeform: true, cancelled: true };
        activeUserInputEntryRef.current?.cleanup?.();
        activeUserInputEntryRef.current?.resolve(cancelResponse);
        activeUserInputEntryRef.current = null;
        while (userInputQueueRef.current.length > 0) {
            const queued = userInputQueueRef.current.shift();
            queued.cleanup?.();
            queued.resolve(cancelResponse);
        }
        activeElicitationEntryRef.current?.cleanup?.();
        activeElicitationEntryRef.current?.resolve({ action: "cancel" });
        activeElicitationEntryRef.current = null;
        while (elicitationQueueRef.current.length > 0) {
            const queued = elicitationQueueRef.current.shift();
            queued.cleanup?.();
            queued.resolve({ action: "cancel" });
        }
    }, []);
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
    const pendingUserInputRef = useRef(pendingUserInput);
    pendingUserInputRef.current = pendingUserInput;
    const pendingElicitationRef = useRef(pendingElicitation);
    pendingElicitationRef.current = pendingElicitation;
    const loadingAttachment = useRef(false);
    const attachmentsRef = useRef(attachments);
    attachmentsRef.current = attachments;
    const pendingPermissionRef = useRef(pendingPermission);
    pendingPermissionRef.current = pendingPermission;
    const pendingShellAuthRef = useRef(pendingShellAuth);
    pendingShellAuthRef.current = pendingShellAuth;
    const askingLoginRef = useRef(false);
    askingLoginRef.current = logins.some((item) => Boolean(item.confirm));
    const openUiAction = useCallback(() => {
        if (!onOpenUi)
            return;
        void Promise.resolve(onOpenUi())
            .then((url) => {
            if (typeof url === "string" && url.trim() && !unmounted.current) {
                setResolvedUiUrl(url.trim());
            }
        })
            .catch(() => { });
    }, [onOpenUi]);
    const openUiActionRef = useRef(openUiAction);
    openUiActionRef.current = openUiAction;
    useEffect(() => {
        if (uiServerUrl) {
            setResolvedUiUrl(uiServerUrl);
        }
    }, [uiServerUrl]);
    useEffect(() => {
        if (!resolveUiStatus && !resolveUiUrl)
            return;
        let cancelled = false;
        let probeInFlight = false;
        const timers = [];
        let pollInterval;
        const probe = async () => {
            if (probeInFlight || cancelled)
                return;
            probeInFlight = true;
            try {
                if (resolveUiStatus) {
                    const st = await resolveUiStatus();
                    if (cancelled)
                        return;
                    if (!st) {
                        setResolvedUiUrl(uiServerUrl ?? null);
                        setUiPending((prev) => (prev.count === 0 && prev.signature === "" ? prev : { count: 0, signature: "" }));
                        return;
                    }
                    setResolvedUiUrl(st.url ?? uiServerUrl ?? null);
                    const nextCount = Math.max(0, Math.floor(st.pendingCount || 0));
                    const nextSig = nextCount > 0 ? (st.pendingSignature ?? "") : "";
                    setUiPending((prev) => (prev.count === nextCount && prev.signature === nextSig ? prev : { count: nextCount, signature: nextSig }));
                    return;
                }
                if (resolveUiUrl) {
                    const url = await resolveUiUrl();
                    if (!cancelled && url) {
                        setResolvedUiUrl(url);
                        for (const t of timers)
                            clearTimeout(t);
                    }
                }
            }
            catch {
                // ignora erro transitório de probe
            }
            finally {
                probeInFlight = false;
            }
        };
        for (const delay of [0, 350, 1_000, 2_200]) {
            const t = setTimeout(() => { void probe(); }, delay);
            t.unref?.();
            timers.push(t);
        }
        if (resolveUiStatus) {
            pollInterval = setInterval(() => { void probe(); }, 3_000);
            pollInterval.unref?.();
        }
        return () => {
            cancelled = true;
            for (const t of timers)
                clearTimeout(t);
            if (pollInterval)
                clearInterval(pollInterval);
        };
    }, [resolveUiStatus, resolveUiUrl, uiServerUrl]);
    const pendingConfirmLogin = logins.find((l) => Boolean(l.confirm));
    const localAttentionKey = pendingShellAuth
        ? `shell:${pendingShellAuth.id}`
        : pendingPermission
            ? `perm:${pendingPermission.id}`
            : pendingElicitation
                ? `el:${pendingElicitation.id}`
                : pendingUserInput
                    ? `ask:${pendingUserInput.id}`
                    : pendingGate
                        ? `gate:${pendingGate.stageId}:${pendingGate.attempt}`
                        : pendingWorktreeFinalize
                            ? `worktree:${pendingWorktreeFinalize.branch}`
                            : pendingConfirmLogin
                                ? `login:${pendingConfirmLogin.server}`
                                : !viewingHistorySession && status === "blocked"
                                    ? `blocked:${currentRunIdRef.current ?? "run"}`
                                    : "";
    const hasLocalAttention = Boolean(localAttentionKey);
    const totalAttentionCount = (hasLocalAttention ? 1 : 0) + uiPendingCount;
    const lastBellLocalKeyRef = useRef("");
    const lastBellWebCountRef = useRef(0);
    const lastBellWebSigRef = useRef("");
    const hadAttentionTitleRef = useRef(false);
    const repoLabel = path.basename(path.resolve(runOptions.workingDirectory)) || "devx";
    const baseTermTitle = `${cliName ?? "devx"} · ${repoLabel}`;
    const baseTermTitleRef = useRef(baseTermTitle);
    baseTermTitleRef.current = baseTermTitle;
    // Dispara um único BEL (\x07) e FlashWindowEx (Windows) ao surgir nova pendência local ou externa.
    useEffect(() => {
        const newLocal = Boolean(localAttentionKey && localAttentionKey !== lastBellLocalKeyRef.current);
        const hasNewSig = Boolean(uiPendingSignature &&
            uiPendingSignature !== lastBellWebSigRef.current &&
            uiPendingSignature.split(",").some((id) => id && !lastBellWebSigRef.current.split(",").includes(id)));
        const newExternal = uiPendingCount > lastBellWebCountRef.current || hasNewSig;
        lastBellLocalKeyRef.current = localAttentionKey;
        lastBellWebCountRef.current = uiPendingCount;
        lastBellWebSigRef.current = uiPendingSignature;
        if (newLocal || newExternal) {
            writeTerminalBell(stdout);
            flashWindowsTaskbar(true, { stdout });
        }
    }, [localAttentionKey, uiPendingCount, uiPendingSignature, stdout]);
    // Pulsa badges visuais, alterna título OSC 0 da aba e pisca a barra de tarefas do Windows (OSC 9;4).
    useEffect(() => {
        if (totalAttentionCount <= 0) {
            setAttentionBlink(false);
            if (hadAttentionTitleRef.current) {
                hadAttentionTitleRef.current = false;
                writeTerminalTaskbarState("clear", stdout);
                writeTerminalTitle(baseTermTitle, stdout);
                flashWindowsTaskbar(false, { stdout });
            }
            return;
        }
        let phase = true;
        setAttentionBlink(true);
        hadAttentionTitleRef.current = true;
        const prefixCount = totalAttentionCount > 1 ? `(${totalAttentionCount}) ` : "";
        const updateAttention = () => {
            const icon = phase ? "🔴" : "⏸";
            writeTerminalTitle(`${icon} ${prefixCount}Aguardando você · ${baseTermTitle}`, stdout);
            writeTerminalTaskbarState(phase ? "error" : "clear", stdout);
        };
        updateAttention();
        const timer = setInterval(() => {
            phase = !phase;
            setAttentionBlink(phase);
            updateAttention();
        }, 850);
        timer.unref?.();
        return () => {
            clearInterval(timer);
        };
    }, [totalAttentionCount, baseTermTitle, stdout]);
    // Ao desmontar a TUI, limpa o indicador da barra de tarefas e restaura o título limpo.
    useEffect(() => {
        return () => {
            if (hadAttentionTitleRef.current) {
                hadAttentionTitleRef.current = false;
                writeTerminalTaskbarState("clear", stdout);
                writeTerminalTitle(baseTermTitleRef.current, stdout);
                flashWindowsTaskbar(false, { stdout });
            }
        };
    }, [stdout]);
    const autopilotEnabledRef = useRef(autopilotEnabled);
    const modelPickerOpenRef = useRef(modelPickerOpen);
    modelPickerOpenRef.current = modelPickerOpen;
    const historyOpenRef = useRef(historyOpen);
    historyOpenRef.current = historyOpen;
    const mcpManagerOpenRef = useRef(mcpManagerOpen);
    mcpManagerOpenRef.current = mcpManagerOpen;
    const viewingHistorySessionRef = useRef(viewingHistorySession);
    viewingHistorySessionRef.current = viewingHistorySession;
    const inspectedAgentRef = useRef(inspectedAgent);
    inspectedAgentRef.current = inspectedAgent;
    const composerInputRef = useRef(composerInput);
    composerInputRef.current = composerInput;
    const activeTabRef = useRef(activeTab);
    activeTabRef.current = activeTab;
    const artifactsCountRef = useRef(artifacts.length);
    artifactsCountRef.current = artifacts.length;
    const feedRowsRef = useRef(feedRows);
    feedRowsRef.current = feedRows;
    const selectedRowIdRef = useRef(selectedRowId);
    selectedRowIdRef.current = selectedRowId;
    const expandedToolsRef = useRef(expandedTools);
    expandedToolsRef.current = expandedTools;
    const stagesRef = useRef(stages);
    stagesRef.current = stages;
    const stageRunsRef = useRef(stageRuns);
    stageRunsRef.current = stageRuns;
    const scrollOffsetRef = useRef(scrollOffset);
    scrollOffsetRef.current = scrollOffset;
    const visibleRowsRef = useRef(visibleRows);
    visibleRowsRef.current = visibleRows;
    const showDetailsRef = useRef(showDetails);
    showDetailsRef.current = showDetails;
    const detailsRef = useRef(details);
    detailsRef.current = details;
    const composeStageMaxScrollRef = useRef(0);
    const composeStagePageRef = useRef(1);
    const isFullScreenRef = useRef(isFullScreen);
    isFullScreenRef.current = isFullScreen;
    const termColumnsRef = useRef(termColumns || 80);
    termColumnsRef.current = termColumns || 80;
    const bannerRef = useRef(null);
    const nowMsRef = useRef(nowMs);
    nowMsRef.current = nowMs;
    // Load live models catalog asynchronously on mount if provided
    useEffect(() => {
        if (!loadModels)
            return;
        let cancelled = false;
        setLoadingModels(true);
        Promise.resolve()
            .then(loadModels)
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
    const pushTimelineEvent = useCallback((entryKind, label, detail, meta) => {
        const id = `ev-${++entryCounterRef.current}`;
        setTimeline((prev) => appendTimelineItem(prev, { kind: "event", id, entryKind, label, detail, meta }));
    }, []);
    const drainPendingPermissionsForAutopilot = useCallback(() => {
        const remaining = [];
        const toApprove = [];
        const active = activePermissionEntryRef.current;
        if (active && !active.request.managedApprovalRequired) {
            activePermissionEntryRef.current = null;
            toApprove.push(active);
        }
        while (permissionQueueRef.current.length > 0) {
            const item = permissionQueueRef.current.shift();
            if (item.request.managedApprovalRequired) {
                remaining.push(item);
            }
            else {
                toApprove.push(item);
            }
        }
        permissionQueueRef.current = remaining;
        if (!activePermissionEntryRef.current) {
            const nextActive = permissionQueueRef.current.shift() ?? null;
            activePermissionEntryRef.current = nextActive;
            setPendingPermission(nextActive?.request ?? null);
        }
        for (const entry of toApprove) {
            entry.cleanup?.();
            entry.resolve({ action: "approve_autopilot" });
        }
    }, []);
    const setAutopilotState = useCallback((next) => {
        const targetMode = next ? "approve-all" : fallbackPolicyMode;
        if (isPermissionModeBlockedByGovernance(engine.governance, targetMode)) {
            const blockedMsg = `Política de governança (blockedPermissionModes): o modo "${targetMode}" está bloqueado.`;
            if (modeRef.current === "compose")
                setModelStatusNote(`bloqueado: ${targetMode} (blockedPermissionModes)`);
            else
                pushTimelineEvent("error", "governança", blockedMsg);
            return;
        }
        const changed = autopilotEnabledRef.current !== next;
        autopilotEnabledRef.current = next;
        setAutopilotEnabled(next);
        engine.notifyAutopilotState?.(next);
        const message = next
            ? "Piloto automático ativado — confirmações obrigatórias mantidas."
            : `Piloto automático desativado — voltando à política ${fallbackPolicyMode}.`;
        if (modeRef.current === "compose")
            setAutopilotNote(message);
        if (changed && modeRef.current !== "compose") {
            pushTimelineEvent("info", "piloto", message, next ? "ON" : "OFF");
        }
        if (next) {
            drainPendingPermissionsForAutopilot();
        }
    }, [engine.governance, drainPendingPermissionsForAutopilot, fallbackPolicyMode, pushTimelineEvent]);
    const setAutopilotStateRef = useRef(setAutopilotState);
    setAutopilotStateRef.current = setAutopilotState;
    const toggleStageExpanded = useCallback((stageKey, expanded) => {
        const running = stageRunsRef.current[stageKey]?.status === "running";
        setExpandedStages((prev) => new Map(prev).set(stageKey, expanded ?? !(prev.get(stageKey) ?? running)));
    }, []);
    const toggleToolExpanded = useCallback((toolCallId) => {
        setExpandedTools((prev) => {
            const next = new Set(prev);
            if (next.has(toolCallId))
                next.delete(toolCallId);
            else
                next.add(toolCallId);
            return next;
        });
    }, []);
    const openAgentModalForStageKey = useCallback((stageKey, tab = "overview", toolCallId) => {
        const next = { stageKey, tab, toolCallId };
        inspectedAgentRef.current = next;
        setInspectedAgent(next);
    }, []);
    const openAgentModalForStageId = useCallback((stageId, tab = "overview") => {
        const latestKey = latestStageKeyByIdRef.current[stageId];
        if (latestKey && stageRunsRef.current[latestKey]) {
            openAgentModalForStageKey(latestKey, tab);
            return;
        }
        // Stage hasn't started yet (pending) — create a transient read-only key referencing stageId
        const summary = stagesRef.current.find((s) => s.id === stageId);
        if (!summary)
            return;
        const pendingKey = `${stageId}#0`;
        setStageRuns((prev) => {
            if (prev[pendingKey])
                return prev;
            return {
                ...prev,
                [pendingKey]: {
                    ...createStageRunRecord({
                        stageId: summary.id,
                        stageTitle: summary.title,
                        stageKind: summary.kind,
                        agentId: summary.agent,
                        attempt: 0,
                        gate: summary.gate,
                        model: summary.model,
                        reasoningEffort: summary.reasoningEffort,
                        requiredSkills: [],
                        optionalSkills: [],
                    }),
                    status: summary.status,
                },
            };
        });
        openAgentModalForStageKey(pendingKey, tab);
    }, [openAgentModalForStageKey]);
    const ensureRowVisible = useCallback((rowIdx, totalCount) => {
        const visible = visibleRowsRef.current;
        const maxOff = Math.max(0, totalCount - visible);
        setScrollOffset((prev) => {
            const clamped = Math.min(Math.max(0, prev), maxOff);
            const endIdx = totalCount - clamped;
            const startIdx = Math.max(0, endIdx - visible);
            if (rowIdx < startIdx) {
                return Math.min(maxOff, totalCount - (rowIdx + visible));
            }
            if (rowIdx >= endIdx) {
                return Math.max(0, totalCount - (rowIdx + 1));
            }
            return clamped;
        });
    }, []);
    // While paused, keep the first visible row stable as the feed changes.
    const anchor = useRef();
    useLayoutEffect(() => {
        const previous = anchor.current;
        anchor.current = undefined;
        if (activeTab !== "feed" || !scrollOffset)
            return;
        const index = previous?.offset === scrollOffset
            ? feedRows.findIndex(row => row.id === previous.id) : -1;
        const start = index >= 0 ? index : Math.max(0, feedRows.length - scrollOffset - visibleRows);
        const offset = Math.max(0, feedRows.length - start - visibleRows);
        if (offset !== scrollOffset)
            setScrollOffset(offset);
        if (offset)
            anchor.current = { id: feedRows[start].id, offset };
    }, [activeTab, feedRows, visibleRows, scrollOffset]);
    // Explicit navigation and resizing can reveal a selection. New events must not.
    useLayoutEffect(() => {
        if (activeTab !== "feed" || !selectedRowId)
            return;
        const rows = feedRowsRef.current;
        const index = rows.findIndex(row => row.id === selectedRowId);
        if (index >= 0)
            ensureRowVisible(index, rows.length);
    }, [activeTab, selectedRowId, termRows, ensureRowVisible]);
    const tracking = useRef(mouseEnabled);
    tracking.current = mouseEnabled;
    const isClickInsideElement = (el, ev) => {
        if (!el?.yogaNode)
            return false;
        const { width, height } = el.yogaNode.getComputedLayout();
        if (width <= 0 || height <= 0)
            return false;
        let left = 0;
        let top = 0;
        for (let node = el; node?.yogaNode; node = node.parentNode) {
            left += node.yogaNode.getComputedLeft();
            top += node.yogaNode.getComputedTop();
        }
        return ev.x > left && ev.x <= left + width && ev.y > top && ev.y <= top + height;
    };
    const handleMouseEvent = useCallback((ev) => {
        if (!tracking.current || modelPickerOpenRef.current || mcpManagerOpenRef.current || askingLoginRef.current || loginRef.current)
            return;
        if (pendingWorktreeFinalizeRef.current || pendingShellAuthRef.current || pendingPermissionRef.current || pendingElicitationRef.current || pendingUserInputRef.current || pendingGateRef.current || historyOpenRef.current || inspectedAgentRef.current || errorModalOpenRef.current) {
            modalMouse.current?.(ev);
            return;
        }
        if (modeRef.current === "compose") {
            if (ev.kind === "left_press" && isClickInsideElement(uiLinkRef.current, ev)) {
                openUiActionRef.current();
                return;
            }
            if (ev.kind === "wheel_up" || ev.kind === "wheel_down") {
                const delta = ev.kind === "wheel_down" ? 1 : -1;
                setComposeStageScroll((prev) => Math.max(0, Math.min(composeStageMaxScrollRef.current, prev + delta)));
            }
            return;
        }
        if (ev.kind === "wheel_up" || ev.kind === "wheel_down") {
            const increase = (ev.kind === "wheel_up") === (activeTabRef.current === "feed");
            setScrollOffset((prev) => Math.max(0, Math.min(maxOffsetRef.current, prev + (increase ? 3 : -3))));
            return;
        }
        if (ev.kind !== "left_press")
            return;
        if (isClickInsideElement(uiLinkRef.current, ev)) {
            openUiActionRef.current();
            return;
        }
        const topOffset = isFullScreenRef.current ? 0 : 1;
        const stepperRow = 5 + topOffset;
        const summaryRow = 6 + topOffset;
        const detailsHeight = showDetailsRef.current ? detailsRef.current.height : 0;
        const feedTabRow = 9 + topOffset + detailsHeight;
        const feedStartRow = 11 + topOffset + detailsHeight;
        // SGR é 1-based. O Yoga já levou em conta margens, parecer, compositor e resize.
        const banner = bannerRef.current;
        if (errorDetailRef.current && banner?.yogaNode) {
            const { width, height } = banner.yogaNode.getComputedLayout();
            let left = 0;
            let top = 0;
            for (let node = banner; node?.yogaNode; node = node.parentNode) {
                left += node.yogaNode.getComputedLeft();
                top += node.yogaNode.getComputedTop();
            }
            if (ev.x > left && ev.x <= left + width && ev.y > top && ev.y <= top + height) {
                errorModalOpenRef.current = true;
                setErrorModalOpen(true);
                return;
            }
        }
        // 1. Click on StagePipeline stepper bar → open Agent Modal for clicked stage
        if (ev.y === stepperRow) {
            const regions = computeStagePipelineHitRegions(stagesRef.current, nowMsRef.current, 1, stagePipelineWidth(termColumnsRef.current));
            const hit = regions.find((r) => ev.x >= r.startCol && ev.x <= r.endCol);
            if (hit) {
                openAgentModalForStageId(hit.stageId, "overview");
            }
            return;
        }
        // 2. Click on "[Ctrl+D] detalhes" on StagePipeline summary row
        if (ev.y === summaryRow && ev.x < termColumnsRef.current && ev.x >= termColumnsRef.current - stringWidth(showDetailsRef.current ? "[Ctrl+D] ocultar" : "[Ctrl+D] detalhes")) {
            setShowDetails((prev) => !prev);
            return;
        }
        // 3. Click on a stage row inside the expanded StagePipeline details drawer
        if (showDetailsRef.current && ev.y >= summaryRow + 1 && ev.y < summaryRow + 1 + detailsRef.current.stageCount) {
            const stageItem = stagesRef.current[detailsRef.current.stageStart + (ev.y - (summaryRow + 1))];
            if (stageItem) {
                openAgentModalForStageId(stageItem.id, "overview");
            }
            return;
        }
        // 4. Click on ActivityFeed tabs ("Atividade" / "Artefatos")
        if (ev.y === feedTabRow && artifactsCountRef.current > 0) {
            const tab = clickedLabel(ev.x, 3, feedTabLabels(activeTabRef.current, artifactsCountRef.current));
            if (tab === 0) {
                activeTabRef.current = "feed";
                setActiveTab("feed");
                setScrollOffset(0);
            }
            else if (tab === 1) {
                activeTabRef.current = "artifacts";
                setActiveTab("artifacts");
                setScrollOffset(0);
            }
            return;
        }
        // 5. Click inside ActivityFeed rows
        if (activeTabRef.current === "feed" &&
            ev.x >= 3 && ev.x <= termColumnsRef.current - 2 &&
            ev.y >= feedStartRow &&
            ev.y < feedStartRow + visibleRowsRef.current) {
            const rows = feedRowsRef.current;
            const maxOff = Math.max(0, rows.length - visibleRowsRef.current);
            const clamped = Math.min(Math.max(0, scrollOffsetRef.current), maxOff);
            const endIdx = rows.length - clamped;
            const startIdx = Math.max(0, endIdx - visibleRowsRef.current);
            const visibleSlice = rows.slice(startIdx, endIdx);
            const clickedRow = visibleSlice[ev.y - feedStartRow];
            if (!clickedRow)
                return;
            if (clickedRow.kind === "stage") {
                selectedRowIdRef.current = clickedRow.id;
                setSelectedRowId(clickedRow.id);
                const badgeWidth = clickedRow.badgeText ? stringWidth(clickedRow.badgeText) : 0;
                const durWidth = clickedRow.durationText ? Math.max(5, stringWidth(clickedRow.durationText)) : 0;
                const rightEdge = termColumnsRef.current - 2; // root paddingX(1) + feed paddingX(1)
                const badgeEnd = rightEdge - (durWidth > 0 ? durWidth + 1 : 0);
                const badgeStart = badgeEnd - badgeWidth + 1;
                if (badgeWidth > 0 && ev.x >= badgeStart && ev.x <= badgeEnd) {
                    openAgentModalForStageKey(clickedRow.stageKey, "overview");
                }
                else {
                    toggleStageExpanded(clickedRow.stageKey);
                }
                return;
            }
            if (clickedRow.kind === "stage_summary" || clickedRow.kind === "live_tool") {
                const parentId = `stage:${clickedRow.stageKey}`;
                selectedRowIdRef.current = parentId;
                setSelectedRowId(parentId);
                toggleStageExpanded(clickedRow.stageKey);
                return;
            }
            if (clickedRow.kind === "tool") {
                selectedRowIdRef.current = clickedRow.id;
                setSelectedRowId(clickedRow.id);
                toggleToolExpanded(`tool:${clickedRow.stageKey}:${clickedRow.toolCallId}`);
                return;
            }
            if (clickedRow.kind === "tool_detail") {
                if (clickedRow.isHint) {
                    openAgentModalForStageKey(clickedRow.stageKey, "actions", clickedRow.toolCallId);
                }
                else {
                    toggleToolExpanded(`tool:${clickedRow.stageKey}:${clickedRow.toolCallId}`);
                }
            }
        }
    }, [
        openAgentModalForStageId,
        openAgentModalForStageKey,
        toggleStageExpanded,
        toggleToolExpanded,
    ]);
    const startWorkflowRun = useCallback((taskText, explicitWorkflowId, extra) => {
        const trimmed = taskText.trim();
        if (!trimmed)
            return;
        const controller = new AbortController();
        const runSignal = runOptions.signal
            ? AbortSignal.any([runOptions.signal, controller.signal])
            : controller.signal;
        const firstRun = !runController.current;
        const effectiveContinueRunId = extra?.continueRunId ?? (firstRun ? runOptions.continueRunId : undefined);
        const resumingSameRun = Boolean(effectiveContinueRunId &&
            (currentRunIdRef.current === effectiveContinueRunId ||
                viewingHistorySessionRef.current?.runId === effectiveContinueRunId));
        const priorViewingSession = extra?.continueSession ?? viewingHistorySessionRef.current;
        runController.current = controller;
        if (!resumingSameRun) {
            currentRunIdRef.current = undefined;
        }
        setLastVerdict(null);
        if (viewingHistorySessionRef.current) {
            viewingHistorySessionRef.current = null;
            setViewingHistorySession(null);
        }
        historyOpenRef.current = false;
        setHistoryOpen(false);
        mcpManagerOpenRef.current = false;
        setMcpManagerOpen(false);
        errorModalOpenRef.current = false;
        setErrorModalOpen(false);
        setActiveStageModel(selectedModel);
        setActiveEffort(selectedEffort);
        setEffortOverride(undefined);
        setActiveAgent(undefined);
        setOverride(undefined);
        setModelStatusNote(null);
        setAutopilotNote(null);
        const startedNow = Date.now();
        setActiveTask(trimmed);
        setMode("running");
        setStatus("running");
        setErrorBanner(null, null);
        setInspectedAgent(null);
        inspectedAgentRef.current = null;
        setActiveTab("feed");
        setScrollOffset(0);
        setStreamingText("");
        setComposerInput("");
        composerInputRef.current = "";
        setLastSentNote(null);
        if (!resumingSameRun) {
            setWorkflowId(explicitWorkflowId ?? "auto");
            setWorkflowName("Selecionando workflow...");
            setStages([]);
            setLoadedAgents([]);
            setLoadedSkills([]);
            setProjectContextSources([]);
            setStageRuns({});
            setTimeline([]);
            setExpandedStages(new Map());
            setExpandedTools(new Set());
            setSelectedRowId(undefined);
            selectedRowIdRef.current = undefined;
            latestStageKeyByIdRef.current = {};
            stageKeyByBaseRef.current.clear();
            stageRunKeysRef.current.clear();
            resumeCountRef.current = 0;
            pendingStageSkillsRef.current = {};
            setArtifacts([]);
            setRunStartedAtMs(startedNow);
            setNowMs(startedNow);
        }
        else if (priorViewingSession?.usage) {
            setRunUsage(structuredClone(priorViewingSession.usage));
            if (!countedRuns.current.has(priorViewingSession.runId)) {
                setSessionUsage(prev => mergeUsageMetrics(prev, priorViewingSession.usage));
            }
            setLoadedAgents([...priorViewingSession.loadedAgents]);
            setLoadedSkills([...priorViewingSession.loadedSkills]);
            setRunStartedAtMs(startedNow - priorViewingSession.durationMs);
            setArtifacts([]);
            setNowMs(startedNow);
        }
        const pending = engine
            .run({
            ...runOptions,
            sandboxOverride: extra?.sandboxOverride ?? (firstRun ? runOptions.sandboxOverride :
                sandboxKind === "git-worktree" ? new GitWorktreeSandbox({ homeDir: sessionStore?.homeDir }) : undefined),
            workingDirectory: extra?.workingDirectory ?? runOptions.workingDirectory,
            complexityOverride: extra?.complexityOverride ?? runOptions.complexityOverride,
            continueRunId: effectiveContinueRunId,
            continueArtifactsDir: extra?.continueArtifactsDir ?? (firstRun ? runOptions.continueArtifactsDir : undefined),
            initialStageStatuses: extra?.initialStageStatuses ?? (firstRun ? runOptions.initialStageStatuses : undefined),
            initialStageDecisions: extra?.initialStageDecisions ?? (firstRun ? runOptions.initialStageDecisions : undefined),
            initialFeedback: extra?.initialFeedback ?? (firstRun ? runOptions.initialFeedback : undefined),
            initialPendingReviews: extra?.initialPendingReviews ?? (firstRun ? runOptions.initialPendingReviews : undefined),
            initialUserInputs: extra?.initialUserInputs ?? (firstRun ? runOptions.initialUserInputs : undefined),
            initialForEachCheckpoints: extra?.initialForEachCheckpoints ?? (firstRun ? runOptions.initialForEachCheckpoints : undefined),
            initialUsageKeys: extra?.initialUsageKeys ?? (firstRun ? runOptions.initialUsageKeys : undefined),
            initialReusableSessions: extra?.initialReusableSessions ?? (firstRun ? runOptions.initialReusableSessions : undefined),
            initialArtifacts: extra?.initialArtifacts ?? (firstRun ? runOptions.initialArtifacts : undefined),
            fromStage: extra?.fromStage ?? (firstRun ? runOptions.fromStage : undefined),
            automaticResume: extra?.automaticResume ?? (firstRun && runOptions.automaticResume),
            resumeBlockedStageId: extra?.resumeBlockedStageId ?? (firstRun ? runOptions.resumeBlockedStageId : undefined),
            resumeBlockedCallPath: extra?.resumeBlockedCallPath ?? (firstRun ? runOptions.resumeBlockedCallPath : undefined),
            resumeBlockedItemId: extra?.resumeBlockedItemId ?? (firstRun ? runOptions.resumeBlockedItemId : undefined),
            includeOptionalStages: firstRun && !extra?.resumedFromRunId && !extra?.continueRunId ? runOptions.includeOptionalStages : undefined,
            skipOptionalStages: firstRun && !extra?.resumedFromRunId && !extra?.continueRunId ? runOptions.skipOptionalStages : undefined,
            resumedFromRunId: extra?.resumedFromRunId ?? (firstRun ? runOptions.resumedFromRunId : undefined),
            task: trimmed,
            workflowId: explicitWorkflowId,
            signal: runSignal,
            defaultModel: override === null ? undefined : defaultModel,
            modelOverride: override ?? undefined,
            defaultReasoningEffort: defaultEffort,
            reasoningEffortOverride: effortOverride,
            isAutopilotEnabled: () => autopilotEnabledRef.current,
            onAutopilotActivated: () => {
                if (!unmounted.current) {
                    setAutopilotStateRef.current(true);
                }
            },
            attachments: attachmentsRef.current.length ? attachmentsRef.current : undefined,
            worktreeFinalizeHandler: runOptions.autoApprove
                ? undefined
                : async (request, signal) => {
                    if (runSignal.aborted || signal?.aborted)
                        return { action: "keep" };
                    return new Promise((resolve) => {
                        worktreeFinalizeResolverRef.current = resolve;
                        setPendingWorktreeFinalize(request);
                    });
                },
            approvalHandler: async (request, signal) => {
                if (controller.signal.aborted || signal?.aborted)
                    return { action: "abort" };
                if (runOptions.autoApprove) {
                    return { action: "approve" };
                }
                return new Promise((resolve) => {
                    const entry = { request, resolve };
                    const onAbort = () => {
                        if (activeGateEntryRef.current === entry) {
                            activeGateEntryRef.current = null;
                            setPendingGate(null);
                        }
                        resolve({ action: "abort" });
                    };
                    const combined = signal ? AbortSignal.any([runSignal, signal]) : runSignal;
                    combined.addEventListener("abort", onAbort, { once: true });
                    entry.cleanup = () => combined.removeEventListener("abort", onAbort);
                    activeGateEntryRef.current = entry;
                    setPendingGate(request);
                });
            },
            userInputHandler: runOptions.autoApprove
                ? undefined
                : async (request, signal) => {
                    if (runSignal.aborted || signal?.aborted) {
                        return { answer: "", wasFreeform: true, cancelled: true };
                    }
                    return new Promise((resolve) => {
                        const entry = { request, resolve };
                        const onAbort = () => {
                            if (activeUserInputEntryRef.current === entry) {
                                activeUserInputEntryRef.current = null;
                                const next = userInputQueueRef.current.shift() ?? null;
                                activeUserInputEntryRef.current = next;
                                setPendingUserInput(next?.request ?? null);
                            }
                            else {
                                const idx = userInputQueueRef.current.indexOf(entry);
                                if (idx !== -1)
                                    userInputQueueRef.current.splice(idx, 1);
                            }
                            resolve({ answer: "", wasFreeform: true, cancelled: true });
                        };
                        const combined = signal
                            ? AbortSignal.any([runSignal, signal])
                            : runSignal;
                        combined.addEventListener("abort", onAbort, { once: true });
                        entry.cleanup = () => combined.removeEventListener("abort", onAbort);
                        if (!activeUserInputEntryRef.current) {
                            activeUserInputEntryRef.current = entry;
                            setPendingUserInput(request);
                        }
                        else {
                            userInputQueueRef.current.push(entry);
                        }
                    });
                },
            elicitationHandler: runOptions.autoApprove
                ? undefined
                : async (request, signal) => {
                    if (runSignal.aborted || signal?.aborted) {
                        return { action: "cancel" };
                    }
                    return new Promise((resolve) => {
                        const entry = { request, resolve };
                        const onAbort = () => {
                            if (activeElicitationEntryRef.current === entry) {
                                activeElicitationEntryRef.current = null;
                                const next = elicitationQueueRef.current.shift() ?? null;
                                activeElicitationEntryRef.current = next;
                                setPendingElicitation(next?.request ?? null);
                            }
                            else {
                                const idx = elicitationQueueRef.current.indexOf(entry);
                                if (idx !== -1)
                                    elicitationQueueRef.current.splice(idx, 1);
                            }
                            resolve({ action: "cancel" });
                        };
                        const combined = signal
                            ? AbortSignal.any([runSignal, signal])
                            : runSignal;
                        combined.addEventListener("abort", onAbort, { once: true });
                        entry.cleanup = () => combined.removeEventListener("abort", onAbort);
                        if (!activeElicitationEntryRef.current) {
                            activeElicitationEntryRef.current = entry;
                            setPendingElicitation(request);
                        }
                        else {
                            elicitationQueueRef.current.push(entry);
                        }
                    });
                },
            permissionHandler: runOptions.autoApprove
                ? undefined
                : async (request, signal) => {
                    if (runSignal.aborted || signal?.aborted) {
                        return { action: "abort" };
                    }
                    if (autopilotEnabledRef.current && !request.managedApprovalRequired) {
                        return { action: "approve_autopilot" };
                    }
                    return new Promise((resolve) => {
                        const entry = { request, resolve };
                        const onAbort = () => {
                            if (activePermissionEntryRef.current === entry) {
                                activePermissionEntryRef.current = null;
                                const next = permissionQueueRef.current.shift() ?? null;
                                activePermissionEntryRef.current = next;
                                setPendingPermission(next?.request ?? null);
                            }
                            else {
                                const idx = permissionQueueRef.current.indexOf(entry);
                                if (idx !== -1)
                                    permissionQueueRef.current.splice(idx, 1);
                            }
                            resolve({ action: "abort" });
                        };
                        const combined = signal
                            ? AbortSignal.any([runSignal, signal])
                            : runSignal;
                        combined.addEventListener("abort", onAbort, { once: true });
                        entry.cleanup = () => combined.removeEventListener("abort", onAbort);
                        if (!activePermissionEntryRef.current) {
                            activePermissionEntryRef.current = entry;
                            setPendingPermission(request);
                        }
                        else {
                            permissionQueueRef.current.push(entry);
                        }
                    });
                },
            mcpLoginHandler: async (server, origin, signal) => {
                if (signal.aborted)
                    return false;
                return new Promise((resolve) => {
                    const waiting = { server, origin };
                    const asking = {
                        ...waiting,
                        confirm: () => {
                            setLogins((current) => current.map((item) => (item === asking ? waiting : item)));
                            resolve(true);
                        },
                    };
                    // O login de um ramo paralelo não fecha o pedido aberto por outro.
                    signal.addEventListener("abort", () => {
                        setLogins((current) => current.filter((item) => item !== asking && item !== waiting));
                        resolve(false);
                    }, { once: true });
                    setLogins((current) => [...current, asking]);
                });
            },
            shellAuthHandler: runOptions.autoApprove
                ? undefined
                : async (request, signal) => {
                    if (runSignal.aborted || signal?.aborted) {
                        return { action: "cancel" };
                    }
                    return new Promise((resolve) => {
                        const entry = { request, resolve };
                        const onAbort = () => {
                            if (activeShellAuthEntryRef.current === entry) {
                                activeShellAuthEntryRef.current = null;
                                const next = shellAuthQueueRef.current.shift() ?? null;
                                activeShellAuthEntryRef.current = next;
                                setPendingShellAuth(next?.request ?? null);
                            }
                            else {
                                const idx = shellAuthQueueRef.current.indexOf(entry);
                                if (idx !== -1)
                                    shellAuthQueueRef.current.splice(idx, 1);
                            }
                            resolve({ action: "cancel" });
                        };
                        const combined = signal
                            ? AbortSignal.any([runSignal, signal])
                            : runSignal;
                        combined.addEventListener("abort", onAbort, { once: true });
                        entry.cleanup = () => combined.removeEventListener("abort", onAbort);
                        if (!activeShellAuthEntryRef.current) {
                            activeShellAuthEntryRef.current = entry;
                            setPendingShellAuth(request);
                        }
                        else {
                            shellAuthQueueRef.current.push(entry);
                        }
                    });
                },
        })
            .then((finalState) => {
            if (controller.signal.aborted && cancelledAtLogin.current !== controller)
                return;
            setNowMs(Date.now());
            setMode("finished");
            onComplete?.(finalState);
        })
            .catch((err) => {
            if (controller.signal.aborted && cancelledAtLogin.current !== controller)
                return;
            setStreamingText("");
            setActiveAgent(undefined);
            activeGateEntryRef.current?.cleanup?.();
            activeGateEntryRef.current = null;
            setPendingGate(null);
            activeUserInputEntryRef.current?.cleanup?.();
            activeUserInputEntryRef.current?.resolve({ answer: "", wasFreeform: true, cancelled: true });
            activeUserInputEntryRef.current = null;
            while (userInputQueueRef.current.length > 0) {
                const queued = userInputQueueRef.current.shift();
                queued.cleanup?.();
                queued.resolve({ answer: "", wasFreeform: true, cancelled: true });
            }
            setPendingUserInput(null);
            activeElicitationEntryRef.current?.cleanup?.();
            activeElicitationEntryRef.current?.resolve({ action: "cancel" });
            activeElicitationEntryRef.current = null;
            while (elicitationQueueRef.current.length > 0) {
                const queued = elicitationQueueRef.current.shift();
                queued.cleanup?.();
                queued.resolve({ action: "cancel" });
            }
            setPendingElicitation(null);
            activePermissionEntryRef.current?.cleanup?.();
            activePermissionEntryRef.current?.resolve({ action: "abort" });
            activePermissionEntryRef.current = null;
            while (permissionQueueRef.current.length > 0) {
                const queued = permissionQueueRef.current.shift();
                queued.cleanup?.();
                queued.resolve({ action: "abort" });
            }
            setPendingPermission(null);
            activeShellAuthEntryRef.current?.cleanup?.();
            activeShellAuthEntryRef.current?.resolve({ action: "cancel" });
            activeShellAuthEntryRef.current = null;
            while (shellAuthQueueRef.current.length > 0) {
                const queued = shellAuthQueueRef.current.shift();
                queued.cleanup?.();
                queued.resolve({ action: "cancel" });
            }
            setPendingShellAuth(null);
            const cancelled = controller.signal.aborted;
            const error = cancelled ? new Error("Execução cancelada no login MCP.")
                : err instanceof Error ? err : new Error(String(err));
            setErrorBanner(error.message);
            setStatus(cancelled ? "aborted" : "failed");
            setNowMs(Date.now());
            setMode("finished");
            onError?.(error);
        });
        onRun?.(pending);
    }, [
        engine,
        sandboxKind,
        onRun,
        onComplete,
        onError,
        runOptions,
        override,
        defaultModel,
        selectedModel,
        effortOverride,
        defaultEffort,
        selectedEffort,
    ]);
    const startWorkflowRunRef = useRef(startWorkflowRun);
    startWorkflowRunRef.current = startWorkflowRun;
    const openHistoricalSession = useCallback((session) => {
        historyOpenRef.current = false;
        setHistoryOpen(false);
        viewingHistorySessionRef.current = session;
        setViewingHistorySession(session);
        setWorkflowId(session.workflowId);
        setWorkflowName(session.workflowName);
        setComplexity(session.complexity);
        setStatus(session.status);
        const review = session.stageRuns.findLast(run => run.verdict);
        setLastVerdict(review ? `${review.verdict}${review.verdictTarget ? ` → ${review.verdictTarget}` : ""}` : null);
        setActiveTask(session.task);
        setActiveAgent(undefined);
        setActiveStageModel(session.modelsUsed.at(-1));
        setActiveEffort(session.stageRuns.at(-1)?.reasoningEffort);
        setStreamingText("");
        const histMsg = session.blocker?.reason ?? session.error ?? null;
        setErrorBanner(histMsg, session.blocker
            ? {
                kind: "blocked",
                reason: session.blocker.reason,
                actionRequired: session.blocker.actionRequired,
                stageId: session.blocker.stageId,
                callPath: session.blocker.callPath,
                diagnosticPaths: session.blocker.diagnosticPaths,
            }
            : histMsg
                ? { kind: session.status === "blocked" ? "blocked" : "error", reason: histMsg }
                : null);
        stageTitlesRef.current = Object.fromEntries(session.stages.map((s) => [s.id, s.title]));
        stageGatesRef.current = Object.fromEntries(session.stages.map((s) => [s.id, s.gate]));
        setStages(session.stages.map((s) => ({
            id: s.id,
            title: s.title,
            agent: s.agent,
            gate: s.gate,
            kind: s.kind,
            status: s.status,
            model: s.model,
            reasoningEffort: s.reasoningEffort,
            attempt: s.attempt,
            durationMs: s.durationMs,
        })));
        const hydratedRuns = {};
        const latestMap = {};
        for (const run of session.stageRuns) {
            hydratedRuns[run.key] = {
                key: run.key,
                stageId: run.stageId,
                stageTitle: run.stageTitle,
                stageKind: run.stageKind,
                agentId: run.agentId,
                attempt: run.attempt,
                gate: run.gate,
                model: run.model,
                reasoningEffort: run.reasoningEffort,
                status: run.status,
                startedAtMs: run.startedAtMs,
                durationMs: run.durationMs,
                requiredSkills: [...run.requiredSkills],
                optionalSkills: [...run.optionalSkills],
                customTools: run.customTools ? [...run.customTools] : undefined,
                mcpServers: run.mcpServers ? [...run.mcpServers] : undefined,
                loadedSkills: [...run.loadedSkills],
                invokedSkills: [...run.invokedSkills],
                subagents: [...run.subagents],
                tools: run.tools.map((t) => ({ ...t })),
                omittedTools: run.omittedTools,
                lastCompletedToolId: run.lastCompletedToolId,
                outputSummary: run.outputSummary,
                output: run.output,
                producedArtifacts: run.producedArtifacts,
                error: run.error,
                usage: run.usage,
                compactions: run.compactions,
                lastInputTokens: run.lastInputTokens,
                contextWindow: run.contextWindow,
            };
            if (!run.parentStageKey) {
                latestMap[run.stageId] = run.key;
            }
        }
        latestStageKeyByIdRef.current = latestMap;
        stageKeyByBaseRef.current.clear();
        stageRunKeysRef.current = new Set(Object.keys(hydratedRuns));
        resumeCountRef.current = session.resumeCount ?? 0;
        setStageRuns(hydratedRuns);
        let permissionIndex = 0;
        const hydratedTimeline = session.timeline.length > 0
            ? session.timeline.map((item) => {
                if (item.kind === "event" && item.label === "permissão") {
                    const record = session.permissionDecisions?.[permissionIndex++];
                    if (record)
                        return { kind: "permission", id: item.id, record };
                }
                return item.kind === "stage"
                    ? { kind: "stage", id: item.id, stageKey: item.stageKey }
                    : {
                        kind: "event",
                        id: item.id,
                        entryKind: item.entryKind,
                        label: item.label,
                        detail: item.detail,
                        meta: item.meta,
                    };
            })
            : session.stageRuns.map((run, idx) => ({
                kind: "stage",
                id: `hist-st-${idx}`,
                stageKey: run.key,
            }));
        entryCounterRef.current = hydratedTimeline.reduce((max, entry) => Math.max(max, Number(entry.id?.match(/^(?:ev|tl)-(\d+)$/)?.[1] ?? 0)), hydratedTimeline.length);
        setTimeline(hydratedTimeline);
        const hydratedArtifacts = [];
        for (const [key, rec] of Object.entries(session.artifactRecords ?? {})) {
            if (!rec.content?.trim())
                continue;
            const stTitle = rec.stageId ? stageTitlesRef.current[rec.stageId] ?? rec.stageId : key;
            hydratedArtifacts.push({
                stageId: rec.stageId ?? `artifact:${key}`,
                stageTitle: rec.source === "preloaded" ? key : `${stTitle} (${key})`,
                agentId: rec.source === "preloaded" ? "pré-carregado" : "artefato",
                attempt: 1,
                content: rec.content,
                ...(rec.relativePath || rec.path ? { paths: [rec.relativePath ?? rec.path] } : {}),
            });
        }
        setArtifacts(hydratedArtifacts);
        setExpandedStages(new Map());
        setExpandedTools(new Set());
        setSelectedRowId(undefined);
        selectedRowIdRef.current = undefined;
        setInspectedAgent(null);
        inspectedAgentRef.current = null;
        setActiveTab("feed");
        setScrollOffset(0);
        setComposerInput("");
        composerInputRef.current = "";
        const startMs = Date.parse(session.startedAt);
        const baseStart = Number.isFinite(startMs) ? startMs : Date.now() - session.durationMs;
        setRunStartedAtMs(baseStart);
        setNowMs(baseStart + session.durationMs);
        setMode("finished");
    }, []);
    const resumeHistoricalSession = useCallback(async (session, fromStage, guidance) => {
        if (normalizeWorkingDirectory(session.workingDirectory) !== normalizeWorkingDirectory(runOptions.workingDirectory)) {
            throw new Error(`Outro projeto. Use ${cliName ?? "devx"} resume ${session.runId} no terminal.`);
        }
        const sourceRunId = currentRunIdRef.current;
        const sourceHistory = viewingHistorySessionRef.current;
        const sourceHistoryOpen = historyOpenRef.current;
        const plan = await buildResumePlan(session, {
            workingDirectory: runOptions.workingDirectory,
            homeDir: sessionStore?.homeDir,
            fromStage,
            feedback: guidance,
        });
        if (modeRef.current === "running" || (sourceHistoryOpen && !historyOpenRef.current) || currentRunIdRef.current !== sourceRunId || viewingHistorySessionRef.current !== sourceHistory)
            return;
        attachmentsRef.current = [];
        setAttachments([]);
        setAttachmentNote(null);
        if (plan.continueInPlace && (sourceHistory?.runId ?? sourceRunId) !== session.runId) {
            openHistoricalSession(session);
        }
        startWorkflowRunRef.current(plan.task, plan.workflowId, {
            continueSession: plan.continueInPlace ? session : undefined,
            fromStage: plan.fromStage,
            automaticResume: plan.automaticResume,
            resumeBlockedStageId: plan.resumeBlockedStageId,
            resumeBlockedCallPath: plan.resumeBlockedCallPath,
            resumeBlockedItemId: plan.resumeBlockedItemId,
            continueRunId: plan.continueRunId,
            continueArtifactsDir: plan.continueArtifactsDir,
            initialStageStatuses: plan.initialStageStatuses,
            initialStageDecisions: plan.initialStageDecisions,
            initialArtifacts: plan.initialArtifacts,
            initialUserInputs: plan.initialUserInputs,
            initialForEachCheckpoints: plan.initialForEachCheckpoints,
            initialUsageKeys: plan.initialUsageKeys,
            initialReusableSessions: plan.initialReusableSessions,
            initialPendingReviews: plan.initialPendingReviews,
            initialFeedback: plan.initialFeedback,
            complexityOverride: plan.complexityOverride,
            resumedFromRunId: plan.resumedFromRunId,
            workingDirectory: plan.workingDirectory,
            ...(plan.worktree ? { sandboxOverride: new GitWorktreeSandbox({ homeDir: sessionStore?.homeDir, existingWorktree: plan.worktree }) } : {}),
        });
    }, [runOptions.workingDirectory, sessionStore, openHistoricalSession]);
    const resumeHistoricalSessionRef = useRef(resumeHistoricalSession);
    resumeHistoricalSessionRef.current = resumeHistoricalSession;
    const otherPrompt = pendingShellAuth ?? pendingPermission ?? pendingElicitation ?? pendingUserInput
        ?? pendingGate ?? pendingWorktreeFinalize;
    const askingLogin = logins.find((item) => item.confirm);
    const activePromptRef = useRef(null);
    // Quem chegou antes continua na tela: a tecla de um pedido não pode responder ao outro.
    const activePrompt = askingLogin && (!otherPrompt || activePromptRef.current === askingLogin) ? askingLogin : otherPrompt;
    activePromptRef.current = activePrompt;
    // A espera pelo navegador só ocupa a tela sem outro pedido aberto.
    const waitingLogin = logins.findLast((item) => !item.confirm);
    const login = !activePrompt ? waitingLogin : activePrompt === askingLogin ? askingLogin : undefined;
    const loginRef = useRef(login);
    loginRef.current = login;
    // O rascunho aberto quando um pedido chega fica com o teclado até Enter ou Esc.
    const [draftHold, setDraftHold] = useState(false);
    const draftHoldRef = useRef(draftHold);
    const lastTyping = useRef({ at: 0, onlyEnter: false });
    const ignoredTyping = useRef({ until: 0, onlyEnter: false });
    const lastPromptAt = useRef(0);
    // Fora da execução, Enter inicia a tarefa e já encerra a digitação.
    const noteTyping = useCallback(() => {
        if (modeRef.current === "running")
            lastTyping.current = { at: Date.now(), onlyEnter: false };
    }, []);
    useLayoutEffect(() => {
        if (activePrompt && composerInputRef.current)
            draftHoldRef.current = true;
        else if (!activePrompt)
            draftHoldRef.current = false;
        if (activePrompt && Date.now() - lastTyping.current.at < RECENT_TYPING_MS) {
            ignoredTyping.current = { until: Date.now() + IGNORED_TYPING_MS, onlyEnter: lastTyping.current.onlyEnter };
        }
        setDraftHold(draftHoldRef.current);
        // Um Esc repetido no pedido que acabou de sair não pode cancelar a execução na tela de espera.
        if (activePrompt)
            lastPromptAt.current = loginRef.current ? 0 : Infinity;
        else if (lastPromptAt.current === Infinity)
            lastPromptAt.current = Date.now();
    }, [activePrompt]);
    /** Edita a mensagem ao vivo. Retorna `true` quando Enter ou Esc encerra o rascunho. */
    const editLiveDraft = useCallback((input, key) => {
        if (key.escape) {
            composerInputRef.current = "";
            setComposerInput("");
            return true;
        }
        if (key.return) {
            const msg = composerInputRef.current.trim();
            composerInputRef.current = "";
            setComposerInput("");
            if (!msg)
                return true;
            const autopilotCmd = parseAutopilotCommand(msg);
            if (autopilotCmd) {
                lastTyping.current.onlyEnter = true;
                setAutopilotStateRef.current(autopilotCmd === "toggle" ? !autopilotEnabledRef.current : autopilotCmd === "on");
                return true;
            }
            setLastSentNote({ text: msg });
            void engine.intervene(msg).catch((error) => {
                setErrorBanner(error instanceof Error ? error.message : String(error));
            });
            return true;
        }
        if (key.backspace || key.delete) {
            composerInputRef.current = eraseLast(composerInputRef.current);
            setComposerInput(composerInputRef.current);
        }
        else if (!key.ctrl && !key.meta && !key.tab && input) {
            composerInputRef.current += input;
            setComposerInput(composerInputRef.current);
        }
        return false;
    }, [engine]);
    const handleGlobalInput = useCallback((input, key) => {
        const interrupt = key.ctrl && input === "c";
        const notifyInterrupt = () => {
            if (modeRef.current === "running")
                onInterrupt?.();
        };
        if (pendingElicitationRef.current && interrupt) {
            notifyInterrupt();
            exit();
            return;
        }
        if (!activePromptRef.current) {
            noteTyping();
        }
        else if (!interrupt && (pendingShellAuthRef.current || !(key.ctrl && input.toLowerCase() === "y"))) {
            const ignored = ignoredTyping.current;
            if (draftHoldRef.current) {
                if (editLiveDraft(input, key)) {
                    draftHoldRef.current = false;
                    setDraftHold(false);
                    ignoredTyping.current = { until: Date.now() + IGNORED_TYPING_MS, onlyEnter: false };
                }
                return;
            }
            if (Date.now() < ignored.until && (key.return || !ignored.onlyEnter)) {
                ignored.until = Date.now() + IGNORED_TYPING_MS;
                return;
            }
        }
        if (loginRef.current) {
            if (interrupt) {
                notifyInterrupt();
                exit();
            }
            else if (key.escape) {
                if (!loginRef.current.confirm && Date.now() - lastPromptAt.current < IGNORED_TYPING_MS)
                    return;
                cancelledAtLogin.current = runController.current;
                runController.current?.abort();
            }
            else if (key.return && loginRef.current.confirm) {
                // O pedido seguinte abre logo depois e não pode receber um Enter repetido.
                lastTyping.current = { at: Date.now(), onlyEnter: true };
                loginRef.current.confirm();
            }
            return;
        }
        // Segurança: ShellAuthPrompt captura todas as teclas para nunca vazar entrada no campo de senha.
        if (pendingShellAuthRef.current) {
            modalInput.current?.(input, key);
            return;
        }
        // Atalho global Ctrl+Y alterna o Piloto automático em qualquer tela (incluindo PermissionPrompt).
        // Quando há uma permissão ativa e o piloto ainda está desligado, envia `approve_autopilot` ao árbitro
        // do engine (para só ligar o piloto se o terminal vencer contra a Web Inbox e passar pela governança!).
        if (key.ctrl && input.toLowerCase() === "y") {
            if (runOptions.enableWebInbox &&
                !autopilotEnabledRef.current &&
                pendingPermissionRef.current &&
                !pendingPermissionRef.current.managedApprovalRequired &&
                !isPermissionModeBlockedByGovernance(engine.governance, "approve-all")) {
                handleResolvePermissionRef.current({ action: "approve_autopilot" });
            }
            else {
                setAutopilotStateRef.current(!autopilotEnabledRef.current);
            }
            return;
        }
        if (key.ctrl && input.toLowerCase() === "u" && onOpenUi) {
            openUiActionRef.current();
            return;
        }
        if (interrupt)
            notifyInterrupt();
        if (pendingPermissionRef.current || pendingElicitationRef.current) {
            modalInput.current?.(input, key);
            return;
        }
        if (interrupt) {
            exit();
            return;
        }
        if (key.ctrl && input === "t") {
            setMouseEnabled((prev) => !prev);
            return;
        }
        if (pendingWorktreeFinalizeRef.current || pendingUserInputRef.current || pendingGateRef.current || modelPickerOpenRef.current || historyOpenRef.current || mcpManagerOpenRef.current || inspectedAgentRef.current || errorModalOpenRef.current) {
            modalInput.current?.(input, key);
            return;
        }
        const adjustment = resumeAdjustmentRef.current;
        if (adjustment) {
            if (key.escape || (key.ctrl && (input === "n" || input === "l"))) {
                resumeAdjustmentRef.current = null;
                setResumeAdjustment(null);
                composerInputRef.current = "";
                setComposerInput("");
                if (key.escape)
                    return;
            }
            else if (key.upArrow || key.downArrow) {
                const last = adjustment.session.stages.length - 1;
                adjustment.stageIndex = Math.max(0, Math.min(last, adjustment.stageIndex + (key.downArrow ? 1 : -1)));
                setResumeAdjustment(adjustment.session.stages[adjustment.stageIndex].id);
                return;
            }
            else if (key.return) {
                const stageId = adjustment.session.stages[adjustment.stageIndex].id;
                const guidance = composerInputRef.current.trim();
                void resumeHistoricalSessionRef.current(adjustment.session, stageId, guidance)
                    .then(() => {
                    resumeAdjustmentRef.current = null;
                    setResumeAdjustment(null);
                })
                    .catch((err) => setErrorBanner(String(err)));
                return;
            }
        }
        if (modeRef.current === "compose") {
            if (key.ctrl && input === "l" && sessionStore) {
                historyOpenRef.current = true;
                setHistoryOpen(true);
                return;
            }
            if (key.ctrl && input === "k" && hasMcpManager) {
                mcpManagerOpenRef.current = true;
                setMcpManagerOpen(true);
                return;
            }
            if (key.ctrl && input === "p") {
                modelPickerOpenRef.current = true;
                setModelPickerOpen(true);
                return;
            }
            if (key.tab) {
                const total = workflowChoicesRef.current.length;
                const delta = key.shift ? -1 : 1;
                const next = (workflowChoiceIdxRef.current + delta + total) % total;
                workflowChoiceIdxRef.current = next;
                setWorkflowChoiceIdx(next);
                setComposeStageScroll(0);
                return;
            }
            if (key.upArrow) {
                setComposeStageScroll((prev) => Math.max(0, prev - 1));
                return;
            }
            if (key.downArrow) {
                setComposeStageScroll((prev) => Math.min(composeStageMaxScrollRef.current, prev + 1));
                return;
            }
            if (key.pageUp) {
                setComposeStageScroll((prev) => Math.max(0, prev - composeStagePageRef.current));
                return;
            }
            if (key.pageDown) {
                setComposeStageScroll((prev) => Math.min(composeStageMaxScrollRef.current, prev + composeStagePageRef.current));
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
                if (loadingAttachment.current) {
                    setAttachmentNote({ text: "Aguarde a leitura do anexo e pressione Enter novamente." });
                    return;
                }
                const autopilotCmd = parseAutopilotCommand(draft);
                if (autopilotCmd) {
                    taskDraftRef.current = "";
                    setTaskDraft("");
                    setAutopilotStateRef.current(autopilotCmd === "toggle" ? !autopilotEnabledRef.current : autopilotCmd === "on");
                    return;
                }
                if ((draft.toLowerCase() === "/mcp" || draft.toLowerCase() === "/mcps") && hasMcpManager) {
                    taskDraftRef.current = "";
                    setTaskDraft("");
                    mcpManagerOpenRef.current = true;
                    setMcpManagerOpen(true);
                    return;
                }
                if (draft === "/detach" || draft === "/detach all" || draft === "/attach clear") {
                    taskDraftRef.current = "";
                    setTaskDraft("");
                    if (attachmentsRef.current.length === 0) {
                        setAttachmentNote({ text: "Nenhum anexo para remover.", isError: false });
                    }
                    else if (draft === "/detach all" || draft === "/attach clear") {
                        attachmentsRef.current = [];
                        setAttachments([]);
                        setAttachmentNote({ text: "Todos os anexos removidos.", isError: false });
                    }
                    else {
                        const removed = attachmentsRef.current[attachmentsRef.current.length - 1];
                        const next = attachmentsRef.current.slice(0, -1);
                        attachmentsRef.current = next;
                        setAttachments(next);
                        setAttachmentNote({ text: `Anexo removido: ${removed.displayName}`, isError: false });
                    }
                    return;
                }
                if (draft === "/attach" || draft.startsWith("/attach ")) {
                    const spec = draft.slice("/attach".length).trim();
                    taskDraftRef.current = "";
                    setTaskDraft("");
                    if (!spec) {
                        setAttachmentNote({ text: "Use /attach <caminho[:inicio-fim]>", isError: true });
                        return;
                    }
                    if (attachmentsRef.current.length >= MAX_ATTACHMENTS_PER_RUN) {
                        setAttachmentNote({
                            text: `Limite máximo de ${MAX_ATTACHMENTS_PER_RUN} anexos atingido.`,
                            isError: true,
                        });
                        return;
                    }
                    loadingAttachment.current = true;
                    void resolveRunAttachment(spec, runOptions.workingDirectory)
                        .then((att) => {
                        const next = [...attachmentsRef.current, att];
                        checkAttachmentLimits(next);
                        attachmentsRef.current = next;
                        setAttachments(next);
                        setAttachmentNote({ text: `Anexado: ${att.displayName}`, isError: false });
                    })
                        .catch((err) => {
                        setAttachmentNote({
                            text: err instanceof Error ? err.message : String(err),
                            isError: true,
                        });
                    })
                        .finally(() => { loadingAttachment.current = false; });
                    return;
                }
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
                taskDraftRef.current += input.replace(/[\p{Cc}\p{Cf}]/gu, " ");
                setTaskDraft(taskDraftRef.current);
            }
            return;
        }
        // Shared navigation shortcuts in running & finished modes
        if (key.ctrl && input === "e" && errorDetailRef.current) {
            errorModalOpenRef.current = !errorModalOpenRef.current;
            setErrorModalOpen(errorModalOpenRef.current);
            return;
        }
        if (key.ctrl && input === "d") {
            setShowDetails((prev) => !prev);
            return;
        }
        if (key.ctrl && input === "o") {
            const rows = feedRowsRef.current;
            const selected = rows.find((r) => r.id === selectedRowIdRef.current);
            if (selected && (selected.kind === "tool" || selected.kind === "tool_detail")) {
                openAgentModalForStageKey(selected.stageKey, "actions", selected.toolCallId);
                return;
            }
            if (selected && (selected.kind === "stage" || selected.kind === "stage_summary" || selected.kind === "live_tool")) {
                openAgentModalForStageKey(selected.stageKey, "overview");
                return;
            }
            const latestStageRow = [...rows].reverse().find((r) => r.kind === "stage");
            if (latestStageRow) {
                openAgentModalForStageKey(latestStageRow.stageKey, "overview");
            }
            return;
        }
        if (key.tab && artifactsCountRef.current > 0) {
            const nextTab = activeTabRef.current === "feed" ? "artifacts" : "feed";
            activeTabRef.current = nextTab;
            setActiveTab(nextTab);
            setScrollOffset(0);
            return;
        }
        // Feed selection & scrolling
        if (activeTabRef.current === "feed") {
            if (key.upArrow || key.downArrow) {
                const rows = feedRowsRef.current;
                const selectableIndices = [];
                rows.forEach((r, idx) => {
                    if (r.selectable)
                        selectableIndices.push(idx);
                });
                if (selectableIndices.length > 0) {
                    const curSelPos = selectableIndices.findIndex((idx) => rows[idx].id === selectedRowIdRef.current);
                    let nextSelPos;
                    if (curSelPos === -1) {
                        nextSelPos = key.upArrow ? selectableIndices.length - 1 : 0;
                    }
                    else {
                        nextSelPos = Math.max(0, Math.min(selectableIndices.length - 1, curSelPos + (key.downArrow ? 1 : -1)));
                    }
                    const targetRowIdx = selectableIndices[nextSelPos];
                    const targetId = rows[targetRowIdx].id;
                    selectedRowIdRef.current = targetId;
                    setSelectedRowId(targetId);
                    ensureRowVisible(targetRowIdx, rows.length);
                    return;
                }
                setScrollOffset((prev) => Math.max(0, Math.min(maxOffsetRef.current, prev + (key.upArrow ? 1 : -1))));
                return;
            }
            if (key.pageUp || key.pageDown) {
                setScrollOffset((prev) => Math.max(0, Math.min(maxOffsetRef.current, prev + (key.pageUp ? 6 : -6))));
                return;
            }
            if ((key.rightArrow || key.leftArrow) && composerInputRef.current.length === 0) {
                const rows = feedRowsRef.current;
                const selected = rows.find((r) => r.id === selectedRowIdRef.current);
                if (!selected) {
                    const lastStage = [...rows].reverse().find((r) => r.kind === "stage");
                    if (lastStage && key.rightArrow) {
                        selectedRowIdRef.current = lastStage.id;
                        setSelectedRowId(lastStage.id);
                        toggleStageExpanded(lastStage.stageKey, true);
                    }
                    return;
                }
                if (selected.kind === "stage") {
                    toggleStageExpanded(selected.stageKey, key.rightArrow);
                    return;
                }
                if (selected.kind === "tool") {
                    if (key.rightArrow) {
                        setExpandedTools((prev) => new Set(prev).add(selected.id));
                    }
                    else if (expandedToolsRef.current.has(selected.id)) {
                        setExpandedTools((prev) => {
                            const next = new Set(prev);
                            next.delete(selected.id);
                            return next;
                        });
                    }
                    else {
                        toggleStageExpanded(selected.stageKey, false);
                        const parentId = `stage:${selected.stageKey}`;
                        selectedRowIdRef.current = parentId;
                        setSelectedRowId(parentId);
                    }
                    return;
                }
            }
        }
        else if (key.upArrow || key.downArrow || key.pageUp || key.pageDown) {
            const amount = key.pageUp || key.pageDown ? 6 : 1;
            const increase = key.downArrow || key.pageDown;
            setScrollOffset((prev) => Math.max(0, Math.min(maxOffsetRef.current, prev + (increase ? amount : -amount))));
            return;
        }
        if (modeRef.current === "finished") {
            if (key.return && composerInputRef.current.trim().length === 0 && activeTabRef.current === "feed") {
                const rows = feedRowsRef.current;
                const selected = rows.find((r) => r.id === selectedRowIdRef.current) ??
                    [...rows].reverse().find((r) => r.kind === "stage");
                if (selected?.kind === "stage") {
                    selectedRowIdRef.current = selected.id;
                    setSelectedRowId(selected.id);
                    toggleStageExpanded(selected.stageKey);
                }
                else if (selected?.kind === "tool") {
                    toggleToolExpanded(selected.id);
                }
                return;
            }
            if (!interactiveLoop)
                return;
            if (key.ctrl && input === "l" && sessionStore) {
                historyOpenRef.current = true;
                setHistoryOpen(true);
                return;
            }
            if (key.ctrl && input === "k" && hasMcpManager) {
                mcpManagerOpenRef.current = true;
                setMcpManagerOpen(true);
                return;
            }
            if (!adjustment && sessionStore && key.ctrl && (input === "r" || input === "a") && !composerInputRef.current) {
                const adjust = input === "a";
                void (async () => {
                    const runId = currentRunIdRef.current;
                    const session = viewingHistorySessionRef.current ?? (runId ? await sessionStore.get(runId) : undefined);
                    if (modeRef.current !== "finished" || runId !== currentRunIdRef.current || historyOpenRef.current)
                        return;
                    if (!session?.stages.length)
                        throw new Error("Sessão indisponível para retomada. Abra o histórico com Ctrl+L.");
                    if (adjust) {
                        const point = computeResumePoint(session);
                        const stageIndex = Math.max(0, session.stages.findIndex((stage) => stage.id === point?.fromStage));
                        resumeAdjustmentRef.current = { session, stageIndex };
                        setResumeAdjustment(session.stages[stageIndex].id);
                    }
                    else
                        await resumeHistoricalSessionRef.current(session);
                })().catch((err) => setErrorBanner(err instanceof Error ? err.message : String(err)));
                return;
            }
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
                    const autopilotCmd = parseAutopilotCommand(nextTask);
                    if (autopilotCmd) {
                        setAutopilotStateRef.current(autopilotCmd === "toggle" ? !autopilotEnabledRef.current : autopilotCmd === "on");
                        return;
                    }
                    const selected = workflowChoicesRef.current[workflowChoiceIdxRef.current];
                    attachmentsRef.current = [];
                    setAttachments([]);
                    setAttachmentNote(null);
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
                viewingHistorySessionRef.current = null;
                setViewingHistorySession(null);
                taskDraftRef.current = composerInputRef.current;
                setTaskDraft(taskDraftRef.current);
                setActiveTask("");
                attachmentsRef.current = [];
                setAttachments([]);
                setAttachmentNote(null);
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
        if (key.return && !composerInputRef.current.trim()) {
            if (activeTabRef.current !== "feed")
                return;
            const rows = feedRowsRef.current;
            const selected = rows.find((r) => r.id === selectedRowIdRef.current) ??
                [...rows].reverse().find((r) => r.kind === "stage");
            if (selected?.kind === "stage") {
                selectedRowIdRef.current = selected.id;
                setSelectedRowId(selected.id);
                toggleStageExpanded(selected.stageKey);
            }
            else if (selected?.kind === "tool") {
                toggleToolExpanded(selected.id);
            }
            return;
        }
        editLiveDraft(input, key);
    }, [
        editLiveDraft,
        noteTyping,
        ensureRowVisible,
        exit,
        interactiveLoop,
        onInterrupt,
        openAgentModalForStageKey,
        sessionStore,
        toggleStageExpanded,
        toggleToolExpanded,
    ]);
    const mouseInput = useMemo(() => createMouseInput(handleGlobalInput, handleMouseEvent), [handleGlobalInput, handleMouseEvent]);
    useEffect(() => mouseInput.dispose, [mouseInput]);
    const handleRawInput = useCallback((input, key) => {
        // O Esc sozinho chega ao tratador com atraso; o momento da digitação é este.
        if (key.escape && !activePromptRef.current)
            noteTyping();
        // Vários Ctrl+C lidos de uma vez, comuns com a máquina ocupada, chegam ao Ink como texto.
        if (/^\x03+$/.test(input))
            mouseInput.handle("c", { ...key, ctrl: true });
        else
            mouseInput.handle(input, key);
    }, [mouseInput, noteTyping]);
    useInput(handleRawInput);
    // Ink 5 discards End in useInput, so read just that key before normalization.
    const { internal_eventEmitter } = useStdin();
    useEffect(() => {
        const onEnd = (data) => {
            if (/^\x1b(?:\[F|OF|\[[48]~)$/.test(data) && !modalInput.current &&
                modeRef.current !== "compose" && activeTabRef.current === "feed") {
                setScrollOffset(0);
            }
        };
        internal_eventEmitter.on("input", onEnd);
        return () => { internal_eventEmitter.off("input", onEnd); };
    }, [internal_eventEmitter]);
    useEffect(() => {
        const resolveStageKey = (callPath, stageId, attempt) => {
            const base = callPath ?? (stageId !== undefined && attempt !== undefined ? `${stageId}#${attempt}` : undefined);
            if (base && stageKeyByBaseRef.current.has(base))
                return stageKeyByBaseRef.current.get(base);
            if (callPath)
                return callPath;
            return stageId ? latestStageKeyByIdRef.current[stageId] : undefined;
        };
        const unsubscribe = engine.subscribe((event) => {
            switch (event.type) {
                case "workflow.started":
                    currentRunIdRef.current = event.runId;
                    countedRuns.current.add(event.runId);
                    seenUsage.current = new Set(event.usageKeys);
                    setProjectContextSources(event.projectContextSources ?? []);
                    activeAgentKeys.current.clear();
                    activeStageKeys.current.clear();
                    setWorkflowId(event.workflowId);
                    setWorkflowName(event.workflowName);
                    setComplexity(event.complexity);
                    setLiveBudget(event.budget);
                    setWorktreeBranch(event.worktree?.branch);
                    setStatus("running");
                    stageTitlesRef.current = Object.fromEntries(event.stages.map((s) => [s.id, s.title]));
                    stageGatesRef.current = Object.fromEntries(event.stages.map((s) => [s.id, s.gate]));
                    if (event.resumedInPlace) {
                        resumeCountRef.current = event.resumeCount ?? (resumeCountRef.current + 1);
                        const fromIdx = Math.max(0, event.stages.findIndex((s) => s.id === event.fromStage));
                        setStages((prev) => event.stages.map((s, idx) => {
                            const existing = prev.find((p) => p.id === s.id);
                            if (idx < fromIdx) {
                                return {
                                    ...(existing ?? s),
                                    ...s,
                                    status: event.initialStageStatuses?.[s.id] ?? existing?.status ?? "skipped",
                                };
                            }
                            return { ...s, status: "pending" };
                        }));
                        const fromTitle = event.fromStage ? (stageTitlesRef.current[event.fromStage] ?? event.fromStage) : event.stages[0]?.title ?? "";
                        pushTimelineEvent("info", "retomada", `Retomando em "${fromTitle}" (#${resumeCountRef.current})${event.resumeFeedback ? ` — ${event.resumeFeedback}` : ""}`);
                    }
                    else {
                        stageKeyByBaseRef.current.clear();
                        stageRunKeysRef.current.clear();
                        resumeCountRef.current = 0;
                        setRunUsage(createEmptyUsageMetrics());
                        setStages(event.stages.map((s) => ({
                            ...s,
                            status: "pending",
                        })));
                        if (event.projectContextSources && event.projectContextSources.length > 0) {
                            const names = event.projectContextSources
                                .map((s) => `${s.relativePath}${s.truncated ? " (truncado)" : ""}`)
                                .join(", ");
                            pushTimelineEvent("info", "contexto", names, "projeto");
                        }
                    }
                    break;
                case "stage.started": {
                    const startedAtMs = Date.now();
                    const isChild = Boolean(event.parentStageKey);
                    const baseStageKey = event.callPath ?? `${event.stageId}#${event.attempt}`;
                    const stageKey = uniqueStageKey(baseStageKey, stageRunKeysRef.current, resumeCountRef.current);
                    stageRunKeysRef.current.add(stageKey);
                    stageKeyByBaseRef.current.set(baseStageKey, stageKey);
                    const bufferKey = event.callPath ?? event.stageId;
                    if (!isChild) {
                        latestStageKeyByIdRef.current[event.stageId] = stageKey;
                    }
                    activeStageKeys.current.set(bufferKey, stageKey);
                    if ((event.stageKind ?? "agent") === "agent")
                        activeAgentKeys.current.add(stageKey);
                    const bufferedSkills = pendingStageSkillsRef.current[bufferKey] ?? [];
                    delete pendingStageSkillsRef.current[bufferKey];
                    if (event.stageKind !== "workflow") {
                        setActiveAgent(event.agentId);
                        setActiveStageModel(event.model);
                        setActiveEffort(event.reasoningEffort);
                        setStreamingText("");
                    }
                    if (!isChild) {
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
                    }
                    const record = createStageRunRecord({
                        key: stageKey,
                        stageId: event.stageId,
                        stageTitle: event.stageTitle,
                        stageKind: event.stageKind,
                        agentId: event.agentId,
                        attempt: event.attempt,
                        gate: event.gate ?? (isChild ? "none" : stageGatesRef.current[event.stageId] ?? "none"),
                        model: event.model,
                        reasoningEffort: event.reasoningEffort,
                        requiredSkills: event.requiredSkills,
                        optionalSkills: event.optionalSkills,
                        customTools: event.customTools,
                        mcpServers: event.mcpServers,
                        startedAtMs,
                    });
                    record.loadedSkills = bufferedSkills;
                    if (!isChild && inspectedAgentRef.current?.stageKey === `${event.stageId}#0`) {
                        openAgentModalForStageKey(stageKey, inspectedAgentRef.current.tab);
                    }
                    setStageRuns((prev) => ({ ...prev, [stageKey]: record }));
                    const tlId = `tl-${++entryCounterRef.current}`;
                    setTimeline((prev) => appendTimelineItem(prev, { kind: "stage", id: tlId, stageKey }));
                    break;
                }
                case "resource.loaded": {
                    const r = event.resource;
                    if (r.kind === "agent") {
                        setLoadedAgents((prev) => (prev.includes(r.id) ? prev : [...prev, r.id]));
                    }
                    else if (r.kind === "skill") {
                        setLoadedSkills((prev) => (prev.includes(r.id) ? prev : [...prev, r.id]));
                        const lookupKey = event.callPath ?? r.callPath ?? r.stageId;
                        const stageKey = activeStageKeys.current.get(lookupKey);
                        const skillEntry = { id: r.id, trigger: r.trigger, fromCache: r.fromCache };
                        if (stageKey) {
                            setStageRuns((prev) => {
                                const current = prev[stageKey];
                                if (!current || current.loadedSkills.some((s) => s.id === r.id))
                                    return prev;
                                return {
                                    ...prev,
                                    [stageKey]: {
                                        ...current,
                                        loadedSkills: [...current.loadedSkills, skillEntry],
                                    },
                                };
                            });
                        }
                        else {
                            const list = pendingStageSkillsRef.current[lookupKey] ?? [];
                            if (!list.some((s) => s.id === r.id)) {
                                list.push(skillEntry);
                                pendingStageSkillsRef.current[lookupKey] = list;
                            }
                        }
                    }
                    break;
                }
                case "agent.delta": {
                    // Oculta o painel de streaming global quando múltiplos branches paralelos correm juntos,
                    // evitando embaralhar texto de sessões simultâneas.
                    const runningAgents = activeAgentKeys.current.size;
                    if (runningAgents > 1) {
                        setStreamingText("");
                    }
                    else {
                        setStreamingText((prev) => (prev + event.content).slice(-500));
                    }
                    break;
                }
                case "agent.message": {
                    setStreamingText("");
                    const stageKey = resolveStageKey(event.callPath, event.stageId);
                    const summary = summarizeMessageText(event.content);
                    if (stageKey && summary) {
                        setStageRuns((prev) => {
                            const current = prev[stageKey];
                            if (!current)
                                return prev;
                            return {
                                ...prev,
                                [stageKey]: {
                                    ...current,
                                    lastCompletedToolId: null,
                                    outputSummary: summary,
                                },
                            };
                        });
                    }
                    break;
                }
                case "tool.started": {
                    const stageKey = resolveStageKey(event.callPath, event.stageId);
                    if (!stageKey)
                        break;
                    setStageRuns((prev) => {
                        const current = prev[stageKey];
                        if (!current)
                            return prev;
                        const nextTool = {
                            toolCallId: event.toolCallId,
                            stageKey,
                            stageId: event.stageId,
                            agentId: event.agentId,
                            toolName: event.toolName,
                            toolTitle: event.toolTitle,
                            args: event.args,
                            argsSummary: event.argsSummary,
                            displayCommand: event.displayCommand,
                            readOnly: event.readOnly,
                            mcpServer: event.mcpServer,
                            status: "running",
                            startedAtMs: Date.now(),
                        };
                        const existingIdx = current.tools.findIndex((t) => t.toolCallId === event.toolCallId);
                        if (existingIdx >= 0)
                            return prev;
                        const tools = [...current.tools, nextTool];
                        return {
                            ...prev,
                            [stageKey]: withToolHistory(current, tools),
                        };
                    });
                    break;
                }
                case "tool.completed": {
                    const stageKey = resolveStageKey(event.callPath, event.stageId);
                    if (!stageKey)
                        break;
                    setStageRuns((prev) => {
                        const current = prev[stageKey];
                        if (!current)
                            return prev;
                        const now = Date.now();
                        const existingIdx = current.tools.findIndex((t) => t.toolCallId === event.toolCallId);
                        if (existingIdx >= 0 && current.tools[existingIdx]?.status !== "running")
                            return prev;
                        const tools = existingIdx >= 0
                            ? current.tools.map((t, idx) => idx === existingIdx
                                ? {
                                    ...t,
                                    status: event.success ? "ok" : "error",
                                    durationMs: event.durationMs ?? Math.max(0, now - t.startedAtMs),
                                    resultSummary: event.resultSummary ?? t.resultSummary,
                                    detailedOutput: event.detailedOutput ?? t.detailedOutput,
                                    fileEdits: event.fileEdits ?? t.fileEdits,
                                    error: event.error,
                                }
                                : t)
                            : [
                                ...current.tools,
                                {
                                    toolCallId: event.toolCallId,
                                    stageKey,
                                    stageId: event.stageId,
                                    agentId: event.agentId,
                                    toolName: event.toolName,
                                    status: event.success ? "ok" : "error",
                                    startedAtMs: now,
                                    durationMs: event.durationMs,
                                    resultSummary: event.resultSummary,
                                    detailedOutput: event.detailedOutput,
                                    fileEdits: event.fileEdits,
                                    error: event.error,
                                },
                            ];
                        return {
                            ...prev,
                            [stageKey]: withToolHistory({ ...current, lastCompletedToolId: event.toolCallId }, tools),
                        };
                    });
                    break;
                }
                case "context.updated": {
                    const stageKey = resolveStageKey(event.callPath, event.stageId);
                    if (!stageKey)
                        break;
                    setStageRuns((prev) => {
                        const current = prev[stageKey];
                        if (!current || event.agentId !== current.agentId)
                            return prev;
                        return {
                            ...prev,
                            [stageKey]: {
                                ...current,
                                contextWindow: {
                                    currentTokens: event.currentTokens,
                                    tokenLimit: event.tokenLimit,
                                    systemTokens: event.systemTokens,
                                    toolDefinitionsTokens: event.toolDefinitionsTokens,
                                    conversationTokens: event.conversationTokens,
                                    messagesLength: event.messagesLength,
                                    compactions: current.compactions ?? 0,
                                    estimated: false,
                                },
                            },
                        };
                    });
                    break;
                }
                case "context.compacted": {
                    const stageKey = resolveStageKey(event.callPath, event.stageId);
                    if (!stageKey)
                        break;
                    setStageRuns((prev) => {
                        const current = prev[stageKey];
                        if (!current || event.agentId !== current.agentId)
                            return prev;
                        const prevCtx = current.contextWindow;
                        const nextCompactions = (current.compactions ?? 0) + 1;
                        const nextLimit = prevCtx?.tokenLimit ?? event.tokenLimit ?? 0;
                        if (!event.success)
                            return prev;
                        const nextTokens = event.currentTokens ?? prevCtx?.currentTokens;
                        return {
                            ...prev,
                            [stageKey]: {
                                ...current,
                                compactions: nextCompactions,
                                contextWindow: nextLimit > 0 && nextTokens !== undefined
                                    ? {
                                        ...prevCtx,
                                        currentTokens: nextTokens,
                                        tokenLimit: nextLimit,
                                        systemTokens: event.systemTokens ?? prevCtx?.systemTokens,
                                        conversationTokens: event.conversationTokens ?? prevCtx?.conversationTokens,
                                        compactions: nextCompactions,
                                        estimated: false,
                                    }
                                    : prevCtx,
                            },
                        };
                    });
                    break;
                }
                case "skill.invoked": {
                    setLoadedSkills((prev) => prev.includes(event.skillName) ? prev : [...prev, event.skillName]);
                    const stageKey = resolveStageKey(event.callPath, event.stageId);
                    if (stageKey) {
                        setStageRuns((prev) => {
                            const current = prev[stageKey];
                            if (!current || current.invokedSkills.includes(event.skillName))
                                return prev;
                            return {
                                ...prev,
                                [stageKey]: {
                                    ...current,
                                    invokedSkills: [...current.invokedSkills, event.skillName],
                                },
                            };
                        });
                    }
                    break;
                }
                case "subagent.started": {
                    const stageKey = resolveStageKey(event.callPath, event.stageId);
                    if (!stageKey)
                        break;
                    setStageRuns((prev) => {
                        const current = prev[stageKey];
                        if (!current)
                            return prev;
                        return {
                            ...prev,
                            [stageKey]: {
                                ...current,
                                subagents: [
                                    ...current.subagents,
                                    { toolCallId: event.toolCallId, name: event.agentName, displayName: event.displayName, status: "running" },
                                ],
                            },
                        };
                    });
                    break;
                }
                case "subagent.completed": {
                    const stageKey = resolveStageKey(event.callPath, event.stageId);
                    if (!stageKey)
                        break;
                    setStageRuns((prev) => {
                        const current = prev[stageKey];
                        if (!current)
                            return prev;
                        const index = current.subagents.findIndex((sub) => sub.status === "running" && (event.toolCallId ? sub.toolCallId === event.toolCallId : sub.name === event.agentName));
                        return {
                            ...prev,
                            [stageKey]: {
                                ...current,
                                subagents: current.subagents.map((s, i) => i === index
                                    ? { ...s, status: event.success ? "ok" : "error" }
                                    : s),
                            },
                        };
                    });
                    break;
                }
                case "gate.requested": {
                    const rootId = event.rootStageId ?? event.request.rootStageId ?? event.request.stageId;
                    setStatus("awaiting_approval");
                    setStages((prev) => prev.map((s) => s.id === rootId ? { ...s, status: "awaiting_approval" } : s));
                    if (event.request.kind !== "optional_stage") {
                        const stageKey = resolveStageKey(event.callPath ?? event.request.callPath, event.request.stageId);
                        if (stageKey) {
                            setStageRuns((prev) => {
                                const current = prev[stageKey];
                                if (!current)
                                    return prev;
                                return { ...prev, [stageKey]: { ...current, status: "awaiting_approval" } };
                            });
                        }
                    }
                    break;
                }
                case "gate.resolved": {
                    activeGateEntryRef.current?.cleanup?.();
                    activeGateEntryRef.current = null;
                    setPendingGate(null);
                    activeUserInputEntryRef.current?.cleanup?.();
                    activeUserInputEntryRef.current?.resolve({ answer: "", wasFreeform: true, cancelled: true });
                    activeUserInputEntryRef.current = null;
                    while (userInputQueueRef.current.length > 0) {
                        const queued = userInputQueueRef.current.shift();
                        queued.cleanup?.();
                        queued.resolve({ answer: "", wasFreeform: true, cancelled: true });
                    }
                    setPendingUserInput(null);
                    activeElicitationEntryRef.current?.cleanup?.();
                    activeElicitationEntryRef.current?.resolve({ action: "cancel" });
                    activeElicitationEntryRef.current = null;
                    while (elicitationQueueRef.current.length > 0) {
                        const queued = elicitationQueueRef.current.shift();
                        queued.cleanup?.();
                        queued.resolve({ action: "cancel" });
                    }
                    setPendingElicitation(null);
                    setStatus("running");
                    const isOptional = event.kind === "optional_stage";
                    const rootId = event.rootStageId ?? event.stageId;
                    setStages((prev) => prev.map((s) => s.id === rootId && s.status === "awaiting_approval"
                        ? { ...s, status: isOptional && !event.parentStageKey ? "pending" : "running" }
                        : s));
                    if (!isOptional) {
                        const stageKey = resolveStageKey(event.callPath, event.stageId);
                        if (stageKey) {
                            setStageRuns((prev) => {
                                const current = prev[stageKey];
                                if (current?.status !== "awaiting_approval")
                                    return prev;
                                return { ...prev, [stageKey]: { ...current, status: "running" } };
                            });
                        }
                    }
                    const stageTitle = (event.callPath ? undefined : stageTitlesRef.current[event.stageId]) ?? event.stageId;
                    const actionLabel = isOptional
                        ? optionalDecisionLabels[event.decision.action]
                        : decisionLabels[event.decision.action];
                    pushTimelineEvent("decision", isOptional ? "opcional" : "aprovação", `${stageTitle}: ${actionLabel}${event.decision.feedback ? ` (${event.decision.feedback})` : ""}`);
                    break;
                }
                case "human.intervention": {
                    const delivery = event.delivery ?? "queued";
                    pushTimelineEvent("intervention", "você", event.message, delivery === "immediate" ? "ao vivo" : "enfileirado");
                    setLastSentNote({ text: event.message, delivery });
                    break;
                }
                case "usage.recorded": {
                    if (event.usageId) {
                        const id = JSON.stringify([event.sourceSessionId || null, event.usageId]);
                        if (seenUsage.current.has(id))
                            break;
                        seenUsage.current.add(id);
                    }
                    setSessionUsage((prev) => accumulateUsage(prev, event));
                    setRunUsage((prev) => accumulateUsage(prev, event));
                    const stageKey = resolveStageKey(event.callPath, event.stageId);
                    if (stageKey) {
                        setStageRuns((prev) => {
                            const current = prev[stageKey];
                            if (!current)
                                return prev;
                            const nextUsage = accumulateUsage(current.usage, event);
                            return {
                                ...prev,
                                [stageKey]: {
                                    ...current,
                                    model: event.agentId === current.agentId ? event.model ?? current.model : current.model,
                                    usage: nextUsage,
                                    lastInputTokens: event.agentId === current.agentId && event.inputTokens > 0
                                        ? event.inputTokens : current.lastInputTokens,
                                },
                            };
                        });
                    }
                    break;
                }
                case "artifact.saved": {
                    if (event.source === "preloaded") {
                        const content = event.content;
                        if (content) {
                            setArtifacts((prev) => [...prev, {
                                    stageId: `preloaded:${event.key}`,
                                    stageTitle: event.key,
                                    agentId: "pré-carregado",
                                    attempt: 0,
                                    paths: event.relativePath ? [event.relativePath] : [],
                                    content,
                                }]);
                        }
                        pushTimelineEvent("info", "artefato", `${event.key}${event.relativePath ? ` (${event.relativePath})` : ""}`, "pré-carregado");
                    }
                    break;
                }
                case "user_input.resolved": {
                    const stageTitle = (event.callPath ? undefined : stageTitlesRef.current[event.stageId]) ?? event.stageId;
                    pushTimelineEvent("decision", "pergunta", `${stageTitle}: ${event.record.question} → ${event.record.answer}`);
                    break;
                }
                case "permission.resolved": {
                    const id = `ev-${++entryCounterRef.current}`;
                    setTimeline((prev) => appendTimelineItem(prev, { kind: "permission", id, record: event.record }));
                    break;
                }
                case "runtime.warning": {
                    pushTimelineEvent("info", "aviso", event.message, event.code);
                    break;
                }
                case "worktree.checkpoint": {
                    pushTimelineEvent("info", "checkpoint", `${event.checkpoint.stageId} (${event.checkpoint.filesChanged} arq, +${event.checkpoint.insertions} -${event.checkpoint.deletions})`, event.headCommit.slice(0, 8));
                    break;
                }
                case "worktree.reverted": {
                    pushTimelineEvent("decision", "reversão", `${event.stageId} → ${event.targetCommit.slice(0, 8)}`);
                    break;
                }
                case "worktree.finalized": {
                    const actionLabel = event.action === "apply"
                        ? "aplicada"
                        : event.action === "discard"
                            ? "descartada"
                            : "mantida";
                    pushTimelineEvent("decision", "worktree", `Worktree ${actionLabel}`, event.reason);
                    break;
                }
                case "stage.completed": {
                    if (event.result.verdict)
                        setLastVerdict(`${event.result.verdict}${event.result.verdictTarget ? ` → ${event.result.verdictTarget}` : ""}`);
                    if (/^## Resumo do Diff\r?\nVCS: NO_VCS\s*$/m.test(event.result.output))
                        pushTimelineEvent("info", "diff", "Diff dispensado · projeto sem Git.");
                    const isChild = Boolean(event.parentStageKey ?? event.result.parentStageKey);
                    const nextStatus = event.result.status === "passed"
                        ? event.result.gateAction === "revise" ? "skipped" : "completed"
                        : event.result.status === "blocked"
                            ? "blocked"
                            : event.result.status === "skipped"
                                ? "skipped"
                                : "failed";
                    if (!isChild) {
                        setStages((prev) => prev.map((s) => s.id === event.result.stageId
                            ? {
                                ...s,
                                status: event.transition?.statuses[s.id] ?? nextStatus,
                                durationMs: event.result.durationMs,
                                attempt: event.result.attempt,
                            }
                            : event.transition ? { ...s, status: event.transition.statuses[s.id] ?? s.status } : s));
                    }
                    if (event.result.attempt === 0 && nextStatus === "skipped") {
                        if (!isChild)
                            pushTimelineEvent("info", event.result.stageId, event.result.output);
                        break;
                    }
                    const baseStageKey = event.callPath ?? event.result.callPath ?? `${event.result.stageId}#${event.result.attempt}`;
                    const stageKey = resolveStageKey(event.callPath ?? event.result.callPath, event.result.stageId, event.result.attempt) ?? baseStageKey;
                    const lookupKey = event.callPath ?? event.result.callPath ?? event.result.stageId;
                    if (activeStageKeys.current.get(lookupKey) === stageKey) {
                        activeStageKeys.current.delete(lookupKey);
                        activeAgentKeys.current.delete(stageKey);
                    }
                    setStageRuns((prev) => {
                        const current = prev[stageKey];
                        if (!current)
                            return prev;
                        return {
                            ...prev,
                            [stageKey]: {
                                ...current,
                                status: nextStatus,
                                durationMs: event.result.durationMs,
                                invokedSkills: Array.from(new Set([...current.invokedSkills, ...event.result.invokedSkills])),
                                output: event.result.output,
                                outputSummary: summarizeMessageText(event.result.output) || current.outputSummary,
                                ...(event.result.verdict ? { verdict: event.result.verdict, verdictTarget: event.result.verdictTarget } : {}),
                                producedArtifacts: event.result.producedArtifacts ?? current.producedArtifacts,
                                error: event.result.error,
                            },
                        };
                    });
                    if (!isChild) {
                        if (event.result.error) {
                            setErrorBanner(event.result.error, {
                                kind: nextStatus === "blocked" ? "blocked" : "error",
                                reason: event.result.error,
                                stageId: event.result.stageId,
                                callPath: event.callPath ?? event.result.callPath,
                            });
                        }
                        else {
                            setErrorBanner(null, null);
                        }
                        const contents = Object.entries(event.result.artifactContents ?? {});
                        const content = contents.length
                            ? contents.map(([key, text]) => contents.length > 1 ? `## ${key}\n${text}` : text).join("\n\n")
                            : event.result.stageKind === "script" || event.result.stageKind === "workflow"
                                ? ""
                                : event.result.output;
                        if (content.trim() && nextStatus === "completed") {
                            const stageTitle = stageTitlesRef.current[event.result.stageId] ?? event.result.stageId;
                            const artifactPaths = event.result.producedArtifacts
                                ?.map((a) => a.relativePath ?? a.path)
                                .filter((p) => Boolean(p));
                            setArtifacts((prev) => [
                                ...prev.filter((a) => a.stageId !== event.result.stageId &&
                                    !contents.some(([key]) => a.stageId === `preloaded:${key}`)),
                                {
                                    stageId: event.result.stageId,
                                    stageTitle,
                                    agentId: event.result.agentId,
                                    attempt: event.result.attempt,
                                    content,
                                    ...(artifactPaths && artifactPaths.length > 0 ? { paths: artifactPaths } : {}),
                                },
                            ]);
                        }
                    }
                    break;
                }
                case "workflow.completed":
                    setStatus(event.state.status);
                    if (event.state.status === "blocked") {
                        const reason = event.state.blocker?.reason ||
                            event.state.stopReason ||
                            "Workflow bloqueado aguardando desbloqueio.";
                        setErrorBanner(reason, {
                            kind: "blocked",
                            reason,
                            actionRequired: event.state.blocker?.actionRequired,
                            stageId: event.state.blocker?.stageId,
                            callPath: event.state.blocker?.callPath,
                            diagnosticPaths: event.state.blocker?.diagnosticPaths,
                        });
                    }
                    else if (event.state.status === "failed" || event.state.status === "aborted") {
                        const last = event.state.stageResults.at(-1);
                        const reason = event.state.stopReason ||
                            last?.error ||
                            (last?.status === "failed" && last.output) ||
                            "Execução interrompida. Consulte a última etapa no histórico.";
                        setErrorBanner(reason, {
                            kind: "error",
                            reason,
                            stageId: last?.stageId,
                            callPath: last?.callPath,
                        });
                    }
                    else {
                        setErrorBanner(null, null);
                    }
                    setStages((prev) => prev.map((stage) => ({
                        ...stage,
                        status: event.state.stageStatuses[stage.id] ?? stage.status,
                    })));
                    setActiveAgent(undefined);
                    setStreamingText("");
                    pushTimelineEvent(event.state.status === "completed" ? "decision" : event.state.status === "blocked" ? "info" : "error", "workflow", `Finalizado com status: ${statusLabels[event.state.status]}`);
                    break;
            }
        });
        if (hasInitialTask && !initialStartedRef.current) {
            initialStartedRef.current = true;
            const start = (session) => {
                if (unmounted.current)
                    return;
                if (session)
                    openHistoricalSession(session);
                startWorkflowRunRef.current(runOptions.task, runOptions.workflowId);
            };
            if (runOptions.continueRunId && sessionStore) {
                void sessionStore.get(runOptions.continueRunId).then(start, () => start());
            }
            else
                start();
        }
        return () => {
            unsubscribe();
        };
    }, [engine, hasInitialTask, openAgentModalForStageKey, openHistoricalSession, pushTimelineEvent, runOptions.task, runOptions.workflowId, runOptions.continueRunId, sessionStore]);
    const handleResolveGate = (decision) => {
        const active = activeGateEntryRef.current;
        if (!active || active.request !== pendingGateRef.current)
            return;
        activeGateEntryRef.current = null;
        active.cleanup?.();
        setPendingGate(null);
        active.resolve(decision);
    };
    const handleResolveUserInput = (response) => {
        const active = activeUserInputEntryRef.current;
        if (!active || active.request.id !== pendingUserInputRef.current?.id)
            return;
        activeUserInputEntryRef.current = null;
        active?.cleanup?.();
        const next = userInputQueueRef.current.shift() ?? null;
        activeUserInputEntryRef.current = next;
        setPendingUserInput(next?.request ?? null);
        active?.resolve(response);
    };
    const handleResolveElicitation = (response) => {
        const active = activeElicitationEntryRef.current;
        if (!active || active.request.id !== pendingElicitationRef.current?.id)
            return;
        activeElicitationEntryRef.current = null;
        active?.cleanup?.();
        const next = elicitationQueueRef.current.shift() ?? null;
        activeElicitationEntryRef.current = next;
        setPendingElicitation(next?.request ?? null);
        active?.resolve(response);
    };
    const handleResolvePermission = (response) => {
        const active = activePermissionEntryRef.current;
        if (!active || active.request !== pendingPermissionRef.current)
            return;
        activePermissionEntryRef.current = null;
        active?.cleanup?.();
        const next = permissionQueueRef.current.shift() ?? null;
        activePermissionEntryRef.current = next;
        setPendingPermission(next?.request ?? null);
        active?.resolve(response);
    };
    const handleResolvePermissionRef = useRef(handleResolvePermission);
    handleResolvePermissionRef.current = handleResolvePermission;
    const handleResolveShellAuth = (response) => {
        const active = activeShellAuthEntryRef.current;
        if (!active || active.request.id !== pendingShellAuthRef.current?.id)
            return;
        activeShellAuthEntryRef.current = null;
        active?.cleanup?.();
        const next = shellAuthQueueRef.current.shift() ?? null;
        activeShellAuthEntryRef.current = next;
        setPendingShellAuth(next?.request ?? null);
        active?.resolve(response);
    };
    const handleSelectModel = (modelId, persist, effort) => {
        if (modelId && !isModelAllowedByGovernance(engine.governance, modelId)) {
            modelPickerOpenRef.current = false;
            setModelPickerOpen(false);
            const msg = `Política de governança (allowedModels): o modelo "${modelId}" não é permitido.`;
            if (modeRef.current === "compose")
                setModelStatusNote(msg);
            else
                pushTimelineEvent("error", "governança", msg);
            return;
        }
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
            Promise.resolve()
                .then(() => effort ? onSaveDefaultModel(modelId ?? null, effort) : onSaveDefaultModel(modelId ?? null))
                .then((result) => {
                if (version !== saveVersion.current)
                    return;
                if (result) {
                    setDefaultModel(result.defaultModel);
                    setDefaultEffort(result.defaultReasoningEffort);
                }
                if (modeRef.current === "compose")
                    setModelStatusNote("salvo em ~/.devx/config.toml");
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
    const composeMatchedWorkflow = mode === "compose" ? resolveComposeMatchedWorkflow(availableWorkflows, selectedWorkflowChoice, taskDraft, adaptivePreview?.complexity) : undefined;
    const composeInitialArtifacts = runController.current ? undefined : runOptions.initialArtifacts;
    const composeFromStage = runController.current ? undefined : runOptions.fromStage;
    const composeStageViewport = computeComposeStageViewport({
        stages: composeMatchedWorkflow?.stages ?? [],
        columns: termColumns,
        rows: termRows,
        stageScrollOffset: composeStageScroll,
        hasAgentModelOverrides: Object.keys(runOptions.agentModelOverrides ?? {}).length > 0,
        hasPreloadMarginZero: Boolean(composeInitialArtifacts || composeFromStage),
        hasPreloadRow: Boolean((composeInitialArtifacts && Object.keys(composeInitialArtifacts).length > 0) || composeFromStage),
        isFullScreen,
    });
    composeStageMaxScrollRef.current = composeStageViewport.maxScrollOffset;
    composeStagePageRef.current = composeStageViewport.visibleLines.length;
    useLayoutEffect(() => {
        setComposeStageScroll((prev) => Math.min(prev, composeStageViewport.maxScrollOffset));
    }, [composeStageViewport.maxScrollOffset]);
    useLayoutEffect(() => {
        setComposeStageScroll(0);
    }, [composeMatchedWorkflow?.id]);
    const elapsedSeconds = runStartedAtMs !== null ? Math.max(0, Math.floor((nowMs - runStartedAtMs) / 1000)) : undefined;
    const displayedModel = mode === "compose" ? selectedModel ?? "auto" : activeStageModel ?? "auto";
    const rootBoxProps = isFullScreen
        ? {
            width: termColumns,
            height: frameHeight(termRows),
            overflow: "hidden",
            paddingX: 1,
            paddingY: 0,
        }
        : {
            paddingX: 1,
            paddingY: 1,
            ...(bounded && mouseEnabled ? { height: frameHeight(termRows), overflow: "hidden" } : {}),
        };
    const promptNotice = (text) => draftHold
        ? _jsx(HeldDraft, { value: composerInput })
        : _jsxs(Text, { dimColor: true, wrap: "truncate-end", children: [!login && waitingLogin ? `Login MCP · ${waitingLogin.server} no navegador · ` : "", text] });
    const promptBlinkMarker = (_jsx(Text, { color: "yellow", bold: true, inverse: attentionBlink, children: "\uD83D\uDD14" }));
    if (login) {
        return (_jsxs(Box, { flexDirection: "column", ...rootBoxProps, children: [_jsxs(Text, { bold: true, children: [login.confirm ? promptBlinkMarker : null, login.confirm ? " " : "", "Autentica\u00E7\u00E3o MCP \u00B7 ", login.server] }), _jsx(Text, { children: login.origin }), promptNotice(`${login.confirm ? "[Enter] Abrir navegador" : "Conclua o login no navegador…"} · [Esc] Cancelar execução`)] }));
    }
    if (pendingShellAuth) {
        return (_jsxs(Box, { flexDirection: "column", ...rootBoxProps, paddingY: 0, children: [_jsxs(Box, { justifyContent: "space-between", gap: 2, width: "100%", children: [_jsx(Box, { flexShrink: 1, children: _jsxs(Text, { wrap: "truncate-end", children: [promptBlinkMarker, " ", workflowName, " \u00B7 ", displayedModel, activeEffort ? ` (${activeEffort})` : ""] }) }), _jsx(Box, { flexShrink: 0, children: _jsxs(Text, { color: "yellow", bold: true, children: ["\u26A1 ", formatAiCreditsBadge(sessionUsage)] }) })] }), promptNotice("Autenticação de shell solicitada pelo comando (resposta enviada apenas ao processo)"), _jsx(Box, { flexDirection: "column", flexGrow: isFullScreen ? 1 : 0, flexBasis: isFullScreen ? 0 : undefined, overflow: "hidden", children: _jsx(ShellAuthPrompt, { paused: draftHold, modalInput: modalInput, request: pendingShellAuth, onResolve: handleResolveShellAuth }, pendingShellAuth.id) })] }));
    }
    if (pendingPermission) {
        return (_jsxs(Box, { flexDirection: "column", ...rootBoxProps, paddingY: 0, children: [_jsxs(Box, { justifyContent: "space-between", gap: 2, width: "100%", children: [_jsx(Box, { flexShrink: 1, children: _jsxs(Text, { wrap: "truncate-end", children: [promptBlinkMarker, " ", workflowName, " \u00B7 ", displayedModel, activeEffort ? ` (${activeEffort})` : ""] }) }), _jsx(Box, { flexShrink: 0, children: _jsxs(Text, { color: "yellow", bold: true, children: ["[Ctrl+Y] Piloto:", autopilotEnabled ? "on" : "off", " \u00B7 \u26A1 ", formatAiCreditsBadge(sessionUsage)] }) })] }), promptNotice(pendingPermission.managedApprovalRequired ? "Confirmação humana obrigatória" : "Confirmação de permissão"), _jsx(Box, { flexDirection: "column", flexGrow: isFullScreen ? 1 : 0, flexBasis: isFullScreen ? 0 : undefined, overflow: "hidden", children: _jsx(PermissionPrompt, { modalInput: modalInput, request: pendingPermission, onResolve: handleResolvePermission, onEnableAutopilot: autopilotBlockedByGovernance ? undefined : () => {
                            if (activePermissionEntryRef.current?.request === pendingPermission) {
                                if (runOptions.enableWebInbox) {
                                    // Com Web Inbox ativa, arbitra primeiro no WorkflowEngine; o piloto só liga via onAutopilotActivated se o terminal vencer!
                                    handleResolvePermissionRef.current({ action: "approve_autopilot" });
                                }
                                else {
                                    setAutopilotStateRef.current(true);
                                }
                            }
                        } }) })] }));
    }
    if (pendingElicitation) {
        return (_jsxs(Box, { flexDirection: "column", ...rootBoxProps, paddingY: 0, children: [_jsxs(Box, { justifyContent: "space-between", gap: 2, width: "100%", children: [_jsx(Box, { flexShrink: 1, children: _jsxs(Text, { wrap: "truncate-end", children: [promptBlinkMarker, " ", workflowName, " \u00B7 ", displayedModel, activeEffort ? ` (${activeEffort})` : ""] }) }), _jsx(Box, { flexShrink: 0, children: _jsxs(Text, { color: "yellow", bold: true, children: ["[Ctrl+Y] Piloto:", autopilotEnabled ? "on" : "off", " \u00B7 \u26A1 ", formatAiCreditsBadge(sessionUsage)] }) })] }), promptNotice("Formulário estruturado do agente (preencha para continuar na mesma sessão)"), _jsx(Box, { flexDirection: "column", flexGrow: isFullScreen ? 1 : 0, flexBasis: isFullScreen ? 0 : undefined, overflow: "hidden", children: _jsx(ElicitationPrompt, { modalInput: modalInput, request: pendingElicitation, onResolve: handleResolveElicitation }) })] }));
    }
    if (pendingUserInput) {
        return (_jsxs(Box, { flexDirection: "column", ...rootBoxProps, paddingY: 0, children: [_jsxs(Box, { justifyContent: "space-between", gap: 2, width: "100%", children: [_jsx(Box, { flexShrink: 1, children: _jsxs(Text, { wrap: "truncate-end", children: [promptBlinkMarker, " ", workflowName, " \u00B7 ", displayedModel, activeEffort ? ` (${activeEffort})` : ""] }) }), _jsx(Box, { flexShrink: 0, children: _jsxs(Text, { color: "yellow", bold: true, children: ["[Ctrl+Y] Piloto:", autopilotEnabled ? "on" : "off", " \u00B7 \u26A1 ", formatAiCreditsBadge(sessionUsage)] }) })] }), promptNotice("Pergunta interativa do agente (responda para continuar na mesma sessão)"), _jsx(Box, { flexDirection: "column", flexGrow: isFullScreen ? 1 : 0, flexBasis: isFullScreen ? 0 : undefined, overflow: "hidden", children: _jsx(UserInputPrompt, { modalInput: modalInput, request: pendingUserInput, onResolve: handleResolveUserInput }) })] }));
    }
    if (pendingGate) {
        return (_jsxs(Box, { flexDirection: "column", ...rootBoxProps, paddingY: 0, children: [_jsxs(Box, { justifyContent: "space-between", gap: 2, width: "100%", children: [_jsx(Box, { flexShrink: 1, children: _jsxs(Text, { wrap: "truncate-end", children: [promptBlinkMarker, " ", workflowName, " \u00B7 ", displayedModel, activeEffort ? ` (${activeEffort})` : ""] }) }), _jsx(Box, { flexShrink: 0, children: _jsxs(Text, { color: "yellow", bold: true, children: ["[Ctrl+Y] Piloto:", autopilotEnabled ? "on" : "off", " \u00B7 \u26A1 ", formatAiCreditsBadge(sessionUsage)] }) })] }), promptNotice(pendingGate.kind === "optional_stage"
                    ? "Etapa opcional (custo zero se pulada — nenhum agente/skill carregado)"
                    : `Sob demanda: ${pendingGate.loadedSkills.join(", ")}`), _jsx(Box, { flexDirection: "column", flexGrow: isFullScreen ? 1 : 0, flexBasis: isFullScreen ? 0 : undefined, overflow: "hidden", children: _jsx(ApprovalPrompt, { modalMouse: modalMouse, modalInput: modalInput, maxPreviewLines: Math.max(1, gateRows - (pendingGate.diffSummary || pendingGate.changePreview ? 1 : 0) - (pendingGate.verdict ? 1 : 0)), request: pendingGate, onResolve: handleResolveGate }) })] }));
    }
    if (pendingWorktreeFinalize) {
        const wtRows = Math.max(1, (termRows || 24) - 10 - (draftHold ? 1 : 0));
        return (_jsxs(Box, { flexDirection: "column", ...rootBoxProps, children: [_jsxs(Box, { justifyContent: "space-between", gap: 2, children: [_jsx(Box, { flexShrink: 1, children: _jsxs(Text, { bold: true, color: "green", wrap: "truncate-end", children: [promptBlinkMarker, " ", workflowName, " \u00B7 worktree:", sanitizeTerminalDiffText(pendingWorktreeFinalize.branch)] }) }), _jsx(Box, { flexShrink: 0, children: _jsxs(Text, { color: "yellow", bold: true, children: ["[Ctrl+Y] Piloto:", autopilotEnabled ? "on" : "off", " \u00B7 \u26A1 ", formatAiCreditsBadge(sessionUsage)] }) })] }), draftHold ? _jsx(HeldDraft, { value: composerInput }) : null, _jsx(Box, { flexDirection: "column", flexGrow: isFullScreen ? 1 : 0, flexBasis: isFullScreen ? 0 : undefined, overflow: "hidden", children: _jsx(WorktreeFinalizePrompt, { modalInput: modalInput, maxPreviewLines: Math.max(1, wtRows), request: pendingWorktreeFinalize, onResolve: (decision) => {
                            const resolver = worktreeFinalizeResolverRef.current;
                            worktreeFinalizeResolverRef.current = null;
                            setPendingWorktreeFinalize(null);
                            resolver?.(decision);
                        } }) })] }));
    }
    const inspectedStageRun = inspectedAgent ? stageRuns[inspectedAgent.stageKey] : undefined;
    const activeHistoryResumePoint = viewingHistorySession
        ? computeResumePoint(viewingHistorySession)
        : undefined;
    const displayedRuntimeName = viewingHistorySession ? viewingHistorySession.runtimeName : runtimeName;
    const displayedSandboxKind = viewingHistorySession ? viewingHistorySession.sandboxKind : worktreeBranch ? "git-worktree" : sandboxKind;
    return (_jsxs(Box, { flexDirection: "column", ...rootBoxProps, children: [_jsx(Header, { cliName: cliName, appVersion: appVersion, workflowName: workflowName, workflowId: mode === "compose" ? selectedWorkflowChoice : workflowId, complexity: mode === "compose" ? adaptivePreview?.complexity : complexity, runtimeName: displayedRuntimeName, modelName: displayedModel, reasoningEffort: mode === "compose" ? selectedEffort : activeEffort, sandboxKind: displayedSandboxKind, status: status, task: activeTask || taskDraft || "(aguardando tarefa do desenvolvedor)", elapsedSeconds: mode === "compose" ? undefined : elapsedSeconds, usage: displayedUsage, budget: sessionBudget, attachmentsCount: viewingHistorySession ? (viewingHistorySession.attachments?.length ?? 0) : attachments.length, worktreeBranch: viewingHistorySession ? viewingHistorySession.worktree?.branch : worktreeBranch, autopilotEnabled: autopilotEnabled, attentionBlink: hasLocalAttention && attentionBlink }), mcpManagerOpen && hasMcpManager ? (_jsx(Box, { flexDirection: "column", flexGrow: isFullScreen ? 1 : 0, flexBasis: isFullScreen ? 0 : undefined, overflow: "hidden", children: _jsx(McpManagerModal, { mcpRegistry: mcpRegistry, workingDirectory: runOptions.workingDirectory, homeDir: sessionStore?.homeDir, modalInput: modalInput, maxContentLines: termRows ? frameHeight(termRows) - (isFullScreen ? 2 : 4) : 18, ops: mcpManagerOps, onCountChange: setMcpCount, onClose: () => {
                        mcpManagerOpenRef.current = false;
                        setMcpManagerOpen(false);
                    } }) })) : historyOpen && sessionStore ? (_jsx(Box, { flexDirection: "column", flexGrow: isFullScreen ? 1 : 0, flexBasis: isFullScreen ? 0 : undefined, overflow: "hidden", children: _jsx(SessionHistoryModal, { sessionStore: sessionStore, workingDirectory: runOptions.workingDirectory, modalInput: modalInput, modalMouse: modalMouse, firstListRow: isFullScreen ? 7 : 8, maxContentLines: termRows ? frameHeight(termRows) - (isFullScreen ? 2 : 4) : 18, onOpenSession: openHistoricalSession, onResumeSession: resumeHistoricalSession, onClose: () => {
                        historyOpenRef.current = false;
                        setHistoryOpen(false);
                    } }) })) : mode === "compose" ? (_jsx(Box, { flexDirection: "column", flexGrow: isFullScreen ? 1 : 0, flexBasis: isFullScreen ? 0 : undefined, overflow: "hidden", children: modelPickerOpen ? (_jsx(ModelPicker, { models: modelsCatalog.filter(model => isModelAllowedByGovernance(engine.governance, model.id)), modalInput: modalInput, currentEffort: selectedEffort, currentModel: selectedModel, loading: loadingModels, onSelect: handleSelectModel, onCancel: () => {
                        modelPickerOpenRef.current = false;
                        setModelPickerOpen(false);
                    } })) : (_jsx(ComposeView, { taskDraft: taskDraft, workflowChoices: workflowChoices, columns: termColumns, rows: termRows, isFullScreen: isFullScreen, stageScrollOffset: composeStageViewport.scrollOffset, selectedWorkflowChoice: selectedWorkflowChoice, selectedModel: selectedModel, reasoningEffort: selectedEffort, modelStatusNote: modelStatusNote, agentModelOverrides: runOptions.agentModelOverrides, availableWorkflows: availableWorkflows, detectedComplexity: adaptivePreview?.complexity, loadedCount: loadedAgents.length + loadedSkills.length, availableAgentsCount: availableAgentsCount, availableSkillsCount: availableSkillsCount, availableMcpCount: mcpCount, hasMcpManager: hasMcpManager, initialArtifacts: runController.current ? undefined : runOptions.initialArtifacts, attachments: attachments.map(toAttachmentMetadata), attachmentNote: attachmentNote, fromStage: runController.current ? undefined : runOptions.fromStage, workingDirectory: runOptions.workingDirectory, hasHistory: Boolean(sessionStore), autopilotEnabled: autopilotEnabled, autopilotNote: autopilotNote, uiUrl: resolvedUiUrl, canOpenUi: Boolean(onOpenUi), uiPendingCount: uiPendingCount, uiAttentionBlink: uiPendingCount > 0 && attentionBlink, uiLinkRef: uiLinkRef })) })) : errorModalOpen && errorDetail ? (_jsx(Box, { flexDirection: "column", flexGrow: isFullScreen ? 1 : 0, flexBasis: isFullScreen ? 0 : undefined, overflow: "hidden", children: _jsx(ErrorDetailModal, { detail: errorDetail, maxContentLines: agentModalRows, modalInput: modalInput, modalMouse: modalMouse, onClose: () => {
                        errorModalOpenRef.current = false;
                        setErrorModalOpen(false);
                    } }) })) : inspectedAgent && inspectedStageRun ? (_jsx(Box, { flexDirection: "column", flexGrow: isFullScreen ? 1 : 0, flexBasis: isFullScreen ? 0 : undefined, overflow: "hidden", children: _jsx(AgentModal, { stageRun: inspectedStageRun, initialTab: inspectedAgent.tab, initialToolCallId: inspectedAgent.toolCallId, workingDirectory: displayedDirectory, spinnerFrame: SPINNER_FRAMES[spinnerIdx], nowMs: nowMs, maxContentLines: agentModalRows, modalInput: modalInput, modalMouse: modalMouse, topRow: isFullScreen ? 4 : 5, onClose: () => {
                        inspectedAgentRef.current = null;
                        setInspectedAgent(null);
                    } }) })) : (_jsxs(_Fragment, { children: [_jsx(StagePipeline, { detailRows: detailRows, stages: stages, loadedAgents: viewingHistorySession?.loadedAgents ?? loadedAgents, loadedSkills: viewingHistorySession?.loadedSkills ?? loadedSkills, projectContextSources: viewingHistorySession ? viewingHistorySession.projectContextSources ?? [] : projectContextSources, totalAgentsCount: availableAgentsCount, totalSkillsCount: availableSkillsCount, spinnerFrame: SPINNER_FRAMES[spinnerIdx], nowMs: nowMs, showDetails: showDetails, usage: displayedUsage, budget: sessionBudget }), _jsx(Box, { flexDirection: "column", flexGrow: isFullScreen ? 1 : 0, flexBasis: isFullScreen ? 0 : undefined, overflow: "hidden", children: _jsx(ActivityFeed, { streamRows: bounded ? layout.streamRows : undefined, maxVisible: visibleRows, rows: feedRows, selectedRowId: selectedRowId, streamingText: streamingText, activeAgent: activeAgent, spinnerFrame: SPINNER_FRAMES[spinnerIdx], artifacts: artifacts, activeTab: activeTab, scrollOffset: scrollOffset }) }), showVerdict ? _jsxs(Text, { dimColor: true, wrap: "truncate-end", children: ["\u00DAltimo parecer: ", lastVerdict] }) : null, errorMessage ? (() => {
                        const blocked = errorDetail?.kind === "blocked";
                        const prefix = blocked ? "Bloqueado: " : "Erro: ";
                        const singleLine = sanitizeTerminalDiffText(errorMessage).replace(/\s+/g, " ");
                        const innerWidth = Math.max(20, (termColumns || 80) - 6);
                        const hasExtraDetail = Boolean(errorDetail?.actionRequired ||
                            (errorDetail?.diagnosticPaths && errorDetail.diagnosticPaths.length > 0) ||
                            stringWidth(prefix + singleLine) > innerWidth);
                        return (_jsxs(Box, { ref: bannerRef, flexShrink: 0, borderStyle: "round", borderColor: blocked ? "yellow" : "red", paddingX: 1, marginTop: 1, width: "100%", justifyContent: "space-between", gap: 1, children: [_jsx(Box, { flexShrink: 1, children: _jsxs(Text, { color: blocked ? "yellow" : "red", wrap: "truncate-end", children: [prefix, singleLine] }) }), hasExtraDetail ? (_jsx(Box, { flexShrink: 0, children: _jsx(Text, { dimColor: true, children: "[Ctrl+E]" }) })) : null] }));
                    })() : null, _jsx(InteractiveComposer, { mode: mode, value: composerInput, interactiveLoop: interactiveLoop, lastSentNote: lastSentNote, hasArtifacts: artifacts.length > 0, activeTab: activeTab, showDetails: showDetails, mouseEnabled: mouseEnabled, autopilotEnabled: autopilotEnabled, hasHistory: Boolean(sessionStore), hasMcpManager: hasMcpManager, uiUrl: resolvedUiUrl, canOpenUi: Boolean(onOpenUi), uiPendingCount: uiPendingCount, uiAttentionBlink: uiPendingCount > 0 && attentionBlink, uiLinkRef: uiLinkRef, resumeAdjustment: resumeAdjustment, canResume: Boolean(sessionStore && (viewingHistorySession ? activeHistoryResumePoint : currentRunIdRef.current && status !== "completed")), historySession: viewingHistorySession
                            ? {
                                runId: viewingHistorySession.runId,
                                resumableFromStage: activeHistoryResumePoint?.fromStage,
                            }
                            : null })] }))] }));
};
//# sourceMappingURL=App.js.map