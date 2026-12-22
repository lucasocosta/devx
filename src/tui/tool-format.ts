import path from "node:path";
import type { ContextWindowUsage, ToolFileEdit } from "../core/types.js";
import { formatCompactTokens, formatPtBrNumber } from "../core/usage.js";
import { sanitizeTerminalDiffText } from "../sandbox/git-worktree-sandbox.js";

export type ToolCategory = "read" | "search" | "edit" | "command" | "other";

export interface FormattableTool {
  toolName: string;
  toolTitle?: string;
  args?: unknown;
  argsSummary?: string;
  displayCommand?: string;
  readOnly?: boolean;
  mcpServer?: string;
  status: "running" | "ok" | "error";
  durationMs?: number;
  resultSummary?: string;
  detailedOutput?: string;
  fileEdits?: ToolFileEdit[];
  error?: string;
}

export interface FormattedToolAction {
  category: ToolCategory;
  verb: string;
  target: string;
  liveText: string;
}

const READ_TOOLS = new Set(["view", "read_file", "read", "cat", "open_file", "workspace_inspect"]);
const SEARCH_TOOLS = new Set(["grep", "glob", "find", "find_by_name", "grep_search", "search", "ripgrep", "list_dir", "ls"]);
const EDIT_TOOLS = new Set([
  "edit",
  "edit_file",
  "str_replace",
  "write_file",
  "create",
  "create_file",
  "patch",
  "apply_patch",
  "delete_file",
  "replace_file_content",
  "multi_replace_file_content",
]);
const COMMAND_TOOLS = new Set(["hook", "script", "bash", "shell", "powershell", "local_shell", "run_command", "terminal", "exec"]);

export function classifyToolCategory(toolName: string, readOnly?: boolean): ToolCategory {
  const lower = toolName.toLowerCase();
  if (READ_TOOLS.has(lower)) return "read";
  if (SEARCH_TOOLS.has(lower)) return "search";
  if (EDIT_TOOLS.has(lower)) return "edit";
  if (COMMAND_TOOLS.has(lower)) return "command";
  if (lower.includes("read") || lower.includes("view") || lower.includes("inspect")) return "read";
  if (lower.includes("grep") || lower.includes("glob") || lower.includes("search") || lower.includes("find")) return "search";
  if (lower.includes("edit") || lower.includes("write") || lower.includes("patch") || lower.includes("create")) return "edit";
  if (lower.includes("bash") || lower.includes("shell") || lower.includes("cmd") || lower.includes("command")) return "command";
  if (readOnly === true) return "read";
  return "other";
}

export function relativizePath(rawPath: string, workingDirectory?: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return trimmed;
  if (!workingDirectory) return trimmed;
  const normalizedCwd = path.resolve(workingDirectory);
  if (trimmed === normalizedCwd) return ".";
  const normalizedTarget = path.isAbsolute(trimmed) ? path.resolve(trimmed) : trimmed;
  if (path.isAbsolute(normalizedTarget)) {
    const rel = path.relative(normalizedCwd, normalizedTarget);
    if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
      return rel.replaceAll("\\", "/");
    }
  }
  return trimmed;
}

function parseArgsObject(args?: unknown, argsSummary?: string): Record<string, unknown> | undefined {
  if (args && typeof args === "object" && !Array.isArray(args)) {
    return args as Record<string, unknown>;
  }
  if (argsSummary) {
    const trimmed = argsSummary.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        // Ignore partial/truncated JSON summaries and extract regex hints below
      }
    }
    const extracted: Record<string, unknown> = {};
    const fieldRegex = /"(path|file_path|file|command|pattern|query|cwd|description)"\s*:\s*"([^"]+)"/g;
    let match: RegExpExecArray | null;
    while ((match = fieldRegex.exec(trimmed)) !== null) {
      extracted[match[1]!] = match[2]!;
    }
    const rangeMatch = /"view_range"\s*:\s*\[\s*(\d+)\s*,\s*(-?\d+)\s*\]/.exec(trimmed);
    if (rangeMatch) {
      extracted.view_range = [Number(rangeMatch[1]), Number(rangeMatch[2])];
    }
    if (Object.keys(extracted).length > 0) return extracted;
  }
  return undefined;
}

function pickString(obj: Record<string, unknown> | undefined, keys: string[]): string | undefined {
  if (!obj) return undefined;
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.trim()) {
      return val.trim();
    }
  }
  return undefined;
}

function formatLineRange(obj: Record<string, unknown> | undefined): string {
  if (!obj) return "";
  const range = obj.view_range;
  if (Array.isArray(range) && range.length >= 2 && typeof range[0] === "number") {
    const end = typeof range[1] === "number" && range[1] > 0 ? range[1] : undefined;
    return end ? ` (L${range[0]}-${end})` : ` (L${range[0]}+)`;
  }
  const start = obj.start_line ?? obj.startLine ?? obj.StartLine;
  const end = obj.end_line ?? obj.endLine ?? obj.EndLine;
  if (typeof start === "number") {
    return typeof end === "number" ? ` (L${start}-${end})` : ` (L${start}+)`;
  }
  return "";
}

function formatDiffDelta(obj: Record<string, unknown> | undefined): string {
  if (!obj) return "";
  const oldStr = pickString(obj, ["old_str", "oldString", "Target", "target"]);
  const newStr = pickString(obj, ["new_str", "newString", "Replacement", "replacement", "file_text", "content", "Content"]);
  if (oldStr && newStr) {
    const removed = oldStr.split("\n").length;
    const added = newStr.split("\n").length;
    return ` (+${added}/-${removed})`;
  }
  if (!oldStr && newStr) {
    const added = newStr.split("\n").length;
    return ` (+${added} ${added === 1 ? "linha" : "linhas"})`;
  }
  return "";
}

export function formatToolAction(
  tool: FormattableTool,
  workingDirectory?: string,
): FormattedToolAction {
  const category = classifyToolCategory(tool.toolName, tool.readOnly);
  const obj = parseArgsObject(tool.args, tool.argsSummary);
  const lower = tool.toolName.toLowerCase();

  if (tool.mcpServer) {
    const label = tool.toolTitle || tool.toolName;
    const hint = pickString(obj, ["query", "path", "name", "id", "url"]);
    const target = hint ? `${label} · ${hint}` : label;
    return {
      category,
      verb: tool.mcpServer.slice(0, 10),
      target,
      liveText: `${tool.mcpServer}: ${target}`,
    };
  }

  if (lower === "hook") {
    const label = tool.toolTitle?.replace(/\s+/g, " ").trim() || "hook";
    const cmd = tool.displayCommand?.replace(/\s+/g, " ").trim();
    const target = cmd ? `${label} · ${cmd}` : label;
    return {
      category: "command",
      verb: "hook",
      target,
      liveText: `executando hook: ${label}`,
    };
  }

  if (category === "command") {
    const cmd = (tool.displayCommand ?? pickString(obj, ["command", "cmd", "script"]) ?? tool.argsSummary ?? "")
      .replace(/\s+/g, " ")
      .trim();
    const target = cmd || tool.toolTitle || tool.toolName;
    return {
      category,
      verb: "comando",
      target,
      liveText: `executando: ${target}`,
    };
  }

  if (category === "read") {
    const rawPath = pickString(obj, ["path", "file_path", "file", "Path", "cwd"]);
    const targetPath = rawPath ? relativizePath(rawPath, workingDirectory) : undefined;
    const range = formatLineRange(obj);
    const target = targetPath
      ? `${targetPath}${range}`
      : (tool.argsSummary?.replace(/\s+/g, " ").trim() || tool.toolTitle || tool.toolName);
    const verb = lower === "workspace_inspect" ? "inspecionou" : "leu";
    return {
      category,
      verb,
      target,
      liveText: lower === "workspace_inspect" ? `inspecionando ${target}` : `lendo ${target}`,
    };
  }

  if (category === "search") {
    const pattern = pickString(obj, ["pattern", "query", "regex"]);
    const rawPath = pickString(obj, ["path", "dir", "directory", "cwd"]);
    const relPath = rawPath ? relativizePath(rawPath, workingDirectory) : undefined;
    const isGlob = lower.includes("glob") || lower.includes("list");
    const verb = isGlob ? "listou" : "buscou";
    let target = "";
    if (pattern && relPath && relPath !== ".") {
      target = isGlob ? `${pattern} em ${relPath}` : `"${pattern}" em ${relPath}`;
    } else if (pattern) {
      target = isGlob ? pattern : `"${pattern}"`;
    } else if (relPath) {
      target = relPath;
    } else {
      target = tool.argsSummary?.replace(/\s+/g, " ").trim() || tool.toolTitle || tool.toolName;
    }
    return {
      category,
      verb,
      target,
      liveText: isGlob ? `listando ${target}` : `buscando ${target}`,
    };
  }

  if (category === "edit") {
    const editFile = tool.fileEdits?.[0];
    const rawPath = editFile?.path ?? pickString(obj, ["path", "file_path", "file", "Path"]);
    const targetPath = rawPath ? relativizePath(rawPath, workingDirectory) : undefined;
    const isCreate = lower.includes("create") || editFile?.kind === "create";
    const isDelete = lower.includes("delete") || editFile?.kind === "delete";
    const verb = isDelete ? "removeu" : isCreate ? "criou" : "editou";
    const delta = formatDiffDelta(obj);
    const extraCount = tool.fileEdits && tool.fileEdits.length > 1 ? ` (+${tool.fileEdits.length - 1})` : "";
    const target = targetPath
      ? `${targetPath}${delta}${extraCount}`
      : (tool.argsSummary?.replace(/\s+/g, " ").trim() || tool.toolTitle || tool.toolName);
    return {
      category,
      verb,
      target,
      liveText: isCreate ? `criando ${target}` : `editando ${target}`,
    };
  }

  // Generic / fallback formatting (clean key=value instead of raw JSON braces)
  let target = tool.toolTitle || "";
  if (obj) {
    const pairs = Object.entries(obj)
      .slice(0, 3)
      .map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`);
    target = pairs.join(" ");
  } else if (tool.argsSummary) {
    target = tool.argsSummary.replace(/\s+/g, " ").trim();
  }
  return {
    category,
    verb: tool.toolName.slice(0, 10),
    target: target || "—",
    liveText: `${tool.toolName}: ${target || "..."}`,
  };
}

export function summarizeToolCounts(tools: FormattableTool[]): string {
  if (tools.length === 0) return "sem ações";
  const running = tools.filter((t) => t.status === "running");
  const errors = tools.filter((t) => t.status === "error").length;

  const counts: Record<ToolCategory, number> = {
    read: 0,
    search: 0,
    edit: 0,
    command: 0,
    other: 0,
  };
  for (const tool of tools) {
    counts[classifyToolCategory(tool.toolName, tool.readOnly)]++;
  }

  const parts: string[] = [];
  if (counts.read > 0) parts.push(`${counts.read} ${counts.read === 1 ? "leitura" : "leituras"}`);
  if (counts.search > 0) parts.push(`${counts.search} ${counts.search === 1 ? "busca" : "buscas"}`);
  if (counts.edit > 0) parts.push(`${counts.edit} ${counts.edit === 1 ? "edição" : "edições"}`);
  if (counts.command > 0) parts.push(`${counts.command} ${counts.command === 1 ? "cmd" : "cmds"}`);
  if (counts.other > 0) parts.push(`${counts.other} ${counts.other === 1 ? "outra" : "outras"}`);

  const totalLabel = `${tools.length} ${tools.length === 1 ? "ação" : "ações"}`;
  const breakdown = parts.length > 0 ? ` (${parts.join(", ")})` : "";
  const errorSuffix = errors > 0 ? ` · ${errors} ${errors === 1 ? "erro" : "erros"}` : "";
  if (running.length > 0 && tools.length === running.length) {
    return `${totalLabel} em andamento`;
  }
  return `${totalLabel}${breakdown}${errorSuffix}`;
}

export function formatDurationMs(ms?: number): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  const secs = ms / 1_000;
  if (secs < 10) return `${formatPtBrNumber(secs, 1)}s`;
  if (secs < 60) return `${Math.round(secs)}s`;
  const mins = Math.floor(secs / 60);
  const rem = Math.floor(secs % 60);
  return `${mins}m${String(rem).padStart(2, "0")}s`;
}

export function formatContextBadge(ctx?: ContextWindowUsage): {
  text: string;
  percent: number;
  color: "gray" | "green" | "yellow" | "red";
} | undefined {
  if (!ctx || !Number.isFinite(ctx.currentTokens) || !Number.isFinite(ctx.tokenLimit) || ctx.tokenLimit <= 0) return undefined;
  const rawPct = Math.round((ctx.currentTokens / ctx.tokenLimit) * 100);
  const percent = Math.max(0, Math.min(100, rawPct));
  const prefix = ctx.estimated ? "~" : "";
  const color: "gray" | "green" | "yellow" | "red" =
    percent >= 80 ? "red" : percent >= 60 ? "yellow" : percent > 0 ? "green" : "gray";
  return {
    text: `[${prefix}${percent}% ctx]`,
    percent,
    color,
  };
}

export function renderContextBar(percent: number, width = 24): string {
  const clamped = Math.max(0, Math.min(100, percent));
  const filled = Math.round((clamped / 100) * width);
  return `[${"█".repeat(filled)}${"░".repeat(Math.max(0, width - filled))}]`;
}

export function formatContextBreakdown(ctx: ContextWindowUsage): string | undefined {
  const total = ctx.currentTokens > 0 ? ctx.currentTokens : 1;
  const parts: string[] = [];
  if (typeof ctx.systemTokens === "number") {
    const pct = Math.round((ctx.systemTokens / total) * 100);
    parts.push(`Sistema ${formatCompactTokens(ctx.systemTokens)} (${pct}%)`);
  }
  if (typeof ctx.toolDefinitionsTokens === "number") {
    const pct = Math.round((ctx.toolDefinitionsTokens / total) * 100);
    parts.push(`Tools ${formatCompactTokens(ctx.toolDefinitionsTokens)} (${pct}%)`);
  }
  if (typeof ctx.conversationTokens === "number") {
    const pct = Math.round((ctx.conversationTokens / total) * 100);
    parts.push(`Conversa/resultados ${formatCompactTokens(ctx.conversationTokens)} (${pct}%)`);
  }
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

export function buildToolPreviewLines(
  tool: FormattableTool,
  workingDirectory?: string,
  maxLines = 4,
): string[] {
  const lines: string[] = [];
  if (tool.fileEdits && tool.fileEdits.length > 0) {
    const files = tool.fileEdits
      .map((e) => `${relativizePath(e.path, workingDirectory)} (${e.kind})`)
      .join(", ");
    lines.push(`arquivos: ${files}`);
  }
  if (tool.error) {
    lines.push(`erro: ${tool.error.replace(/\s+/g, " ").trim()}`);
  }
  if (tool.detailedOutput) {
    const bodyLines = sanitizeTerminalDiffText(tool.detailedOutput)
      .split("\n")
      .map((l) => l.replaceAll("\t", "  "))
      .filter((l) => l.trim().length > 0);
    const remaining = Math.max(1, maxLines - lines.length);
    lines.push(...bodyLines.slice(0, remaining));
  } else if (tool.resultSummary) {
    lines.push(`resultado: ${tool.resultSummary}`);
  } else if (tool.argsSummary) {
    lines.push(`args: ${tool.argsSummary}`);
  }
  if (lines.length === 0) {
    lines.push(tool.status === "running" ? "em execução..." : "concluído sem saída adicional");
  }
  return lines.slice(0, maxLines);
}
