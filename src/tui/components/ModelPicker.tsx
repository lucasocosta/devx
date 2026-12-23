import React, { useRef, useState } from "react";
import { Box } from "ink";
import { Text } from "./Text.js";
import { useModalInput, useVisibleRows, type ModalInput } from "../input.js";
import { ReasoningEffortSchema, type ReasoningEffort } from "../../core/schemas.js";
import type { RuntimeModelInfo } from "../../runtime/agent-runtime.js";

export interface ModelPickerProps {
  models: RuntimeModelInfo[];
  currentModel?: string;
  currentEffort?: ReasoningEffort;
  loading?: boolean;
  modalInput?: ModalInput;
  onSelect: (modelId: string | undefined, persist: boolean, effort?: ReasoningEffort) => void;
  onCancel: () => void;
}

function levelsFor(model?: RuntimeModelInfo): ReasoningEffort[] {
  if (!model || model.supportsReasoningEffort === false) return [];
  const levels = model.supportedReasoningEfforts;
  return ReasoningEffortSchema.options.filter((level) =>
    levels ? levels.includes(level) : model.supportsReasoningEffort);
}

export const ModelPicker: React.FC<ModelPickerProps> = ({
  models, currentModel, currentEffort, loading, modalInput, onSelect, onCancel,
}) => {
  const entries = [undefined, ...models.filter((m) => m.id !== "auto")];
  const [focusedId, setFocusedId] = useState(currentModel);
  const [effort, setEffort] = useState(currentEffort);
  const cursor = Math.max(0, entries.findIndex((m) => m?.id === focusedId));
  const focused = entries[cursor];
  const levels = levelsFor(focused);
  const selected = effort && levels.includes(effort) ? effort : undefined;
  const position = useRef({ cursor, effort: selected });
  position.current = { cursor, effort: selected };

  useModalInput((input, key) => {
    if (key.escape || (key.ctrl && input === "p")) return onCancel();
    const pos = position.current;
    if (key.upArrow || key.downArrow) {
      pos.cursor = (pos.cursor + (key.upArrow ? -1 : 1) + entries.length) % entries.length;
      const next = entries[pos.cursor];
      pos.effort = next?.id === currentModel ? currentEffort : undefined;
      setFocusedId(next?.id);
      setEffort(pos.effort);
      return;
    }
    const model = entries[pos.cursor];
    const choices = [undefined, ...levelsFor(model)];
    if (key.leftArrow || key.rightArrow) {
      const index = Math.max(0, choices.indexOf(pos.effort));
      pos.effort = choices[(index + (key.leftArrow ? -1 : 1) + choices.length) % choices.length];
      setEffort(pos.effort);
    } else if (key.return || input === " ") {
      onSelect(model?.id, key.return, choices.includes(pos.effort) ? pos.effort : undefined);
    }
  }, modalInput);

  const maxVisible = useVisibleRows(10, 16);
  const start = Math.max(0, Math.min(cursor - Math.floor(maxVisible / 2), entries.length - maxVisible));
  return (
    <Box flexDirection="column" borderStyle="round" borderColor="magenta" paddingX={1} marginTop={1}>
      <Text bold color="magenta" wrap="truncate-end">Selecionar Modelo · {loading ? "carregando catálogo..." : `${entries.length - 1} modelos disponíveis`}</Text>
      <Box flexDirection="column" marginY={1}>
        {entries.slice(start, start + maxVisible).map((model, i) => {
          const active = cursor === start + i;
          const id = model?.id ?? "auto";
          return (
            <Text key={id} wrap="truncate" color={active ? "magenta" : "white"} bold={active}>
              {active ? "❯ " : "  "}{id.padEnd(24)} {model ? model.name : "Padrão do agente / workflow / Copilot"}
              {model?.vendor ? ` [${model.vendor}]` : ""}
              {id === (currentModel ?? "auto") ? " ★ ativo" : ""}
            </Text>
          );
        })}
      </Box>
      <Text color="cyan" wrap="truncate">
        [←/→] Esforço: {levels.length ? selected ?? "auto" : "n/a (não suportado)"}
        {levels.length ? ` · auto, ${levels.join(", ")}` : ""}
        {focused?.defaultReasoningEffort ? ` · padrão: ${focused.defaultReasoningEffort}` : ""}
      </Text>
      <Text>[↑/↓] Navegar  [Enter] Aplicar e salvar padrão</Text>
      <Text>[Espaço] Só esta execução  [Esc] Cancelar</Text>
    </Box>
  );
};
