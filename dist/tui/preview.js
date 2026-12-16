import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { decisionLabels } from "../core/labels.js";
import { useEffect, useState } from "react";
import { Box, Text, render, useApp, useInput } from "ink";
import { Header } from "./components/Header.js";
import { StagePipeline } from "./components/StagePipeline.js";
import { ActivityFeed, } from "./components/ActivityFeed.js";
import { ApprovalPrompt } from "./components/ApprovalPrompt.js";
import { ComposeView } from "./components/ComposeView.js";
import { InteractiveComposer } from "./components/InteractiveComposer.js";
import { ModelPicker } from "./components/ModelPicker.js";
import { enterFullScreen } from "./run-tui.js";
import { useTerminalSize } from "./input.js";
import { FALLBACK_COPILOT_MODELS } from "../runtime/copilot-runtime.js";
const MOCK_USAGE = {
    aiCredits: 0.142,
    aiCreditsReportedCalls: 4,
    aiCreditsStatus: "complete",
    premiumCost: 0,
    inputTokens: 12_400,
    outputTokens: 3_150,
    cacheReadTokens: 6_200,
    reasoningTokens: 980,
    calls: 4,
};
const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const MOCK_WORKFLOWS = [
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
const MOCK_RUNNING_STAGES = [
    { id: "plan", title: "Analisar e Planejar", agent: "planner", gate: "approval", status: "completed", durationMs: 12000, attempt: 1 },
    { id: "implement", title: "Desenvolver", agent: "developer", gate: "none", status: "running", durationMs: 30000, attempt: 1 },
    { id: "test", title: "Testar e Verificar", agent: "tester", gate: "none", status: "pending" },
    { id: "review", title: "Revisão de Código", agent: "reviewer", gate: "approval", status: "pending" },
];
const MOCK_GATE_STAGES = [
    { id: "plan", title: "Analisar e Planejar", agent: "planner", gate: "approval", status: "awaiting_approval", durationMs: 12000, attempt: 1 },
    { id: "implement", title: "Desenvolver", agent: "developer", gate: "none", status: "pending" },
    { id: "test", title: "Testar e Verificar", agent: "tester", gate: "none", status: "pending" },
    { id: "review", title: "Revisão de Código", agent: "reviewer", gate: "approval", status: "pending" },
];
const MOCK_DONE_STAGES = [
    { id: "plan", title: "Analisar e Planejar", agent: "planner", gate: "approval", status: "completed", durationMs: 12000, attempt: 1 },
    { id: "implement", title: "Desenvolver", agent: "developer", gate: "none", status: "completed", durationMs: 41000, attempt: 1 },
    { id: "test", title: "Testar e Verificar", agent: "tester", gate: "none", status: "completed", durationMs: 15000, attempt: 1 },
    { id: "review", title: "Revisão de Código", agent: "reviewer", gate: "approval", status: "completed", durationMs: 9000, attempt: 1 },
];
const MOCK_ENTRIES = [
    { id: "1", kind: "decision", label: "aprovação", detail: "Analisar e Planejar: aprovar" },
    { id: "2", kind: "info", label: "etapa", detail: 'Iniciando "Desenvolver" com agente developer (tentativa #1)' },
    { id: "3", kind: "skill", label: "skill", detail: "typescript-engineering (sob demanda)", meta: "exigida pela etapa" },
    { id: "4", kind: "tool", label: "ferramenta", detail: "read_file src/reports/exporter.ts", meta: "ok" },
    { id: "5", kind: "tool", label: "ferramenta", detail: "write_file src/reports/csv-exporter.ts (+94 linhas)", meta: "ok" },
    { id: "6", kind: "intervention", label: "você", detail: 'Use ";" como delimitador padrão para Excel PT-BR', meta: "injetado" },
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
const MOCK_ARTIFACTS = [
    {
        stageId: "plan",
        stageTitle: "Analisar e Planejar",
        agentId: "planner",
        attempt: 1,
        content: MOCK_PLAN_OUTPUT,
    },
];
const MOCK_GATE_REQUEST = {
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
    "3: Execução e conversa",
    "4: Aprovação",
    "5: Revisão",
    "6: Artefatos",
    "7: Concluído",
];
const UiPreviewApp = () => {
    const { exit } = useApp();
    const { rows, columns } = useTerminalSize();
    const [sceneIdx, setSceneIdx] = useState(2);
    const [effort, setEffort] = useState("high");
    const [selectedModel, setSelectedModel] = useState("claude-sonnet-4.5");
    const [showDetails, setShowDetails] = useState(false);
    const [scrollOffset, setScrollOffset] = useState(0);
    const [spinnerIdx, setSpinnerIdx] = useState(0);
    const [gateNotice, setGateNotice] = useState(null);
    useEffect(() => {
        const t = setInterval(() => {
            setSpinnerIdx((prev) => (prev + 1) % SPINNER_FRAMES.length);
        }, 180);
        return () => clearInterval(t);
    }, []);
    const isGateScene = sceneIdx === 3 || sceneIdx === 4;
    const isModelScene = sceneIdx === 1;
    useInput((input, key) => {
        if (key.ctrl && input === "c") {
            exit();
            return;
        }
        if (!isGateScene && !isModelScene && (input === "q" || key.escape)) {
            exit();
            return;
        }
        if (isModelScene && (key.leftArrow || key.rightArrow))
            return;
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
        if (!isGateScene && !isModelScene) {
            if (/^[1-7]$/.test(input)) {
                setSceneIdx(Number.parseInt(input, 10) - 1);
                setScrollOffset(0);
                setGateNotice(null);
                return;
            }
            if (key.upArrow) {
                setScrollOffset((prev) => (sceneIdx === 5 ? Math.max(0, prev - 1) : prev + 1));
                return;
            }
            if (key.downArrow) {
                setScrollOffset((prev) => (sceneIdx === 5 ? prev + 1 : Math.max(0, prev - 1)));
                return;
            }
        }
    }, { isActive: true });
    return (_jsxs(Box, { flexDirection: "column", width: columns, height: rows, overflow: "hidden", paddingX: 1, paddingY: 0, children: [_jsxs(Box, { justifyContent: "space-between", marginBottom: 1, borderStyle: "single", borderTop: false, borderLeft: false, borderRight: false, borderBottom: true, borderColor: "gray", children: [_jsxs(Box, { gap: 1, flexWrap: "wrap", children: [_jsx(Text, { bold: true, color: "magenta", children: "PR\u00C9VIA DA INTERFACE" }), SCENES.map((label, idx) => idx === sceneIdx ? (_jsx(Text, { bold: true, color: "black", backgroundColor: "magenta", children: ` ${label} ` }, label)) : (_jsx(Text, { dimColor: true, children: label }, label)))] }), _jsxs(Text, { dimColor: true, children: ["[\u2190/\u2192] ", isModelScene ? "effort" : "cena", " \u00B7 [Ctrl+C] sair"] })] }), sceneIdx === 0 ? (_jsxs(_Fragment, { children: [_jsx(Header, { workflowName: "orquestrador interativo", workflowId: "auto", complexity: "standard", runtimeName: "copilot-sdk", modelName: selectedModel ?? "auto", reasoningEffort: effort, sandboxKind: "local", status: "idle", task: "Add CSV export feature to reports" }), _jsx(ComposeView, { taskDraft: "Add CSV export feature to reports", workflowChoices: ["auto", "quick-fix", "feature", "architecture"], selectedWorkflowChoice: "auto", selectedModel: selectedModel, reasoningEffort: effort, agentModelOverrides: { planner: "claude-opus-4.5", tester: "gpt-5-mini" }, availableWorkflows: MOCK_WORKFLOWS, detectedComplexity: "standard", availableAgentsCount: 4, availableSkillsCount: 6, workingDirectory: "~/projects/devx" })] })) : null, sceneIdx === 1 ? (_jsxs(_Fragment, { children: [_jsx(Header, { workflowName: "orquestrador interativo", workflowId: "auto", complexity: "standard", runtimeName: "copilot-sdk", modelName: selectedModel ?? "auto", reasoningEffort: effort, sandboxKind: "local", status: "idle", task: "Add CSV export feature to reports" }), _jsx(ModelPicker, { models: FALLBACK_COPILOT_MODELS, currentModel: selectedModel, currentEffort: effort, onSelect: (modelId, _, level) => {
                            setEffort(level);
                            setSelectedModel(modelId);
                            setSceneIdx(0);
                        }, onCancel: () => setSceneIdx(0) })] })) : null, sceneIdx === 2 ? (_jsxs(_Fragment, { children: [_jsx(Header, { workflowName: "Entrega de Funcionalidade", workflowId: "feature", complexity: "standard", runtimeName: "copilot-sdk", modelName: selectedModel ?? "auto", reasoningEffort: effort, sandboxKind: "local", status: "running", task: "Add CSV export feature to reports", elapsedSeconds: 42, usage: MOCK_USAGE }), _jsx(StagePipeline, { stages: MOCK_RUNNING_STAGES, loadedAgents: ["planner", "developer"], loadedSkills: ["repo-analysis", "implementation-planning", "typescript-engineering"], totalAgentsCount: 4, totalSkillsCount: 6, spinnerFrame: SPINNER_FRAMES[spinnerIdx], showDetails: showDetails, usage: MOCK_USAGE }), _jsx(ActivityFeed, { entries: MOCK_ENTRIES, streamingText: 'Entendido! Ajustando o delimitador padr\u00E3o para ";" (mantendo op\u00E7\u00E3o configur\u00E1vel) e adicionando BOM UTF-8 para abrir corretamente no Excel...', activeAgent: "developer", artifacts: MOCK_ARTIFACTS, activeTab: "feed", scrollOffset: scrollOffset }), _jsx(InteractiveComposer, { mode: "running", value: "Adicione tamb\u00E9m um teste para campos com aspas duplas", hasArtifacts: true, activeTab: "feed", showDetails: showDetails })] })) : null, sceneIdx === 3 || sceneIdx === 4 ? (_jsxs(_Fragment, { children: [_jsx(Header, { workflowName: "Entrega de Funcionalidade", workflowId: "feature", complexity: "standard", runtimeName: "copilot-sdk", modelName: selectedModel ?? "auto", reasoningEffort: effort, sandboxKind: "local", status: "awaiting_approval", task: "Add CSV export feature to reports", elapsedSeconds: 12 }), _jsx(StagePipeline, { stages: MOCK_GATE_STAGES, loadedAgents: ["planner"], loadedSkills: ["repo-analysis", "implementation-planning"], totalAgentsCount: 4, totalSkillsCount: 6, spinnerFrame: SPINNER_FRAMES[spinnerIdx], showDetails: showDetails }), _jsx(ApprovalPrompt, { request: MOCK_GATE_REQUEST, initialFeedbackMode: sceneIdx === 4, initialFeedbackText: sceneIdx === 4
                            ? 'Inclua suporte a delimitador ";" configurável e testes de injeção'
                            : "", onResolve: (decision) => {
                            setGateNotice(`Decisão simulada: ${decisionLabels[decision.action]}${decision.feedback ? ` — "${decision.feedback}"` : ""}`);
                        } }, `gate-scene-${sceneIdx}`), gateNotice ? (_jsx(Box, { marginTop: 1, paddingX: 1, children: _jsxs(Text, { color: "green", bold: true, children: ["\u2713 ", gateNotice] }) })) : null] })) : null, sceneIdx === 5 ? (_jsxs(_Fragment, { children: [_jsx(Header, { workflowName: "Entrega de Funcionalidade", workflowId: "feature", complexity: "standard", runtimeName: "copilot-sdk", modelName: selectedModel ?? "auto", reasoningEffort: effort, sandboxKind: "local", status: "running", task: "Add CSV export feature to reports", elapsedSeconds: 42, usage: MOCK_USAGE }), _jsx(StagePipeline, { stages: MOCK_RUNNING_STAGES, loadedAgents: ["planner", "developer"], loadedSkills: ["repo-analysis", "implementation-planning", "typescript-engineering"], totalAgentsCount: 4, totalSkillsCount: 6, spinnerFrame: SPINNER_FRAMES[spinnerIdx], showDetails: showDetails, usage: MOCK_USAGE }), _jsx(ActivityFeed, { entries: MOCK_ENTRIES, streamingText: "", artifacts: MOCK_ARTIFACTS, activeTab: "artifacts", scrollOffset: scrollOffset }), _jsx(InteractiveComposer, { mode: "running", value: "", hasArtifacts: true, activeTab: "artifacts", showDetails: showDetails })] })) : null, sceneIdx === 6 ? (_jsxs(_Fragment, { children: [_jsx(Header, { workflowName: "Entrega de Funcionalidade", workflowId: "feature", complexity: "standard", runtimeName: "copilot-sdk", modelName: selectedModel ?? "auto", reasoningEffort: effort, sandboxKind: "local", status: "completed", task: "Add CSV export feature to reports", elapsedSeconds: 77, usage: MOCK_USAGE }), _jsx(StagePipeline, { stages: MOCK_DONE_STAGES, loadedAgents: ["planner", "developer", "tester", "reviewer"], loadedSkills: [
                            "repo-analysis",
                            "implementation-planning",
                            "typescript-engineering",
                            "automated-testing",
                            "code-review",
                        ], totalAgentsCount: 4, totalSkillsCount: 6, showDetails: showDetails, usage: MOCK_USAGE }), _jsx(ActivityFeed, { entries: [
                            ...MOCK_ENTRIES,
                            { id: "7", kind: "decision", label: "workflow", detail: "Finalizado com status: concluído" },
                        ], streamingText: "", artifacts: MOCK_ARTIFACTS, activeTab: "feed", scrollOffset: scrollOffset }), _jsx(InteractiveComposer, { mode: "finished", value: "", interactiveLoop: true, hasArtifacts: true, activeTab: "feed", showDetails: showDetails })] })) : null] }));
};
const restoreScreen = enterFullScreen(process.stdout);
const previewInstance = render(_jsx(UiPreviewApp, {}));
previewInstance.waitUntilExit().finally(() => {
    restoreScreen();
});
//# sourceMappingURL=preview.js.map