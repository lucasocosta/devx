import { decisionLabels } from "../core/labels.js";
import type { ReasoningEffort } from "../core/schemas.js";
import React, { useEffect, useMemo, useState } from "react";
import { Box, useApp, useInput } from "ink";
import { Text } from "./components/Text.js";
import type { HumanApprovalRequest, UsageMetrics } from "../core/types.js";
import { Header } from "./components/Header.js";
import { StagePipeline, type StageSummaryItem } from "./components/StagePipeline.js";
import {
  ActivityFeed,
  type StageArtifactItem,
} from "./components/ActivityFeed.js";
import { AgentModal } from "./components/AgentModal.js";
import { ApprovalPrompt } from "./components/ApprovalPrompt.js";
import { ComposeView, computeComposeStageViewport, resolveComposeMatchedWorkflow, type TuiWorkflowSummary } from "./components/ComposeView.js";
import { InteractiveComposer } from "./components/InteractiveComposer.js";
import { ModelPicker } from "./components/ModelPicker.js";
import { renderTui } from "./run-tui.js";
import { feedLayout, frameHeight, useTerminalSize } from "./input.js";
import {
  buildFeedRows,
  type FeedTimelineItem,
  type StageRunRecord,
} from "./feed-model.js";
import { FALLBACK_COPILOT_MODELS } from "../runtime/copilot-runtime.js";

const MOCK_USAGE: UsageMetrics = {
  aiCredits: 0.142,
  aiCreditsReportedCalls: 4,
  aiCreditsStatus: "complete",
  premiumCost: 0,
  inputTokens: 48_200,
  outputTokens: 3_150,
  cacheReadTokens: 32_800,
  reasoningTokens: 980,
  calls: 4,
};

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

const MOCK_WORKFLOWS: TuiWorkflowSummary[] = [
  {
    id: "quick-fix",
    name: "Correção Rápida",
    complexities: ["simple"],
    stageCount: 3,
    stages: [
      { id: "implement", title: "Aplicar Correção", gate: "none" },
      { id: "test", title: "Verificar Correção", gate: "none" },
      { id: "review", title: "Revisão Final", gate: "approval" },
    ],
  },
  {
    id: "feature",
    name: "Entrega de Funcionalidade",
    complexities: ["standard"],
    stageCount: 4,
    stages: [
      { id: "plan", title: "Analisar e Planejar", gate: "approval" },
      { id: "implement", title: "Desenvolver", gate: "none" },
      { id: "test", title: "Testar e Verificar", gate: "none" },
      { id: "review", title: "Revisão de Código", gate: "approval" },
    ],
  },
  {
    id: "architecture",
    name: "Arquitetura e Alto Risco",
    complexities: ["complex"],
    stageCount: 4,
    stages: [
      { id: "architecture-plan", title: "Plano de Arquitetura e Riscos", gate: "approval" },
      { id: "implement", title: "Implementação Modular", gate: "none" },
      { id: "verify", title: "Verificação Abrangente", gate: "none" },
      { id: "security-review", title: "Revisão de Segurança e Arquitetura", gate: "approval" },
    ],
  },
];

const MOCK_RUNNING_STAGES: StageSummaryItem[] = [
  { id: "plan", title: "Analisar e Planejar", agent: "planner", gate: "approval", status: "completed", durationMs: 12000, attempt: 1 },
  { id: "implement", title: "Desenvolver", agent: "developer", gate: "none", status: "running", durationMs: 30000, attempt: 1 },
  { id: "test", title: "Testar e Verificar", agent: "tester", gate: "none", status: "pending" },
  { id: "review", title: "Revisão de Código", agent: "reviewer", gate: "approval", status: "pending" },
];

const MOCK_DONE_STAGES: StageSummaryItem[] = [
  { id: "plan", title: "Analisar e Planejar", agent: "planner", gate: "approval", status: "completed", durationMs: 12000, attempt: 1 },
  { id: "implement", title: "Desenvolver", agent: "developer", gate: "none", status: "completed", durationMs: 41000, attempt: 1 },
  { id: "test", title: "Testar e Verificar", agent: "tester", gate: "none", status: "completed", durationMs: 15000, attempt: 1 },
  { id: "review", title: "Revisão de Código", agent: "reviewer", gate: "approval", status: "completed", durationMs: 9000, attempt: 1 },
];

const MOCK_PLAN_OUTPUT = [
  "## 1. Arquivos Impactados",
  "  • src/reports/csv-exporter.ts (novo) — serializador RFC 4180 + BOM UTF-8",
  "  • src/reports/index.ts — registrar formato 'csv' no handler de exportação",
  "  • tests/unit/csv-exporter.test.ts (novo) — cobertura de casos extremos",
  "",
  "## 2. Decisões de Arquitetura e casos extremos",
  "  • Escape rigoroso de vírgulas, aspas duplas e quebras de linha (CRLF/LF)",
  "  • Delimitador configurável (padrão ';' para Excel PT-BR)",
  "  • Streaming assíncrono em blocos (evita pico de memória em >50k linhas)",
  "  • Sanitização contra injeção de fórmulas em CSV (=, +, -, @) opcional via flag",
  "",
  "## 3. Plano de Testes (Vitest)",
  "  • Campos com caracteres especiais, UTF-8/acentos e valores nulos",
  "  • Benchmark de streaming com 10.000 registros (< 150ms)",
  "  • Teste de regressão de headers e BOM UTF-8",
  "",
  "## 4. Riscos e reversão",
  "  • Isolado em módulo novo; flag de formato preserva exportadores atuais.",
  "  • Zero dependências externas adicionadas.",
].join("\n");

const MOCK_STAGE_RUNS: Record<string, StageRunRecord> = {
  "plan#1": {
    key: "plan#1",
    stageId: "plan",
    stageTitle: "Analisar e Planejar",
    agentId: "planner",
    attempt: 1,
    gate: "approval",
    model: "claude-sonnet-4.5",
    reasoningEffort: "high",
    status: "completed",
    startedAtMs: Date.now() - 42_000,
    durationMs: 12_000,
    requiredSkills: ["repo-analysis", "implementation-planning"],
    optionalSkills: [],
    loadedSkills: [
      { id: "repo-analysis", trigger: "stage-required", fromCache: false },
      { id: "implementation-planning", trigger: "stage-required", fromCache: false },
    ],
    invokedSkills: ["repo-analysis", "implementation-planning"],
    subagents: [],
    tools: [
      {
        toolCallId: "tc-1",
        stageKey: "plan#1",
        stageId: "plan",
        agentId: "planner",
        toolName: "glob",
        args: { pattern: "src/reports/**/*.ts" },
        status: "ok",
        startedAtMs: Date.now() - 40_000,
        durationMs: 14,
        resultSummary: "3 arquivos encontrados",
      },
      {
        toolCallId: "tc-2",
        stageKey: "plan#1",
        stageId: "plan",
        agentId: "planner",
        toolName: "view",
        args: { path: "src/reports/exporter.ts", view_range: [1, 140] },
        status: "ok",
        startedAtMs: Date.now() - 38_000,
        durationMs: 18,
        resultSummary: "140 linhas lidas",
      },
    ],
    outputSummary: "Plano concluído com 3 arquivos impactados.",
    output: MOCK_PLAN_OUTPUT,
    usage: {
      aiCredits: 0.018,
      aiCreditsReportedCalls: 2,
      aiCreditsStatus: "complete",
      premiumCost: 0,
      inputTokens: 28_000,
      outputTokens: 1_200,
      cacheReadTokens: 14_000,
      reasoningTokens: 420,
      calls: 2,
    },
    contextWindow: {
      currentTokens: 28_000,
      tokenLimit: 200_000,
      systemTokens: 4_200,
      toolDefinitionsTokens: 8_400,
      conversationTokens: 15_400,
      messagesLength: 8,
      compactions: 0,
    },
  },
  "implement#1": {
    key: "implement#1",
    stageId: "implement",
    stageTitle: "Desenvolver",
    agentId: "developer",
    attempt: 1,
    gate: "none",
    model: "claude-sonnet-4.5",
    reasoningEffort: "high",
    status: "running",
    startedAtMs: Date.now() - 30_000,
    durationMs: 30_000,
    requiredSkills: [],
    optionalSkills: ["repo-analysis", "typescript-engineering"],
    loadedSkills: [{ id: "typescript-engineering", trigger: "runtime-on-demand", fromCache: false }],
    invokedSkills: ["typescript-engineering"],
    subagents: [],
    tools: [
      {
        toolCallId: "tc-3",
        stageKey: "implement#1",
        stageId: "implement",
        agentId: "developer",
        toolName: "view",
        args: { path: "src/reports/exporter.ts", view_range: [1, 140] },
        status: "ok",
        startedAtMs: Date.now() - 28_000,
        durationMs: 18,
        resultSummary: "140 linhas lidas",
      },
      {
        toolCallId: "tc-4",
        stageKey: "implement#1",
        stageId: "implement",
        agentId: "developer",
        toolName: "create_file",
        args: { path: "src/reports/csv-exporter.ts" },
        status: "ok",
        startedAtMs: Date.now() - 22_000,
        durationMs: 42,
        fileEdits: [{ kind: "create", path: "src/reports/csv-exporter.ts" }],
        detailedOutput: "+ export function exportCsv(rows: Row[], opts?: CsvOptions) {\n+   const delimiter = opts?.delimiter ?? ';';\n+   return '\\uFEFF' + rows.map(...).join('\\r\\n');\n+ }",
      },
      {
        toolCallId: "tc-5",
        stageKey: "implement#1",
        stageId: "implement",
        agentId: "developer",
        toolName: "bash",
        displayCommand: "npx vitest run tests/unit/csv-exporter.test.ts",
        status: "running",
        startedAtMs: Date.now() - 2_000,
      },
    ],
    outputSummary: 'Ajustando delimitador padrão para ";" e BOM UTF-8...',
    usage: {
      aiCredits: 0.024,
      aiCreditsReportedCalls: 5,
      aiCreditsStatus: "complete",
      premiumCost: 0,
      inputTokens: 48_200,
      outputTokens: 2_400,
      cacheReadTokens: 32_800,
      reasoningTokens: 640,
      calls: 5,
    },
    contextWindow: {
      currentTokens: 48_200,
      tokenLimit: 200_000,
      systemTokens: 4_100,
      toolDefinitionsTokens: 12_800,
      conversationTokens: 31_300,
      messagesLength: 14,
      compactions: 0,
    },
  },
};

const MOCK_TIMELINE: FeedTimelineItem[] = [
  { kind: "stage", id: "tl-1", stageKey: "plan#1" },
  { kind: "event", id: "ev-1", entryKind: "decision", label: "aprovação", detail: "Analisar e Planejar: aprovar" },
  { kind: "stage", id: "tl-2", stageKey: "implement#1" },
  { kind: "event", id: "ev-2", entryKind: "intervention", label: "você", detail: 'Use ";" como delimitador padrão para Excel PT-BR', meta: "injetado" },
];

const MOCK_ARTIFACTS: StageArtifactItem[] = [
  {
    stageId: "plan",
    stageTitle: "Analisar e Planejar",
    agentId: "planner",
    attempt: 1,
    content: MOCK_PLAN_OUTPUT,
  },
];

const MOCK_GATE_REQUEST: HumanApprovalRequest = {
  workflowId: "feature",
  stageId: "plan",
  stageTitle: "Analisar e Planejar",
  agentId: "planner",
  attempt: 1,
  summary: "Revise o plano proposto. Aprove para iniciar a implementação ou envie feedback para refiná-lo.",
  output: MOCK_PLAN_OUTPUT,
  loadedSkills: ["repo-analysis", "implementation-planning"],
};

const SCENES = [
  "1: Início",
  "2: Modelos",
  "3: Execução (accordion)",
  "4: Modal do Agente",
  "5: Aprovação",
  "6: Revisão",
  "7: Artefatos",
  "8: Concluído",
] as const;

const previewTask = "Adicionar exportação CSV aos relatórios";
const previewWorkflow = resolveComposeMatchedWorkflow(MOCK_WORKFLOWS, "auto", previewTask, "standard");

const UiPreviewApp: React.FC = () => {
  const { exit } = useApp();
  const { rows, columns } = useTerminalSize();
  const [sceneIdx, setSceneIdx] = useState(2);
  const [effort, setEffort] = useState<ReasoningEffort | undefined>("high");
  const [selectedModel, setSelectedModel] = useState<string | undefined>("claude-sonnet-4.5");
  const [showDetails, setShowDetails] = useState(false);
  const [scrollOffset, setScrollOffset] = useState(0);
  const [spinnerIdx, setSpinnerIdx] = useState(0);
  const [gateNotice, setGateNotice] = useState<string | null>(null);

  useEffect(() => {
    const t = setInterval(() => {
      setSpinnerIdx((prev) => (prev + 1) % SPINNER_FRAMES.length);
    }, 180);
    return () => clearInterval(t);
  }, []);

  const layout = feedLayout((rows || 24) - 1, MOCK_RUNNING_STAGES.length, showDetails, sceneIdx === 2, false);
  const composeRows = rows ? Math.max(1, rows - 1) : undefined;
  const compose = computeComposeStageViewport({
    rows: composeRows,
    columns,
    stages: previewWorkflow?.stages ?? [],
    hasAgentModelOverrides: true,
    isFullScreen: true,
    stageScrollOffset: scrollOffset,
  });
  useEffect(() => {
    if (sceneIdx === 0) setScrollOffset((prev) => Math.min(prev, compose.maxScrollOffset));
  }, [sceneIdx, compose.maxScrollOffset]);
  const isGateScene = sceneIdx === 4 || sceneIdx === 5;
  const isModelScene = sceneIdx === 1;
  const isAgentModalScene = sceneIdx === 3;

  const runningRows = useMemo(
    () =>
      buildFeedRows({
        timeline: MOCK_TIMELINE,
        stageRuns: MOCK_STAGE_RUNS,
        expandedStages: new Map([["implement#1", true]]),
        expandedTools: new Set(["tool:implement#1:tc-4"]),
      }),
    [],
  );

  const doneRows = useMemo(
    () =>
      buildFeedRows({
        timeline: [
          ...MOCK_TIMELINE,
          { kind: "event", id: "ev-done", entryKind: "decision", label: "workflow", detail: "Finalizado com status: concluído" },
        ],
        stageRuns: MOCK_STAGE_RUNS,
        expandedStages: new Map(),
        expandedTools: new Set(),
      }),
    [],
  );

  useInput(
    (input, key) => {
      if (key.ctrl && input === "c") {
        exit();
        return;
      }
      if (!isGateScene && !isModelScene && !isAgentModalScene && (input === "q" || key.escape)) {
        exit();
        return;
      }
      if ((isModelScene || isAgentModalScene) && (key.leftArrow || key.rightArrow)) return;
      if (key.leftArrow) {
        setSceneIdx((prev) => (prev - 1 + SCENES.length) % SCENES.length);
        setScrollOffset(0);
        setGateNotice(null);
        return;
      }
      if (key.rightArrow) {
        setSceneIdx((prev) => (prev + 1) % SCENES.length);
        setScrollOffset(0);
        setGateNotice(null);
        return;
      }
      if (key.ctrl && input === "d") {
        setShowDetails((prev) => !prev);
        return;
      }
      if (!isGateScene && !isModelScene && !isAgentModalScene) {
        if (/^[1-8]$/.test(input)) {
          setSceneIdx(Number.parseInt(input, 10) - 1);
          setScrollOffset(0);
          setGateNotice(null);
          return;
        }
        if (sceneIdx === 0 && (key.upArrow || key.downArrow || key.pageUp || key.pageDown)) {
          const step = key.pageUp || key.pageDown ? compose.visibleLines.length : 1;
          const delta = key.upArrow || key.pageUp ? -step : step;
          setScrollOffset((prev) => Math.max(0, Math.min(compose.maxScrollOffset, prev + delta)));
          return;
        }
        if (key.upArrow) {
          setScrollOffset((prev) => (sceneIdx === 6 ? Math.max(0, prev - 1) : prev + 1));
          return;
        }
        if (key.downArrow) {
          setScrollOffset((prev) => (sceneIdx === 6 ? prev + 1 : Math.max(0, prev - 1)));
          return;
        }
      }
    },
    { isActive: true },
  );

  return (
    <Box
      flexDirection="column"
      width={columns}
      height={rows ? frameHeight(rows) : undefined}
      overflow="hidden"
      paddingX={1}
      paddingY={0}
    >
      <Text color="magenta" bold wrap="truncate-end">
        PRÉVIA · {SCENES[sceneIdx]} · [1–8] cena · [←/→] {isModelScene ? "esforço" : isAgentModalScene ? "abas" : "cena"} · [Ctrl+C] sair
      </Text>

      {sceneIdx === 0 ? (
        <>
          <Header
            workflowName="orquestrador interativo"
            workflowId="auto"
            complexity="standard"
            runtimeName="copilot-sdk"
            modelName={selectedModel ?? "auto"}
            reasoningEffort={effort}
            sandboxKind="local"
            status="idle"
            task="Adicionar exportação CSV aos relatórios"
          />
          <ComposeView
            columns={columns}
            rows={composeRows}
            isFullScreen
            stageScrollOffset={compose.scrollOffset}
            taskDraft={previewTask}
            workflowChoices={["auto", "quick-fix", "feature", "architecture"]}
            selectedWorkflowChoice="auto"
            selectedModel={selectedModel}
            reasoningEffort={effort}
            agentModelOverrides={{ planner: "claude-opus-4.5", tester: "gpt-5-mini" }}
            availableWorkflows={MOCK_WORKFLOWS}
            detectedComplexity="standard"
            availableAgentsCount={4}
            availableSkillsCount={6}
            workingDirectory="~/projects/devx"
          />
        </>
      ) : null}

      {sceneIdx === 1 ? (
        <>
          <Header
            workflowName="orquestrador interativo"
            workflowId="auto"
            complexity="standard"
            runtimeName="copilot-sdk"
            modelName={selectedModel ?? "auto"}
            reasoningEffort={effort}
            sandboxKind="local"
            status="idle"
            task="Adicionar exportação CSV aos relatórios"
          />
          <ModelPicker
            models={FALLBACK_COPILOT_MODELS}
            currentModel={selectedModel}
            currentEffort={effort}
            onSelect={(modelId, _, level) => {
              setEffort(level);
              setSelectedModel(modelId);
              setSceneIdx(0);
            }}
            onCancel={() => setSceneIdx(0)}
          />
        </>
      ) : null}

      {sceneIdx === 2 ? (
        <>
          <Header
            workflowName="Entrega de Funcionalidade"
            workflowId="feature"
            complexity="standard"
            runtimeName="copilot-sdk"
            modelName={selectedModel ?? "auto"}
            reasoningEffort={effort}
            sandboxKind="local"
            status="running"
            task="Adicionar exportação CSV aos relatórios"
            elapsedSeconds={42}
            usage={MOCK_USAGE}
          />
          <StagePipeline
            detailRows={layout.detailRows}
            stages={MOCK_RUNNING_STAGES}
            loadedAgents={["planner", "developer"]}
            loadedSkills={["repo-analysis", "implementation-planning", "typescript-engineering"]}
            totalAgentsCount={4}
            totalSkillsCount={6}
            spinnerFrame={SPINNER_FRAMES[spinnerIdx]}
            showDetails={showDetails}
            usage={MOCK_USAGE}
          />
          <ActivityFeed
            maxVisible={layout.visibleRows}
            streamRows={layout.streamRows}
            rows={runningRows}
            selectedRowId="stage:implement#1"
            spinnerFrame={SPINNER_FRAMES[spinnerIdx]}
            streamingText='Entendido! Ajustando o delimitador padrão para ";" (mantendo opção configurável) e adicionando BOM UTF-8 para abrir corretamente no Excel...'
            activeAgent="developer"
            artifacts={MOCK_ARTIFACTS}
            activeTab="feed"
            scrollOffset={scrollOffset}
          />
          <InteractiveComposer
            mode="running"
            value="Adicione também um teste para campos com aspas duplas"
            hasArtifacts={true}
            activeTab="feed"
            showDetails={showDetails}
          />
        </>
      ) : null}

      {sceneIdx === 3 ? (
        <>
          <Header
            workflowName="Entrega de Funcionalidade"
            workflowId="feature"
            complexity="standard"
            runtimeName="copilot-sdk"
            modelName={selectedModel ?? "auto"}
            reasoningEffort={effort}
            sandboxKind="local"
            status="running"
            task="Adicionar exportação CSV aos relatórios"
            elapsedSeconds={42}
            usage={MOCK_USAGE}
          />
          <AgentModal
            stageRun={MOCK_STAGE_RUNS["implement#1"]!}
            spinnerFrame={SPINNER_FRAMES[spinnerIdx]}
            maxContentLines={Math.max(1, frameHeight((rows || 24) - 1) - 10)}
            onClose={() => setSceneIdx(2)}
          />
        </>
      ) : null}

      {sceneIdx === 4 || sceneIdx === 5 ? (
        <>
          <Header
            workflowName="Entrega de Funcionalidade"
            workflowId="feature"
            complexity="standard"
            runtimeName="copilot-sdk"
            modelName={selectedModel ?? "auto"}
            reasoningEffort={effort}
            sandboxKind="local"
            status="awaiting_approval"
            task="Adicionar exportação CSV aos relatórios"
            usage={MOCK_USAGE}
            elapsedSeconds={12}
          />
          <ApprovalPrompt
            maxPreviewLines={Math.max(1, (rows || 24) - 16)}
            key={`gate-scene-${sceneIdx}`}
            request={MOCK_GATE_REQUEST}
            initialFeedbackMode={sceneIdx === 5}
            initialFeedbackText={
              sceneIdx === 5
                ? 'Inclua suporte a delimitador ";" configurável e testes de injeção'
                : ""
            }
            onResolve={(decision) => {
              setGateNotice(
                `Decisão simulada: ${decisionLabels[decision.action]}${
                  decision.feedback ? ` — "${decision.feedback}"` : ""
                }`,
              );
            }}
          />
          {gateNotice ? (
            <Box marginTop={1} paddingX={1}>
              <Text color="green" bold wrap="truncate-end">
                ✓ {gateNotice}
              </Text>
            </Box>
          ) : null}
        </>
      ) : null}

      {sceneIdx === 6 ? (
        <>
          <Header
            workflowName="Entrega de Funcionalidade"
            workflowId="feature"
            complexity="standard"
            runtimeName="copilot-sdk"
            modelName={selectedModel ?? "auto"}
            reasoningEffort={effort}
            sandboxKind="local"
            status="running"
            task="Adicionar exportação CSV aos relatórios"
            elapsedSeconds={42}
            usage={MOCK_USAGE}
          />
          <StagePipeline
            detailRows={layout.detailRows}
            stages={MOCK_RUNNING_STAGES}
            loadedAgents={["planner", "developer"]}
            loadedSkills={["repo-analysis", "implementation-planning", "typescript-engineering"]}
            totalAgentsCount={4}
            totalSkillsCount={6}
            spinnerFrame={SPINNER_FRAMES[spinnerIdx]}
            showDetails={showDetails}
            usage={MOCK_USAGE}
          />
          <ActivityFeed
            maxVisible={layout.visibleRows}
            streamRows={layout.streamRows}
            rows={runningRows}
            streamingText=""
            artifacts={MOCK_ARTIFACTS}
            activeTab="artifacts"
            scrollOffset={scrollOffset}
          />
          <InteractiveComposer
            mode="running"
            value=""
            hasArtifacts={true}
            activeTab="artifacts"
            showDetails={showDetails}
          />
        </>
      ) : null}

      {sceneIdx === 7 ? (
        <>
          <Header
            workflowName="Entrega de Funcionalidade"
            workflowId="feature"
            complexity="standard"
            runtimeName="copilot-sdk"
            modelName={selectedModel ?? "auto"}
            reasoningEffort={effort}
            sandboxKind="local"
            status="completed"
            task="Adicionar exportação CSV aos relatórios"
            elapsedSeconds={77}
            usage={MOCK_USAGE}
          />
          <StagePipeline
            detailRows={layout.detailRows}
            stages={MOCK_DONE_STAGES}
            loadedAgents={["planner", "developer", "tester", "reviewer"]}
            loadedSkills={[
              "repo-analysis",
              "implementation-planning",
              "typescript-engineering",
              "automated-testing",
              "code-review",
            ]}
            totalAgentsCount={4}
            totalSkillsCount={6}
            showDetails={showDetails}
            usage={MOCK_USAGE}
          />
          <ActivityFeed
            maxVisible={layout.visibleRows}
            streamRows={layout.streamRows}
            rows={doneRows}
            streamingText=""
            artifacts={MOCK_ARTIFACTS}
            activeTab="feed"
            scrollOffset={scrollOffset}
          />
          <InteractiveComposer
            mode="finished"
            value=""
            interactiveLoop={true}
            hasArtifacts={true}
            activeTab="feed"
            showDetails={showDetails}
          />
        </>
      ) : null}
    </Box>
  );
};

await renderTui(() => <UiPreviewApp />, true);
