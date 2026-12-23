import { sanitizeTerminalDiffText } from "../../sandbox/git-worktree-sandbox.js";
import path from "node:path";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Box } from "ink";
import { Text } from "./Text.js";
import { statusLabels } from "../../core/labels.js";
import {
  formatSessionDuration,
  formatSessionShortDate,
  sessionStatusIcon,
  truncateSingleLine,
} from "../../core/session-format.js";
import { normalizeWorkingDirectory } from "../../core/session-store.js";
import type {
  SessionRecord,
  SessionStats,
  SessionStore,
  SessionSummary,
} from "../../core/session-store.js";
import {
  formatAiCreditsBadge,
  formatCompactTokens,
  formatUsageDetails,
} from "../../core/usage.js";
import type { ModalMouseHandler } from "./AgentModal.js";
import { useModalInput, useVisibleRows, type ModalInput } from "../input.js";

export interface SessionHistoryModalProps {
  sessionStore: SessionStore;
  workingDirectory: string;
  modalInput?: ModalInput;
  maxContentLines?: number;
  modalMouse?: React.MutableRefObject<ModalMouseHandler | null>;
  firstListRow?: number;
  onOpenSession: (session: SessionRecord) => void;
  onResumeSession: (session: SessionRecord) => void | Promise<void>;
  onClose: () => void;
}

function statusColor(status: string): string {
  switch (status) {
    case "completed":
      return "green";
    case "blocked":
    case "awaiting_approval":
      return "yellow";
    case "failed":
    case "aborted":
      return "red";
    case "running":
      return "cyan";
    default:
      return "gray";
  }
}

export const SessionHistoryModal: React.FC<SessionHistoryModalProps> = ({
  sessionStore,
  workingDirectory,
  modalInput,
  maxContentLines,
  modalMouse,
  firstListRow = 7,
  onOpenSession,
  onResumeSession,
  onClose,
}) => {
  const [tab, setTab] = useState<"sessions" | "stats">("sessions");
  const [scopeAll, setScopeAll] = useState(false);
  const [includeSimulated, setIncludeSimulated] = useState(false);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [stats, setStats] = useState<SessionStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [cursor, setCursor] = useState(0);
  const [statsScroll, setStatsScroll] = useState(0);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const loadVersion = useRef(0);

  const refresh = useCallback(
    async (nextScopeAll: boolean, nextIncludeSimulated: boolean) => {
      const version = ++loadVersion.current;
      setLoading(true);
      try {
        const [list, computedStats] = await Promise.all([
          sessionStore.list({
            workingDirectory,
            all: nextScopeAll,
            limit: 100,
          }),
          sessionStore.stats({
            workingDirectory,
            all: nextScopeAll,
            includeSimulated: nextIncludeSimulated,
          }),
        ]);
        if (version !== loadVersion.current) return;
        setSessions(list);
        setStats(computedStats);
        setCursor((prev) => (list.length === 0 ? 0 : Math.min(prev, list.length - 1)));
      } catch (err) {
        if (version !== loadVersion.current) return;
        setStatusNote(err instanceof Error ? err.message : String(err));
      } finally {
        if (version === loadVersion.current) setLoading(false);
      }
    },
    [sessionStore, workingDirectory],
  );

  useEffect(() => {
    void refresh(scopeAll, includeSimulated);
    return () => { ++loadVersion.current; };
  }, [refresh, scopeAll, includeSimulated]);

  const statsLines = useMemo(() => {
    if (!stats) return [];
    const lines: Array<{ text: string; color?: string; bold?: boolean; dim?: boolean }> = [];
    if (stats.totalSessions === 0) {
      lines.push({ text: "Nenhuma sessão contabilizada neste escopo.", dim: true });
      if (stats.excludedSimulatedCount > 0) {
        lines.push({
          text: `${stats.excludedSimulatedCount} sessões simuladas (--mock/--replay) ocultas. Pressione [m] para incluí-las.`,
          color: "yellow",
        });
      }
      return lines;
    }

    const completed = stats.byStatus.completed ?? 0;
    const blocked = stats.byStatus.blocked ?? 0;
    const failed = stats.byStatus.failed ?? 0;
    const aborted = stats.byStatus.aborted ?? 0;
    lines.push({
      text: `Sessões: ${stats.totalSessions} (✓ ${completed} ok${blocked > 0 ? ` · ⊘ ${blocked} bloq.` : ""} · ✗ ${failed} falhas · ✗ ${aborted} abort.) · Sucesso: ${String(stats.successRate).replace(".", ",")}%`,
      bold: true,
      color: "white",
    });
    lines.push({
      text: `Tempo: ${formatSessionDuration(stats.totalDurationMs)} (média ${formatSessionDuration(stats.averageDurationMs)}/sessão) · ${stats.totalSteps} etapas · ${stats.totalToolCalls} ferramentas`,
      color: "cyan",
    });
    lines.push({
      text: `Gastos: ${formatUsageDetails(stats.usage)}`,
      color: "yellow",
      bold: true,
    });

    if (stats.byWorkflow.length > 0) {
      lines.push({ text: "Por workflow:", bold: true, color: "white" });
      for (const wf of stats.byWorkflow) {
        const finished = wf.completed + wf.failed + wf.aborted;
        const rate = finished > 0 ? Math.round((wf.completed / finished) * 100) : 0;
        const blockedSuffix = wf.blocked > 0 ? ` · ${wf.blocked} bloq.` : "";
        lines.push({
          text: `  ${wf.workflowId.padEnd(15)} ${String(wf.sessions).padStart(2)}x · ${rate}% ok${blockedSuffix} · ${formatSessionDuration(wf.durationMs).padEnd(7)} · ${formatAiCreditsBadge(wf.usage)}`,
        });
      }
    }

    if (stats.byModel.length > 0) {
      lines.push({ text: "Por modelo:", bold: true, color: "white" });
      for (const m of stats.byModel) {
        const totalTok = m.usage.inputTokens + m.usage.outputTokens;
        lines.push({
          text: `  ${m.model.padEnd(22)} ${String(m.usage.calls).padStart(3)} cham. · ${formatAiCreditsBadge(m.usage)} · ${formatCompactTokens(totalTok)} tok`,
          color: "magenta",
        });
      }
    }

    if (stats.excludedSimulatedCount > 0) {
      lines.push({
        text: `Nota: ${stats.excludedSimulatedCount} sessões simuladas ignoradas ([m] inclui).`,
        dim: true,
      });
    }
    return lines;
  }, [stats]);

  const fallbackRows = useVisibleRows(12, 12);
  // Margem, bordas, título, duas linhas de espaçamento e duas de rodapé.
  const bodyRows = Math.max(1, (maxContentLines ?? fallbackRows) - 8);
  const statsMaxScroll = Math.max(0, statsLines.length - bodyRows - 1);

  const stateRef = useRef({
    tab,
    scopeAll,
    includeSimulated,
    sessions,
    cursor,
    confirmDeleteId,
    statsMaxScroll,
  });
  stateRef.current = {
    tab,
    scopeAll,
    includeSimulated,
    sessions,
    cursor,
    confirmDeleteId,
    statsMaxScroll,
  };

  useModalInput((input, key) => {
    const st = stateRef.current;
    const lower = input.toLowerCase();

    if (key.ctrl && lower === "l") {
      onClose();
      return;
    }
    if (key.ctrl || (key.meta && !key.escape)) return;
    if (st.confirmDeleteId) {
      if (lower === "d" || lower === "s" || key.return) {
        const idToDelete = st.confirmDeleteId;
        setConfirmDeleteId(null);
        setLoading(true);
        setStatusNote(`Removendo ${idToDelete}...`);
        void sessionStore
          .delete(idToDelete)
          .then(() => {
            setStatusNote(`Sessão ${idToDelete} removida.`);
            return refresh(st.scopeAll, st.includeSimulated);
          })
          .catch((err) => {
            setLoading(false);
            setStatusNote(err instanceof Error ? err.message : String(err));
          });
        return;
      }
      if (key.escape || lower === "n") {
        setConfirmDeleteId(null);
        setStatusNote(null);
        return;
      }
      return;
    }

    if (key.escape) {
      onClose();
      return;
    }

    if (loading) return;
    if (key.tab) {
      const nextTab = st.tab === "sessions" ? "stats" : "sessions";
      setTab(nextTab);
      setStatsScroll(0);
      setStatusNote(null);
      return;
    }

    if (lower === "a") {
      setScopeAll((prev) => !prev);
      setCursor(0);
      setStatsScroll(0);
      setStatusNote(null);
      return;
    }

    if (st.tab === "stats") {
      if (lower === "m") {
        setIncludeSimulated((prev) => !prev);
        setStatsScroll(0);
        return;
      }
      if (key.upArrow) {
        setStatsScroll((prev) => Math.max(0, prev - 1));
        return;
      }
      if (key.downArrow) {
        setStatsScroll((prev) => Math.min(st.statsMaxScroll, prev + 1));
        return;
      }
      if (key.pageUp) {
        setStatsScroll((prev) => Math.max(0, prev - 5));
        return;
      }
      if (key.pageDown) {
        setStatsScroll((prev) => Math.min(st.statsMaxScroll, prev + 5));
        return;
      }
      return;
    }

    if (st.sessions.length === 0) return;

    if (key.upArrow) {
      setCursor((prev) => (prev - 1 + st.sessions.length) % st.sessions.length);
      setStatusNote(null);
      return;
    }
    if (key.downArrow) {
      setCursor((prev) => (prev + 1) % st.sessions.length);
      setStatusNote(null);
      return;
    }
    if (key.pageUp) {
      setCursor((prev) => Math.max(0, prev - 5));
      setStatusNote(null);
      return;
    }
    if (key.pageDown) {
      setCursor((prev) => Math.min(st.sessions.length - 1, prev + 5));
      setStatusNote(null);
      return;
    }

    const selected = st.sessions[st.cursor];
    if (!selected) return;

    if (key.return || lower === "r") {
      const resume = !key.return;
      if (resume && normalizeWorkingDirectory(selected.workingDirectory) !== normalizeWorkingDirectory(workingDirectory)) {
        setStatusNote(`Outro projeto. Use devx resume ${selected.runId} no terminal.`);
        return;
      }
      if (resume && selected.worktree && selected.worktree.status !== "active") {
        setStatusNote("A worktree já foi finalizada e não pode ser retomada.");
        return;
      }
      if (resume && !selected.resumableFromStage) {
        setStatusNote("Não há etapa pendente para retomar nesta sessão.");
        return;
      }
      const version = loadVersion.current;
      setLoading(true);
      void sessionStore.get(selected.runId)
        .then((record) => {
          if (version !== loadVersion.current) return;
          if (!record) {
            setStatusNote(`Sessão ${selected.runId} não encontrada em disco.`);
            return;
          }
          if (resume) return onResumeSession(record);
          onOpenSession(record);
        })
        .catch((err) => setStatusNote(err instanceof Error ? err.message : String(err)))
        .finally(() => {
          if (version === loadVersion.current) setLoading(false);
        });
      return;
    }

    if (lower === "d") {
      setConfirmDeleteId(selected.runId);
      setStatusNote(null);
    }
  }, modalInput);

  const selectedSession = sessions[cursor];
  const listStart = Math.max(
    0,
    Math.min(cursor - Math.floor(bodyRows / 2), Math.max(0, sessions.length - bodyRows)),
  );
  const visibleSessions = sessions.slice(listStart, listStart + bodyRows);
  const offset = Math.min(statsScroll, statsMaxScroll);
  const visibleStats = statsLines.slice(offset, offset + bodyRows + 1);

  useLayoutEffect(() => {
    if (!modalMouse) return;
    modalMouse.current = (event) => {
      if (loading || confirmDeleteId) return;
      if (event.kind === "wheel_up" || event.kind === "wheel_down") {
        const delta = event.kind === "wheel_up" ? -1 : 1;
        if (tab === "stats") setStatsScroll(Math.max(0, Math.min(statsMaxScroll, offset + delta)));
        else setCursor((prev) => Math.max(0, Math.min(sessions.length - 1, prev + delta)));
      } else if (event.kind === "left_press" && tab === "sessions") {
        const row = event.y - firstListRow;
        if (row >= 0 && row < visibleSessions.length) {
          setCursor(listStart + row);
          setStatusNote(null);
        }
      }
    };
    return () => { modalMouse.current = null; };
  }, [modalMouse, loading, confirmDeleteId, tab, statsMaxScroll, offset, sessions.length,
      firstListRow, visibleSessions.length, listStart]);

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor="cyan"
      paddingX={1}
      marginTop={1}
      width="100%"
    >
      {/* Title & Tabs */}
      <Box justifyContent="space-between" gap={2} width="100%">
        <Text wrap="truncate-end">
          <Text bold color="cyan">Histórico</Text>
          <Text dimColor> · </Text>
          {tab === "sessions" ? (
            <Text bold color="black" backgroundColor="cyan">{" Sessões "}</Text>
          ) : (
            <Text dimColor>Sessões</Text>
          )}
          <Text> </Text>
          {tab === "stats" ? (
            <Text bold color="black" backgroundColor="yellow">{" Métricas "}</Text>
          ) : (
            <Text dimColor>Métricas</Text>
          )}
        </Text>
        <Box flexShrink={1}>
          <Text dimColor wrap="truncate-end">
            {scopeAll ? "Todos os projetos" : path.basename(workingDirectory)}
            {loading ? " · carregando..." : ` · ${sessions.length}`}
          </Text>
        </Box>
      </Box>

      {tab === "sessions" ? (
        <>
          <Box flexDirection="column" marginTop={1} height={bodyRows} overflow="hidden">
            {loading && sessions.length === 0 ? (
              <Text dimColor>Carregando histórico de sessões...</Text>
            ) : visibleSessions.length === 0 ? (
              <Text dimColor>
                Nenhuma sessão salva neste escopo. Pressione [a] para ver todos os projetos.
              </Text>
            ) : (
              visibleSessions.map((s, idx) => {
                const active = listStart + idx === cursor;
                const icon = sessionStatusIcon(s.status);
                const when = formatSessionShortDate(s.startedAt);
                const dur = formatSessionDuration(s.durationMs);
                const cost = formatAiCreditsBadge(s.usage);
                const tags: string[] = [];
                if (s.simulated) tags.push(s.runtimeName.startsWith("mock") ? "mock" : "replay");
                if (s.worktree) {
                  const wtLabels: Record<string, string> = {
                    active: "ativa",
                    applied: "aplicada",
                    kept: "mantida",
                    discarded: "descartada",
                  };
                  tags.push(`wt:${sanitizeTerminalDiffText(s.worktree.branch)} (${wtLabels[s.worktree.status] ?? s.worktree.status})`);
                }
                if (s.resumableFromStage) tags.push("retomável");
                const tagStr = tags.length > 0 ? ` [${tags.join(",")}]` : "";
                const proj = scopeAll ? ` · ${path.basename(s.workingDirectory)}` : "";
                return (
                  <Text
                    key={s.runId}
                    wrap="truncate-end"
                    bold={active}
                    color={active ? "cyan" : "white"}
                  >
                    {active ? "❯ " : "  "}
                    <Text color={statusColor(s.status)}>{icon}</Text>
                    {` ${when} · ${s.workflowId} · ${s.completedStages}/${s.totalStages} · ${dur} · ${cost}${tagStr}${proj} · ${truncateSingleLine(s.task, 48)}`}
                  </Text>
                );
              })
            )}
          </Box>

          {/* Selected Session Preview Strip */}
          <Box flexDirection="column" marginTop={1}>
            {confirmDeleteId ? (
              <Text bold color="yellow" wrap="truncate-end">
                Confirmar exclusão de {confirmDeleteId}? [d/s] Sim · [n/Esc] Cancelar
              </Text>
            ) : statusNote ? (
              <Text color="yellow" wrap="truncate-end">
                {statusNote}
              </Text>
            ) : selectedSession ? (
              <Text dimColor wrap="truncate-end">
                {selectedSession.runId} · {statusLabels[selectedSession.status] ?? selectedSession.status}
                {selectedSession.status === "blocked" && selectedSession.blocker?.reason
                  ? ` · ${selectedSession.blocker.reason}`
                  : ` · ${selectedSession.executedSteps} passos · ${selectedSession.toolCalls} ferramentas · ${formatUsageDetails(selectedSession.usage)}`}
              </Text>
            ) : (
              <Text dimColor wrap="truncate-end">
                As execuções são salvas automaticamente em ~/.devx/sessions/
              </Text>
            )}
            <Text dimColor wrap="truncate-end">
              {selectedSession?.resumableFromStage
                ? `Retomável em "${selectedSession.resumableFromStage}" · [Enter] Abrir · [r] Retomar · [d] Excluir · [a] Escopo · [Tab] Métricas · [Esc] Fechar`
                : `[↑/↓] Navegar · [Enter] Abrir · [d] Excluir · [a] Escopo · [Tab] Métricas · [Esc] Fechar`}
            </Text>
          </Box>
        </>
      ) : (
        <>
          <Box flexDirection="column" marginTop={1} height={bodyRows + 1} overflow="hidden">
            {visibleStats.map((line, idx) => (
              <Text
                key={idx}
                wrap="truncate-end"
                color={line.color}
                bold={line.bold}
                dimColor={line.dim}
              >
                {line.text}
              </Text>
            ))}
          </Box>
          <Box marginTop={1}>
            <Text dimColor wrap="truncate-end">
              [↑/↓] Rolar · [a] {scopeAll ? "Só este projeto" : "Todos os projetos"} · [m]{" "}
              {includeSimulated ? "Ocultar" : "Incluir"} simuladas · [Tab] Sessões · [Esc] Fechar
            </Text>
          </Box>
        </>
      )}
    </Box>
  );
};
