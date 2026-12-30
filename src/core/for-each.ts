import { createHash } from "node:crypto";
import { redactSecrets } from "./redact.js";

export interface ForEachItem {
  id: string;
  title?: string;
  dependsOn: string[];
  /** Representação bruta do item original (string ou objeto). */
  raw: unknown;
  /** Conteúdo textual estruturado entregue ao sub-workflow em {{artifacts.item}}. */
  serialized: string;
}

export interface ForEachItemOutput {
  id: string;
  title?: string;
  value: string;
}

const SAFE_ITEM_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** Forma em que o histórico guarda o texto, estável mesmo quando a ocultação de segredos é reaplicada. */
export function persistedText(text: string, redact?: (text: string) => string): string {
  if (redact) text = redact(text);
  for (let pass = 0; pass < 10; pass++) {
    const masked = redactSecrets(text);
    if (masked === text) break;
    text = masked;
  }
  return text;
}

/** Hash dos exports de um item na forma persistida, para conferir igual em memória e após a leitura do histórico. */
export function hashItemExports(exports: Record<string, string>, redact?: (text: string) => string): string {
  return sha256Hex(JSON.stringify(
    Object.fromEntries(Object.entries(exports).map(([key, value]) => [key, persistedText(value, redact)])),
  ));
}

/**
 * Chave do checkpoint de um lote, sem as tentativas das etapas chamadoras, que
 * recomeçam em 1 na retomada (`entrega#2/fluxo/lote` → `entrega/fluxo/lote`).
 */
export function forEachCheckpointKey(callPath: string): string {
  return callPath.replace(/#\d+(?=\/|$)/g, "");
}

/**
 * Extrai JSON estrito de um artefato: aceita JSON puro OU um único bloco
 * cercado ```json ... ``` (sem ambiguidade). Rejeita múltiplos blocos ou texto livre.
 */
function extractStrictJsonPayload(rawText: string, artifactKey: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error(`Artefato "${artifactKey}" usado em for_each está vazio.`);
  }
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    return trimmed;
  }

  // Strings JSON não têm quebra de linha crua: só uma cerca de verdade começa a linha dentro do bloco.
  const fenced = /^```json\s*\r?\n([\s\S]*)```$/i.exec(trimmed);
  if (fenced && !/^[^\S\n]*```/m.test(fenced[1]!)) {
    return fenced[1]!.trim();
  }
  const matches = [...trimmed.matchAll(/```json\s*\r?\n[\s\S]*?```/gi)];
  if (matches.length > 1) {
    throw new Error(
      `Artefato "${artifactKey}" usado em for_each contém múltiplos blocos \`\`\`json; forneça JSON estrito único.`,
    );
  }
  throw new Error(
    `Artefato "${artifactKey}" usado em for_each deve conter um array JSON estrito (ou um único bloco \`\`\`json).`,
  );
}

function normalizeRawItem(entry: unknown, index: number, artifactKey: string): ForEachItem {
  if (typeof entry === "string") {
    const trimmed = entry.trim();
    if (!trimmed) {
      throw new Error(`Item #${index + 1} de for_each ("${artifactKey}") é uma string vazia.`);
    }
    const id = `item-${index + 1}`;
    return {
      id,
      title: trimmed.split(/\r?\n/)[0]!.slice(0, 80),
      dependsOn: [],
      raw: entry,
      serialized: trimmed,
    };
  }

  if (entry && typeof entry === "object" && !Array.isArray(entry)) {
    const obj = entry as Record<string, unknown>;
    const rawId = obj.id;
    if (typeof rawId !== "string" || !rawId.trim()) {
      throw new Error(
        `Item #${index + 1} de for_each ("${artifactKey}") deve possuir campo string "id" não vazio.`,
      );
    }
    const id = rawId;
    if (!SAFE_ITEM_ID_RE.test(id) || id.includes("..")) {
      throw new Error(
        `ID inválido "${id}" no item #${index + 1} de for_each ("${artifactKey}"). Use apenas letras, números, ".", "_" ou "-".`,
      );
    }

    const title = typeof obj.title === "string" && obj.title.trim() ? obj.title.trim() : undefined;
    let dependsOn: string[] = [];
    if ("depends_on" in obj && "dependsOn" in obj) {
      throw new Error(`Dependências ambíguas no item "${id}".`);
    }
    const rawDeps = "depends_on" in obj ? obj.depends_on : obj.dependsOn;
    if (rawDeps !== undefined) {
      if (!Array.isArray(rawDeps) || !rawDeps.every((d) => typeof d === "string" && d.trim().length > 0)) {
        throw new Error(
          `Campo "depends_on" do item "${id}" em for_each ("${artifactKey}") deve ser um array de IDs string.`,
        );
      }
      dependsOn = [...new Set(rawDeps.map((d) => d.trim()))];
    }

    return {
      id,
      title,
      dependsOn,
      raw: entry,
      serialized: JSON.stringify(entry, null, 2),
    };
  }

  throw new Error(
    `Item #${index + 1} de for_each ("${artifactKey}") tem tipo inválido; espere string ou objeto { id, ... }.`,
  );
}

/**
 * Faz o parse estrito, valida unicidade/segurança de IDs, limites e dependências,
 * e retorna os itens em ordenação topológica estável (preservando a ordem original
 * sempre que múltiplos itens estão prontos simultaneamente).
 */
export function parseAndOrderForEachItems(
  rawText: string,
  options: { artifactKey: string; maxItems: number },
): ForEachItem[] {
  if (!Number.isInteger(options.maxItems) || options.maxItems < 1 || options.maxItems > 50) {
    throw new Error("max_items deve ser um inteiro entre 1 e 50.");
  }
  const payload = extractStrictJsonPayload(rawText, options.artifactKey);
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`JSON inválido em for_each ("${options.artifactKey}"): ${detail}`);
  }

  if (!Array.isArray(parsed)) {
    throw new Error(`Artefato "${options.artifactKey}" usado em for_each deve ser um array JSON.`);
  }
  if (parsed.length === 0) {
    throw new Error(`Artefato "${options.artifactKey}" usado em for_each contém uma lista vazia.`);
  }
  if (parsed.length > options.maxItems) {
    throw new Error(
      `Artefato "${options.artifactKey}" possui ${parsed.length} itens, acima do limite max_items (${options.maxItems}).`,
    );
  }

  const items: ForEachItem[] = [];
  const seenIds = new Set<string>();
  const originalIndex = new Map<string, number>();

  for (let i = 0; i < parsed.length; i++) {
    const item = normalizeRawItem(parsed[i], i, options.artifactKey);
    if (seenIds.has(item.id)) {
      throw new Error(`ID duplicado "${item.id}" em for_each ("${options.artifactKey}").`);
    }
    seenIds.add(item.id);
    originalIndex.set(item.id, i);
    items.push(item);
  }

  // Valida dependências e executa ordenação topológica estável (algoritmo de Kahn com fila ordenada por índice original).
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const item of items) {
    inDegree.set(item.id, 0);
    dependents.set(item.id, []);
  }

  for (const item of items) {
    for (const dep of item.dependsOn) {
      if (dep === item.id) {
        throw new Error(`Dependência cíclica: item "${item.id}" depende de si mesmo em for_each ("${options.artifactKey}").`);
      }
      if (!seenIds.has(dep)) {
        throw new Error(
          `Item "${item.id}" em for_each ("${options.artifactKey}") depende de "${dep}", que não existe na lista.`,
        );
      }
      dependents.get(dep)!.push(item.id);
      inDegree.set(item.id, (inDegree.get(item.id) ?? 0) + 1);
    }
  }

  const byId = new Map(items.map((item) => [item.id, item]));
  const ready: string[] = items
    .filter((item) => (inDegree.get(item.id) ?? 0) === 0)
    .map((item) => item.id);

  const ordered: ForEachItem[] = [];
  while (ready.length > 0) {
    ready.sort((a, b) => (originalIndex.get(a) ?? 0) - (originalIndex.get(b) ?? 0));
    const currentId = ready.shift()!;
    ordered.push(byId.get(currentId)!);
    for (const nextId of dependents.get(currentId) ?? []) {
      const remaining = (inDegree.get(nextId) ?? 0) - 1;
      inDegree.set(nextId, remaining);
      if (remaining === 0) {
        ready.push(nextId);
      }
    }
  }

  if (ordered.length !== items.length) {
    const cycleNodes = items
      .filter((item) => (inDegree.get(item.id) ?? 0) > 0)
      .map((item) => item.id);
    throw new Error(
      `Dependência cíclica detectada em for_each ("${options.artifactKey}") envolvendo: ${cycleNodes.join(", ")}.`,
    );
  }

  return ordered;
}

/**
 * Agrega as saídas de cada item concluído de forma determinística.
 * Se `asJson` for true (ex.: saída .json), emite array JSON [{ id, title?, value }];
 * caso contrário, emite Markdown estruturado com cabeçalhos por item.
 */
export function aggregateForEachOutputs(
  entries: readonly ForEachItemOutput[],
  options: { asJson?: boolean } = {},
): string {
  if (options.asJson) {
    return JSON.stringify(
      entries.map((e) => ({
        id: e.id,
        ...(e.title ? { title: e.title } : {}),
        value: e.value,
      })),
      null,
      2,
    );
  }

  const total = entries.length;
  return entries
    .map((entry, idx) => {
      const heading = entry.title
        ? `## [${idx + 1}/${total}] ${entry.id} — ${entry.title}`
        : `## [${idx + 1}/${total}] ${entry.id}`;
      return `${heading}\n\n${entry.value.trim()}`;
    })
    .join("\n\n");
}

export function formatCompletedItemsSummary(entries: readonly { id: string; title?: string }[]): string {
  if (entries.length === 0) return "(nenhum item concluído anteriormente)";
  return entries
    .map((entry, idx) => `${idx + 1}. ${entry.id}${entry.title ? ` — ${entry.title}` : ""}`)
    .join("\n");
}

/**
 * Calcula o fingerprint estável de um lote for_each (independente de runId) para
 * reaproveitamento seguro de itens concluídos na retomada.
 */
export function computeForEachFingerprint(params: {
  stageId: string;
  childWorkflowId: string;
  childWorkflowSignature: string;
  items: readonly ForEachItem[];
  parentInputs: Record<string, string>;
}): string {
  const sortedInputs = Object.keys(params.parentInputs)
    .sort()
    .map((k) => [k, params.parentInputs[k]]);
  const payload = JSON.stringify({
    stageId: params.stageId,
    childWorkflowId: params.childWorkflowId,
    childWorkflowSignature: params.childWorkflowSignature,
    items: params.items.map((item) => ({
      id: item.id,
      title: item.title ?? null,
      dependsOn: item.dependsOn,
      serialized: item.serialized,
    })),
    parentInputs: sortedInputs,
  });
  return sha256Hex(payload);
}
