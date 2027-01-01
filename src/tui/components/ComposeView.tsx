import { formatAttachmentBadge } from "../../core/attachments.js";
import { selectAutomaticWorkflow } from "../../core/workflow-registry.js";
import { complexityLabels } from "../../core/labels.js";
import React from "react";
import { Box, type DOMElement } from "ink";
import { Text } from "./Text.js";
import wrapAnsi from "wrap-ansi";
import stringWidth from "string-width";
import { frameHeight } from "../input.js";
import type { GateMode, RunAttachmentMetadata, TaskComplexity } from "../../core/types.js";

export interface TuiWorkflowStagePreview {
  id: string;
  title: string;
  gate: GateMode;
  optional?: boolean;
}

export interface TuiWorkflowSummary {
  id: string;
  name: string;
  complexities: TaskComplexity[];
  stageCount: number;
  keywords?: string[];
  priority?: number;
  stages?: TuiWorkflowStagePreview[];
}

export interface PackedComposeStageItem {
  stage: TuiWorkflowStagePreview;
  index: number;
  title: string;
  badge: string;
  arrow: boolean;
}

function stageBadgeText(stage: TuiWorkflowStagePreview): string {
  if (stage.optional && stage.gate === "approval") return " [opcional · aprovação]";
  if (stage.optional) return " [opcional]";
  if (stage.gate === "approval") return " [aprovação]";
  return "";
}

/** Keep whole stages together whenever possible. Each continuation is scrollable. */
export function packComposeStageLines(
  stages: TuiWorkflowStagePreview[],
  innerWidth: number,
): PackedComposeStageItem[][] {
  const width = Math.max(1, innerWidth);
  const lines: PackedComposeStageItem[][] = [];
  let used = 0;
  for (const [index, stage] of stages.entries()) {
    const title = `${index + 1}. ${stage.title.replace(/\s+/g, " ")}`;
    const badge = stageBadgeText(stage);
    const arrow = index < stages.length - 1;
    const size = stringWidth(title + badge);
    const reserve = arrow ? 2 : 0;
    const item = { stage, index, title, badge, arrow };
    if (used && used + 3 + size + reserve <= width) {
      lines.at(-1)!.push(item);
      used += 3 + size;
    } else if (size <= width) {
      lines.push([{ ...item, arrow: arrow && size + reserve <= width }]);
      used = size;
    } else {
      const wrap = (text: string) => wrapAnsi(text, width, { hard: true }).split("\n");
      for (const part of wrap(title)) {
        lines.push([{ ...item, title: part, badge: "", arrow: false }]);
      }
      const lastTitle = lines.at(-1)![0]!;
      if (stringWidth(lastTitle.title + badge) <= width) {
        lastTitle.badge = badge;
      } else {
        for (const part of wrap(badge.trim())) {
          lines.push([{ ...item, title: "", badge: part, arrow: false }]);
        }
      }
      const last = lines.at(-1)![0]!;
      last.arrow = arrow && stringWidth(last.title + last.badge) + reserve <= width;
      used = 0;
    }
  }
  return lines;
}

export interface ComposeStageViewport {
  compact: boolean;
  minimal: boolean;
  lines: PackedComposeStageItem[][];
  visibleLines: PackedComposeStageItem[][];
  scrollOffset: number;
  maxScrollOffset: number;
  hasOverflow: boolean;
  showInlineHint: boolean;
  firstVisibleStage: number;
  lastVisibleStage: number;
}

export function computeComposeStageViewport(params: {
  stages: TuiWorkflowStagePreview[];
  columns?: number;
  rows?: number;
  stageScrollOffset?: number;
  hasAgentModelOverrides?: boolean;
  hasPreloadMarginZero?: boolean;
  hasPreloadRow?: boolean;
  isFullScreen?: boolean;
}): ComposeStageViewport {
  const innerWidth = params.columns ? Math.max(1, params.columns - 8) : Infinity;
  const lines = packComposeStageLines(params.stages, innerWidth);
  // Fixed vertical chrome in Compose mode:
  // Header (2) + root paddingY when not fullScreen (2 or 0) +
  // ComposeView marginTop (1) + Task Input Card (9) +
  // Preview Card chrome (6 + catalogMargin + overridesRow + preloadRow) +
  // Footer (2).
  const fixedRows =
    2 +
    (params.isFullScreen === false ? 2 : 0) +
    1 +
    9 +
    6 +
    (params.hasPreloadMarginZero ? 0 : 1) +
    (params.hasAgentModelOverrides ? 1 : 0) +
    (params.hasPreloadRow ? 1 : 0) +
    2;

  const height = params.rows ? frameHeight(params.rows) : Infinity;
  // Drop the top, input, preview, stage and footer margins together when
  // the normal layout cannot accommodate even one stage.
  const compact = height < fixedRows + 1;
  // Below the two-card minimum, keep only the header, task and workflow.
  const minimal = height < fixedRows - 6 + 1;
  const reservedRows = minimal
    ? 4 + (params.isFullScreen === false ? 2 : 0)
    : fixedRows - (compact ? 6 : 0);
  const maxStageRows = Math.max(1, height - reservedRows);

  const hasOverflow = lines.length > maxStageRows;
  const showInlineHint = hasOverflow && maxStageRows >= 2;
  const visibleRowCapacity = hasOverflow
    ? Math.max(1, maxStageRows - (showInlineHint ? 1 : 0))
    : lines.length;
  const maxScrollOffset = Math.max(0, lines.length - visibleRowCapacity);
  const scrollOffset = Math.max(0, Math.min(params.stageScrollOffset ?? 0, maxScrollOffset));
  const visibleLines = lines.slice(scrollOffset, scrollOffset + visibleRowCapacity);
  const firstVisibleStage = visibleLines[0]?.[0] ? visibleLines[0][0].index + 1 : 0;
  const lastLine = visibleLines[visibleLines.length - 1];
  const lastVisibleStage = lastLine?.[lastLine.length - 1]
    ? lastLine[lastLine.length - 1]!.index + 1
    : params.stages.length;

  return {
    compact,
    minimal,
    lines,
    visibleLines,
    scrollOffset,
    maxScrollOffset,
    hasOverflow,
    showInlineHint,
    firstVisibleStage,
    lastVisibleStage,
  };
}

export interface ComposeViewProps {
  taskDraft: string;
  workflowChoices: string[];
  columns?: number;
  rows?: number;
  isFullScreen?: boolean;
  stageScrollOffset?: number;
  selectedWorkflowChoice: string;
  selectedModel?: string;
  reasoningEffort?: string;
  modelStatusNote?: string | null;
  agentModelOverrides?: Record<string, string>;
  availableWorkflows: TuiWorkflowSummary[];
  detectedComplexity?: TaskComplexity;
  loadedCount?: number;
  availableAgentsCount: number;
  availableSkillsCount: number;
  availableMcpCount?: number;
  hasMcpManager?: boolean;
  initialArtifacts?: Record<string, string | { path?: string; content?: string }>;
  attachments?: RunAttachmentMetadata[];
  attachmentNote?: { text: string; isError?: boolean } | null;
  fromStage?: string;
  workingDirectory?: string;
  hasHistory?: boolean;
  autopilotEnabled?: boolean;
  autopilotNote?: string | null;
  uiUrl?: string | null;
  canOpenUi?: boolean;
  uiPendingCount?: number;
  uiAttentionBlink?: boolean;
  uiLinkRef?: React.RefObject<DOMElement>;
}

export function resolveComposeMatchedWorkflow(
  availableWorkflows: TuiWorkflowSummary[],
  selectedWorkflowChoice: string,
  taskDraft: string,
  detectedComplexity?: TaskComplexity,
): TuiWorkflowSummary | undefined {
  if (selectedWorkflowChoice !== "auto") {
    return availableWorkflows.find((w) => w.id === selectedWorkflowChoice);
  }
  return selectAutomaticWorkflow(
    availableWorkflows.map((w) => ({
      ...w,
      routing:
        w.complexities.length > 0
          ? { complexities: w.complexities, keywords: w.keywords, priority: w.priority }
          : undefined,
    })),
    taskDraft,
    detectedComplexity,
  ).selected;
}

export const ComposeView: React.FC<ComposeViewProps> = ({
  taskDraft,
  workflowChoices,
  columns,
  rows,
  isFullScreen,
  stageScrollOffset = 0,
  selectedWorkflowChoice,
  selectedModel,
  reasoningEffort,
  modelStatusNote,
  agentModelOverrides = {},
  availableWorkflows,
  detectedComplexity,
  loadedCount = 0,
  availableAgentsCount,
  availableSkillsCount,
  availableMcpCount = 0,
  hasMcpManager = false,
  initialArtifacts,
  attachments = [],
  attachmentNote,
  fromStage,
  workingDirectory,
  hasHistory = false,
  autopilotEnabled = false,
  autopilotNote = null,
  uiUrl = null,
  canOpenUi = false,
  uiPendingCount = 0,
  uiAttentionBlink = false,
  uiLinkRef,
}) => {
  const matchedWorkflow = resolveComposeMatchedWorkflow(
    availableWorkflows,
    selectedWorkflowChoice,
    taskDraft,
    detectedComplexity,
  );

  // Reserve bordas, margens, rótulo, destaque e atalho. Os IDs são ASCII.
  const largura = columns ? columns - 8 - "Workflow: ".length - "  [Tab] trocar".length - 2 : Infinity;
  let inicio = 0;
  const selecionado = workflowChoices.indexOf(selectedWorkflowChoice);
  let fim = workflowChoices.length;
  let tamanho = workflowChoices.join(" ").length;
  while (fim > selecionado + 1 && tamanho > largura) {
    if (fim === workflowChoices.length) tamanho += 2; // Reticências e espaço.
    tamanho -= workflowChoices[--fim]!.length + 1;
  }
  while (inicio < selecionado && tamanho > largura) {
    if (inicio === 0) tamanho += 2;
    tamanho -= workflowChoices[inicio++]!.length + 1;
  }

  const gateCount =
    matchedWorkflow?.stages?.filter((s) => s.gate === "approval").length ?? 0;
  const optionalCount =
    matchedWorkflow?.stages?.filter((s) => s.optional).length ?? 0;
  const hasAgentModelOverrides = Object.keys(agentModelOverrides).length > 0;
  const hasPreloadMarginZero = Boolean(initialArtifacts || fromStage);
  const hasPreloadRow = Boolean(
    (initialArtifacts && Object.keys(initialArtifacts).length > 0) || fromStage,
  );
  const stageViewport = computeComposeStageViewport({
    stages: matchedWorkflow?.stages ?? [],
    columns,
    rows,
    stageScrollOffset,
    hasAgentModelOverrides,
    hasPreloadMarginZero,
    hasPreloadRow,
    isFullScreen,
  });
  const shortFooter = columns && columns < (hasHistory ? 98 : 82);
  const margin = stageViewport.compact ? 0 : 1;
  const totalStages = matchedWorkflow?.stages?.length ?? 0;
  const scrollArrow =
    stageViewport.scrollOffset > 0 && stageViewport.scrollOffset < stageViewport.maxScrollOffset
      ? "↑↓"
      : stageViewport.scrollOffset === 0
        ? "↓"
        : "↑";
  const stageRangeLabel =
    stageViewport.firstVisibleStage === stageViewport.lastVisibleStage
      ? `etapa ${stageViewport.firstVisibleStage} de ${totalStages}`
      : `etapas ${stageViewport.firstVisibleStage}–${stageViewport.lastVisibleStage} de ${totalStages}`;

  const compactHint = stageViewport.hasOverflow && !stageViewport.showInlineHint ? (
    <Box flexShrink={0}>
      <Text dimColor wrap="truncate-end">
        {`[↑/↓] ${stageViewport.firstVisibleStage}–${stageViewport.lastVisibleStage}/${totalStages}`}
      </Text>
    </Box>
  ) : null;
  const stageLines = (
    <Box flexDirection="column" marginTop={margin} flexShrink={0}>
      {stageViewport.visibleLines.map((line, lineIdx) => (
        <Text key={stageViewport.scrollOffset + lineIdx} wrap="truncate-end">
          {line.map(({ stage, title, badge, arrow }, i) => (
            <React.Fragment key={stage.id}>
              <Text color={stage.optional ? "cyan" : stage.gate === "approval" ? "yellow" : "white"}>
                {title}
              </Text>
              <Text dimColor>{badge}{arrow ? (i === line.length - 1 ? " →" : " → ") : ""}</Text>
            </React.Fragment>
          ))}
        </Text>
      ))}
      {stageViewport.showInlineHint ? (
        <Text dimColor wrap="truncate-end">
          {scrollArrow} Mostrando {stageRangeLabel} · [↑/↓] rolar para ver todas
        </Text>
      ) : null}
    </Box>
  );

  if (stageViewport.minimal) {
    return (
      <Box flexDirection="column" overflow="hidden">
        <Text wrap="truncate-start">❯ {taskDraft.replace(/\s+/g, " ")}▌</Text>
        <Box justifyContent="space-between">
          <Text wrap="truncate-end">[Tab] {matchedWorkflow?.id ?? selectedWorkflowChoice}</Text>
          {compactHint}
        </Box>
        {stageLines}
      </Box>
    );
  }

  return (
    <Box flexDirection="column" marginTop={margin}>
      {/* Task Input Card */}
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor="cyan"
        paddingX={2}
        paddingY={0}
      >
        <Text bold color="cyan" wrap="truncate-end">
          O que vamos construir ou corrigir agora?
        </Text>
        <Box marginY={margin}>
          <Box flexShrink={0}><Text bold color="cyan">{"❯ "}</Text></Box>
          <Text bold={!!taskDraft} dimColor={!taskDraft} wrap="truncate-start">
            {taskDraft ? taskDraft.replace(/\s+/g, " ") : "Descreva a tarefa em linguagem natural..."}
            <Text color="cyan">▌</Text>
          </Text>
        </Box>
        <Box justifyContent="space-between" gap={2}>
          <Text wrap="truncate-end">
            Workflow:{" "}
            {inicio > 0 ? <Text dimColor>… </Text> : null}
            {workflowChoices.slice(inicio, fim).map((id, idx) => (
              <React.Fragment key={id}>
                {idx > 0 ? <Text> </Text> : null}
                {id === selectedWorkflowChoice ? (
                  <Text bold color="black" backgroundColor="cyan">{` ${id} `}</Text>
                ) : (
                  <Text dimColor>{id}</Text>
                )}
              </React.Fragment>
            ))}
            {fim < workflowChoices.length ? <Text dimColor> …</Text> : null}
          </Text>
          <Box flexShrink={0}><Text dimColor>[Tab] trocar</Text></Box>
        </Box>

        <Box justifyContent="space-between" gap={2}>
          <Text wrap="truncate-end">
            Modelo: <Text bold color={selectedModel ? "magenta" : "white"}>
              {selectedModel ?? (shortFooter || modelStatusNote ? "auto" : "auto (padrão do agente/Copilot)")}{reasoningEffort ? ` (${reasoningEffort})` : ""}
            </Text>
            {!shortFooter && !modelStatusNote && autopilotNote ? (
              <Text color={autopilotEnabled ? "yellow" : "cyan"}> · {autopilotNote}</Text>
            ) : null}
          </Text>
          {modelStatusNote ? (
            <Box flexShrink={0}>
              <Text color={modelStatusNote.startsWith("falha") ? "red" : "green"}>{modelStatusNote}</Text>
            </Box>
          ) : null}
          {!modelStatusNote || !shortFooter ? (
            <Box flexShrink={0}><Text dimColor>[Ctrl+P] escolher modelo</Text></Box>
          ) : null}
        </Box>

        <Box justifyContent="space-between" gap={2}>
          <Text wrap="truncate-end">
            {attachments.length > 0 ? (
              <>
                <Text color="cyan" bold>{formatAttachmentBadge(attachments.length)}</Text>
                <Text dimColor>: {attachments.map((a) => a.displayName).join(", ")}</Text>
              </>
            ) : (
              <Text dimColor>Anexos: nenhum (use /attach caminho[:inicio-fim])</Text>
            )}
            {attachmentNote ? (
              <Text color={attachmentNote.isError ? "red" : "green"}> · {attachmentNote.text}</Text>
            ) : null}
          </Text>
          {attachments.length > 0 ? (
            <Box flexShrink={0}><Text dimColor>/detach</Text></Box>
          ) : null}
        </Box>
      </Box>

      {/* Adaptive Routing & Lazy Pool Preview */}
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor="gray"
        paddingX={2}
        paddingY={0}
        marginTop={margin}
      >
        {matchedWorkflow ? (
          <>
            <Box justifyContent="space-between" gap={2}>
              <Text wrap="truncate-end">
                <Text bold color="white">
                  {selectedWorkflowChoice === "auto"
                    ? detectedComplexity
                      ? "Rota detectada:"
                      : "Roteamento adaptativo:"
                    : "Workflow selecionado:"}
                </Text>
                <Text bold color="yellow">
                  {" "}{matchedWorkflow.id}{" "}
                </Text>
                <Text color="magenta">
                  ({matchedWorkflow.complexities.length === 0
                    ? "manual"
                    : detectedComplexity
                      ? complexityLabels[detectedComplexity]
                      : matchedWorkflow.complexities.map((c) => complexityLabels[c]).join("/")})
                </Text>
              </Text>
              <Text dimColor wrap="truncate-end">
                {matchedWorkflow.stageCount} etapas
                {matchedWorkflow.stages ? ` · ${gateCount} aprovações` : ""}
                {optionalCount > 0 ? ` · ${optionalCount} ${optionalCount === 1 ? "opcional" : "opcionais"}` : ""}
              </Text>
              {compactHint}
            </Box>

            {matchedWorkflow.stages && matchedWorkflow.stages.length > 0 ? (
              stageLines
            ) : (
              <Box marginTop={margin}>
                <Text dimColor wrap="truncate-end">{matchedWorkflow.name}</Text>
              </Box>
            )}
          </>
        ) : (
          <Text dimColor>{availableWorkflows.length ? "Selecione um workflow manualmente." : "Nenhum workflow TOML encontrado."}</Text>
        )}

        <Box marginTop={initialArtifacts || fromStage ? 0 : 1} justifyContent="space-between" gap={2}>
          <Text dimColor wrap="truncate-end">
            Catálogo sob demanda: <Text color="white">{availableAgentsCount} agentes</Text> ·{" "}
            <Text color="white">{availableSkillsCount} skills</Text>
            {hasMcpManager || availableMcpCount > 0 ? (
              <>
                {" · "}
                <Text color={availableMcpCount > 0 ? "cyan" : "white"}>
                  {availableMcpCount} {availableMcpCount === 1 ? "MCP" : "MCPs"}
                </Text>
              </>
            ) : null}{" "}
            descobertos
          </Text>
          <Box flexShrink={0}><Text color="green">{loadedCount} carregados em memória</Text></Box>
        </Box>

        {Object.keys(agentModelOverrides).length > 0 ? (
          <Box marginTop={0}>
            <Text dimColor wrap="truncate-end">
              Modelos por papel (~/.devx/config.toml):{" "}
              <Text color="magenta">
                {Object.entries(agentModelOverrides)
                  .map(([agentId, modelId]) => `${agentId}=${modelId}`)
                  .join(" · ")}
              </Text>
            </Text>
          </Box>
        ) : null}

        {(initialArtifacts && Object.keys(initialArtifacts).length > 0) || fromStage ? (
          <Box marginTop={0}>
            <Text dimColor wrap="truncate-end">
              {fromStage ? <Text color="yellow">Iniciar em: {fromStage} · </Text> : null}
              {initialArtifacts && Object.keys(initialArtifacts).length > 0 ? (
                <Text color="cyan">Artefatos pré-carregados: {Object.keys(initialArtifacts).join(", ")}</Text>
              ) : null}
            </Text>
          </Box>
        ) : null}
      </Box>

      {/* Footer Keybindings */}
      {(() => {
        const uiPort = uiUrl ? /:(\d+)$/.exec(uiUrl)?.[1] : undefined;
        const showUiBadge = Boolean(uiUrl || canOpenUi || uiPendingCount > 0);
        const hasPending = uiPendingCount > 0;
        const uiWideLabel = hasPending
          ? uiPort
            ? `🔔 ${uiPendingCount} aguardando · Web :${uiPort} [Ctrl+U]`
            : `🔔 ${uiPendingCount} aguardando na Web [Ctrl+U]`
          : uiUrl
            ? `Web UI: servindo em ${uiUrl} [Ctrl+U]`
            : "[Ctrl+U] Abrir Web UI";
        const uiCompactLabel = hasPending
          ? uiPort
            ? `🔔${uiPendingCount} Web :${uiPort} [Ctrl+U]`
            : `🔔${uiPendingCount} [Ctrl+U]`
          : uiPort
            ? `Web :${uiPort} [Ctrl+U]`
            : "[Ctrl+U] Web";
        const uiMicroLabel = hasPending ? `🔔${uiPendingCount} [Ctrl+U]` : "[Ctrl+U] Web";
        const totalCols = columns || 80;
        // Calcula largura real das combinações de atalhos + badge descontando padding externo da TUI + paddingX (e gap se houver badge).
        const availableCols = Math.max(36, totalCols - (showUiBadge ? 6 : 4));
        const autopilotFull = autopilotEnabled ? "[Ctrl+Y] Piloto:on" : "[Ctrl+Y] Piloto:off";
        const fullItems = [
          "[Enter] Iniciar",
          "[Tab] Workflow",
          "[Ctrl+P] Modelo",
          ...(hasMcpManager ? ["[Ctrl+K] MCPs"] : []),
          autopilotFull,
          ...(hasHistory ? ["[Ctrl+L] Histórico"] : []),
          "[Esc] Sair",
        ];
        const compactItems = [
          "[Enter]",
          "[Tab]",
          "[Ctrl+P]",
          ...(hasMcpManager ? ["[Ctrl+K]"] : []),
          autopilotFull,
          ...(hasHistory ? ["[Ctrl+L]"] : []),
          "[Esc] Sair",
        ];
        const microItems = [
          "[Enter]",
          "[Tab]",
          "[Ctrl+P]",
          ...(hasMcpManager ? ["[Ctrl+K]"] : []),
          "[Ctrl+Y]",
          ...(hasHistory ? ["[Ctrl+L]"] : []),
          "[Esc]",
        ];
        const measureRow = (items: string[], gap: number) =>
          items.reduce((acc, s) => acc + stringWidth(s), 0) + Math.max(0, items.length - 1) * gap;
        const fullGap = totalCols < 114 ? 1 : 2;
        const fullLeftW = measureRow(fullItems, fullGap);
        const compactLeftW = measureRow(compactItems, 1);
        const microLeftW = measureRow(microItems, 1);
        const wideBadgeW = showUiBadge ? stringWidth(uiWideLabel) : 0;
        const compactBadgeW = showUiBadge ? stringWidth(uiCompactLabel) : 0;
        const microBadgeW = showUiBadge ? stringWidth(uiMicroLabel) : 0;

        const canFitFullWithWide = !shortFooter && fullLeftW + wideBadgeW <= availableCols;
        const canFitFullWithCompact = !shortFooter && fullLeftW + compactBadgeW <= availableCols;
        const canFitCompactWithWide = compactLeftW + wideBadgeW <= availableCols;
        const canFitCompactWithCompact = compactLeftW + compactBadgeW <= availableCols;

        const compactFooter = !(canFitFullWithWide || canFitFullWithCompact);
        const microFooter = compactFooter && !canFitCompactWithCompact;
        const uiLabel = !showUiBadge
          ? ""
          : canFitFullWithWide
            ? uiWideLabel
            : canFitFullWithCompact
              ? uiCompactLabel
              : canFitCompactWithWide
                ? uiWideLabel
                : canFitCompactWithCompact
                  ? uiCompactLabel
                  : microLeftW + compactBadgeW <= availableCols
                    ? uiCompactLabel
                    : uiMicroLabel;
        const chosenLeftW = microFooter ? microLeftW : compactFooter ? compactLeftW : fullLeftW;
        const chosenBadgeW = showUiBadge ? stringWidth(uiLabel) : 0;
        const showCwd = Boolean(
          workingDirectory && !compactFooter && chosenLeftW + chosenBadgeW + 18 <= availableCols,
        );
        return (
          <Box marginTop={margin} justifyContent="space-between" gap={2} paddingX={1}>
            <Box gap={compactFooter || totalCols < 114 ? 1 : 2} flexShrink={0}>
              <Text wrap="truncate-end">
                <Text bold color="cyan">[Enter]</Text>{compactFooter ? null : <Text dimColor> Iniciar</Text>}
              </Text>
              <Text wrap="truncate-end">
                <Text bold color="cyan">[Tab]</Text>{compactFooter ? null : <Text dimColor> Workflow</Text>}
              </Text>
              <Text wrap="truncate-end">
                <Text bold color="magenta">[Ctrl+P]</Text>{compactFooter ? null : <Text dimColor> Modelo</Text>}
              </Text>
              {hasMcpManager ? (
                <Text wrap="truncate-end">
                  <Text bold color="cyan">[Ctrl+K]</Text>{compactFooter ? null : <Text dimColor> MCPs</Text>}
                </Text>
              ) : null}
              <Text wrap="truncate-end">
                <Text bold color={autopilotEnabled ? "yellow" : "cyan"}>[Ctrl+Y]</Text>
                {microFooter ? null : (
                  <Text color={autopilotEnabled ? "yellow" : undefined} dimColor={!autopilotEnabled}>
                    {autopilotEnabled ? " Piloto:on" : " Piloto:off"}
                  </Text>
                )}
              </Text>
              {hasHistory ? (
                <Text wrap="truncate-end">
                  <Text bold color="cyan">[Ctrl+L]</Text>{compactFooter ? null : <Text dimColor> Histórico</Text>}
                </Text>
              ) : null}
              <Text wrap="truncate-end">
                <Text bold color="cyan">[Esc]</Text>{microFooter ? null : <Text dimColor> Sair</Text>}
              </Text>
            </Box>
            <Box gap={2} flexShrink={1}>
              {showUiBadge ? (
                <Box ref={uiLinkRef} flexShrink={0}>
                  <Text
                    color={hasPending ? "yellow" : "cyan"}
                    bold={hasPending}
                    inverse={hasPending && uiAttentionBlink}
                    underline={!hasPending && Boolean(uiUrl)}
                    wrap="truncate-end"
                  >
                    {uiLabel}
                  </Text>
                </Box>
              ) : null}
              {showCwd ? <Text dimColor wrap="truncate-start">{workingDirectory}</Text> : null}
            </Box>
          </Box>
        );
      })()}
    </Box>
  );
};
