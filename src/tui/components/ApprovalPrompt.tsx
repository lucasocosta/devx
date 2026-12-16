import React, { useCallback, useEffect, useRef, useState } from "react";
import { Box, Text, useInput } from "ink";
import { eraseLast } from "../input.js";
import type { GateDecision, HumanApprovalRequest } from "../../core/types.js";

export interface ApprovalPromptProps {
  request: HumanApprovalRequest;
  onResolve: (decision: GateDecision) => void;
  maxPreviewLines?: number;
  initialFeedbackMode?: boolean;
  initialFeedbackText?: string;
}

export const ApprovalPrompt: React.FC<ApprovalPromptProps> = ({
  request,
  onResolve,
  maxPreviewLines = 14,
  initialFeedbackMode = false,
  initialFeedbackText = "",
}) => {
  const [feedbackMode, setFeedbackMode] = useState(initialFeedbackMode);
  const [feedbackText, setFeedbackText] = useState(initialFeedbackText);
  const [scrollOffset, setScrollOffset] = useState(0);

  const allLines = request.output ? request.output.split("\n") : ["(saída vazia)"];
  const maxScroll = Math.max(0, allLines.length - maxPreviewLines);

  useEffect(() => { setScrollOffset((offset) => Math.min(offset, maxScroll)); }, [maxScroll]);

  const feedbackModeRef = useRef(initialFeedbackMode);
  feedbackModeRef.current = feedbackMode;
  const feedbackTextRef = useRef(initialFeedbackText);
  feedbackTextRef.current = feedbackText;
  const maxScrollRef = useRef(maxScroll);
  maxScrollRef.current = maxScroll;
  const onResolveRef = useRef(onResolve);
  onResolveRef.current = onResolve;

  useEffect(() => {
    setScrollOffset(0);
    setFeedbackMode(initialFeedbackMode);
    setFeedbackText(initialFeedbackText);
    feedbackModeRef.current = initialFeedbackMode;
    feedbackTextRef.current = initialFeedbackText;
  }, [request.stageId, request.attempt, initialFeedbackMode, initialFeedbackText]);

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
          setFeedbackMode(false);
          setFeedbackText("");
          return;
        }
        if (key.return) {
          const trimmed = feedbackTextRef.current.trim();
          feedbackModeRef.current = false;
          feedbackTextRef.current = "";
          setFeedbackMode(false);
          setFeedbackText("");
          onResolveRef.current({
            action: "revise",
            feedback: trimmed || "Por favor, revise esta etapa.",
          });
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

      if (key.ctrl || key.meta) return;
      const lower = input.toLowerCase();
      if (lower === "a") {
        onResolveRef.current({ action: "approve" });
      } else if (lower === "r") {
        feedbackModeRef.current = true;
        setFeedbackMode(true);
      } else if (lower === "s") {
        onResolveRef.current({ action: "skip" });
      } else if (lower === "q") {
        onResolveRef.current({ action: "abort", feedback: "Abortado pelo usuário na TUI" });
      }
    },
    [],
  );

  useInput(handleInput);

  const clampedScroll = Math.min(scrollOffset, maxScroll);
  const visibleLines = allLines.slice(clampedScroll, clampedScroll + maxPreviewLines);
  const startLine = clampedScroll + 1;
  const endLine = Math.min(allLines.length, clampedScroll + visibleLines.length);

  return (
    <Box flexDirection="column" marginTop={1}>
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor="yellow"
        paddingX={2}
        paddingY={0}
      >
        <Box justifyContent="space-between" gap={2}>
          <Text bold color="yellow">
            APROVAÇÃO · {request.stageTitle} (tentativa {request.attempt})
          </Text>
          <Text color="yellow">
            linhas {startLine}-{endLine} / {allLines.length} ▲▼
          </Text>
        </Box>
        <Text dimColor>{request.summary}</Text>

        <Box flexDirection="column" marginY={1}>
          {visibleLines.map((line, idx) => {
            const isHeading = line.trimStart().startsWith("#");
            return (
              <Text
                key={`gate-line-${clampedScroll + idx}`}
                bold={isHeading}
                color={isHeading ? "cyan" : "white"}
              >
                {line || " "}
              </Text>
            );
          })}
        </Box>

        <Box
          borderStyle="single"
          borderTop={true}
          borderBottom={false}
          borderLeft={false}
          borderRight={false}
          borderColor="gray"
          justifyContent="space-between"
          gap={2}
        >
          <Box gap={2}>
            <Text bold color="black" backgroundColor="green">
              {" [a] Aprovar "}
            </Text>
            {feedbackMode ? (
              <Text bold color="black" backgroundColor="cyan">
                {" [r] Revisar "}
              </Text>
            ) : (
              <Text bold color="cyan">
                [r] Revisar com feedback
              </Text>
            )}
            <Text dimColor>[s] Pular</Text>
            <Text color="red">[q] Abortar</Text>
          </Box>
          <Text dimColor>[↑/↓] rolar</Text>
        </Box>
      </Box>

      {/* Inline revision composer docked cleanly below the gate card */}
      {feedbackMode ? (
        <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={1}>
          <Box justifyContent="space-between">
            <Text bold color="cyan">
              ▸ Feedback de revisão · {request.stageTitle}
            </Text>
            <Text dimColor>Enter envia · Esc cancela</Text>
          </Box>
          <Box>
            <Text bold color="cyan">
              {"❯ "}
            </Text>
            <Text color="white">{feedbackText}</Text>
            <Text color="cyan">▌</Text>
          </Box>
        </Box>
      ) : (
        <Box justifyContent="space-between" paddingX={1}>
          <Text dimColor>
            Pressione [r] para escrever ajustes, ou [a] para aprovar e continuar.
          </Text>
          <Text dimColor>[↑/↓ / PgUp / PgDn] ler saída completa</Text>
        </Box>
      )}
    </Box>
  );
};
