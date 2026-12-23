import { sanitizeTerminalDiffText } from "../../sandbox/git-worktree-sandbox.js";
import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Box } from "ink";
import { Text } from "./Text.js";
import wrapAnsi from "wrap-ansi";
import { useModalInput, usePasteGuard, useTerminalSize, type ModalInput } from "../input.js";
import type {
  WorktreeFinalizeDecision,
  WorktreeFinalizeRequest,
} from "../../core/types.js";

export interface WorktreeFinalizePromptProps {
  request: WorktreeFinalizeRequest;
  modalInput?: ModalInput;
  onResolve: (decision: WorktreeFinalizeDecision) => void;
  maxPreviewLines?: number;
}

export const WorktreeFinalizePrompt: React.FC<WorktreeFinalizePromptProps> = ({
  request,
  modalInput,
  onResolve,
  maxPreviewLines = 10,
}) => {
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [scrollOffset, setScrollOffset] = useState(0);

  const confirmDiscardRef = useRef(confirmDiscard);
  confirmDiscardRef.current = confirmDiscard;
  const onResolveRef = useRef(onResolve);
  onResolveRef.current = onResolve;

  const { columns } = useTerminalSize();
  const width = Math.max(1, (columns || 80) - 8);

  const allLines = useMemo(() => {
    const wrap = (text: string, style: { color?: string; bold?: boolean } = {}) =>
      wrapAnsi(sanitizeTerminalDiffText(text).replaceAll("\t", "    "), width, { hard: true, trim: false })
        .split("\n").map((line) => ({ line, ...style }));
    // O motivo diz o que fazer: vem inteiro, no início da área rolável.
    const error = request.lastApplyError;
    const failure = error
      ? [
          ...wrap(`✗ Não foi possível aplicar: ${error.reason ?? "conflito"}`, { color: "red", bold: true }),
          ...(error.conflicts?.length ? wrap(`Conflitos: ${error.conflicts.join(", ")}`, { color: "yellow" }) : []),
          { line: "" },
        ]
      : [];
    const raw =
      request.diffSummary.statText ||
      (request.diffSummary.filesChanged === 0
        ? "Nenhuma alteração acumulada nesta worktree."
        : `${request.diffSummary.filesChanged} arquivo(s) alterado(s)`);
    return [...failure, ...wrap(raw)] as Array<{ line: string; color?: string; bold?: boolean }>;
  }, [request.diffSummary, request.lastApplyError, width]);

  const maxScroll = Math.max(0, allLines.length - maxPreviewLines);
  const maxScrollRef = useRef(maxScroll);
  maxScrollRef.current = maxScroll;

  useLayoutEffect(() => {
    setScrollOffset(0);
    setConfirmDiscard(false);
    confirmDiscardRef.current = false;
  }, [request.runId, request.lastApplyError?.reason]);

  const isPaste = usePasteGuard();
  const handleInput = useCallback(
    (
      input: string,
      key: {
        escape: boolean;
        return: boolean;
        upArrow: boolean;
        downArrow: boolean;
        pageUp: boolean;
        pageDown: boolean;
        ctrl: boolean;
        meta: boolean;
      },
    ) => {
      if (key.upArrow) {
        setScrollOffset((prev) => Math.max(0, prev - 1));
        return;
      }
      if (key.downArrow) {
        setScrollOffset((prev) => Math.min(maxScrollRef.current, prev + 1));
        return;
      }
      if (key.pageUp) {
        setScrollOffset((prev) => Math.max(0, prev - 5));
        return;
      }
      if (key.pageDown) {
        setScrollOffset((prev) => Math.min(maxScrollRef.current, prev + 5));
        return;
      }
      if (key.ctrl || key.meta || isPaste(input, key)) return;

      const lower = input.toLowerCase();
      if (confirmDiscardRef.current) {
        if (lower === "s" || lower === "y") {
          confirmDiscardRef.current = false;
          setConfirmDiscard(false);
          onResolveRef.current({ action: "discard" });
        } else if (key.escape || lower === "n") {
          confirmDiscardRef.current = false;
          setConfirmDiscard(false);
        }
        return;
      }

      if (lower === "1" || lower === "a") {
        onResolveRef.current({ action: "apply" });
      } else if (key.return || lower === "2" || lower === "k" || key.escape) {
        onResolveRef.current({ action: "keep" });
      } else if (lower === "3" || lower === "d") {
        confirmDiscardRef.current = true;
        setConfirmDiscard(true);
      }
    },
    [isPaste],
  );

  useModalInput(handleInput, modalInput);

  const clampedScroll = Math.min(scrollOffset, maxScroll);
  const visibleLines = allLines.slice(clampedScroll, clampedScroll + maxPreviewLines);

  return (
    <Box flexDirection="column" marginTop={1}>
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor={request.lastApplyError ? "red" : "green"}
        paddingX={2}
        paddingY={0}
      >
        <Box justifyContent="space-between" gap={2}>
          <Text bold color="green" wrap="truncate">
            FINALIZAR WORKTREE · {sanitizeTerminalDiffText(request.branch)}
          </Text>
          <Box flexShrink={0}>
            <Text color="cyan">
              +{request.diffSummary.insertions} -{request.diffSummary.deletions} ({request.diffSummary.filesChanged} arq)
            </Text>
          </Box>
        </Box>

        <Box flexDirection="column" marginY={1}>
          {visibleLines.map(({ line, ...style }, idx) => (
            <Text key={`wt-line-${clampedScroll + idx}`} wrap="truncate" {...style}>
              {line || " "}
            </Text>
          ))}
        </Box>

        {confirmDiscard ? (
          <Text color="red" bold wrap="truncate">
            Confirmar descarte da worktree e da branch? [s] Sim · [n/Esc] Cancelar
          </Text>
        ) : (
          <>
            <Text wrap="truncate">
              <Text bold color="black" backgroundColor="green"> [1/a] Aplicar no repo </Text>
              <Text color="cyan"> [2/k/Enter] Manter branch </Text>
              <Text color="red">[3/d] Descartar</Text>
            </Text>
            <Text dimColor wrap="truncate">
              Branch isolada preservada até sua escolha · [↑/↓] rolar resumo
            </Text>
          </>
        )}
      </Box>
    </Box>
  );
};
