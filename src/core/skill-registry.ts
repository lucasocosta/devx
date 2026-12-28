import { readResourceDirectory } from "./resource-directory.js";
import { open, lstat, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { SkillMetadataSchema, type LoadedSkill, type SkillMetadata } from "./schemas.js";
import type { LoadedResourceEvent } from "./types.js";

export interface RuntimeSkillDescriptor {
  name: string;
  description: string;
  userInvocable?: boolean;
  disableModelInvocation?: boolean;
  argumentHint?: string;
  directory?: string;
}

export interface RuntimeSkillProvider {
  listSkills(options?: { signal?: AbortSignal }): Promise<RuntimeSkillDescriptor[]> | RuntimeSkillDescriptor[];
  readSkill(name: string, options?: { signal?: AbortSignal }): Promise<string | null> | string | null;
}

export interface DiscoveredSkillEntry {
  id: string;
  directory: string;
  filePath: string;
}

export interface SkillFrontmatterResult {
  metadata: SkillMetadata;
  body: string;
}

const FRONTMATTER_INITIAL_BYTES = 2048;
const FRONTMATTER_MAX_BYTES = 65_536;
const delimiter = /^---[ \t]*$/;

function parseFrontmatterBoolean(value: unknown, key: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string" && /^(true|false)$/i.test(value)) return value.toLowerCase() === "true";
  throw new Error(`Valor inválido para ${key}: esperado true ou false.`);
}

/** O esquema failsafe mantém os escalares como texto. Não expandimos aliases. */
function parseHeader(header: string, fallbackName: string): SkillMetadata {
  const fields: unknown = parseYaml(header, { schema: "failsafe", mapAsMap: true, maxAliasCount: 0 }) ?? new Map();
  if (!(fields instanceof Map)) throw new Error(`Cabeçalho inválido na skill "${fallbackName}"`);
  const field = (...keys: string[]): unknown => {
    const present = keys.filter(key => fields.has(key));
    if (present.length > 1) throw new Error(`Campo de skill repetido: ${present.join(", ")}`);
    return present.length ? fields.get(present[0]) : undefined;
  };
  const list = (value: unknown, separator: RegExp) =>
    typeof value === "string" ? value.split(separator).map(item => item.trim()).filter(Boolean) : value;
  return SkillMetadataSchema.parse({
    name: field("name") ?? fallbackName,
    description: field("description") ?? `Skill ${fallbackName}`,
    tags: list(field("tags"), /,/),
    allowed_tools: list(field("allowed-tools", "allowed_tools"), /[,\s]+/),
    argument_hint: field("argument-hint", "argument_hint", "argumentHint"),
    user_invocable: parseFrontmatterBoolean(field("user-invocable", "user_invocable", "userInvocable"), "user-invocable"),
    disable_model_invocation: parseFrontmatterBoolean(
      field("disable-model-invocation", "disable_model_invocation", "disableModelInvocation"), "disable-model-invocation",
    ),
  });
}

/** Só reconhece delimitadores em linhas completas, na coluna zero. Mantém CRLF na contagem de bytes. */
function headerBounds(text: string, eof: boolean, id: string) {
  const first = text.indexOf("\n");
  if (first < 0 && !eof) {
    // Um corpo longo sem quebras não está sujeito ao limite do cabeçalho.
    return "---".startsWith(text) || delimiter.test(text.replace(/\r$/, "")) ? undefined : null;
  }
  if (!delimiter.test((first < 0 ? text : text.slice(0, first)).replace(/\r$/, ""))) return null;
  for (let start = first < 0 ? text.length : first + 1; start < text.length;) {
    const newline = text.indexOf("\n", start);
    if (newline < 0 && !eof) break;
    const end = newline < 0 ? text.length : newline;
    if (delimiter.test(text.slice(start, end).replace(/\r$/, ""))) {
      const after = newline < 0 ? end : end + 1;
      if (Buffer.byteLength(text.slice(0, after)) > FRONTMATTER_MAX_BYTES) break;
      return { header: text.slice(first + 1, start), after };
    }
    start = end + 1;
  }
  if (Buffer.byteLength(text) >= FRONTMATTER_MAX_BYTES) {
    throw new Error(`Cabeçalho da skill "${id}" excede o limite de 64 KiB.`);
  }
  if (eof) throw new Error(`Cabeçalho não encerrado na skill "${id}"`);
  return undefined;
}

export function parseSkillMarkdown(rawContent: string, fallbackName: string): SkillFrontmatterResult {
  const bounds = headerBounds(rawContent, true, fallbackName);
  const body = rawContent.slice(bounds?.after ?? 0).replace(/\r\n/g, "\n").trim();
  const metadata = bounds
    ? parseHeader(bounds.header, fallbackName)
    : SkillMetadataSchema.parse({
        name: fallbackName,
        description: body.match(/^# (.+)$/m)?.[1]?.trim() || `Skill ${fallbackName}`,
      });
  return { metadata, body };
}

/** Lê o cabeçalho em blocos crescentes sem carregar o corpo para o catálogo. */
async function readFrontmatterOnly(filePath: string, fallbackName: string): Promise<SkillMetadata> {
  const handle = await open(filePath, "r");
  try {
    const chunks: Buffer[] = [];
    let total = 0;
    let size = FRONTMATTER_INITIAL_BYTES;
    while (true) {
      const buffer = Buffer.alloc(Math.min(size, FRONTMATTER_MAX_BYTES - total));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, total);
      chunks.push(buffer.subarray(0, bytesRead));
      total += bytesRead;
      const eof = !bytesRead || (total === FRONTMATTER_MAX_BYTES && (await handle.stat()).size === total);
      const text = Buffer.concat(chunks, total).toString("utf8");
      const bounds = headerBounds(text, eof, fallbackName);
      if (bounds) return parseHeader(bounds.header, fallbackName);
      if (bounds === null) {
        // Não publique um título cortado no meio de um caractere UTF-8.
        const partialHeading = !eof && /(?:^|\n)# [^\n]*$/.test(text);
        if (!partialHeading || total === FRONTMATTER_MAX_BYTES) {
          const complete = partialHeading ? text.slice(0, text.lastIndexOf("\n") + 1) : text;
          return parseSkillMarkdown(complete, fallbackName).metadata;
        }
      }
      if (total === FRONTMATTER_MAX_BYTES) throw new Error(`Cabeçalho da skill "${fallbackName}" excede 64 KiB.`);
      size = Math.min(size * 2, 16_384);
    }
  } finally {
    await handle.close();
  }
}

/**
 * Builds a RuntimeSkillDescriptor directly from parsed skill metadata and its announced name.
 */
function buildSkillProviderDescriptor(
  name: string,
  meta: SkillMetadata,
  directory: string,
): RuntimeSkillDescriptor {
  return {
    name,
    description: meta.description,
    ...(meta.user_invocable !== undefined ? { userInvocable: meta.user_invocable } : {}),
    ...(meta.disable_model_invocation !== undefined ? { disableModelInvocation: meta.disable_model_invocation } : {}),
    ...(meta.argument_hint !== undefined ? { argumentHint: meta.argument_hint } : {}),
    directory,
  };
}

/**
 * Renders canonical SKILL.md markdown for `RuntimeSkillProvider.readSkill()`.
 *
 * Runtimes validate frontmatter returned by `readSkill()` against the catalog descriptor
 * returned by `listSkills()`, while `allowed-tools` is only accepted in frontmatter.
 * Emitting only the exact descriptor fields (plus `allowed-tools`) guarantees there can never
 * be a contradiction — including when folder names differ from frontmatter `name`, when YAML
 * formatting differs, or when external skills declare extra/future frontmatter fields.
 */
function renderSkillForProvider(descriptor: RuntimeSkillDescriptor, body: string, tools?: string[]): string {
  const lines = [
    "---",
    `name: ${JSON.stringify(descriptor.name)}`,
    `description: ${JSON.stringify(descriptor.description)}`,
  ];
  if (descriptor.userInvocable !== undefined) {
    lines.push(`user-invocable: ${descriptor.userInvocable}`);
  }
  if (descriptor.disableModelInvocation !== undefined) {
    lines.push(`disable-model-invocation: ${descriptor.disableModelInvocation}`);
  }
  if (descriptor.argumentHint !== undefined) {
    lines.push(`argument-hint: ${JSON.stringify(descriptor.argumentHint)}`);
  }
  if (tools) {
    lines.push(`allowed-tools: [${tools.map((tool) => JSON.stringify(tool)).join(", ")}]`);
  }
  lines.push("---", "");
  return `${lines.join("\n")}${body}\n`;
}

interface CatalogEntry {
  descriptor: RuntimeSkillDescriptor;
  tools?: string[];
}

export interface ScopedSkillProvider extends RuntimeSkillProvider {
  announcedNames(): Promise<Map<string, string>>;
}

function namesOf(catalog: Map<string, CatalogEntry>) {
  return new Map(Array.from(catalog, ([id, entry]) => [id, entry.descriptor.name]));
}

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}

export class SkillRegistry {
  private readonly directories: string[];
  private readonly index = new Map<string, DiscoveredSkillEntry>();
  private readonly descriptorCache = new Map<string, SkillMetadata>();
  private readonly pendingReads = new Map<DiscoveredSkillEntry, Promise<LoadedSkill>>();
  private readonly loadedCache = new Map<string, LoadedSkill>();
  private readonly loadEvents: LoadedResourceEvent[] = [];
  private discovered = false;
  private discovery?: Promise<void>;
  private diskBodyReads = 0;

  constructor(directories: string[], private readonly privateDir?: string) {
    this.directories = directories.map((dir) => path.resolve(dir));
  }

  getDirectories(): string[] {
    return [...this.directories];
  }

  /**
   * Discovers skill folders without reading any SKILL.md content.
   * Later directories take precedence over earlier ones (private overrides shared).
   */
  discover(): Promise<void> {
    this.discovery ??= this.scan().finally(() => { this.discovery = undefined; });
    return this.discovery;
  }

  private async scan(): Promise<void> {
    this.discovered = false;
    this.loadedCache.clear();
    this.descriptorCache.clear();
    this.index.clear();
    for (const rootDir of this.directories) {
      const isPrivate = rootDir === this.privateDir;
      const entries = await readResourceDirectory(rootDir, isPrivate);

      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const skillDir = path.join(rootDir, entry.name);
        const skillFile = path.join(skillDir, "SKILL.md");
        try {
          const info = await (isPrivate ? lstat(skillFile) : stat(skillFile));
          if (isPrivate && (!info.isFile() || info.nlink > 1)) {
            throw new Error(`Skill privada inválida ou insegura: "${skillFile}".`);
          }
          if (info.isFile()) {
            this.index.set(entry.name, {
              id: entry.name,
              directory: skillDir,
              filePath: skillFile,
            });
          }
        } catch (err) {
          if (isPrivate || (err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
        }
      }
    }
    this.discovered = true;
  }

  async ensureDiscovered(): Promise<void> {
    if (!this.discovered) {
      await this.discover();
    }
  }

  listAvailableIds(): string[] {
    return Array.from(this.index.keys()).sort();
  }

  has(id: string): boolean {
    return this.index.has(id);
  }

  getEntry(id: string): DiscoveredSkillEntry | undefined {
    return this.index.get(id);
  }

  getLoadedIds(): string[] {
    return Array.from(this.loadedCache.keys()).sort();
  }

  getDiskBodyReadCount(): number {
    return this.diskBodyReads;
  }

  getLoadEvents(): readonly LoadedResourceEvent[] {
    return this.loadEvents;
  }

  /**
   * Loads only lightweight metadata (frontmatter) for catalog listing.
   * Does NOT load or cache the full skill body.
   */
  async getDescriptor(id: string): Promise<SkillMetadata> {
    await this.ensureDiscovered();
    const cached = this.descriptorCache.get(id);
    if (cached) return cached;

    const entry = this.index.get(id);
    if (!entry) {
      throw new Error(`Skill desconhecida "${id}". Skills disponíveis: ${this.listAvailableIds().join(", ") || "(nenhuma)"}`);
    }

    const metadata = await readFrontmatterOnly(entry.filePath, entry.id);
    if (this.index.get(id) === entry && !this.loadedCache.has(id)) this.descriptorCache.set(id, metadata);
    return metadata;
  }

  /**
   * Lazily loads the full SKILL.md content from disk on demand and records load telemetry.
   */
  async loadSkill(
    id: string,
    context: {
      stageId: string;
      trigger: LoadedResourceEvent["trigger"];
      onLoaded?: (event: LoadedResourceEvent) => void;
    },
  ): Promise<LoadedSkill> {
    await this.ensureDiscovered();
    const entry = this.index.get(id);
    if (!entry) {
      throw new Error(`Skill desconhecida "${id}". Skills disponíveis: ${this.listAvailableIds().join(", ") || "(nenhuma)"}`);
    }

    // Branches paralelas compartilham a leitura, mas cada etapa conserva seu evento.
    const cached = this.loadedCache.get(id) ?? this.pendingReads.get(entry);
    let read = cached;
    if (!read) {
      read = this.readBody(entry).finally(() => this.pendingReads.delete(entry));
      this.pendingReads.set(entry, read);
    }
    const loaded = await read;
    const event: LoadedResourceEvent = {
      kind: "skill",
      id,
      stageId: context.stageId,
      trigger: context.trigger,
      fromCache: !!cached,
      sourcePath: entry.filePath,
      timestamp: new Date().toISOString(),
    };
    this.loadEvents.push(event);
    context.onLoaded?.(event);
    return loaded;
  }

  private async readBody(entry: DiscoveredSkillEntry): Promise<LoadedSkill> {
    const rawContent = await readFile(entry.filePath, "utf8");
    this.diskBodyReads += 1;
    const { metadata, body } = parseSkillMarkdown(rawContent, entry.id);
    const loaded = { metadata, body, rawContent, directory: entry.directory, filePath: entry.filePath };
    if (this.index.get(entry.id) === entry) {
      this.descriptorCache.set(entry.id, metadata);
      this.loadedCache.set(entry.id, loaded);
    }
    return loaded;
  }

  /** Ignora entradas ausentes, mas não mascara erros de validação nem IDs ambíguos. */
  private async catalog(allowedSkillIds: readonly string[]): Promise<Map<string, CatalogEntry>> {
    await this.ensureDiscovered();
    const ids = [...new Set(allowedSkillIds)];
    const reserved = new Set(ids.map(id => id.toLowerCase()));
    const folders = new Set<string>();
    const used = new Set<string>();
    const catalog = new Map<string, CatalogEntry>();
    for (const id of ids) {
      const entry = this.index.get(id);
      if (!entry) continue;
      const meta = await this.getDescriptor(id).catch(error => {
        if (!missing(error)) throw error;
      });
      if (!meta) continue;
      const folder = id.toLowerCase();
      if (folders.has(folder)) throw new Error(`Pastas de skill ambíguas ao ignorar maiúsculas: "${id}".`);
      folders.add(folder);
      const key = meta.name.toLowerCase();
      const name = used.has(key) || (reserved.has(key) && key !== folder)
        ? SkillMetadataSchema.shape.name.parse(id)
        : meta.name;
      const lower = name.toLowerCase();
      if (used.has(lower) || (reserved.has(lower) && lower !== folder)) {
        throw new Error(`Nome de skill ambíguo: "${name}".`);
      }
      used.add(lower);
      catalog.set(id, {
        descriptor: buildSkillProviderDescriptor(name, meta, entry.directory),
        tools: meta.allowed_tools?.slice(),
      });
    }
    return catalog;
  }

  async resolveAnnouncedSkillNames(allowedSkillIds: readonly string[]): Promise<Map<string, string>> {
    return namesOf(await this.catalog(allowedSkillIds));
  }

  /** Um único catálogo por sessão, compartilhado entre prompts, listagem e leituras concorrentes. */
  createScopedSkillProvider(options: {
    stageId: string;
    allowedSkillIds: readonly string[];
    requiredSkills?: readonly LoadedSkill[];
    onLoaded?: (event: LoadedResourceEvent) => void;
  }): ScopedSkillProvider {
    const ids = [...options.allowedSkillIds];
    let snapshot: Promise<Map<string, CatalogEntry>> | undefined;
    const catalog = () => snapshot ??= this.catalog(ids);
    const reads = new Map<string, Promise<LoadedSkill>>();
    for (const skill of options.requiredSkills ?? []) {
      reads.set(path.basename(skill.directory), Promise.resolve(skill));
    }
    return {
      announcedNames: async () => namesOf(await catalog()),
      listSkills: async () => Array.from((await catalog()).values(), entry => ({ ...entry.descriptor })),
      readSkill: async (name: string) => {
        const entries = await catalog();
        const lower = name.toLowerCase();
        const id = entries.has(name) ? name : [...entries].find(([, item]) =>
          item.descriptor.name.toLowerCase() === lower)?.[0];
        if (!id) return null;
        const entry = entries.get(id)!;
        let read = reads.get(id);
        if (!read) {
          read = this.loadSkill(id, {
            stageId: options.stageId,
            trigger: "runtime-on-demand",
            onLoaded: options.onLoaded,
          }).catch(error => {
            reads.delete(id);
            throw error;
          });
          reads.set(id, read);
        }
        const skill = await read.catch(error => {
          if (!missing(error)) throw error;
        });
        return skill ? renderSkillForProvider(entry.descriptor, skill.body, entry.tools) : null;
      },
    };
  }

  /** Alias legado de `createScopedSkillProvider` mantido por compatibilidade. */
  createScopedCopilotSkillProvider(options: {
    stageId: string;
    allowedSkillIds: readonly string[];
    requiredSkills?: readonly LoadedSkill[];
    onLoaded?: (event: LoadedResourceEvent) => void;
  }): ScopedSkillProvider {
    return this.createScopedSkillProvider(options);
  }
}
