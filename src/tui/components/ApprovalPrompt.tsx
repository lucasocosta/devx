import { sanitizeTerminalDiffText } from "../../sandbox/git-worktree-sandbox.js";
import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Box } from "ink";
import { Text } from "./Text.js";
import wrapAnsi from "wrap-ansi";
import { eraseLast, useTerminalSize, useModalInput, usePasteGuard, type ModalInput } from "../input.js";
import type { ModalMouseHandler } from "./AgentModal.js";
import type { GateDecision, HumanApprovalRequest } from "../../core/types.js";

export interface ApprovalPromptProps {
  request: HumanApprovalRequest;
  modalInput?: ModalInput;
  modalMouse?: React.MutableRefObject<ModalMouseHandler | null>;
  onResolve: (decision: GateDecision) => void;
  maxPreviewLines?: number;
  initialFeedbackMode?: boolean;
  initialFeedbackText?: string;
}

export const ApprovalPrompt: React.FC<ApprovalPromptProps> = ({
  request,
  modalInput,
  modalMouse,
  onResolve,
  maxPreviewLines = 14,
  initialFeedbackMode = false,
  initialFeedbackText = "",
}) => {
  const isOptionalStage = request.kind === "optional_stage";
  const isOptionalStageRef = useRef(isOptionalStage);
  isOptionalStageRef.current = isOptionalStage;
  const allowSkip = isOptionalStage || request.allowSkip !== false;
  const allowSkipRef = useRef(allowSkip);
  allowSkipRef.current = allowSkip;
  const [feedbackMode, setFeedbackMode] = useState(initialFeedbackMode);
  const [feedbackText, setFeedbackText] = useState(initialFeedbackText);
  const [revertOnSubmit, setRevertOnSubmit] = useState(false);
  const [showDiff, setShowDiff] = useState(false);
  const [scrollOffset, setScrollOffset] = useState(0);

  const hasDiff = Boolean(request.diffSummary || request.cumulativeDiffSummary || request.changePreview);
  const hasDiffRef = useRef(hasDiff);
  hasDiffRef.current = hasDiff;
  const canRevert = Boolean(request.canRevertStage && !isOptionalStage);
  const canRevertRef = useRef(canRevert);
  canRevertRef.current = canRevert;

  const { columns } = useTerminalSize();
  const width = Math.max(1, (columns || 80) - 8);
  const allLines = useMemo(() => {
    if (showDiff && hasDiff) {
      const sections: string[] = [];
      if (request.diffSummary) {
        sections.push(
          `# Diff da etapa (${request.diffSummary.filesChanged} arq, +${request.diffSummary.insertions} -${request.diffSummary.deletions})`,
        );
        if (request.diffSummary.statText) sections.push(request.diffSummary.statText);
        if (request.diffSummary.patch) sections.push(request.diffSummary.patch);
      }
      if (request.cumulativeDiffSummary) {
        sections.push(
          `# Diff acumulado (${request.cumulativeDiffSummary.filesChanged} arq, +${request.cumulativeDiffSummary.insertions} -${request.cumulativeDiffSummary.deletions})`,
        );
        if (request.cumulativeDiffSummary.statText) sections.push(request.cumulativeDiffSummary.statText);
      }
      if (!request.diffSummary && request.changePreview) {
        const src =
          request.changePreview.source === "sdk-experimental"
            ? "SDK experimental"
            : "Git sem preparação (alternativa)";
        sections.push(`# Alterações (${src})`);
        sections.push(request.changePreview.statText);
      }
      const text = sections.join("\n") || "(sem alterações detectadas)";
      return wrapAnsi(sanitizeTerminalDiffText(text).replaceAll("\t", "    "), width, { hard: true, trim: false }).split("\n");
    }
    const paths = request.producedArtifacts?.map((a) => a.relativePath ?? a.path ?? a.key) ?? [];
    const fallback = request.kind === "optional_stage" ? "(sem detalhes adicionais)" : "(saída vazia)";
    const preview = [...paths.map((file) => `Salvo em: ${file}`), request.output || fallback].join("\n");
    return wrapAnsi(sanitizeTerminalDiffText(preview).replaceAll("\t", "    "), width, { hard: true, trim: false }).split("\n");
  }, [
    showDiff,
    hasDiff,
    request.diffSummary,
    request.cumulativeDiffSummary,
    request.changePreview,
    request.kind,
    request.output,
    request.producedArtifacts,
    width,
  ]);
  const maxScroll = Math.max(0, allLines.length - maxPreviewLines);

  useLayoutEffect(() => { setScrollOffset((offset) => Math.min(offset, maxScroll)); }, [maxScroll]);

  const feedbackModeRef = useRef(initialFeedbackMode);
  feedbackModeRef.current = feedbackMode;
  const feedbackTextRef = useRef(initialFeedbackText);
  feedbackTextRef.current = feedbackText;
  const revertOnSubmitRef = useRef(false);
  revertOnSubmitRef.current = revertOnSubmit;
  const maxScrollRef = useRef(maxScroll);
  maxScrollRef.current = maxScroll;
  const onResolveRef = useRef(onResolve);
  onResolveRef.current = onResolve;

  useLayoutEffect(() => {
    setScrollOffset(0);
    setShowDiff(false);
    setRevertOnSubmit(false);
    setFeedbackMode(initialFeedbackMode);
    setFeedbackText(initialFeedbackText);
    feedbackModeRef.current = initialFeedbackMode;
    feedbackTextRef.current = initialFeedbackText;
    revertOnSubmitRef.current = false;
  }, [request.kind, request.workflowId, request.callPath, request.stageId, request.attempt, initialFeedbackMode, initialFeedbackText]);

  const isPaste = usePasteGuard();
  const handleInput = useCallback(
    (
      input: string,
      key: {
        escape: boolean;
        return: boolean;
        backspace: boolean;
        delete: boolean;
        upArrow: boolean;
        downArrow: boolean;
        pageUp: boolean;
        pageDown: boolean;
        ctrl: boolean;
        meta: boolean;
      },
    ) => {
      // Allow scrolling the artifact at any time (even while composing feedback)
      if (key.upArrow) {
        setScrollOffset((prev) => Math.max(0, prev - 1));
        return;
      }
      if (key.downArrow) {
        setScrollOffset((prev) => Math.min(maxScrollRef.current, prev + 1));
        return;
      }
      if (key.pageUp) {
        setScrollOffset((prev) => Math.max(0, prev - 6));
        return;
      }
      if (key.pageDown) {
        setScrollOffset((prev) => Math.min(maxScrollRef.current, prev + 6));
        return;
      }

      if (feedbackModeRef.current) {
        if (key.escape) {
          feedbackModeRef.current = false;
          feedbackTextRef.current = "";
          revertOnSubmitRef.current = false;
          setFeedbackMode(false);
          setFeedbackText("");
          setRevertOnSubmit(false);
          return;
        }
        if (key.return) {
          const trimmed = feedbackTextRef.current.trim();
          const shouldRevert = revertOnSubmitRef.current;
          feedbackModeRef.current = false;
          feedbackTextRef.current = "";
          revertOnSubmitRef.current = false;
          setFeedbackMode(false);
          setFeedbackText("");
          setRevertOnSubmit(false);
          if (isOptionalStageRef.current) {
            onResolveRef.current({
              action: "approve",
              ...(trimmed ? { feedback: trimmed } : {}),
            });
          } else {
            onResolveRef.current({
              action: "revise",
              feedback: trimmed || "Por favor, revise esta etapa.",
              ...(shouldRevert ? { revertChanges: true } : {}),
            });
          }
          return;
        }
        if (key.backspace || key.delete) {
          feedbackTextRef.current = eraseLast(feedbackTextRef.current);
          setFeedbackText(feedbackTextRef.current);
          return;
        }
        if (!key.ctrl && !key.meta && input) {
          feedbackTextRef.current += input;
          setFeedbackText(feedbackTextRef.current);
        }
        return;
      }

      if (key.ctrl || key.meta || isPaste(input, key)) return;
      const lower = input.toLowerCase();
      if (isOptionalStageRef.current) {
        if (key.return || lower === "e" || lower === "a") {
          onResolveRef.current({ action: "approve" });
        } else if (lower === "n" || lower === "r") {
          feedbackModeRef.current = true;
          setFeedbackMode(true);
        } else if (lower === "s") {
          onResolveRef.current({ action: "skip" });
        } else if (lower === "q") {
          onResolveRef.current({ action: "abort", feedback: "Abortado pelo usuário na etapa opcional" });
        }
        return;
      }
      if (key.return || lower === "a") {
        onResolveRef.current({ action: "approve" });
      } else if (lower === "r") {
        revertOnSubmitRef.current = false;
        setRevertOnSubmit(false);
        feedbackModeRef.current = true;
        setFeedbackMode(true);
      } else if (lower === "x" && canRevertRef.current) {
        revertOnSubmitRef.current = true;
        setRevertOnSubmit(true);
        feedbackModeRef.current = true;
        setFeedbackMode(true);
      } else if (lower === "d" && hasDiffRef.current) {
        setShowDiff((prev) => !prev);
        setScrollOffset(0);
      } else if (lower === "s" && allowSkipRef.current) {
        onResolveRef.current({ action: "skip" });
      } else if (lower === "q") {
        onResolveRef.current({ action: "abort", feedback: "Abortado pelo usuário na TUI" });
      }
    },
    [isPaste],
  );

  useModalInput(handleInput, modalInput);
  useLayoutEffect(() => {
    if (!modalMouse) return;
    modalMouse.current = ({ kind }) => {
      if (kind === "wheel_down" || kind === "wheel_up") {
        const delta = kind === "wheel_down" ? 3 : -3;
        setScrollOffset((prev) => Math.max(0, Math.min(maxScrollRef.current, prev + delta)));
      }
    };
    return () => { modalMouse.current = null; };
  }, [modalMouse]);

  const clampedScroll = Math.min(scrollOffset, maxScroll);
  const visibleLines = allLines.slice(clampedScroll, clampedScroll + maxPreviewLines);
  const startLine = clampedScroll + 1;
  const endLine = Math.min(allLines.length, clampedScroll + visibleLines.length);

  return (
    <Box flexDirection="column" marginTop={1}>
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor={isOptionalStage ? "cyan" : "yellow"}
        paddingX={2}
        paddingY={0}
      >
        <Box justifyContent="space-between" gap={2}>
          <Text bold color={isOptionalStage ? "cyan" : "yellow"} wrap="truncate">
            {isOptionalStage
              ? `ETAPA OPCIONAL · ${request.stageTitle}`
              : `APROVAÇÃO · ${request.stageTitle} (tentativa ${request.attempt})`}
          </Text>
          <Box flexShrink={0}><Text color={isOptionalStage ? "cyan" : "yellow"}>
            linhas {startLine}-{endLine} / {allLines.length} ▲▼
          </Text></Box>
        </Box>
        <Text dimColor wrap="truncate">
          {sanitizeTerminalDiffText(request.summary).replace(/\s+/g, " ")}
        </Text>
        {request.verdict ? (
          <Text color="magenta" bold wrap="truncate">
            Veredito: {request.verdict.field}={request.verdict.value} → {request.verdict.target}
          </Text>
        ) : null}
        {request.diffSummary ? (
          <Text color="green" wrap="truncate">
            Diff etapa: +{request.diffSummary.insertions} -{request.diffSummary.deletions} em {request.diffSummary.filesChanged} arq
            {request.cumulativeDiffSummary
              ? ` · Acum: +${request.cumulativeDiffSummary.insertions} -${request.cumulativeDiffSummary.deletions} (${request.cumulativeDiffSummary.filesChanged} arq)`
              : ""}
            {showDiff ? " [vendo diff]" : " · [d] ver diff"}
          </Text>
        ) : request.changePreview ? (
          <Text color="green" wrap="truncate">
            Alterações ({request.changePreview.source === "sdk-experimental" ? "SDK" : "git"}): +{request.changePreview.insertions} -{request.changePreview.deletions} em {request.changePreview.filesChanged} arq
            {showDiff ? " [vendo diff]" : " · [d] ver diff"}
          </Text>
        ) : null}

        <Box flexDirection="column" marginY={1}>
          {visibleLines.map((line, idx) => {
            const isHeading = line.trimStart().startsWith("#");
            return (
              <Text
                wrap="truncate"
                key={`gate-line-${clampedScroll + idx}`}
                bold={isHeading}
                color={isHeading ? "cyan" : "white"}
              >
                {line || " "}
              </Text>
            );
          })}
        </Box>

        {feedbackMode ? (
          <>
            <Text color={revertOnSubmit ? "yellow" : "cyan"} wrap="truncate">
              {isOptionalStage
                ? `▸ Orientação para executar · ${request.stageTitle}`
                : revertOnSubmit
                  ? `▸ Rejeitar e reverter etapa · ${request.stageTitle}`
                  : `▸ Feedback de revisão · ${request.stageTitle}`}
            </Text>
            <Text wrap="truncate-start">❯ {feedbackText.replace(/[\r\n]/g, " ")}▌</Text>
            <Text>{isOptionalStage ? "Enter executa · Esc cancela" : "Enter envia · Esc cancela"}</Text>
          </>
        ) : isOptionalStage ? (
          <>
            <Text>
              <Text bold color="black" backgroundColor="cyan"> [e/Enter] Executar </Text>
              <Text color="yellow"> [n] Com orientação </Text>
              <Text>[s] Pular </Text>
              <Text color="red">[q] Abortar</Text>
            </Text>
            <Text dimColor>[↑/↓ / PgUp / PgDn] ler detalhes da etapa</Text>
          </>
        ) : (
          <>
            <Text wrap="truncate">
              <Text bold color="black" backgroundColor="green"> [a/Enter] Aprovar </Text>
              <Text color="cyan"> [r] Revisar </Text>
              {canRevert ? <Text color="yellow">[x] Rejeitar e reverter </Text> : null}
              <Text color="red">[q] Abortar</Text>
            </Text>
            <Text dimColor wrap="truncate">
              {hasDiff ? (showDiff ? "[d] Saída · " : "[d] Diff · ") : ""}
              {allowSkip
                ? "[s] Pular · [↑/↓ / PgUp / PgDn] rolar conteúdo"
                : "[↑/↓ / PgUp / PgDn] rolar conteúdo · aprovação obrigatória"}
            </Text>
          </>
        )}
      </Box>
    </Box>
  );
};
