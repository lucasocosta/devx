import React, { useCallback, useRef, useState } from "react";
import { Box, Text, useInput } from "ink";
import type { GateDecision, HumanApprovalRequest } from "../../core/types.js";

export interface ApprovalPromptProps {
  request: HumanApprovalRequest;
  onResolve: (decision: GateDecision) => void;
}

export const ApprovalPrompt: React.FC<ApprovalPromptProps> = ({ request, onResolve }) => {
  const [feedbackMode, setFeedbackMode] = useState(false);
  const [feedbackText, setFeedbackText] = useState("");

  const feedbackModeRef = useRef(false);
  const feedbackTextRef = useRef("");
  const onResolveRef = useRef(onResolve);
  onResolveRef.current = onResolve;

  const handleInput = useCallback(
    (
      input: string,
      key: {
        escape: boolean;
        return: boolean;
        backspace: boolean;
        delete: boolean;
        ctrl: boolean;
        meta: boolean;
      },
    ) => {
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
            feedback: trimmed || "Please revise this stage.",
          });
          return;
        }
        if (key.backspace || key.delete) {
          feedbackTextRef.current = feedbackTextRef.current.slice(0, -1);
          setFeedbackText(feedbackTextRef.current);
          return;
        }
        if (!key.ctrl && !key.meta && input) {
          feedbackTextRef.current += input;
          setFeedbackText(feedbackTextRef.current);
        }
        return;
      }

      const lower = input.toLowerCase();
      if (lower === "a") {
        onResolveRef.current({ action: "approve" });
      } else if (lower === "r") {
        feedbackModeRef.current = true;
        setFeedbackMode(true);
      } else if (lower === "s") {
        onResolveRef.current({ action: "skip" });
      } else if (lower === "q") {
        onResolveRef.current({ action: "abort", feedback: "Aborted by user from TUI" });
      }
    },
    [],
  );

  useInput(handleInput);

  const previewLines = request.output.split("\n").slice(0, 10).join("\n");

  return (
    <Box
      flexDirection="column"
      borderStyle="double"
      borderColor="yellow"
      paddingX={1}
      marginTop={1}
    >
      <Text bold color="yellow">
        Approval Gate: {request.stageTitle} (attempt {request.attempt})
      </Text>
      <Text>{request.summary}</Text>
      <Box marginY={1} flexDirection="column">
        <Text dimColor>Output preview:</Text>
        <Text>{previewLines || "(empty output)"}</Text>
      </Box>
      {feedbackMode ? (
        <Box flexDirection="column">
          <Text color="cyan">Revision feedback (Enter to submit, Esc to cancel):</Text>
          <Text>{`> ${feedbackText}▌`}</Text>
        </Box>
      ) : (
        <Text bold color="green">
          Actions: [a] Approve | [r] Revise with feedback | [s] Skip | [q] Abort
        </Text>
      )}
    </Box>
  );
};
