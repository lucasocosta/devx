import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Box } from "ink";
import { Text } from "./Text.js";
import { sanitizeTerminalDiffText } from "../../sandbox/git-worktree-sandbox.js";
import wrapAnsi from "wrap-ansi";
import { useModalInput, usePasteGuard, useTerminalSize, type ModalInput } from "../input.js";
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
  onEnableAutopilot?: () => void;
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
  onEnableAutopilot,
}) => {
  const options = useMemo<PermissionOption[]>(() => {
    const list: PermissionOption[] = [
      { key: "a", action: "approve_once", label: "[a] Aprovar uma vez", color: "green" },
    ];
    if (!request.managedApprovalRequired && !request.noSession) {
      list.push({
        key: "s",
        action: "approve_session",
        label: `[s] Sempre nesta sessão (${request.sessionRuleLabel})`,
        color: "cyan",
      });
    }
    if (!request.managedApprovalRequired && onEnableAutopilot) {
      list.push({
        key: "p",
        action: "approve_autopilot",
        label: "[p] Piloto automático (aprovar permissões nesta sessão)",
        color: "yellow",
      });
    }
    list.push(
      { key: "n", action: "deny", label: "[n] Negar", color: "yellow" },
      { key: "q", action: "abort", label: "[q] Abortar execução", color: "red" },
    );
    return list;
  }, [onEnableAutopilot, request.noSession, request.managedApprovalRequired, request.sessionRuleLabel]);

  const [selectedIndex, setSelectedIndex] = useState(0);
  const selectedRef = useRef(0);
  selectedRef.current = selectedIndex;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const onResolveRef = useRef(onResolve);
  onResolveRef.current = onResolve;
  const onEnableAutopilotRef = useRef(onEnableAutopilot);
  onEnableAutopilotRef.current = onEnableAutopilot;

  useLayoutEffect(() => {
    setSelectedIndex(0);
    selectedRef.current = 0;
  }, [request.id]);

  const { columns } = useTerminalSize();
  const width = Math.max(24, (columns || 80) - 8);
  const lines = useMemo(() => [request.summary, ...(request.details ?? [])].flatMap(
    (text, index) => wrapAnsi(sanitizeTerminalDiffText(text).replaceAll("\t", "    "), width, { hard: true, trim: false }).split("\n")
      .map(line => ({ line, detail: index > 0 })),
  ), [request.summary, request.details, width]);
  const pageSize = 6;
  const [page, setPage] = useState(0);
  const pageCount = Math.ceil(lines.length / pageSize);
  useLayoutEffect(() => setPage(0), [request.id, width]);

  const isPaste = usePasteGuard();
  const handleInput = useCallback(
    (
      input: string,
      key: {
        escape: boolean;
        return: boolean;
        pageUp: boolean;
        pageDown: boolean;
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
      if (key.ctrl && input.toLowerCase() === "y" && onEnableAutopilotRef.current) {
        onEnableAutopilotRef.current();
        return;
      }
      if (!key.escape && (key.ctrl || key.meta)) return;
      if (isPaste(input, key)) return;

      if (key.pageUp || key.pageDown) {
        setPage(current => Math.max(0, Math.min(pageCount - 1, current + (key.pageUp ? -1 : 1))));
        return;
      }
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
        if (chosen) {
          if (chosen.action === "approve_autopilot" && onEnableAutopilotRef.current) {
            onEnableAutopilotRef.current();
          } else {
            onResolveRef.current({ action: chosen.action });
          }
        }
        return;
      }
      const lower = input.toLowerCase();
      const matched = currentOptions.find((opt) => opt.key === lower);
      if (matched) {
        if (matched.action === "approve_autopilot" && onEnableAutopilotRef.current) {
          onEnableAutopilotRef.current();
        } else {
          onResolveRef.current({ action: matched.action });
        }
      }
    },
    [isPaste, pageCount],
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
          {lines.slice(page * pageSize, (page + 1) * pageSize).map(({ line, detail }, idx) => (
            <Text key={idx} dimColor={detail} bold={!detail && idx === 0} wrap="truncate">
              {line || " "}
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
          <Text dimColor wrap="truncate-end">
            [{options.map(option => option.key).join("/")}]{" "}
            {pageCount > 1 ? `[PgUp/PgDn] ${page + 1}/${pageCount}` : "escolher"} · [↑/↓ + Enter] · [Esc] abortar
          </Text>
        </Box>
      </Box>
    </Box>
  );
};
