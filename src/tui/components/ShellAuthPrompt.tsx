import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Box } from "ink";
import { Text } from "./Text.js";
import { sanitizeTerminalDiffText } from "../../sandbox/git-worktree-sandbox.js";
import wrapAnsi from "wrap-ansi";
import { eraseLast, useModalInput, usePasteGuard, useTerminalSize, type ModalInput } from "../input.js";
import type { ShellAuthRequest, ShellAuthResponse } from "../../core/types.js";

export interface ShellAuthPromptProps {
  request: ShellAuthRequest;
  modalInput?: ModalInput;
  /** O teclado ainda está em outro campo; não convida a digitar a credencial. */
  paused?: boolean;
  onResolve: (response: ShellAuthResponse) => void;
}

const MAX_COMMAND_LINES = 4;

export const ShellAuthPrompt: React.FC<ShellAuthPromptProps> = ({
  request,
  modalInput,
  paused = false,
  onResolve,
}) => {
  const [length, setLength] = useState(0);
  const draftRef = useRef("");
  const onResolveRef = useRef(onResolve);
  onResolveRef.current = onResolve;
  const inputKindRef = useRef(request.inputKind);
  inputKindRef.current = request.inputKind;

  useLayoutEffect(() => {
    setLength(0);
    draftRef.current = "";
    return () => { draftRef.current = ""; };
  }, [request.id]);

  const { columns } = useTerminalSize();
  const width = Math.max(24, (columns || 80) - 8);
  const promptLines = useMemo(
    () => wrapAnsi(sanitizeTerminalDiffText(request.prompt).replaceAll("\t", "    ") || "Informe a credencial solicitada.", width, { hard: true, trim: false }).split("\n").slice(0, 3),
    [request.prompt, width],
  );
  // Quem digita a credencial autoriza o comando inteiro; um corte precisa ficar visível.
  const commandLines = useMemo(() => {
    const all = wrapAnsi(`Comando: ${sanitizeTerminalDiffText(request.command || request.program).replaceAll("\t", "    ")}`, width, { hard: true, trim: false }).split("\n");
    const hidden = all.length - MAX_COMMAND_LINES;
    return hidden > 0 ? [...all.slice(0, MAX_COMMAND_LINES), `… comando cortado: mais ${hidden} ${hidden === 1 ? "linha" : "linhas"}`] : all;
  }, [request.command, request.program, width]);

  const isPaste = usePasteGuard();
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
      if ((key.ctrl && input.toLowerCase() === "c") || key.escape) {
        draftRef.current = "";
        setLength(0);
        onResolveRef.current({ action: "cancel" });
        return;
      }

      if (inputKindRef.current === "confirm") {
        if (key.ctrl || key.meta || isPaste(input, key)) return;
        const lower = input.toLowerCase();
        if (lower === "s" || lower === "y") {
          onResolveRef.current({ action: "accept", value: "yes" });
          return;
        }
        if (lower === "n" || lower === "q") {
          onResolveRef.current({ action: "cancel" });
          return;
        }
        return;
      }

      if (key.return) {
        const value = draftRef.current;
        draftRef.current = "";
        setLength(0);
        if (!value) return;
        onResolveRef.current({ action: "accept", value });
        return;
      }

      if (key.backspace || key.delete) {
        const next = eraseLast(draftRef.current);
        draftRef.current = next;
        setLength(Array.from(next).length);
        return;
      }

      if (!key.ctrl && !key.meta && input) {
        const clean = input.replace(/[\x00-\x1f\x7f]/g, "");
        if (!clean) return;
        const next = draftRef.current + clean;
        draftRef.current = next;
        setLength(Array.from(next).length);
      }
    },
    [isPaste],
  );

  useModalInput(handleInput, modalInput);

  const renderedValue = "•".repeat(Math.min(width, length));

  return (
    <Box flexDirection="column" marginTop={1}>
      <Box flexDirection="column" borderStyle="round" borderColor="red" paddingX={2} paddingY={0}>
        <Box justifyContent="space-between" gap={2}>
          <Text bold color="red" wrap="truncate">
            AUTENTICAÇÃO DE SHELL ({request.program}) · {request.stageTitle}
          </Text>
          <Box flexShrink={0}>
            <Text dimColor>{request.inputKind === "secret" ? "entrada oculta" : request.inputKind}</Text>
          </Box>
        </Box>

        <Box flexDirection="column" marginTop={1}>
          {commandLines.map((line, idx) => (
            <Text key={`auth-command-${idx}`} dimColor wrap="truncate">{line || " "}</Text>
          ))}
          {promptLines.map((line, idx) => (
            <Text key={`auth-line-${idx}`} color="white" bold={idx === 0} wrap="truncate">
              {line || " "}
            </Text>
          ))}
        </Box>

        {paused ? (
          <Box marginTop={1}>
            <Text color="yellow">Aguardando você concluir a mensagem acima. Não digite a resposta ainda.</Text>
          </Box>
        ) : request.inputKind === "confirm" ? (
          <Box marginTop={1}>
            <Text color="cyan">[s] Confirmar (yes) · [n] Recusar · [Esc] Cancelar</Text>
          </Box>
        ) : (
          <Box flexDirection="column" marginTop={1}>
            <Text color="cyan">
              ▸ {request.inputKind === "secret" ? "Digite a senha (não será exibida nem salva):" : "Digite sua resposta:"}
            </Text>
            <Text wrap="truncate-start">❯ {renderedValue}▌</Text>
            <Text dimColor>Enter envia · Esc/Ctrl+C cancela · nunca registrado em histórico ou logs</Text>
          </Box>
        )}
      </Box>
    </Box>
  );
};
