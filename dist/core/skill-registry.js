import { readResourceDirectory } from "./resource-directory.js";
import { open, lstat, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { SkillMetadataSchema } from "./schemas.js";
/**
 * Parses a SKILL.md document with optional YAML-style frontmatter (`--- ... ---`).
 * Supports simple key: value and YAML arrays (`[a, b]` or `- item`) without extra dependencies.
 */
export function parseSkillMarkdown(rawContent, fallbackName) {
    const normalized = rawContent.replace(/\r\n/g, "\n");
    const lines = normalized.split("\n");
    if (lines[0]?.trim() !== "---") {
        const firstHeading = lines.find((line) => line.startsWith("# "))?.slice(2).trim();
        const metadata = SkillMetadataSchema.parse({
            name: fallbackName,
            description: firstHeading || `Skill ${fallbackName}`,
            tags: [],
        });
        return { metadata, body: normalized.trim() };
    }
    let closingIdx = -1;
    for (let i = 1; i < lines.length; i++) {
        if (lines[i]?.trim() === "---") {
            closingIdx = i;
            break;
        }
    }
    if (closingIdx === -1) {
        throw new Error(`Cabeçalho não encerrado na skill "${fallbackName}"`);
    }
    const frontmatterLines = lines.slice(1, closingIdx);
    const body = lines.slice(closingIdx + 1).join("\n").trim();
    const parsedMap = parseSimpleYamlFrontmatter(frontmatterLines);
    const rawAllowed = parsedMap["allowed-tools"] ?? parsedMap["allowed_tools"];
    const allowedTools = Array.isArray(rawAllowed)
        ? rawAllowed
        : typeof rawAllowed === "string"
            ? rawAllowed
                .split(/[,\s]+/)
                .map((item) => item.trim())
                .filter(Boolean)
            : undefined;
    const rawTags = parsedMap["tags"];
    const tags = Array.isArray(rawTags)
        ? rawTags
        : typeof rawTags === "string"
            ? rawTags
                .split(",")
                .map((item) => item.trim())
                .filter(Boolean)
            : [];
    const metadata = SkillMetadataSchema.parse({
        name: typeof parsedMap["name"] === "string" ? parsedMap["name"] : fallbackName,
        description: typeof parsedMap["description"] === "string"
            ? parsedMap["description"]
            : `Skill ${fallbackName}`,
        tags,
        allowed_tools: allowedTools,
    });
    return { metadata, body };
}
function parseSimpleYamlFrontmatter(lines) {
    const result = {};
    let currentArrayKey = null;
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#"))
            continue;
        if (line.startsWith("- ") && currentArrayKey) {
            const existing = result[currentArrayKey];
            const item = stripQuotes(line.slice(2).trim());
            if (Array.isArray(existing)) {
                existing.push(item);
            }
            else {
                result[currentArrayKey] = [item];
            }
            continue;
        }
        const colonIdx = line.indexOf(":");
        if (colonIdx === -1)
            continue;
        const key = line.slice(0, colonIdx).trim();
        const rawVal = line.slice(colonIdx + 1).trim();
        if (rawVal === "") {
            currentArrayKey = key;
            result[key] = [];
            continue;
        }
        currentArrayKey = null;
        if (rawVal.startsWith("[") && rawVal.endsWith("]")) {
            const inner = rawVal.slice(1, -1).trim();
            result[key] = inner
                ? inner
                    .split(",")
                    .map((part) => stripQuotes(part.trim()))
                    .filter(Boolean)
                : [];
        }
        else {
            result[key] = stripQuotes(rawVal);
        }
    }
    return result;
}
function stripQuotes(value) {
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) {
        return value.slice(1, -1);
    }
    return value;
}
/**
 * Reads only the frontmatter header (up to 2KB) to build a lightweight descriptor
 * without reading the full SKILL.md body into memory.
 */
async function readFrontmatterOnly(filePath, fallbackName) {
    const handle = await open(filePath, "r");
    try {
        const buffer = Buffer.alloc(2048);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        const head = buffer.subarray(0, bytesRead).toString("utf8").replace(/\r\n/g, "\n");
        const lines = head.split("\n");
        if (lines[0]?.trim() === "---") {
            const closingIdx = lines.slice(1).findIndex((l) => l.trim() === "---");
            if (closingIdx !== -1) {
                const snippet = lines.slice(0, closingIdx + 2).join("\n");
                return parseSkillMarkdown(snippet, fallbackName).metadata;
            }
        }
        const heading = lines.find((line) => line.startsWith("# "))?.slice(2).trim();
        return SkillMetadataSchema.parse({
            name: fallbackName,
            description: heading || `Skill ${fallbackName}`,
            tags: [],
        });
    }
    finally {
        await handle.close();
    }
}
export class SkillRegistry {
    privateDir;
    directories;
    index = new Map();
    descriptorCache = new Map();
    loadedCache = new Map();
    loadEvents = [];
    discovered = false;
    discovery;
    diskBodyReads = 0;
    constructor(directories, privateDir) {
        this.privateDir = privateDir;
        this.directories = directories.map((dir) => path.resolve(dir));
    }
    getDirectories() {
        return [...this.directories];
    }
    /**
     * Discovers skill folders without reading any SKILL.md content.
     * Later directories take precedence over earlier ones (private overrides shared).
     */
    discover() {
        this.discovery ??= this.scan().finally(() => { this.discovery = undefined; });
        return this.discovery;
    }
    async scan() {
        this.discovered = false;
        this.loadedCache.clear();
        this.descriptorCache.clear();
        this.index.clear();
        for (const rootDir of this.directories) {
            const isPrivate = rootDir === this.privateDir;
            const entries = await readResourceDirectory(rootDir, isPrivate);
            for (const entry of entries) {
                if (!entry.isDirectory())
                    continue;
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
                }
                catch (err) {
                    if (isPrivate || err.code !== "ENOENT")
                        throw err;
                }
            }
        }
        this.discovered = true;
    }
    async ensureDiscovered() {
        if (!this.discovered) {
            await this.discover();
        }
    }
    listAvailableIds() {
        return Array.from(this.index.keys()).sort();
    }
    has(id) {
        return this.index.has(id);
    }
    getEntry(id) {
        return this.index.get(id);
    }
    getLoadedIds() {
        return Array.from(this.loadedCache.keys()).sort();
    }
    getDiskBodyReadCount() {
        return this.diskBodyReads;
    }
    getLoadEvents() {
        return this.loadEvents;
    }
    /**
     * Loads only lightweight metadata (frontmatter) for catalog listing.
     * Does NOT load or cache the full skill body.
     */
    async getDescriptor(id) {
        await this.ensureDiscovered();
        const cached = this.descriptorCache.get(id);
        if (cached)
            return cached;
        const entry = this.index.get(id);
        if (!entry) {
            throw new Error(`Skill desconhecida "${id}". Skills disponíveis: ${this.listAvailableIds().join(", ") || "(nenhuma)"}`);
        }
        const metadata = await readFrontmatterOnly(entry.filePath, entry.id);
        this.descriptorCache.set(id, metadata);
        return metadata;
    }
    /**
     * Lazily loads the full SKILL.md content from disk on demand and records load telemetry.
     */
    async loadSkill(id, context) {
        await this.ensureDiscovered();
        const entry = this.index.get(id);
        if (!entry) {
            throw new Error(`Skill desconhecida "${id}". Skills disponíveis: ${this.listAvailableIds().join(", ") || "(nenhuma)"}`);
        }
        const cached = this.loadedCache.get(id);
        if (cached) {
            const event = {
                kind: "skill",
                id,
                stageId: context.stageId,
                trigger: context.trigger,
                fromCache: true,
                sourcePath: entry.filePath,
                timestamp: new Date().toISOString(),
            };
            this.loadEvents.push(event);
            context.onLoaded?.(event);
            return cached;
        }
        const rawContent = await readFile(entry.filePath, "utf8");
        this.diskBodyReads += 1;
        const { metadata, body } = parseSkillMarkdown(rawContent, entry.id);
        const loaded = {
            metadata,
            body,
            rawContent,
            directory: entry.directory,
            filePath: entry.filePath,
        };
        this.descriptorCache.set(id, metadata);
        this.loadedCache.set(id, loaded);
        const event = {
            kind: "skill",
            id,
            stageId: context.stageId,
            trigger: context.trigger,
            fromCache: false,
            sourcePath: entry.filePath,
            timestamp: new Date().toISOString(),
        };
        this.loadEvents.push(event);
        context.onLoaded?.(event);
        return loaded;
    }
    /**
     * Builds a Microsoft Copilot SDK 2.0 SkillProvider scoped strictly to the skills
     * allowed for a specific workflow stage.
     *
     * - `listSkills()` returns lightweight descriptors without loading full skill bodies.
     * - `readSkill(name)` loads the full SKILL.md on demand when the agent/model invokes it.
     *   It accepts the announced name, which may differ from the folder, or the folder ID.
     */
    createScopedCopilotSkillProvider(options) {
        const allowedSet = new Set(options.allowedSkillIds);
        const reads = new Map();
        for (const skill of options.requiredSkills ?? []) {
            reads.set(path.basename(skill.directory), Promise.resolve(skill.rawContent));
        }
        // Nome anunciado -> pasta. A pasta é usada se o nome do frontmatter já identificar outra skill da etapa.
        const announce = async (ids) => {
            const names = new Map();
            for (const id of ids) {
                const { name } = await this.getDescriptor(id);
                names.set(allowedSet.has(name) || names.has(name) ? id : name, id);
            }
            return names;
        };
        const resolveId = async (name) => {
            if (allowedSet.has(name))
                return this.index.has(name) ? name : undefined;
            const readable = [];
            for (const id of allowedSet) {
                // Uma skill ilegível não impede a leitura das outras.
                if (this.index.has(id) && await this.getDescriptor(id).catch(() => undefined))
                    readable.push(id);
            }
            return (await announce(readable)).get(name);
        };
        return {
            listSkills: async () => {
                await this.ensureDiscovered();
                const descriptors = [];
                for (const [name, id] of await announce([...allowedSet].filter((item) => this.index.has(item)))) {
                    const meta = await this.getDescriptor(id);
                    descriptors.push({
                        name,
                        description: meta.description,
                        directory: this.index.get(id).directory,
                    });
                }
                return descriptors;
            },
            readSkill: async (name) => {
                await this.ensureDiscovered();
                const id = await resolveId(name);
                if (!id)
                    return null;
                let read = reads.get(id);
                if (!read) {
                    read = this.loadSkill(id, {
                        stageId: options.stageId,
                        trigger: "runtime-on-demand",
                        onLoaded: options.onLoaded,
                    }).then((skill) => skill.rawContent).catch((error) => {
                        reads.delete(id);
                        throw error;
                    });
                    reads.set(id, read);
                }
                return read;
            },
        };
    }
}
//# sourceMappingURL=skill-registry.js.map