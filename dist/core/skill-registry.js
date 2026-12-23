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
    const rawArgumentHint = parsedMap["argument-hint"] ?? parsedMap["argument_hint"] ?? parsedMap["argumentHint"];
    const argumentHint = typeof rawArgumentHint === "string" && rawArgumentHint.trim()
        ? rawArgumentHint.trim()
        : undefined;
    const userInvocable = parseFrontmatterBoolean(parsedMap["user-invocable"] ?? parsedMap["user_invocable"] ?? parsedMap["userInvocable"]);
    const disableModelInvocation = parseFrontmatterBoolean(parsedMap["disable-model-invocation"] ??
        parsedMap["disable_model_invocation"] ??
        parsedMap["disableModelInvocation"]);
    const rawName = parsedMap["name"];
    const rawDescription = parsedMap["description"];
    const metadata = SkillMetadataSchema.parse({
        name: typeof rawName === "string" && rawName.trim() ? rawName.trim() : fallbackName,
        description: typeof rawDescription === "string" && rawDescription.trim()
            ? rawDescription.trim()
            : `Skill ${fallbackName}`,
        tags,
        allowed_tools: allowedTools,
        argument_hint: argumentHint,
        user_invocable: userInvocable,
        disable_model_invocation: disableModelInvocation,
    });
    return { metadata, body };
}
function parseFrontmatterBoolean(value) {
    if (typeof value !== "string")
        return undefined;
    const lower = value.trim().toLowerCase();
    if (lower === "true")
        return true;
    if (lower === "false")
        return false;
    return undefined;
}
function parseSimpleYamlFrontmatter(lines) {
    const result = {};
    let currentArrayKey = null;
    let blockScalar = null;
    let foldedScalarKey = null;
    const flushBlockScalar = () => {
        if (!blockScalar)
            return;
        const { key, style, chomp, lines: rawLines } = blockScalar;
        let end = rawLines.length;
        while (end > 0 && rawLines[end - 1] === "")
            end -= 1;
        const trimmed = chomp === "+" ? rawLines : rawLines.slice(0, end);
        let text;
        if (style === "|") {
            text = trimmed.join("\n");
        }
        else {
            const parts = [];
            let paragraph = [];
            for (const item of trimmed) {
                if (item === "") {
                    if (paragraph.length) {
                        parts.push(paragraph.join(" "));
                        paragraph = [];
                    }
                    parts.push("");
                }
                else {
                    paragraph.push(item);
                }
            }
            if (paragraph.length)
                parts.push(paragraph.join(" "));
            text = parts.join("\n");
        }
        result[key] = text.trim();
        blockScalar = null;
    };
    for (const rawLine of lines) {
        const indent = rawLine.length - rawLine.trimStart().length;
        const line = rawLine.trim();
        if (blockScalar) {
            if (!line) {
                blockScalar.lines.push("");
                continue;
            }
            if (indent > 0 && (blockScalar.baseIndent === null || indent >= blockScalar.baseIndent)) {
                blockScalar.baseIndent ??= indent;
                blockScalar.lines.push(rawLine.slice(blockScalar.baseIndent));
                continue;
            }
            flushBlockScalar();
        }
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
        if (indent > 0 && foldedScalarKey && typeof result[foldedScalarKey] === "string") {
            result[foldedScalarKey] = `${result[foldedScalarKey]} ${line}`.trim();
            continue;
        }
        const colonIdx = line.indexOf(":");
        if (colonIdx === -1)
            continue;
        const key = line.slice(0, colonIdx).trim();
        const rawVal = line.slice(colonIdx + 1).trim();
        foldedScalarKey = null;
        if (rawVal === "") {
            currentArrayKey = key;
            result[key] = [];
            continue;
        }
        currentArrayKey = null;
        const blockMatch = /^([>|])([-+])?$/.exec(rawVal);
        if (blockMatch) {
            blockScalar = {
                key,
                style: blockMatch[1],
                chomp: blockMatch[2] ?? "",
                baseIndent: null,
                lines: [],
            };
            continue;
        }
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
            if (!rawVal.startsWith('"') && !rawVal.startsWith("'")) {
                foldedScalarKey = key;
            }
        }
    }
    flushBlockScalar();
    return result;
}
function stripQuotes(value) {
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
        try {
            const parsed = JSON.parse(value);
            if (typeof parsed === "string")
                return parsed;
        }
        catch {
            // Fallback to raw slice for non-JSON double-quoted YAML escapes.
        }
        return value.slice(1, -1);
    }
    if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
        return value.slice(1, -1).replaceAll("''", "'");
    }
    return value;
}
const FRONTMATTER_INITIAL_BYTES = 2048;
const FRONTMATTER_MAX_BYTES = 65_536;
/**
 * Reads only the frontmatter header (starting at 2KB and growing up to 64KB if needed)
 * to build a lightweight descriptor without reading the full SKILL.md body into memory.
 */
async function readFrontmatterOnly(filePath, fallbackName) {
    const handle = await open(filePath, "r");
    try {
        const chunks = [];
        let totalBytes = 0;
        let chunkSize = FRONTMATTER_INITIAL_BYTES;
        let head = "";
        while (totalBytes < FRONTMATTER_MAX_BYTES) {
            const toRead = Math.min(chunkSize, FRONTMATTER_MAX_BYTES - totalBytes);
            const buffer = Buffer.alloc(toRead);
            const { bytesRead } = await handle.read(buffer, 0, toRead, totalBytes);
            if (bytesRead === 0)
                break;
            chunks.push(buffer.subarray(0, bytesRead));
            totalBytes += bytesRead;
            head = Buffer.concat(chunks, totalBytes).toString("utf8").replace(/\r\n/g, "\n");
            const lines = head.split("\n");
            if (lines[0]?.trim() !== "---")
                break;
            const closingIdx = lines.slice(1).findIndex((l) => l.trim() === "---");
            if (closingIdx !== -1) {
                const snippet = lines.slice(0, closingIdx + 2).join("\n");
                return parseSkillMarkdown(snippet, fallbackName).metadata;
            }
            chunkSize = Math.min(chunkSize * 2, 16_384);
        }
        const lines = head.split("\n");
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
/**
 * Builds a SkillProviderDescriptor directly from parsed skill metadata and its announced name.
 */
function buildSkillProviderDescriptor(name, meta, directory) {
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
 * Renders canonical SKILL.md markdown for Copilot SDK `SkillProvider.readSkill()`.
 *
 * The SDK validates every frontmatter field returned by `readSkill()` against the catalog
 * descriptor returned by `listSkills()`, while `allowed-tools` is only accepted in frontmatter.
 * Emitting only the exact descriptor fields (plus `allowed-tools`) guarantees there can never
 * be a contradiction — including when folder names differ from frontmatter `name`, when YAML
 * formatting differs, or when external skills declare extra/future frontmatter fields.
 */
function renderSkillForProvider(descriptor, skill) {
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
    if (skill.metadata.allowed_tools?.length) {
        lines.push(`allowed-tools: [${skill.metadata.allowed_tools.map((tool) => JSON.stringify(tool)).join(", ")}]`);
    }
    lines.push("---", "");
    return `${lines.join("\n")}${skill.body}\n`;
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
     * Computes the unique (case-insensitive) announced name for each skill folder ID
     * within a stage's allowed skill set. Uses the frontmatter `name` unless it collides
     * with another allowed folder ID or an earlier announced name.
     */
    async resolveAnnouncedSkillNames(allowedSkillIds) {
        await this.ensureDiscovered();
        const ids = [...new Set(allowedSkillIds)].filter((item) => this.index.has(item));
        const allowedLower = new Set(ids.map((item) => item.toLowerCase()));
        const byId = new Map();
        const usedLower = new Set();
        for (const id of ids) {
            const meta = await this.getDescriptor(id).catch(() => undefined);
            if (!meta)
                continue;
            const nameLower = meta.name.toLowerCase();
            const collidesOtherFolder = allowedLower.has(nameLower) && nameLower !== id.toLowerCase();
            const chosen = collidesOtherFolder || usedLower.has(nameLower) ? id : meta.name;
            usedLower.add(chosen.toLowerCase());
            byId.set(id, chosen);
        }
        return byId;
    }
    /**
     * Builds a Microsoft Copilot SDK 2.0 SkillProvider scoped strictly to the skills
     * allowed for a specific workflow stage.
     *
     * - `listSkills()` returns lightweight descriptors without loading full skill bodies.
     * - `readSkill(name)` loads the full SKILL.md on demand when the agent/model invokes it,
     *   accepting either the announced name (case-insensitive) or the folder ID, and renders
     *   canonical frontmatter guaranteed to match the catalog descriptor.
     */
    createScopedCopilotSkillProvider(options) {
        const allowedIds = [...new Set(options.allowedSkillIds)];
        const allowedSet = new Set(allowedIds);
        const allowedLower = new Set(allowedIds.map((item) => item.toLowerCase()));
        const reads = new Map();
        for (const skill of options.requiredSkills ?? []) {
            reads.set(path.basename(skill.directory), Promise.resolve(skill));
        }
        // Nome anunciado -> pasta. Garante unicidade ignorando caixa (contrato do Copilot SDK).
        const announce = async (ids) => {
            const announced = [];
            const usedLower = new Set();
            for (const id of ids) {
                const meta = await this.getDescriptor(id);
                const nameLower = meta.name.toLowerCase();
                const collidesOtherFolder = allowedLower.has(nameLower) && nameLower !== id.toLowerCase();
                const chosen = collidesOtherFolder || usedLower.has(nameLower) ? id : meta.name;
                usedLower.add(chosen.toLowerCase());
                announced.push({ name: chosen, id, meta });
            }
            return announced;
        };
        const resolveTarget = async (requested) => {
            const readable = [];
            for (const id of allowedSet) {
                // Uma skill ilegível não impede a leitura das outras.
                if (this.index.has(id) && await this.getDescriptor(id).catch(() => undefined))
                    readable.push(id);
            }
            const announced = await announce(readable);
            const requestedLower = requested.toLowerCase();
            const byAnnounced = announced.find((item) => item.name.toLowerCase() === requestedLower);
            if (byAnnounced)
                return { name: byAnnounced.name, id: byAnnounced.id };
            if (allowedSet.has(requested) && this.index.has(requested)) {
                const byFolder = announced.find((item) => item.id === requested);
                return { name: byFolder?.name ?? requested, id: requested };
            }
            return undefined;
        };
        return {
            listSkills: async () => {
                await this.ensureDiscovered();
                const announced = await announce(allowedIds.filter((item) => this.index.has(item)));
                return announced.map(({ name, id, meta }) => buildSkillProviderDescriptor(name, meta, this.index.get(id).directory));
            },
            readSkill: async (name) => {
                await this.ensureDiscovered();
                const target = await resolveTarget(name);
                if (!target)
                    return null;
                let read = reads.get(target.id);
                if (!read) {
                    read = this.loadSkill(target.id, {
                        stageId: options.stageId,
                        trigger: "runtime-on-demand",
                        onLoaded: options.onLoaded,
                    }).catch((error) => {
                        reads.delete(target.id);
                        throw error;
                    });
                    reads.set(target.id, read);
                }
                const skill = await read;
                const descriptor = buildSkillProviderDescriptor(target.name, skill.metadata, skill.directory);
                return renderSkillForProvider(descriptor, skill);
            },
        };
    }
}
//# sourceMappingURL=skill-registry.js.map