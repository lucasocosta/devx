import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Box, Text } from "ink";
import wrapAnsi from "wrap-ansi";
import { useModalInput, useTerminalSize, type ModalInput } from "../input.js";
import { permissionCategoryLabel } from "../../core/permissions.js";
import type {
  PermissionPromptAction,
  PermissionPromptRequest,
  PermissionPromptResponse,
} from "../../core/types.js";

export interface PermissionPromptProps {
  request: PermissionPromptRequest;
  modalInput?: ModalInput;
  onResolve: (response: PermissionPromptResponse) => void;
}

interface PermissionOption {
  key: string;
  action: PermissionPromptAction;
  label: string;
  color: "green" | "cyan" | "yellow" | "red";
}

export const PermissionPrompt: React.FC<PermissionPromptProps> = ({
  request,
  modalInput,
  onResolve,
}) => {
  const options = useMemo<PermissionOption[]>(() => {
    const list: PermissionOption[] = [
      { key: "a", action: "approve_once", label: "[a] Aprovar uma vez", color: "green" },
    ];
    if (!request.managedApprovalRequired) {
      list.push({
        key: "s",
        action: "approve_session",
        label: `[s] Sempre nesta sessão (${request.sessionRuleLabel})`,
        color: "cyan",
      });
    }
    list.push(
      { key: "n", action: "deny", label: "[n] Negar", color: "yellow" },
      { key: "q", action: "abort", label: "[q] Abortar execução", color: "red" },
    );
    return list;
  }, [request.managedApprovalRequired, request.sessionRuleLabel]);

  const [selectedIndex, setSelectedIndex] = useState(0);
  const selectedRef = useRef(0);
  selectedRef.current = selectedIndex;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const onResolveRef = useRef(onResolve);
  onResolveRef.current = onResolve;

  useLayoutEffect(() => {
    setSelectedIndex(0);
    selectedRef.current = 0;
  }, [request.id]);

  const { columns } = useTerminalSize();
  const width = Math.max(24, (columns || 80) - 8);
  const summaryLines = useMemo(
    () => wrapAnsi(request.summary, width, { hard: true, trim: false }).split("\n").slice(0, 3),
    [request.summary, width],
  );
  const detailLines = useMemo(() => {
    if (!request.details?.length) return [];
    return request.details
      .flatMap((line) => wrapAnsi(line, width, { hard: true, trim: false }).split("\n"))
      .slice(0, 3);
  }, [request.details, width]);

  const handleInput = useCallback(
    (
      input: string,
      key: {
        escape: boolean;
        return: boolean;
        upArrow: boolean;
        downArrow: boolean;
        ctrl: boolean;
        meta: boolean;
      },
    ) => {
      if (key.ctrl && input.toLowerCase() === "c") {
        onResolveRef.current({ action: "abort" });
        return;
      }
      if (!key.escape && (key.ctrl || key.meta)) return;

      const currentOptions = optionsRef.current;
      if (key.upArrow) {
        selectedRef.current = (selectedRef.current + currentOptions.length - 1) % currentOptions.length;
        setSelectedIndex(selectedRef.current);
        return;
      }
      if (key.downArrow) {
        selectedRef.current = (selectedRef.current + 1) % currentOptions.length;
        setSelectedIndex(selectedRef.current);
        return;
      }
      if (key.escape) {
        onResolveRef.current({ action: "abort" });
        return;
      }
      if (key.return) {
        const chosen = currentOptions[selectedRef.current];
        if (chosen) onResolveRef.current({ action: chosen.action });
        return;
      }
      const lower = input.toLowerCase();
      const matched = currentOptions.find((opt) => opt.key === lower);
      if (matched) {
        onResolveRef.current({ action: matched.action });
      }
    },
    [],
  );

  useModalInput(handleInput, modalInput);

  return (
    <Box flexDirection="column" marginTop={1}>
      <Box flexDirection="column" borderStyle="round" borderColor="yellow" paddingX={2} paddingY={0}>
        <Box justifyContent="space-between" gap={2}>
          <Text bold color="yellow" wrap="truncate">
            PERMISSÃO · {permissionCategoryLabel(request.category)} · {request.stageTitle}
          </Text>
          <Box flexShrink={0}>
            <Text dimColor>{request.source === "sdk" ? "SDK" : "devx"}</Text>
          </Box>
        </Box>

        <Box flexDirection="column" marginTop={1}>
          {summaryLines.map((line, idx) => (
            <Text key={`perm-sum-${idx}`} color="white" bold={idx === 0} wrap="truncate">
              {line || " "}
            </Text>
          ))}
          {detailLines.map((line, idx) => (
            <Text key={`perm-det-${idx}`} dimColor wrap="truncate">
              {line}
            </Text>
          ))}
        </Box>

        <Box flexDirection="column" marginTop={1}>
          {options.map((opt, idx) => {
            const selected = idx === selectedIndex;
            return (
              <Text key={opt.action} wrap="truncate">
                <Text
                  color={selected ? "black" : opt.color}
                  backgroundColor={selected ? "yellow" : undefined}
                  bold={selected}
                >
                  {selected ? ` ❯ ${opt.label} ` : `   ${opt.label}`}
                </Text>
              </Text>
            );
          })}
        </Box>

        <Box marginTop={1}>
          <Text dimColor>[a/s/n/q] escolher · [↑/↓ + Enter] confirmar · [Esc] abortar</Text>
        </Box>
      </Box>
    </Box>
  );
};
