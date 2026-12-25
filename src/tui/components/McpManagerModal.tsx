import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box } from "ink";
import { Text } from "./Text.js";
import { sanitizeTerminalDiffText } from "../../sandbox/git-worktree-sandbox.js";
import { eraseLast, useModalInput, useTerminalSize, type ModalInput } from "../input.js";
import type { McpRegistry } from "../../core/mcp-registry.js";
import { isValidMcpUrl, McpServerIdSchema, type McpServerDefinition } from "../../core/schemas.js";
import {
  inspectMcpServers,
  loginMcpServer,
  logoutMcpServer,
  removeMcpServerConfig,
  saveMcpServerConfig,
  testMcpServer,
  type McpConnectionStatus,
  type McpServerStatusItem,
  type McpTestResult,
} from "../../runtime/mcp-oauth.js";

export interface McpManagerOperations {
  inspect: (signal: AbortSignal) => Promise<{ items: McpServerStatusItem[]; discoveryErrors: string[] }>;
  test: (id: string, signal: AbortSignal, options?: { allowUntrustedNetwork?: boolean }) => Promise<McpTestResult>;
  login: (
    id: string,
    signal: AbortSignal,
    onStatus: (msg: string) => void,
    options?: { allowUntrustedNetwork?: boolean },
  ) => Promise<{ ok: boolean; tokenPresent: boolean; message: string }>;
  logout: (id: string, signal: AbortSignal) => Promise<{ removed: boolean; message: string }>;
  save: (input: { id: string; definition: McpServerDefinition; scope: "global" | "project" }) => Promise<{ filePath: string }>;
  remove: (id: string, scope: "global" | "project", signal: AbortSignal) => Promise<{ filePath: string; credentialRemoved: boolean }>;
}

export interface McpManagerModalProps {
  mcpRegistry?: McpRegistry;
  workingDirectory: string;
  homeDir?: string;
  modalInput?: ModalInput;
  maxContentLines?: number;
  ops?: Partial<McpManagerOperations>;
  onCountChange?: (count: number) => void;
  onClose: () => void;
}

function statusVisual(status: McpConnectionStatus): { icon: string; color: string } {
  switch (status) {
    case "connected":
    case "authenticated":
    case "ready":
      return { icon: "✓", color: "green" };
    case "configured":
      return { icon: "✓", color: "cyan" };
    case "needs_login":
      return { icon: "○", color: "yellow" };
    case "error":
      return { icon: "✗", color: "red" };
  }
}

function scopeLabel(scope: McpServerStatusItem["scope"]): string {
  switch (scope) {
    case "global":
      return "global";
    case "project":
      return "projeto";
    case "file":
      return "arquivo";
  }
}

/**
 * Divide um comando stdio simples respeitando aspas simples/duplas sem shell,
 * preservando barras invertidas literais de caminhos Windows (`C:\Users\...`).
 */
export function splitCommandArgs(raw: string): { command: string; args: string[] } | undefined {
  const input = raw.trim();
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (quote === '"') {
      if (ch === "\\" && input[i + 1] === '"') {
        current += '"';
        i += 1;
        continue;
      }
      if (ch === '"') {
        quote = null;
        continue;
      }
      current += ch;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") {
        quote = null;
        continue;
      }
      current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (quote) return undefined;
  if (current) tokens.push(current);
  if (tokens.length === 0) return undefined;
  return { command: tokens[0]!, args: tokens.slice(1) };
}

type AddFormType = "http" | "sse" | "stdio";
type AddFormScope = "global" | "project";

export const McpManagerModal: React.FC<McpManagerModalProps> = ({
  mcpRegistry,
  workingDirectory,
  homeDir,
  modalInput,
  maxContentLines,
  ops: opsOverride,
  onCountChange,
  onClose,
}) => {
  const { columns, rows } = useTerminalSize();
  const [items, setItems] = useState<McpServerStatusItem[]>([]);
  const [discoveryErrors, setDiscoveryErrors] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<{ text: string; color?: string } | null>(null);
  const [cursor, setCursor] = useState(0);
  const [confirmRemove, setConfirmRemove] = useState<McpServerStatusItem | null>(null);
  const [confirmTrustAction, setConfirmTrustAction] = useState<{ item: McpServerStatusItem; kind: "test" | "login" } | null>(null);

  // Sub-formulário de adição de MCP
  const [addMode, setAddMode] = useState(false);
  const [addField, setAddField] = useState(0); // 0=id, 1=type, 2=target, 3=scope
  const [draftId, setDraftId] = useState("");
  const [draftType, setDraftType] = useState<AddFormType>("http");
  const [draftTarget, setDraftTarget] = useState("");
  const [draftScope, setDraftScope] = useState<AddFormScope>("global");
  const [addError, setAddError] = useState<string | null>(null);

  const loadVersion = useRef(0);
  const inspectControllerRef = useRef<AbortController | null>(null);
  const actionControllerRef = useRef<AbortController | null>(null);
  const onCountChangeRef = useRef(onCountChange);
  onCountChangeRef.current = onCountChange;

  const ops = useMemo<McpManagerOperations>(() => ({
    inspect: opsOverride?.inspect ?? (async (signal) => {
      if (!mcpRegistry) return { items: [], discoveryErrors: [] };
      return inspectMcpServers(mcpRegistry, { workingDirectory, homeDir, signal });
    }),
    test: opsOverride?.test ?? (async (id, signal, opts) => {
      if (!mcpRegistry) throw new Error("Registro MCP indisponível.");
      return testMcpServer(mcpRegistry, id, {
        workingDirectory,
        homeDir,
        signal,
        allowUntrustedNetwork: opts?.allowUntrustedNetwork,
      });
    }),
    login: opsOverride?.login ?? (async (id, signal, onStatus, opts) => {
      if (!mcpRegistry) throw new Error("Registro MCP indisponível.");
      return loginMcpServer(mcpRegistry, id, {
        workingDirectory,
        homeDir,
        signal,
        onStatus,
        allowUntrustedNetwork: opts?.allowUntrustedNetwork,
      });
    }),
    logout: opsOverride?.logout ?? (async (id, signal) => {
      if (!mcpRegistry) throw new Error("Registro MCP indisponível.");
      return logoutMcpServer(mcpRegistry, id, { workingDirectory, signal });
    }),
    save: opsOverride?.save ?? (async (input) => {
      if (!mcpRegistry) throw new Error("Registro MCP indisponível.");
      return saveMcpServerConfig(mcpRegistry, { ...input, workingDirectory, homeDir });
    }),
    remove: opsOverride?.remove ?? (async (id, scope, signal) => {
      if (!mcpRegistry) throw new Error("Registro MCP indisponível.");
      return removeMcpServerConfig(mcpRegistry, id, { scope, workingDirectory, homeDir, signal });
    }),
  }), [homeDir, mcpRegistry, opsOverride, workingDirectory]);

  const refresh = useCallback(async (focusId?: string) => {
    const version = ++loadVersion.current;
    inspectControllerRef.current?.abort();
    const controller = new AbortController();
    inspectControllerRef.current = controller;
    setLoading(true);
    try {
      const result = await ops.inspect(controller.signal);
      if (version !== loadVersion.current || controller.signal.aborted) return;
      setItems(result.items);
      setDiscoveryErrors(result.discoveryErrors);
      onCountChangeRef.current?.(result.items.length);
      if (focusId) {
        const idx = result.items.findIndex((item) => item.id === focusId);
        setCursor(idx >= 0 ? idx : 0);
      } else {
        setCursor((prev) => (result.items.length === 0 ? 0 : Math.min(prev, result.items.length - 1)));
      }
    } catch (error) {
      if (version !== loadVersion.current || controller.signal.aborted) return;
      setStatusNote({ text: error instanceof Error ? error.message : String(error), color: "red" });
    } finally {
      if (version === loadVersion.current) setLoading(false);
      if (inspectControllerRef.current === controller) inspectControllerRef.current = null;
    }
  }, [ops]);

  useEffect(() => {
    void refresh();
    return () => {
      ++loadVersion.current;
      inspectControllerRef.current?.abort();
      actionControllerRef.current?.abort();
    };
  }, [refresh]);

  const runAction = useCallback(async (
    label: string,
    action: (signal: AbortSignal) => Promise<void>,
  ) => {
    actionControllerRef.current?.abort();
    const controller = new AbortController();
    actionControllerRef.current = controller;
    setBusyAction(label);
    setConfirmRemove(null);
    setConfirmTrustAction(null);
    try {
      await action(controller.signal);
    } catch (error) {
      if (controller.signal.aborted) {
        setStatusNote({ text: "Operação cancelada.", color: "yellow" });
      } else {
        setStatusNote({ text: error instanceof Error ? error.message : String(error), color: "red" });
      }
    } finally {
      if (actionControllerRef.current === controller) {
        actionControllerRef.current = null;
        setBusyAction(null);
      }
    }
  }, []);

  const submitAddForm = useCallback(() => {
    const cleanId = draftId.trim();
    const idCheck = McpServerIdSchema.safeParse(cleanId);
    if (!idCheck.success) {
      setAddError("ID inválido (use minúsculas, números, '-' ou '_').");
      return;
    }
    const existingInScope = items.find((item) => item.id === cleanId && item.scope === draftScope);
    if (existingInScope) {
      setAddError(
        `Já existe "${cleanId}" no escopo ${draftScope === "global" ? "global" : "do projeto"}. Remova-o antes ou edite o config.toml.`,
      );
      return;
    }
    const rawTarget = draftTarget.trim();
    if (!rawTarget) {
      setAddError(draftType === "stdio" ? "Informe o comando do servidor stdio." : "Informe a URL http:// ou https://.");
      return;
    }
    let definition: McpServerDefinition;
    if (draftType === "stdio") {
      const parsed = splitCommandArgs(rawTarget);
      if (!parsed) {
        setAddError("Comando inválido (verifique aspas abertas).");
        return;
      }
      definition = {
        type: "stdio",
        command: parsed.command,
        args: parsed.args,
        env: {},
      };
    } else {
      if (!isValidMcpUrl(rawTarget)) {
        setAddError("URL inválida (esperado http:// ou https://).");
        return;
      }
      definition = {
        type: draftType,
        url: rawTarget,
        headers: {},
      };
    }

    setAddError(null);
    const targetScope = draftScope;
    void runAction(`Salvando "${cleanId}"…`, async () => {
      try {
        await ops.save({ id: cleanId, definition, scope: targetScope });
      } catch (error) {
        setAddError(error instanceof Error ? error.message : String(error));
        return;
      }
      setAddMode(false);
      setDraftId("");
      setDraftTarget("");
      setAddField(0);
      setStatusNote({
        text: `MCP "${cleanId}" salvo (${targetScope === "global" ? "~/.devx/config.toml" : ".devx/config.toml"}).`,
        color: "green",
      });
      await refresh(cleanId);
    });
  }, [draftId, draftScope, draftTarget, draftType, items, ops, refresh, runAction]);

  const executeTest = useCallback((selectedItem: McpServerStatusItem, allowUntrustedNetwork = false) => {
    void runAction(`Testando "${selectedItem.id}"…`, async (signal) => {
      const res = await ops.test(selectedItem.id, signal, { allowUntrustedNetwork });
      if (res.requiresConfirmation && !allowUntrustedNetwork) {
        setConfirmTrustAction({ item: selectedItem, kind: "test" });
        return;
      }
      setItems((prev) =>
        prev.map((item) =>
          item.id === selectedItem.id
            ? {
                ...item,
                status: res.status,
                statusLabel: res.statusLabel,
                detail: res.message,
              }
            : item,
        ),
      );
      setStatusNote({ text: res.message, color: res.ok ? "green" : res.status === "needs_login" ? "yellow" : "red" });
    });
  }, [ops, runAction]);

  const executeLogin = useCallback((selectedItem: McpServerStatusItem, allowUntrustedNetwork: boolean) => {
    void runAction(`Autenticando "${selectedItem.id}"…`, async (signal) => {
      const res = await ops.login(
        selectedItem.id,
        signal,
        (msg) => {
          setBusyAction(msg);
        },
        { allowUntrustedNetwork },
      );
      setStatusNote({ text: res.message, color: "green" });
      await refresh(selectedItem.id);
    });
  }, [ops, refresh, runAction]);

  const stateRef = useRef({
    items,
    cursor,
    loading,
    busyAction,
    confirmRemove,
    confirmTrustAction,
    addMode,
    addField,
    draftId,
    draftType,
    draftTarget,
    draftScope,
  });
  stateRef.current = {
    items,
    cursor,
    loading,
    busyAction,
    confirmRemove,
    confirmTrustAction,
    addMode,
    addField,
    draftId,
    draftType,
    draftTarget,
    draftScope,
  };

  useModalInput((input, key) => {
    const s = stateRef.current;
    const lower = input.toLowerCase();

    if (s.busyAction) {
      if (key.escape || (key.ctrl && lower === "c")) {
        actionControllerRef.current?.abort();
      }
      return;
    }

    // Modo sub-formulário de adição
    if (s.addMode) {
      if (key.escape) {
        setAddMode(false);
        setAddError(null);
        return;
      }
      if (key.ctrl && lower === "s") {
        submitAddForm();
        return;
      }
      if (key.upArrow || (key.tab && key.shift)) {
        setAddField((prev) => (prev + 3) % 4);
        return;
      }
      if (key.downArrow || key.tab) {
        setAddField((prev) => (prev + 1) % 4);
        return;
      }
      if (key.return) {
        if (s.addField < 3) setAddField((prev) => prev + 1);
        else submitAddForm();
        return;
      }
      if (s.addField === 1) {
        const types: AddFormType[] = ["http", "sse", "stdio"];
        if (key.leftArrow || key.rightArrow || input === " ") {
          const idx = types.indexOf(s.draftType);
          const delta = key.leftArrow ? -1 : 1;
          setDraftType(types[(idx + delta + types.length) % types.length]!);
          setAddError(null);
        }
        return;
      }
      if (s.addField === 3) {
        if (key.leftArrow || key.rightArrow || input === " ") {
          setDraftScope((prev) => (prev === "global" ? "project" : "global"));
          setAddError(null);
        }
        return;
      }
      if (key.backspace || key.delete) {
        if (s.addField === 0) setDraftId((prev) => eraseLast(prev));
        else if (s.addField === 2) setDraftTarget((prev) => eraseLast(prev));
        setAddError(null);
        return;
      }
      if (!key.ctrl && !key.meta && input) {
        const clean = input.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "");
        if (!clean) return;
        if (s.addField === 0) setDraftId((prev) => prev + clean);
        else if (s.addField === 2) setDraftTarget((prev) => prev + clean);
        setAddError(null);
      }
      return;
    }

    // Confirmação de envio de requisição com headers/variáveis de MCP de projeto/arquivo
    if (s.confirmTrustAction) {
      if (key.escape || lower === "n") {
        setConfirmTrustAction(null);
        return;
      }
      if (lower === "s" || lower === "y") {
        const target = s.confirmTrustAction;
        setConfirmTrustAction(null);
        if (target.kind === "login") executeLogin(target.item, true);
        else executeTest(target.item, true);
      }
      return;
    }

    // Confirmação de remoção
    if (s.confirmRemove) {
      if (key.escape || lower === "n") {
        setConfirmRemove(null);
        return;
      }
      if (lower === "d" || lower === "s" || lower === "y") {
        const target = s.confirmRemove;
        const removeScope = target.scope === "project" ? "project" : "global";
        setConfirmRemove(null);
        void runAction(`Removendo "${target.id}"…`, async (signal) => {
          const res = await ops.remove(target.id, removeScope, signal);
          setStatusNote({
            text: `MCP "${target.id}" removido${res.credentialRemoved ? " (credencial OAuth apagada)" : ""}.`,
            color: "yellow",
          });
          await refresh();
        });
      }
      return;
    }

    if (key.escape || (key.ctrl && lower === "k")) {
      inspectControllerRef.current?.abort();
      onClose();
      return;
    }
    if (key.ctrl || (key.meta && !key.escape)) return;
    if (s.loading) return;

    if (key.upArrow && s.items.length > 0) {
      setCursor((prev) => (prev - 1 + s.items.length) % s.items.length);
      setStatusNote(null);
      return;
    }
    if (key.downArrow && s.items.length > 0) {
      setCursor((prev) => (prev + 1) % s.items.length);
      setStatusNote(null);
      return;
    }
    if (lower === "r") {
      setStatusNote({ text: "Recarregando servidores MCP…", color: "cyan" });
      void refresh();
      return;
    }
    if (lower === "a") {
      setAddMode(true);
      setAddField(0);
      setDraftId("");
      setDraftType("http");
      setDraftTarget("");
      setDraftScope("global");
      setAddError(null);
      setStatusNote(null);
      return;
    }

    const selected = s.items[s.cursor];
    if (!selected) return;

    if (lower === "t" || key.return) {
      if (selected.testRequiresConfirmation) {
        setConfirmTrustAction({ item: selected, kind: "test" });
        return;
      }
      executeTest(selected, false);
      return;
    }

    if (lower === "l") {
      if (!selected.canLogin) {
        setStatusNote({
          text: `Login OAuth disponível apenas para MCP HTTP HTTPS/localhost sem headers estáticos ("${selected.id}").`,
          color: "yellow",
        });
        return;
      }
      if (selected.testRequiresConfirmation) {
        setConfirmTrustAction({ item: selected, kind: "login" });
        return;
      }
      executeLogin(selected, false);
      return;
    }

    if (lower === "x") {
      if (selected.authMode !== "oauth") {
        setStatusNote({
          text: `"${selected.id}" não usa credencial OAuth no cofre.`,
          color: "yellow",
        });
        return;
      }
      void runAction(`Removendo login de "${selected.id}"…`, async (signal) => {
        const res = await ops.logout(selected.id, signal);
        setStatusNote({ text: res.message, color: res.removed ? "yellow" : "cyan" });
        await refresh(selected.id);
      });
      return;
    }

    if (lower === "d") {
      if (!selected.canRemove) {
        setStatusNote({
          text: `"${selected.id}" veio de arquivo externo (${sanitizeTerminalDiffText(selected.sourcePath)}); edite o arquivo manualmente.`,
          color: "yellow",
        });
        return;
      }
      setConfirmRemove(selected);
    }
  }, modalInput);

  const selected = items[cursor];
  const readyCount = items.filter((i) =>
    i.status === "connected" || i.status === "authenticated" || i.status === "ready" || i.status === "configured",
  ).length;
  // Reserva exata para bordas (2), marginTop (1), título (1), erro opcional (0|1), marginY da lista (2) e rodapé (3).
  const totalBudget = maxContentLines ?? Math.max(10, (rows || 24) - 4);
  const chromeRows = 9 + (discoveryErrors.length > 0 ? 1 : 0);
  const listRows = Math.max(1, totalBudget - chromeRows);
  const firstVisible = Math.max(0, Math.min(cursor - Math.floor(listRows / 2), Math.max(0, items.length - listRows)));
  const visibleItems = items.slice(firstVisible, firstVisible + listRows);
  const narrow = (columns || 80) < 95;

  if (addMode) {
    return (
      <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={1} marginTop={1} width="100%">
        <Text bold color="cyan" wrap="truncate-end">
          Adicionar Servidor MCP · [Ctrl+S] Salvar · [Esc] Voltar
        </Text>

        <Box flexDirection="column" marginY={1}>
          <Text wrap="truncate-end">
            <Text color={addField === 0 ? "black" : "cyan"} backgroundColor={addField === 0 ? "cyan" : undefined} bold={addField === 0}>
              {addField === 0 ? " ❯ ID: " : "   ID: "}
            </Text>
            <Text color="white"> {draftId}{addField === 0 ? "▌" : !draftId ? "(ex.: atlassian, github)" : ""}</Text>
          </Text>
          <Text wrap="truncate-end">
            <Text color={addField === 1 ? "black" : "cyan"} backgroundColor={addField === 1 ? "cyan" : undefined} bold={addField === 1}>
              {addField === 1 ? " ❯ Tipo: " : "   Tipo: "}
            </Text>
            <Text color="yellow" bold> {"< "}{draftType}{" >"}</Text>
            <Text dimColor>  (←/→ ou Espaço alterna: http · sse · stdio)</Text>
          </Text>
          <Text wrap="truncate-end">
            <Text color={addField === 2 ? "black" : "cyan"} backgroundColor={addField === 2 ? "cyan" : undefined} bold={addField === 2}>
              {addField === 2 ? ` ❯ ${draftType === "stdio" ? "Comando" : "URL"}: ` : `   ${draftType === "stdio" ? "Comando" : "URL"}: `}
            </Text>
            <Text color="white">
              {" "}{draftTarget}
              {addField === 2
                ? "▌"
                : !draftTarget
                  ? draftType === "stdio"
                    ? "(ex.: npx -y @modelcontextprotocol/server-filesystem .)"
                    : "(ex.: https://mcp.atlassian.com/v1/mcp)"
                  : ""}
            </Text>
          </Text>
          <Text wrap="truncate-end">
            <Text color={addField === 3 ? "black" : "cyan"} backgroundColor={addField === 3 ? "cyan" : undefined} bold={addField === 3}>
              {addField === 3 ? " ❯ Escopo: " : "   Escopo: "}
            </Text>
            <Text color="magenta" bold>
              {" < "}{draftScope === "global" ? "global (~/.devx/config.toml)" : "projeto (.devx/config.toml)"}{" >"}
            </Text>
          </Text>
        </Box>

        {addError ? (
          <Text color="red" wrap="truncate-end">✗ {addError}</Text>
        ) : (
          <Text dimColor wrap="truncate-end">
            Para headers customizados ou env vars, edite o config.toml após salvar.
          </Text>
        )}
        <Text dimColor wrap="truncate-end">
          [↑/↓/Tab] Campo · [←/→/Espaço] Alternar · [Enter/Ctrl+S] Salvar · [Esc] Cancelar
        </Text>
      </Box>
    );
  }

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={1} marginTop={1} width="100%">
      <Box justifyContent="space-between" gap={2}>
        <Text bold color="cyan" wrap="truncate-end">
          Servidores MCP · {loading ? "carregando…" : `${items.length} configurado(s) (${readyCount} prontos)`}
        </Text>
        {busyAction ? (
          <Text color="yellow" bold wrap="truncate-end">
            ● {sanitizeTerminalDiffText(busyAction)}
          </Text>
        ) : null}
      </Box>

      {discoveryErrors.length > 0 ? (
        <Text color="red" wrap="truncate-end">
          ✗ {sanitizeTerminalDiffText(discoveryErrors[0]!)}
        </Text>
      ) : null}

      <Box flexDirection="column" marginY={1} height={listRows} overflow="hidden">
        {loading && items.length === 0 ? (
          <Text dimColor>Lendo servidores MCP configurados…</Text>
        ) : items.length === 0 ? (
          <Box flexDirection="column">
            <Text dimColor>Nenhum servidor MCP configurado neste projeto ou em ~/.devx/config.toml.</Text>
            <Text color="cyan">Pressione [a] para adicionar um servidor MCP HTTP/SSE ou stdio.</Text>
          </Box>
        ) : (
          visibleItems.map((item, visIdx) => {
            const actualIdx = firstVisible + visIdx;
            const active = actualIdx === cursor;
            const vis = statusVisual(item.status);
            const idCol = item.id.slice(0, 18).padEnd(18);
            const typeCol = item.type.padEnd(5);
            const scopeCol = scopeLabel(item.scope).padEnd(7);
            const statusText = sanitizeTerminalDiffText(item.statusLabel);
            return (
              <Text key={item.id} wrap="truncate-end" bold={active} color={active ? "white" : undefined}>
                <Text color={active ? "cyan" : undefined}>{active ? "❯ " : "  "}</Text>
                <Text color={vis.color}>{vis.icon} </Text>
                <Text color={active ? "cyan" : "white"} bold={active}>{idCol} </Text>
                <Text dimColor>{typeCol} {scopeCol} </Text>
                <Text color={vis.color}>{statusText}</Text>
              </Text>
            );
          })
        )}
      </Box>

      {/* Detalhes / status do item selecionado (sempre até 3 linhas fixas) */}
      <Box flexDirection="column">
        {confirmTrustAction ? (
          <Text bold color="yellow" wrap="truncate-end">
            {confirmTrustAction.kind === "login"
              ? `! Confirmar login OAuth com variáveis de "${confirmTrustAction.item.id}" (${scopeLabel(confirmTrustAction.item.scope)})`
              : `! Confirmar envio de headers/env ao MCP "${confirmTrustAction.item.id}" (${scopeLabel(confirmTrustAction.item.scope)})`}
          </Text>
        ) : confirmRemove ? (
          <Text bold color="yellow" wrap="truncate-end">
            ! Confirmar remoção do MCP "{confirmRemove.id}" ({scopeLabel(confirmRemove.scope)})
          </Text>
        ) : statusNote ? (
          <Text color={statusNote.color ?? "cyan"} wrap="truncate-end">
            {sanitizeTerminalDiffText(statusNote.text)}
          </Text>
        ) : selected ? (
          <Text dimColor wrap="truncate-end">
            {selected.id} → {sanitizeTerminalDiffText(selected.target)} ({scopeLabel(selected.scope)})
          </Text>
        ) : (
          <Text dimColor wrap="truncate-end">
            MCPs são declarados em ~/.devx/config.toml ou .devx/config.toml
          </Text>
        )}

        <Text dimColor={!confirmTrustAction && !confirmRemove} color={confirmTrustAction || confirmRemove ? "white" : undefined} wrap="truncate-end">
          {confirmTrustAction
            ? `Destino: ${sanitizeTerminalDiffText(confirmTrustAction.item.target)}`
            : confirmRemove
              ? `Destino: ${sanitizeTerminalDiffText(confirmRemove.target)}`
              : selected?.detail && !statusNote
                ? sanitizeTerminalDiffText(selected.detail)
                : " "}
        </Text>

        <Text bold={Boolean(confirmTrustAction || confirmRemove)} color={confirmTrustAction || confirmRemove ? "yellow" : undefined} dimColor={!confirmTrustAction && !confirmRemove} wrap="truncate-end">
          {confirmTrustAction
            ? confirmTrustAction.kind === "login"
              ? "[s] Confirmar login externo · [n/Esc] Cancelar"
              : "[s] Confirmar envio externo · [n/Esc] Cancelar"
            : confirmRemove
              ? "[d/s] Confirmar remoção · [n/Esc] Cancelar"
              : busyAction
                ? "[Esc] Cancelar operação em andamento"
                : narrow
                  ? "[t] Testar · [l] Login · [x] Logout · [a] Add · [d] Del · [r] Reload · [Esc]"
                  : "[↑/↓] Navegar · [t/Enter] Testar · [l] Login · [x] Logout · [a] Adicionar · [d] Remover · [r] Recarregar · [Esc] Fechar"}
        </Text>
      </Box>
    </Box>
  );
};
