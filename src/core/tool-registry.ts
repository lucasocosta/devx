import { readResourceDirectory } from "./resource-directory.js";
import path from "node:path";
import { ToolIdSchema, ToolDefinitionSchema, type ToolDefinition } from "./schemas.js";
import { parseTomlFile } from "./toml.js";
import type { LoadedResourceEvent } from "./types.js";

const RESERVED_BUILTIN_TOOL_NAMES = new Set([
  "view",
  "edit",
  "create",
  "bash",
  "shell",
  "powershell",
  "local_shell",
  "grep",
  "glob",
  "skill",
  "task",
  "read_file",
  "write_file",
  "tool_search_tool",
  "apply_patch",
  "ask_user",
  "web_fetch",
  "web_search",
  "read_bash",
  "write_bash",
  "stop_bash",
  "list_bash",
  "read_powershell",
  "write_powershell",
  "stop_powershell",
  "list_powershell",
  "report_intent",
  "update_todo",
  "sql",
  "task_complete",
]);

export function toolIdError(id: string): string | undefined {
  if (RESERVED_BUILTIN_TOOL_NAMES.has(id.toLowerCase())) {
    return `ID de tool customizada "${id}" colide com uma ferramenta nativa do SDK.`;
  }
  if (!ToolIdSchema.safeParse(id).success) return `ID de tool customizada inválido: "${id}".`;
}

const MAX_TOOL_ARGS_JSON_BYTES = 64 * 1024;

export interface ToolLoadContext {
  stageId: string;
  trigger?: LoadedResourceEvent["trigger"];
  onLoaded?: (event: LoadedResourceEvent) => void;
}

/**
 * Lazy on-demand registry for custom script tools (`tools/<id>.toml`).
 * Discovery indexes filenames only without reading or parsing TOML bodies until a stage needs them.
 */
export class ToolRegistry {
  private readonly directories: string[];
  private readonly scriptRootsByDir: Map<string, string>;
  private readonly discoveredPaths = new Map<string, string>();
  private readonly discoveredScriptRoots = new Map<string, string | undefined>();
  private readonly cache = new Map<string, ToolDefinition>();
  private readonly loadEvents: LoadedResourceEvent[] = [];
  private diskReadCount = 0;
  private discovery?: Promise<void>;
  private readonly pending = new Map<string, Promise<ToolDefinition>>();
  private readonly discoveryErrors = new Map<string, string>();

  getDiscoveryErrors(directory?: string): string[] {
    return [...this.discoveryErrors].filter(([, dir]) => !directory || dir === directory)
      .map(([error]) => error).sort();
  }

  constructor(directories: string[], scriptRootsByDir?: Record<string, string>, private readonly privateDir?: string) {
    this.directories = directories.map((dir) => path.resolve(dir));
    this.scriptRootsByDir = new Map(
      Object.entries(scriptRootsByDir ?? {}).map(([dir, root]) => [path.resolve(dir), path.resolve(root)]),
    );
  }

  getDirectories(): string[] {
    return [...this.directories];
  }

  getScriptRootsByDir(): Record<string, string> {
    return Object.fromEntries(this.scriptRootsByDir.entries());
  }

  getScriptRoot(id: string): string | undefined {
    return this.discoveredScriptRoots.get(id);
  }

  discover(): Promise<void> {
    this.discovery ??= this.scanDirectories().finally(() => { this.discovery = undefined; });
    return this.discovery;
  }

  private discovered = false;

  private async scanDirectories(): Promise<void> {
    this.discovered = false;
    this.pending.clear();
    this.discoveredPaths.clear();
    this.discoveredScriptRoots.clear();
    this.cache.clear();
    this.discoveryErrors.clear();
    this.loadEvents.length = 0;
    this.diskReadCount = 0;
    for (const rootDir of this.directories) {
      const isPrivate = rootDir === this.privateDir;
      const entries = await readResourceDirectory(rootDir, isPrivate);
      const scriptRoot = this.scriptRootsByDir.get(rootDir);
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith(".toml")) continue;
        const id = entry.name.slice(0, -".toml".length);
        const error = toolIdError(id);
        if (error) {
          this.discoveryErrors.set(`${error} (${path.join(rootDir, entry.name)})`, rootDir);
          continue;
        }
        this.discoveredPaths.set(id, path.join(rootDir, entry.name));
        this.discoveredScriptRoots.set(id, scriptRoot);
      }
    }
    this.discovered = true;
  }

  async ensureDiscovered(): Promise<void> {
    if (!this.discovered) await this.discover();
  }

  listAvailableIds(): string[] {
    return Array.from(this.discoveredPaths.keys()).sort();
  }

  has(id: string): boolean {
    return this.discoveredPaths.has(id);
  }

  getLoadedIds(): string[] {
    return Array.from(this.cache.keys()).sort();
  }

  getDiskReadCount(): number {
    return this.diskReadCount;
  }

  getLoadEvents(): LoadedResourceEvent[] {
    return [...this.loadEvents];
  }

  async loadTool(id: string, context: ToolLoadContext): Promise<ToolDefinition> {
    const error = toolIdError(id);
    if (error) throw new Error(error);
    await this.ensureDiscovered();
    const filePath = this.discoveredPaths.get(id);
    if (!filePath) {
      const available = this.listAvailableIds().join(", ");
      throw new Error(`Tool customizada desconhecida "${id}". Disponíveis: ${available || "(nenhuma)"}`);
    }

    const cached = this.cache.get(id);
    const pending = this.pending.get(id);
    let parsed = cached;
    if (!parsed) {
      const read = pending ?? this.readDefinition(id, filePath);
      this.pending.set(id, read);
      try {
        parsed = await read;
        if (this.pending.get(id) === read) this.cache.set(id, parsed);
      } finally {
        if (this.pending.get(id) === read) this.pending.delete(id);
      }
    }
    const event: LoadedResourceEvent = {
      kind: "tool",
      id,
      stageId: context.stageId,
      trigger: context.trigger ?? "stage-required",
      fromCache: Boolean(cached || pending),
      sourcePath: filePath,
      timestamp: new Date().toISOString(),
    };
    this.loadEvents.push(event);
    context.onLoaded?.(event);
    return parsed;
  }

  private async readDefinition(id: string, filePath: string): Promise<ToolDefinition> {
    this.diskReadCount += 1;
    const parsed = await parseTomlFile(filePath, ToolDefinitionSchema);
    if (parsed.id !== id) {
      throw new Error(
        `Incompatibilidade de ID de tool em ${filePath}: nome do arquivo "${id}" != id "${parsed.id}"`,
      );
    }
    return parsed;
  }
}

export function buildToolJsonSchema(tool: ToolDefinition): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];

  for (const [name, param] of Object.entries(tool.parameters)) {
    const prop: Record<string, unknown> = {
      type: param.type,
      description: param.description,
    };
    if (param.enum) {
      prop.enum = [...param.enum];
    }
    if (param.type === "array" && param.items_type) {
      prop.items = { type: param.items_type };
    }
    properties[name] = prop;
    if (param.required) {
      required.push(name);
    }
  }

  return {
    type: "object",
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  };
}

export function validateToolArguments(
  tool: ToolDefinition,
  rawArgs: unknown,
): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  const obj = rawArgs === undefined ? {} : rawArgs;
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
    return { ok: false, error: `Argumentos da tool "${tool.id}" devem ser um objeto JSON.` };
  }

  const tooLarge = {
    ok: false as const,
    error: `Argumentos da tool "${tool.id}" excedem o limite de ${MAX_TOOL_ARGS_JSON_BYTES} bytes.`,
  };
  let serialized: string;
  try {
    // Reject values JSON.stringify would silently coerce, omit or replace via toJSON.
    // Bound expansion of shared objects and strings before allocating the full JSON.
    let remaining = MAX_TOOL_ARGS_JSON_BYTES;
    const checkJson = (value: unknown, depth: number): void => {
      remaining -= typeof value === "string" ? value.length + 2 : 1;
      if (remaining < 0) throw tooLarge;
      if (depth > 64) throw new Error();
      if (value === null || typeof value === "string" || typeof value === "boolean") return;
      if (typeof value === "number" && Number.isFinite(value)) return;
      if (typeof value !== "object") throw new Error();
      const proto = Object.getPrototypeOf(value);
      const array = Array.isArray(value);
      if (array ? proto !== Array.prototype : proto !== null && proto !== Object.prototype) throw new Error();
      if (array && value.length > remaining) throw tooLarge;
      const keys = Reflect.ownKeys(value);
      if (array && keys.length !== value.length + 1) throw new Error();
      for (const key of keys) {
        if (array && key === "length") continue;
        if (typeof key !== "string" || key === "__proto__" || (array && !/^(0|[1-9]\d*)$/.test(key))) throw new Error();
        if (!array) remaining -= key.length + 3;
        const prop = Object.getOwnPropertyDescriptor(value, key);
        if (!prop?.enumerable || !("value" in prop)) throw new Error();
        checkJson(prop.value, depth + 1);
      }
    };
    checkJson(obj, 0);
    serialized = JSON.stringify(obj);
  } catch (err) {
    if (err === tooLarge) return tooLarge;
    return { ok: false, error: `Argumentos da tool "${tool.id}" devem conter apenas valores JSON válidos (número finito, profundidade máxima de 64).` };
  }
  if (Buffer.byteLength(serialized, "utf8") > MAX_TOOL_ARGS_JSON_BYTES) return tooLarge;

  const record = JSON.parse(serialized) as Record<string, unknown>;
  const allowedKeys = new Set(Object.keys(tool.parameters));
  for (const key of Object.keys(record)) {
    if (!allowedKeys.has(key)) {
      return { ok: false, error: `Parâmetro desconhecido "${key}" na tool "${tool.id}".` };
    }
  }

  const validated: Record<string, unknown> = {};
  for (const [name, schema] of Object.entries(tool.parameters)) {
    const val = Object.hasOwn(record, name) ? record[name] : undefined;
    if (val === undefined) {
      if (schema.required) {
        return { ok: false, error: `Parâmetro obrigatório "${name}" ausente na tool "${tool.id}".` };
      }
      continue;
    }

    switch (schema.type) {
      case "string":
        if (typeof val !== "string") {
          return { ok: false, error: `Parâmetro "${name}" deve ser string.` };
        }
        if (schema.enum && !schema.enum.includes(val)) {
          return {
            ok: false,
            error: `Parâmetro "${name}" deve ser um de: ${schema.enum.join(", ")}.`,
          };
        }
        break;
      case "number":
        if (typeof val !== "number" || !Number.isFinite(val)) {
          return { ok: false, error: `Parâmetro "${name}" deve ser número finito.` };
        }
        break;
      case "boolean":
        if (typeof val !== "boolean") {
          return { ok: false, error: `Parâmetro "${name}" deve ser boolean.` };
        }
        break;
      case "array":
        if (!Array.isArray(val)) {
          return { ok: false, error: `Parâmetro "${name}" deve ser array.` };
        }
        if (schema.items_type) {
          for (const item of val) {
            if (typeof item !== schema.items_type) {
              return {
                ok: false,
                error: `Itens do array "${name}" devem ser do tipo ${schema.items_type}.`,
              };
            }
          }
        }
        break;
      case "object":
        if (typeof val !== "object" || val === null || Array.isArray(val)) {
          return { ok: false, error: `Parâmetro "${name}" deve ser objeto.` };
        }
        break;
    }
    validated[name] = val;
  }

  return { ok: true, value: validated };
}
