import React, { useCallback, useEffect, useRef, useState } from "react";
import { Box, Text, useInput } from "ink";
import { useVisibleRows } from "../input.js";
import type { RuntimeModelInfo } from "../../runtime/agent-runtime.js";

export interface ModelPickerProps {
  models: RuntimeModelInfo[];
  currentModel?: string;
  loading?: boolean;
  onSelect: (modelId: string | undefined, persist: boolean) => void;
  onCancel: () => void;
}

interface PickerEntry {
  id: string | undefined;
  label: string;
  meta: string;
}

export const ModelPicker: React.FC<ModelPickerProps> = ({
  models,
  currentModel,
  loading = false,
  onSelect,
  onCancel,
}) => {
  const entries: PickerEntry[] = [
    {
      id: undefined,
      label: "auto",
      meta: "Usa modelo do agente / workflow / padrão Copilot",
    },
    ...models.map((m) => ({
      id: m.id,
      label: m.id,
      meta: [
        m.name !== m.id ? m.name : "",
        m.vendor ? `[${m.vendor}]` : "",
        m.supportsReasoningEffort ? "· raciocínio" : "",
      ]
        .filter(Boolean)
        .join(" "),
    })),
  ];

  const [focusedId, setFocusedId] = useState(currentModel);
  const cursor = Math.max(0, entries.findIndex((entry) => entry.id === focusedId));

  const cursorRef = useRef(cursor);
  cursorRef.current = cursor;
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  useEffect(() => { setFocusedId(currentModel); }, [currentModel]);

  const handleInput = useCallback(
    (
      input: string,
      key: {
        upArrow: boolean;
        downArrow: boolean;
        return: boolean;
        escape: boolean;
        ctrl: boolean;
      },
    ) => {
      if (key.escape || (key.ctrl && input === "p")) {
        onCancelRef.current();
        return;
      }
      if (key.upArrow) {
        const next =
          (cursorRef.current - 1 + entriesRef.current.length) % entriesRef.current.length;
        cursorRef.current = next;
        setFocusedId(entriesRef.current[next]?.id);
        return;
      }
      if (key.downArrow) {
        const next = (cursorRef.current + 1) % entriesRef.current.length;
        cursorRef.current = next;
        setFocusedId(entriesRef.current[next]?.id);
        return;
      }
      if (key.return) {
        const chosen = entriesRef.current[cursorRef.current];
        onSelectRef.current(chosen?.id, true);
        return;
      }
      if (input === " ") {
        const chosen = entriesRef.current[cursorRef.current];
        onSelectRef.current(chosen?.id, false);
      }
    },
    [],
  );

  useInput(handleInput);

  const maxVisible = useVisibleRows(10, 15);
  const start = Math.max(0, Math.min(cursor - Math.floor(maxVisible / 2), entries.length - maxVisible));
  const visible = entries.slice(start, start + maxVisible);

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor="magenta"
      paddingX={2}
      paddingY={1}
      marginTop={1}
    >
      <Box justifyContent="space-between" gap={2}>
        <Text bold color="magenta">
          Selecionar Modelo
        </Text>
        <Text dimColor>
          {loading ? "carregando catálogo..." : `${models.length} modelos disponíveis`}
        </Text>
      </Box>

      <Box flexDirection="column" marginY={1}>
        {visible.map((entry, idx) => {
          const absoluteIdx = start + idx;
          const isFocused = absoluteIdx === cursor;
          const isCurrent = entry.id === currentModel;
          return (
            <Box key={entry.id === undefined ? "auto" : `model-${entry.id}`} justifyContent="space-between" gap={2}>
              <Text>
                <Text color={isFocused ? "magenta" : "gray"} bold={isFocused}>
                  {isFocused ? "❯ " : "  "}
                </Text>
                <Text
                  bold={isFocused || isCurrent}
                  color={isFocused ? "white" : isCurrent ? "cyan" : "gray"}
                >
                  {entry.label.padEnd(24)}
                </Text>{" "}
                <Text dimColor={!isFocused}>{entry.meta}</Text>
              </Text>
              {isCurrent ? <Text color="green">★ ativo</Text> : null}
            </Box>
          );
        })}
      </Box>

      <Box justifyContent="space-between" gap={2}>
        <Box gap={2}>
          <Text>
            <Text bold color="magenta">[↑/↓]</Text> <Text dimColor>Navegar</Text>
          </Text>
          <Text>
            <Text bold color="green">[Enter]</Text> <Text dimColor>Aplicar e salvar padrão</Text>
          </Text>
          <Text>
            <Text bold color="cyan">[Espaço]</Text> <Text dimColor>Só esta execução</Text>
          </Text>
          <Text>
            <Text bold color="gray">[Esc]</Text> <Text dimColor>Cancelar</Text>
          </Text>
        </Box>
      </Box>
    </Box>
  );
};
