import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { validateElicitationResponse } from "./elicitation.js";
import { withFileLock } from "./file-lock.js";
import { isProcessFromDeadMachineOrBoot, LOCAL_BOOT_ID, LOCAL_MACHINE_ID, LOCAL_PID_SPACE, resolveLiveDir, } from "./live-state.js";
import { permissionCategoryLabel } from "./permissions.js";
import { redactSecretsWithPatterns } from "./redact.js";
export const LIVE_INBOX_VERSION = 1;
const MAX_INBOX_FILE_BYTES = 128 * 1024;
const MAX_FEEDBACK_CHARS = 8_000;
const MAX_ESSENTIAL_SUMMARY_CHARS = 4_000;
const MAX_OUTPUT_PREVIEW_CHARS = 16_000;
const MAX_DIFF_STAT_CHARS = 4_000;
const MAX_DETAILS_ITEMS = 12;
const MAX_DETAIL_LINE_CHARS = 400;
const MAX_CHOICES = 20;
const DEFAULT_POLL_INTERVAL_MS = 120;
const SAFE_INBOX_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_WEB_GATE_ACTIONS = new Set(["approve", "revise", "skip", "abort"]);
const ALLOWED_WEB_ELICITATION_ACTIONS = new Set(["accept", "decline", "cancel", "defer"]);
const ALLOWED_WEB_PERMISSION_ACTIONS = new Set([
    "approve_once",
    "approve_session",
    "approve_autopilot",
    "deny",
    "abort",
]);
export function isValidInboxRequestId(requestId) {
    return SAFE_INBOX_ID_RE.test(requestId);
}
export function resolveInboxDir(liveDir, homeDir = os.homedir()) {
    const resolvedLiveDir = path.resolve(liveDir ?? resolveLiveDir(homeDir));
    return path.join(resolvedLiveDir, "inbox");
}
function requestFilePath(inboxDir, requestId) {
    return path.join(inboxDir, `${requestId}.req.json`);
}
function responseFilePath(inboxDir, requestId) {
    return path.join(inboxDir, `${requestId}.res.json`);
}
function lockFilePath(inboxDir, requestId) {
    return path.join(inboxDir, `${requestId}.lock`);
}
function signInboxRequest(token, req) {
    const { signature: _ignored, ...unsigned } = req;
    return createHmac("sha256", token)
        .update(`live-inbox-req:v1:${JSON.stringify(unsigned)}`)
        .digest("hex");
}
function verifyInboxRequestSignature(token, req) {
    if (!token || typeof req.signature !== "string" || !/^[a-f0-9]{64}$/.test(req.signature)) {
        return false;
    }
    const expected = signInboxRequest(token, req);
    return constantTimeHexMatch(req.signature, expected);
}
function signInboxEnvelope(token, meta, payload) {
    return createHmac("sha256", token)
        .update(`live-inbox:v1:${meta.requestId}:${meta.runId}:${meta.instanceId}:${meta.attempt}:${meta.kind}:${JSON.stringify(payload)}`)
        .digest("hex");
}
function constantTimeHexMatch(a, b) {
    const ba = Buffer.from(a, "utf8");
    const bb = Buffer.from(b, "utf8");
    return ba.length === bb.length && timingSafeEqual(ba, bb);
}
function isSafePosixOwner(stat, strictOwnerOnly) {
    if (stat.isSymbolicLink())
        return false;
    if (process.platform !== "win32") {
        const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
        if (uid !== undefined && stat.uid !== uid)
            return false;
        const forbiddenMask = strictOwnerOnly ? 0o077 : 0o022;
        if ((stat.mode & forbiddenMask) !== 0)
            return false;
    }
    return true;
}
async function ensureSafeInboxDir(inboxDir) {
    const liveDir = path.dirname(inboxDir);
    await mkdir(liveDir, { recursive: true, mode: 0o700 });
    const liveStat = await lstat(liveDir);
    if (!liveStat.isDirectory() || !isSafePosixOwner(liveStat, true)) {
        throw new Error(`Diretório live inseguro para inbox: ${liveDir}`);
    }
    await mkdir(inboxDir, { recursive: true, mode: 0o700 });
    const stat = await lstat(inboxDir);
    if (!stat.isDirectory() || !isSafePosixOwner(stat, true)) {
        throw new Error(`Diretório inbox inseguro: ${inboxDir}`);
    }
}
async function readSafeInboxJson(filePath) {
    try {
        const pre = await lstat(filePath);
        if (pre.isSymbolicLink() || !pre.isFile() || pre.size > MAX_INBOX_FILE_BYTES)
            return undefined;
    }
    catch {
        return undefined;
    }
    const flags = constants.O_RDONLY |
        (constants.O_NOFOLLOW ?? 0) |
        (process.platform !== "win32" ? (constants.O_NONBLOCK ?? 0) : 0);
    let handle;
    try {
        handle = await open(filePath, flags);
    }
    catch {
        return undefined;
    }
    try {
        const st = await handle.stat();
        if (!st.isFile() || st.size > MAX_INBOX_FILE_BYTES)
            return undefined;
        if (process.platform !== "win32") {
            if (st.nlink !== 1)
                return undefined;
            if (!isSafePosixOwner({ isSymbolicLink: () => false, uid: st.uid, mode: st.mode }, true)) {
                return undefined;
            }
        }
        const raw = await handle.readFile({ encoding: "utf8" });
        return JSON.parse(raw);
    }
    catch {
        return undefined;
    }
    finally {
        await handle.close();
    }
}
async function atomicWriteInboxJson(filePath, data) {
    const dir = path.dirname(filePath);
    const tmpPath = path.join(dir, `.${path.basename(filePath)}.${randomUUID().slice(0, 12)}.tmp`);
    const content = JSON.stringify(data) + "\n";
    if (Buffer.byteLength(content, "utf8") > MAX_INBOX_FILE_BYTES) {
        throw new Error("Payload de inbox excede o limite de segurança.");
    }
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
    let created = false;
    try {
        const handle = await open(tmpPath, flags, 0o600);
        created = true;
        try {
            await handle.writeFile(content, "utf8");
        }
        finally {
            await handle.close();
        }
        for (let attempt = 0; attempt < 4; attempt++) {
            try {
                await rename(tmpPath, filePath);
                created = false;
                return;
            }
            catch (error) {
                const code = error.code;
                if (process.platform === "win32" && (code === "EPERM" || code === "EACCES") && attempt < 3) {
                    await new Promise((r) => setTimeout(r, 20 * (attempt + 1)));
                    continue;
                }
                throw error;
            }
        }
    }
    finally {
        if (created)
            await rm(tmpPath, { force: true }).catch(() => { });
    }
}
function cleanControlText(text) {
    return stripVTControlCharacters(text)
        .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, "")
        .trim();
}
function redactAndLimit(text, maxChars, redact) {
    if (!text)
        return { text: "", truncated: false, redactedChanged: false };
    const redacted = redact(text);
    const redactedChanged = redacted !== text;
    const cleaned = cleanControlText(redacted);
    if (cleaned.length <= maxChars)
        return { text: cleaned, truncated: false, redactedChanged };
    return { text: cleaned.slice(0, Math.max(0, maxChars - 1)) + "…", truncated: true, redactedChanged };
}
/**
 * Sanitiza `ElicitationSchema` usando IDs opacos (`o0`, `o1`, ...) para `enum`/`oneOf`/`items`
 * e verifica redação em `default`, `enum`, `const`, `title` e `description`.
 * Se qualquer valor padrão ou opção contiver segredo (alterado pela redação) ou qualquer rótulo
 * for truncado, sinaliza `sensitiveOrTruncated = true` para omitir o schema e exigir terminal.
 */
function sanitizeElicitationSchema(schema, redact) {
    let truncated = false;
    let sensitive = false;
    const props = {};
    for (const [key, field] of Object.entries(schema.properties)) {
        if (redact(key) !== key)
            sensitive = true;
        const titleRes = field.title ? redactAndLimit(field.title, 200, redact) : undefined;
        const descRes = field.description ? redactAndLimit(field.description, 500, redact) : undefined;
        if (titleRes?.truncated || descRes?.truncated)
            truncated = true;
        if (titleRes?.redactedChanged || descRes?.redactedChanged)
            sensitive = true;
        const baseMeta = {
            ...(titleRes ? { title: titleRes.text } : {}),
            ...(descRes ? { description: descRes.text } : {}),
        };
        if (field.type === "string" && "oneOf" in field && Array.isArray(field.oneOf)) {
            const mapped = field.oneOf.map((o, idx) => {
                const cRes = redactAndLimit(o.const, 300, redact);
                const tRes = redactAndLimit(o.title, 200, redact);
                if (cRes.redactedChanged || tRes.redactedChanged)
                    sensitive = true;
                if (cRes.truncated || tRes.truncated)
                    truncated = true;
                return { const: `o${idx}`, title: tRes.text || cRes.text };
            });
            const defIdx = field.default !== undefined ? field.oneOf.findIndex((o) => o.const === field.default) : -1;
            if (field.default !== undefined && redact(field.default) !== field.default)
                sensitive = true;
            props[key] = {
                type: "string",
                ...baseMeta,
                oneOf: mapped,
                ...(defIdx >= 0 ? { default: `o${defIdx}` } : {}),
            };
            continue;
        }
        if (field.type === "string" && "enum" in field && Array.isArray(field.enum)) {
            const mapped = field.enum.map((val, idx) => {
                const vRes = redactAndLimit(val, 300, redact);
                const nRes = field.enumNames?.[idx] ? redactAndLimit(field.enumNames[idx], 200, redact) : undefined;
                if (vRes.redactedChanged || nRes?.redactedChanged)
                    sensitive = true;
                if (vRes.truncated || nRes?.truncated)
                    truncated = true;
                return { const: `o${idx}`, title: nRes?.text || vRes.text };
            });
            const defIdx = field.default !== undefined ? field.enum.indexOf(field.default) : -1;
            if (field.default !== undefined && redact(field.default) !== field.default)
                sensitive = true;
            props[key] = {
                type: "string",
                ...baseMeta,
                oneOf: mapped,
                ...(defIdx >= 0 ? { default: `o${defIdx}` } : {}),
            };
            continue;
        }
        if (field.type === "array" && "items" in field && field.items) {
            if ("anyOf" in field.items && Array.isArray(field.items.anyOf)) {
                const mapped = field.items.anyOf.map((o, idx) => {
                    const cRes = redactAndLimit(o.const, 300, redact);
                    const tRes = redactAndLimit(o.title, 200, redact);
                    if (cRes.redactedChanged || tRes.redactedChanged)
                        sensitive = true;
                    if (cRes.truncated || tRes.truncated)
                        truncated = true;
                    return { const: `o${idx}`, title: tRes.text || cRes.text };
                });
                const defMapped = field.default
                    ?.map((d) => {
                    if (redact(d) !== d)
                        sensitive = true;
                    const idx = field.items && "anyOf" in field.items ? field.items.anyOf.findIndex((o) => o.const === d) : -1;
                    return idx >= 0 ? `o${idx}` : undefined;
                })
                    .filter((v) => Boolean(v));
                props[key] = {
                    type: "array",
                    ...baseMeta,
                    ...(field.minItems !== undefined ? { minItems: field.minItems } : {}),
                    ...(field.maxItems !== undefined ? { maxItems: field.maxItems } : {}),
                    items: { anyOf: mapped },
                    ...(defMapped?.length ? { default: defMapped } : {}),
                };
                continue;
            }
            if ("enum" in field.items && Array.isArray(field.items.enum)) {
                const mapped = field.items.enum.map((val, idx) => {
                    const vRes = redactAndLimit(val, 300, redact);
                    if (vRes.redactedChanged)
                        sensitive = true;
                    if (vRes.truncated)
                        truncated = true;
                    return { const: `o${idx}`, title: vRes.text };
                });
                const defMapped = field.default
                    ?.map((d) => {
                    if (redact(d) !== d)
                        sensitive = true;
                    const idx = field.items && "enum" in field.items ? field.items.enum.indexOf(d) : -1;
                    return idx >= 0 ? `o${idx}` : undefined;
                })
                    .filter((v) => Boolean(v));
                props[key] = {
                    type: "array",
                    ...baseMeta,
                    ...(field.minItems !== undefined ? { minItems: field.minItems } : {}),
                    ...(field.maxItems !== undefined ? { maxItems: field.maxItems } : {}),
                    items: { anyOf: mapped },
                    ...(defMapped?.length ? { default: defMapped } : {}),
                };
                continue;
            }
        }
        if (field.type === "string") {
            const defRes = field.default !== undefined ? redactAndLimit(field.default, 500, redact) : undefined;
            if (defRes?.redactedChanged)
                sensitive = true;
            if (defRes?.truncated)
                truncated = true;
            const minLength = "minLength" in field ? field.minLength : undefined;
            const maxLength = "maxLength" in field ? field.maxLength : undefined;
            const format = "format" in field ? field.format : undefined;
            props[key] = {
                type: "string",
                ...baseMeta,
                ...(minLength !== undefined ? { minLength } : {}),
                ...(maxLength !== undefined ? { maxLength } : {}),
                ...(format ? { format } : {}),
                ...(defRes && !defRes.redactedChanged ? { default: defRes.text } : {}),
            };
            continue;
        }
        if (field.type === "boolean") {
            props[key] = {
                type: "boolean",
                ...baseMeta,
                ...(typeof field.default === "boolean" ? { default: field.default } : {}),
            };
            continue;
        }
        if (field.type === "number" || field.type === "integer") {
            props[key] = {
                type: field.type,
                ...baseMeta,
                ...(field.minimum !== undefined ? { minimum: field.minimum } : {}),
                ...(field.maximum !== undefined ? { maximum: field.maximum } : {}),
                ...(typeof field.default === "number" ? { default: field.default } : {}),
            };
        }
    }
    for (const reqKey of schema.required ?? []) {
        if (redact(reqKey) !== reqKey)
            sensitive = true;
    }
    return {
        schema: {
            type: "object",
            properties: props,
            ...(schema.required ? { required: [...schema.required] } : {}),
        },
        truncated,
        sensitive,
    };
}
function decodeOpaqueOptionIndex(val) {
    const m = /^o(\d+)$/.exec(val);
    if (!m)
        return undefined;
    return Number.parseInt(m[1], 10);
}
function remapOpaqueElicitationContent(originalSchema, submittedContent) {
    const remapped = {};
    for (const [key, field] of Object.entries(originalSchema.properties)) {
        const val = submittedContent[key];
        if (val === undefined)
            continue;
        if (field.type === "string" && "oneOf" in field && Array.isArray(field.oneOf)) {
            if (typeof val !== "string")
                return undefined;
            const idx = decodeOpaqueOptionIndex(val);
            if (idx === undefined || idx < 0 || idx >= field.oneOf.length)
                return undefined;
            remapped[key] = field.oneOf[idx].const;
            continue;
        }
        if (field.type === "string" && "enum" in field && Array.isArray(field.enum)) {
            if (typeof val !== "string")
                return undefined;
            const idx = decodeOpaqueOptionIndex(val);
            if (idx === undefined || idx < 0 || idx >= field.enum.length)
                return undefined;
            remapped[key] = field.enum[idx];
            continue;
        }
        if (field.type === "array" && "items" in field && field.items) {
            if (!Array.isArray(val))
                return undefined;
            const out = [];
            for (const item of val) {
                if (typeof item !== "string")
                    return undefined;
                const idx = decodeOpaqueOptionIndex(item);
                if (idx === undefined)
                    return undefined;
                if ("anyOf" in field.items && Array.isArray(field.items.anyOf)) {
                    if (idx < 0 || idx >= field.items.anyOf.length)
                        return undefined;
                    out.push(field.items.anyOf[idx].const);
                }
                else if ("enum" in field.items && Array.isArray(field.items.enum)) {
                    if (idx < 0 || idx >= field.items.enum.length)
                        return undefined;
                    out.push(field.items.enum[idx]);
                }
                else {
                    return undefined;
                }
            }
            remapped[key] = out;
            continue;
        }
        remapped[key] = val;
    }
    return remapped;
}
function makeSanitizer(meta) {
    return (text) => {
        const custom = meta.redactText ? meta.redactText(text) : text;
        return redactSecretsWithPatterns(custom, meta.extraRedactPatterns);
    };
}
function makeBase(meta, requestId, stageId, stageTitle, attempt) {
    const redact = makeSanitizer(meta);
    const absDir = path.resolve(meta.workingDirectory);
    const repoName = path.basename(absDir) || absDir;
    return {
        version: LIVE_INBOX_VERSION,
        requestId,
        runId: meta.runId,
        instanceId: meta.instanceId,
        workflowId: meta.workflowId,
        workflowName: redactAndLimit(meta.workflowName, 140, redact).text,
        workingDirectory: absDir,
        repoName: redactAndLimit(repoName, 80, redact).text,
        stageId,
        stageTitle: redactAndLimit(stageTitle, 140, redact).text,
        attempt,
        pid: process.pid,
        pidSpace: LOCAL_PID_SPACE,
        machineId: LOCAL_MACHINE_ID,
        ...(LOCAL_BOOT_ID ? { bootId: LOCAL_BOOT_ID } : {}),
        host: os.hostname(),
        requestedAt: new Date().toISOString(),
    };
}
export function buildGateInboxRequest(meta, request, requestId = randomUUID()) {
    const redact = makeSanitizer(meta);
    const gateKind = request.kind === "optional_stage" ? "optional_stage" : "approval";
    const allowSkip = gateKind === "optional_stage" ? true : request.allowSkip !== false;
    const allowedActions = gateKind === "optional_stage"
        ? ["approve", "skip", "abort"]
        : ["approve", "revise", ...(allowSkip ? ["skip"] : []), "abort"];
    const summaryRes = redactAndLimit(request.summary, MAX_ESSENTIAL_SUMMARY_CHARS, redact);
    const outputRes = request.output ? redactAndLimit(request.output, MAX_OUTPUT_PREVIEW_CHARS, redact) : undefined;
    const diffRes = request.diffSummary?.statText
        ? redactAndLimit(request.diffSummary.statText, MAX_DIFF_STAT_CHARS, redact)
        : undefined;
    const worktreeBranch = request.worktreeBranch ? redactAndLimit(request.worktreeBranch, 140, redact).text : undefined;
    // Em gates de etapa, `outputPreview` e `diffStat` são prévias por natureza (o documento integral
    // fica disponível nas abas Artefatos e Alterações da Torre de Controle). Somente o truncamento do
    // resumo/pergunta essencial (`summary`) bloqueia a resposta pela Web.
    const essentialTruncated = summaryRes.truncated;
    const previewTruncated = Boolean(outputRes?.truncated || diffRes?.truncated);
    return {
        ...makeBase(meta, requestId, request.stageId, request.stageTitle, request.attempt),
        kind: "gate",
        gateKind,
        summary: summaryRes.text,
        ...(outputRes?.text ? { outputPreview: outputRes.text } : {}),
        ...(request.verdict
            ? {
                verdict: {
                    field: redactAndLimit(request.verdict.field, 80, redact).text,
                    value: redactAndLimit(request.verdict.value, 120, redact).text,
                    target: redactAndLimit(request.verdict.target, 120, redact).text,
                },
            }
            : {}),
        ...(diffRes?.text ? { diffStat: diffRes.text } : {}),
        ...(worktreeBranch ? { worktreeBranch } : {}),
        ...(previewTruncated ? { previewTruncated: true } : {}),
        allowSkip,
        allowedActions: essentialTruncated ? [] : allowedActions,
        ...(essentialTruncated
            ? {
                essentialTruncated: true,
                webReplyBlocked: true,
                webReplyBlockedReason: "Resumo essencial da aprovação foi truncado; responda no terminal para revisar na íntegra.",
            }
            : {}),
    };
}
export function buildAskUserInboxRequest(meta, request, requestId = randomUUID()) {
    const redact = makeSanitizer(meta);
    const questionRes = redactAndLimit(request.question, MAX_ESSENTIAL_SUMMARY_CHARS, redact);
    let essentialTruncated = questionRes.truncated;
    const rawChoices = request.choices ?? [];
    if (rawChoices.length > MAX_CHOICES)
        essentialTruncated = true;
    const choices = rawChoices.length
        ? rawChoices.slice(0, MAX_CHOICES).map((choice, idx) => {
            const res = redactAndLimit(choice, 300, redact);
            if (res.truncated)
                essentialTruncated = true;
            return { id: `c${idx}`, label: res.text };
        })
        : undefined;
    return {
        ...makeBase(meta, requestId, request.stageId, request.stageTitle, request.attempt),
        kind: "ask_user",
        question: questionRes.text,
        ...(choices ? { choices } : {}),
        allowFreeform: request.allowFreeform,
        allowDefer: true,
        ...(essentialTruncated
            ? {
                essentialTruncated: true,
                webReplyBlocked: true,
                webReplyBlockedReason: "Pergunta ou opções truncadas; responda no terminal para visualizar na íntegra.",
            }
            : {}),
    };
}
export function buildElicitationInboxRequest(meta, request, requestId = randomUUID()) {
    const redact = makeSanitizer(meta);
    const msgRes = redactAndLimit(request.message, MAX_ESSENTIAL_SUMMARY_CHARS, redact);
    const schemaRes = sanitizeElicitationSchema(request.requestedSchema, redact);
    const essentialTruncated = msgRes.truncated || schemaRes.truncated;
    const blocked = essentialTruncated || schemaRes.sensitive;
    // Se o schema contiver segredos em valores/defaults/opções ou rótulos truncados, OMITIR o schema em disco/HTTP
    // e exigir resposta exclusivamente no terminal.
    return {
        ...makeBase(meta, requestId, request.stageId, request.stageTitle, request.attempt),
        kind: "elicitation",
        message: msgRes.text,
        requestedSchema: blocked ? { type: "object", properties: {} } : schemaRes.schema,
        ...(request.elicitationSource
            ? { elicitationSource: redactAndLimit(request.elicitationSource, 120, redact).text }
            : {}),
        allowedActions: blocked ? [] : ["accept", "decline", "cancel", "defer"],
        ...(essentialTruncated ? { essentialTruncated: true } : {}),
        ...(blocked
            ? {
                webReplyBlocked: true,
                webReplyBlockedReason: schemaRes.sensitive
                    ? "Formulário contém valores sensíveis no esquema; responda exclusivamente no terminal."
                    : "Descrição ou opções do formulário truncadas; responda no terminal para visualizar na íntegra.",
            }
            : {}),
    };
}
export function buildPermissionInboxRequest(meta, request, requestId = randomUUID(), options) {
    const redact = makeSanitizer(meta);
    const summaryRes = redactAndLimit(request.summary, MAX_ESSENTIAL_SUMMARY_CHARS, redact);
    const targetRes = redactAndLimit(request.target, MAX_ESSENTIAL_SUMMARY_CHARS, redact);
    let essentialTruncated = summaryRes.truncated || targetRes.truncated;
    const rawDetails = request.details ?? [];
    if (rawDetails.length > MAX_DETAILS_ITEMS)
        essentialTruncated = true;
    const details = rawDetails.length
        ? rawDetails.slice(0, MAX_DETAILS_ITEMS).map((d) => {
            const r = redactAndLimit(d, MAX_DETAIL_LINE_CHARS, redact);
            if (r.truncated)
                essentialTruncated = true;
            return r.text;
        })
        : undefined;
    // Fronteira de confiança explícita:
    // - Aprovações gerenciadas por política (managedApprovalRequired) ficam EXCLUSIVAS no terminal.
    // - Piloto automático (approve_autopilot) só é oferecido quando há suporte real de ativação/desativação
    //   (execução supervisionada pela UI) e a governança não bloqueia `approve-all`.
    // - sessionRuleKey NUNCA é serializado para a Web UI.
    const managedBlocked = Boolean(request.managedApprovalRequired);
    const onceOnly = managedBlocked || Boolean(request.noSession);
    const webReplyBlocked = managedBlocked || essentialTruncated;
    const allowAutopilot = Boolean(options?.allowAutopilot && !managedBlocked && !webReplyBlocked);
    const allowedActions = webReplyBlocked
        ? []
        : [
            "approve_once",
            ...(onceOnly ? [] : ["approve_session"]),
            ...(allowAutopilot ? ["approve_autopilot"] : []),
            "deny",
            "abort",
        ];
    const webReplyBlockedReason = managedBlocked
        ? "Aprovação gerenciada por política: responda exclusivamente no terminal."
        : essentialTruncated
            ? "Detalhes da permissão truncados; responda no terminal para revisar na íntegra."
            : undefined;
    return {
        ...makeBase(meta, requestId, request.stageId, request.stageTitle, request.attempt),
        kind: "permission",
        category: request.category,
        categoryLabel: permissionCategoryLabel(request.category),
        summary: summaryRes.text,
        target: targetRes.text,
        ...(details ? { details } : {}),
        ...(request.sessionRuleLabel && !onceOnly
            ? { sessionRuleLabel: redactAndLimit(request.sessionRuleLabel, 200, redact).text }
            : {}),
        ...(request.managedApprovalRequired ? { managedApprovalRequired: true } : {}),
        ...(request.noSession ? { noSession: true } : {}),
        allowedActions,
        ...(essentialTruncated ? { essentialTruncated: true } : {}),
        ...(webReplyBlocked ? { webReplyBlocked: true, webReplyBlockedReason } : {}),
    };
}
export function validateInboxWebPayload(req, rawBody) {
    if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
        return { ok: false, error: "Corpo da resposta inválido." };
    }
    if (req.webReplyBlocked) {
        return { ok: false, error: req.webReplyBlockedReason ?? "Este pedido exige resposta no terminal." };
    }
    if (req.kind === "gate") {
        if ("revertChanges" in rawBody && rawBody.revertChanges !== undefined && rawBody.revertChanges !== false) {
            return { ok: false, error: "Reverter alterações na worktree só é permitido pelo terminal." };
        }
        const action = typeof rawBody.action === "string" ? rawBody.action.trim() : "";
        if (!ALLOWED_WEB_GATE_ACTIONS.has(action) || !req.allowedActions.includes(action)) {
            return { ok: false, error: `Ação "${action || "(vazia)"}" não permitida para este gate.` };
        }
        const rawFeedback = rawBody.feedback;
        if (rawFeedback !== undefined && typeof rawFeedback !== "string") {
            return { ok: false, error: "Feedback deve ser texto." };
        }
        const feedback = typeof rawFeedback === "string" ? cleanControlText(rawFeedback) : "";
        if (feedback.length > MAX_FEEDBACK_CHARS) {
            return { ok: false, error: `Feedback excede o limite de ${MAX_FEEDBACK_CHARS} caracteres.` };
        }
        if (req.gateKind === "approval" && action === "revise" && !feedback) {
            return { ok: false, error: "Informe o feedback para solicitar revisão (revise)." };
        }
        return {
            ok: true,
            submission: {
                kind: "gate",
                action: action,
                ...(feedback ? { feedback } : {}),
            },
        };
    }
    if (req.kind === "ask_user") {
        const mode = typeof rawBody.mode === "string" ? rawBody.mode.trim() : "";
        if (mode === "defer") {
            return { ok: true, submission: { kind: "ask_user", mode: "defer" } };
        }
        if (mode === "choice") {
            const choiceId = typeof rawBody.choiceId === "string" ? rawBody.choiceId.trim() : "";
            if (!req.choices?.some((c) => c.id === choiceId)) {
                return { ok: false, error: "Opção selecionada inválida." };
            }
            return { ok: true, submission: { kind: "ask_user", mode: "choice", choiceId } };
        }
        if (mode === "freeform") {
            if (!req.allowFreeform) {
                return { ok: false, error: "Esta pergunta não aceita texto livre." };
            }
            if (typeof rawBody.answer !== "string") {
                return { ok: false, error: "Resposta deve ser texto." };
            }
            const answer = cleanControlText(rawBody.answer);
            if (!answer) {
                return { ok: false, error: "Resposta vazia não permitida." };
            }
            if (answer.length > MAX_FEEDBACK_CHARS) {
                return { ok: false, error: `Resposta excede o limite de ${MAX_FEEDBACK_CHARS} caracteres.` };
            }
            return { ok: true, submission: { kind: "ask_user", mode: "freeform", answer } };
        }
        return { ok: false, error: 'Modo de resposta inválido (use "choice", "freeform" ou "defer").' };
    }
    if (req.kind === "elicitation") {
        const action = typeof rawBody.action === "string" ? rawBody.action.trim() : "";
        if (!ALLOWED_WEB_ELICITATION_ACTIONS.has(action) || !req.allowedActions.includes(action)) {
            return { ok: false, error: `Ação "${action || "(vazia)"}" não permitida para o formulário.` };
        }
        if (action === "decline" || action === "cancel" || action === "defer") {
            return { ok: true, submission: { kind: "elicitation", action } };
        }
        const content = rawBody.content;
        if (!content || typeof content !== "object" || Array.isArray(content)) {
            return { ok: false, error: "Preencha os campos do formulário (content)." };
        }
        const validation = validateElicitationResponse(req.requestedSchema, {
            action: "accept",
            content: content,
        });
        if (!validation.ok) {
            return { ok: false, error: validation.error };
        }
        return {
            ok: true,
            submission: {
                kind: "elicitation",
                action: "accept",
                content: validation.action === "accept" ? validation.content : {},
            },
        };
    }
    if (req.kind === "permission") {
        const action = typeof rawBody.action === "string" ? rawBody.action.trim() : "";
        if (!ALLOWED_WEB_PERMISSION_ACTIONS.has(action) ||
            !req.allowedActions.includes(action)) {
            return { ok: false, error: `Ação de permissão "${action || "(vazia)"}" não permitida.` };
        }
        return {
            ok: true,
            submission: { kind: "permission", action: action },
        };
    }
    return { ok: false, error: "Tipo de pedido desconhecido." };
}
/**
 * Revalida a submissão Web contra o pedido ORIGINAL em memória no `WorkflowEngine`
 * (nunca confiando exclusivamente no arquivo `.req.json` em disco).
 */
export function materializeGateDecision(original, submission) {
    if (!submission || submission.kind !== "gate")
        return undefined;
    if (!ALLOWED_WEB_GATE_ACTIONS.has(submission.action))
        return undefined;
    const gateKind = original.kind === "optional_stage" ? "optional_stage" : "approval";
    const allowSkip = gateKind === "optional_stage" ? true : original.allowSkip !== false;
    if (submission.action === "skip" && !allowSkip)
        return undefined;
    if (gateKind === "optional_stage" && submission.action === "revise")
        return undefined;
    const feedback = typeof submission.feedback === "string" ? cleanControlText(submission.feedback) : "";
    if (gateKind === "approval" && submission.action === "revise" && !feedback)
        return undefined;
    return {
        action: submission.action,
        ...(feedback ? { feedback } : {}),
    };
}
export function materializeUserInputResponse(original, submission) {
    if (!submission || submission.kind !== "ask_user")
        return undefined;
    if (submission.mode === "defer") {
        return { answer: "", wasFreeform: false, deferred: true };
    }
    if (submission.mode === "choice") {
        if (typeof submission.choiceId !== "string")
            return undefined;
        const match = /^c(\d+)$/.exec(submission.choiceId);
        if (!match)
            return undefined;
        const idx = Number.parseInt(match[1], 10);
        const value = original.choices?.[idx];
        if (value === undefined)
            return undefined;
        return { answer: value, wasFreeform: false };
    }
    if (submission.mode === "freeform") {
        if (!original.allowFreeform || typeof submission.answer !== "string")
            return undefined;
        const cleaned = cleanControlText(submission.answer);
        if (!cleaned)
            return undefined;
        return { answer: cleaned, wasFreeform: true };
    }
    return undefined;
}
export function materializeElicitationResponse(original, submission) {
    if (!submission || submission.kind !== "elicitation")
        return undefined;
    if (!ALLOWED_WEB_ELICITATION_ACTIONS.has(submission.action))
        return undefined;
    if (submission.action !== "accept") {
        return { action: submission.action };
    }
    if (!submission.content || typeof submission.content !== "object" || Array.isArray(submission.content)) {
        return undefined;
    }
    const remapped = remapOpaqueElicitationContent(original.requestedSchema, submission.content);
    if (!remapped)
        return undefined;
    const validation = validateElicitationResponse(original.requestedSchema, {
        action: "accept",
        content: remapped,
    });
    if (!validation.ok)
        return undefined;
    return {
        action: "accept",
        content: validation.action === "accept" ? validation.content : {},
    };
}
export function materializePermissionResponse(original, submission, options) {
    if (!submission || submission.kind !== "permission")
        return undefined;
    if (!ALLOWED_WEB_PERMISSION_ACTIONS.has(submission.action))
        return undefined;
    if (original.managedApprovalRequired)
        return undefined;
    if (submission.action === "approve_session" && original.noSession)
        return undefined;
    if (submission.action === "approve_autopilot" && !options?.allowAutopilot)
        return undefined;
    return { action: submission.action };
}
/**
 * Grava atomicamente a resposta vinda da Web UI sob trava exclusiva por `requestId`.
 * Retorna `202` se aceita, `409` se já respondida, `410` se expirada/morta, `403` se bloqueada para web ou `400` se inválida.
 */
export async function submitInboxResponse(options) {
    if (!options.authToken?.trim()) {
        return { ok: false, status: 403, error: "Canal autenticado da inbox indisponível." };
    }
    if (!isValidInboxRequestId(options.requestId)) {
        return { ok: false, status: 400, error: "Identificador de pedido inválido." };
    }
    const inboxDir = resolveInboxDir(options.liveDir, options.homeDir);
    try {
        await ensureSafeInboxDir(inboxDir);
    }
    catch {
        return { ok: false, status: 410, error: "Inbox indisponível." };
    }
    const lock = lockFilePath(inboxDir, options.requestId);
    const reqPath = requestFilePath(inboxDir, options.requestId);
    const resPath = responseFilePath(inboxDir, options.requestId);
    return withFileLock(lock, "inbox HITL", async () => {
        const req = await readSafeInboxJson(reqPath);
        if (!req ||
            req.version !== LIVE_INBOX_VERSION ||
            req.requestId !== options.requestId ||
            !verifyInboxRequestSignature(options.authToken, req)) {
            return { ok: false, status: 410, error: "Pedido expirado, inválido ou já encerrado." };
        }
        if (isProcessFromDeadMachineOrBoot(req)) {
            await rm(reqPath, { force: true }).catch(() => { });
            await rm(resPath, { force: true }).catch(() => { });
            return { ok: false, status: 410, error: "Processo de origem já encerrou." };
        }
        if (req.webReplyBlocked) {
            return {
                ok: false,
                status: 403,
                error: req.webReplyBlockedReason ?? "Este pedido exige resposta exclusivamente no terminal.",
            };
        }
        // Verifica se já existe resposta gravada (outro clique/aba já venceu).
        const existingRes = await readSafeInboxJson(resPath);
        if (existingRes) {
            return { ok: false, status: 409, error: "Este pedido já foi respondido." };
        }
        const validated = validateInboxWebPayload(req, options.body);
        if (!validated.ok) {
            return { ok: false, status: 400, error: validated.error };
        }
        const envelope = {
            version: LIVE_INBOX_VERSION,
            requestId: req.requestId,
            runId: req.runId,
            instanceId: req.instanceId,
            attempt: req.attempt,
            kind: req.kind,
            submittedAt: new Date().toISOString(),
            source: "web",
            payload: validated.submission,
            signature: signInboxEnvelope(options.authToken, {
                requestId: req.requestId,
                runId: req.runId,
                instanceId: req.instanceId,
                attempt: req.attempt,
                kind: req.kind,
            }, validated.submission),
        };
        try {
            await atomicWriteInboxJson(resPath, envelope);
        }
        catch {
            return { ok: false, status: 400, error: "Não foi possível gravar a resposta." };
        }
        return { ok: true, status: 202, requestId: req.requestId };
    });
}
/**
 * Remove com segurança pares órfãos (`.req.json` + `.res.json`) de processos comprovadamente mortos
 * ou respostas órfãs sem `.req.json`, sempre sob `withFileLock` (sem nunca apagar lock ativo).
 */
export async function pruneDeadInboxEntries(liveDir, homeDir = os.homedir()) {
    const inboxDir = resolveInboxDir(liveDir, homeDir);
    let entries;
    try {
        const dirStat = await lstat(inboxDir);
        if (!dirStat.isDirectory() || !isSafePosixOwner(dirStat, true))
            return;
        entries = await readdir(inboxDir, { withFileTypes: true });
    }
    catch {
        return;
    }
    const candidateIds = new Set();
    for (const entry of entries) {
        if (!entry.isFile())
            continue;
        if (entry.name.endsWith(".req.json")) {
            const id = entry.name.slice(0, -".req.json".length);
            if (isValidInboxRequestId(id))
                candidateIds.add(id);
        }
        else if (entry.name.endsWith(".res.json")) {
            const id = entry.name.slice(0, -".res.json".length);
            if (isValidInboxRequestId(id))
                candidateIds.add(id);
        }
    }
    for (const requestId of candidateIds) {
        const lock = lockFilePath(inboxDir, requestId);
        const reqPath = requestFilePath(inboxDir, requestId);
        const resPath = responseFilePath(inboxDir, requestId);
        await withFileLock(lock, "inbox cleanup", async () => {
            const req = await readSafeInboxJson(reqPath);
            if (!req) {
                // `.res.json` órfão sem `.req.json` correspondente
                await rm(resPath, { force: true }).catch(() => { });
                return;
            }
            if (req.version !== LIVE_INBOX_VERSION || req.requestId !== requestId || isProcessFromDeadMachineOrBoot(req)) {
                await rm(reqPath, { force: true }).catch(() => { });
                await rm(resPath, { force: true }).catch(() => { });
            }
        }).catch(() => { });
    }
}
export class LiveInboxReader {
    inboxDir;
    authToken;
    constructor(options) {
        this.inboxDir = resolveInboxDir(options.liveDir, options.homeDir);
        this.authToken = options.authToken;
    }
    async listActive() {
        if (!this.authToken?.trim())
            return [];
        let entries;
        try {
            const dirStat = await lstat(this.inboxDir);
            if (!dirStat.isDirectory() || !isSafePosixOwner(dirStat, true))
                return [];
            entries = await readdir(this.inboxDir, { withFileTypes: true });
        }
        catch {
            return [];
        }
        const active = [];
        for (const entry of entries) {
            if (!entry.isFile() || !entry.name.endsWith(".req.json"))
                continue;
            const requestId = entry.name.slice(0, -".req.json".length);
            if (!isValidInboxRequestId(requestId))
                continue;
            const reqPath = path.join(this.inboxDir, entry.name);
            const req = await readSafeInboxJson(reqPath);
            if (!req ||
                req.version !== LIVE_INBOX_VERSION ||
                req.requestId !== requestId ||
                !verifyInboxRequestSignature(this.authToken, req)) {
                continue;
            }
            if (isProcessFromDeadMachineOrBoot(req))
                continue;
            const { signature: _sig, ...publicReq } = req;
            active.push(publicReq);
        }
        active.sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
        return active;
    }
}
/**
 * Árbitro de vencedor único entre terminal e Web UI, serializado sob trava por `requestId`:
 * - Fail-closed: sem `authToken` válido, nunca publica nem aceita resposta da Web (usa somente terminal).
 * - Assina `.req.json` com HMAC-SHA256 e exige assinatura HMAC válida em `.res.json`.
 * - Quando `inboxRequest.webReplyBlocked` é `true`, exibe apenas aviso na Web e NUNCA aceita `.res.json`.
 * - Revalida todo `.res.json` contra `validateInboxWebPayload(inboxRequest, ...)` + pedido original em memória,
 *   descartando respostas malformadas/inválidas sob trava sem bloquear futuros POSTs válidos.
 * - Quem ganhar primeiro cancela o perdedor via `AbortController` privado sem converter perda em abort/deny/cancel.
 */
export async function raceHandlerWithInbox(options) {
    const { liveDir, inboxRequest, upstreamSignal, authToken, terminalHandler, materializeWebResponse } = options;
    if (!authToken?.trim()) {
        const fallbackCtrl = new AbortController();
        const signal = upstreamSignal ? AbortSignal.any([upstreamSignal, fallbackCtrl.signal]) : fallbackCtrl.signal;
        const response = await terminalHandler(signal);
        return { source: "terminal", response };
    }
    const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    const inboxDir = resolveInboxDir(liveDir);
    const reqPath = requestFilePath(inboxDir, inboxRequest.requestId);
    const resPath = responseFilePath(inboxDir, inboxRequest.requestId);
    const lock = lockFilePath(inboxDir, inboxRequest.requestId);
    const signedReq = {
        ...inboxRequest,
        signature: signInboxRequest(authToken, inboxRequest),
    };
    let published = false;
    try {
        await ensureSafeInboxDir(inboxDir);
        void pruneDeadInboxEntries(liveDir).catch(() => { });
        await withFileLock(lock, "inbox HITL", async () => {
            await atomicWriteInboxJson(reqPath, signedReq);
        });
        published = true;
    }
    catch {
        // Falha de E/S no inbox nunca derruba a execução: segue apenas pelo terminal.
        const fallbackCtrl = new AbortController();
        const signal = upstreamSignal ? AbortSignal.any([upstreamSignal, fallbackCtrl.signal]) : fallbackCtrl.signal;
        const response = await terminalHandler(signal);
        return { source: "terminal", response };
    }
    const terminalAbort = new AbortController();
    const terminalSignal = upstreamSignal
        ? AbortSignal.any([upstreamSignal, terminalAbort.signal])
        : terminalAbort.signal;
    const tryConsumeValidWebResponseUnlocked = async () => {
        // Pedido bloqueado para resposta web (ex.: managedApprovalRequired, texto truncado, schema sensível):
        // NUNCA aceita resposta em disco!
        if (inboxRequest.webReplyBlocked) {
            await rm(resPath, { force: true }).catch(() => { });
            return undefined;
        }
        const envelope = await readSafeInboxJson(resPath);
        if (!envelope)
            return undefined;
        try {
            if (typeof envelope !== "object" ||
                envelope === null ||
                envelope.version !== LIVE_INBOX_VERSION ||
                envelope.source !== "web" ||
                envelope.requestId !== inboxRequest.requestId ||
                envelope.runId !== inboxRequest.runId ||
                envelope.instanceId !== inboxRequest.instanceId ||
                envelope.attempt !== inboxRequest.attempt ||
                envelope.kind !== inboxRequest.kind ||
                !envelope.payload ||
                typeof envelope.payload !== "object" ||
                Array.isArray(envelope.payload) ||
                envelope.payload.kind !== inboxRequest.kind) {
                await rm(resPath, { force: true }).catch(() => { });
                return undefined;
            }
            // Assinatura HMAC obrigatória (fail-closed)
            if (typeof envelope.signature !== "string" || !/^[a-f0-9]{64}$/.test(envelope.signature)) {
                await rm(resPath, { force: true }).catch(() => { });
                return undefined;
            }
            const expectedSig = signInboxEnvelope(authToken, {
                requestId: inboxRequest.requestId,
                runId: inboxRequest.runId,
                instanceId: inboxRequest.instanceId,
                attempt: inboxRequest.attempt,
                kind: inboxRequest.kind,
            }, envelope.payload);
            if (!constantTimeHexMatch(envelope.signature, expectedSig)) {
                await rm(resPath, { force: true }).catch(() => { });
                return undefined;
            }
            // Reexecuta validação completa de contrato contra o inboxRequest em memória!
            const revalidated = validateInboxWebPayload(inboxRequest, envelope.payload);
            if (!revalidated.ok) {
                await rm(resPath, { force: true }).catch(() => { });
                return undefined;
            }
            const materialized = materializeWebResponse(revalidated.submission);
            if (materialized === undefined) {
                await rm(resPath, { force: true }).catch(() => { });
                return undefined;
            }
            await rm(reqPath, { force: true }).catch(() => { });
            await rm(resPath, { force: true }).catch(() => { });
            return materialized;
        }
        catch {
            // Qualquer erro inesperado em payload adulterado descarta o `.res.json` sob trava sem travar futuros POSTs.
            await rm(resPath, { force: true }).catch(() => { });
            return undefined;
        }
    };
    let settled = false;
    let pollTimer;
    let pollRunning = false;
    try {
        return await new Promise((resolve, reject) => {
            const cleanupTimers = () => {
                if (pollTimer) {
                    clearInterval(pollTimer);
                    pollTimer = undefined;
                }
                upstreamSignal?.removeEventListener("abort", onUpstreamAbort);
            };
            const finish = (outcome) => {
                if (settled)
                    return;
                settled = true;
                cleanupTimers();
                if (outcome.source === "web") {
                    terminalAbort.abort(new Error("resolved_by_web_inbox"));
                }
                resolve(outcome);
            };
            const fail = (err) => {
                if (settled)
                    return;
                settled = true;
                cleanupTimers();
                terminalAbort.abort(err);
                reject(err);
            };
            const onUpstreamAbort = () => {
                fail(upstreamSignal?.reason ?? new Error("Aborted"));
            };
            if (upstreamSignal?.aborted) {
                onUpstreamAbort();
                return;
            }
            upstreamSignal?.addEventListener("abort", onUpstreamAbort, { once: true });
            const pollOnce = async () => {
                if (settled || pollRunning || inboxRequest.webReplyBlocked)
                    return;
                pollRunning = true;
                try {
                    const webResp = await withFileLock(lock, "inbox HITL", tryConsumeValidWebResponseUnlocked);
                    if (webResp !== undefined && !settled && !upstreamSignal?.aborted) {
                        finish({ source: "web", response: webResp });
                    }
                }
                catch {
                    // Erro transitório de lock/E/S: tenta no próximo tick sem derrubar o run.
                }
                finally {
                    pollRunning = false;
                }
            };
            if (!inboxRequest.webReplyBlocked) {
                pollTimer = setInterval(() => {
                    void pollOnce();
                }, pollIntervalMs);
                pollTimer.unref?.();
            }
            // Inicia handler do terminal e arbitra sob trava caso resolva antes do próximo poll.
            void Promise.resolve()
                .then(() => terminalHandler(terminalSignal))
                .then(async (termResp) => {
                if (settled || terminalAbort.signal.aborted || upstreamSignal?.aborted)
                    return;
                try {
                    const outcome = await withFileLock(lock, "inbox HITL", async () => {
                        // Se a Web já gravou resposta válida antes deste lock, a Web vence sem perda!
                        const webResp = await tryConsumeValidWebResponseUnlocked();
                        if (webResp !== undefined) {
                            return { source: "web", response: webResp };
                        }
                        await rm(reqPath, { force: true }).catch(() => { });
                        await rm(resPath, { force: true }).catch(() => { });
                        return { source: "terminal", response: termResp };
                    });
                    if (!settled && !upstreamSignal?.aborted) {
                        finish(outcome);
                    }
                }
                catch {
                    if (!settled && !upstreamSignal?.aborted) {
                        finish({ source: "terminal", response: termResp });
                    }
                }
            }, (err) => {
                // Se o terminal falhou apenas porque abortamos o perdedor quando a Web venceu, ignora!
                if (settled || terminalAbort.signal.aborted)
                    return;
                fail(err);
            });
        });
    }
    finally {
        if (pollTimer)
            clearInterval(pollTimer);
        if (published) {
            await withFileLock(lock, "inbox HITL", async () => {
                await rm(reqPath, { force: true }).catch(() => { });
                await rm(resPath, { force: true }).catch(() => { });
            }).catch(() => { });
        }
    }
}
const DEFAULT_WEB_ONLY_TIMEOUT_MS = 30 * 60 * 1000;
/**
 * Espera EXCLUSIVA pela Web UI para execuções supervisionadas sem TTY (`webOnlyInteractive`):
 * - Nunca lê `stdin` e nunca auto-aprova.
 * - Falha fechado imediatamente se `authToken` faltar, se `webReplyBlocked` for `true`
 *   (ex.: `managedApprovalRequired`, schema sensível, texto truncado) ou se a publicação falhar.
 * - Respeita `upstreamSignal` (abort limpo) e `timeoutMs`, sempre removendo `.req.json`/`.res.json` sob trava.
 */
export async function waitForInboxOnly(options) {
    const { liveDir, inboxRequest, upstreamSignal, authToken, materializeWebResponse } = options;
    if (upstreamSignal?.aborted) {
        throw upstreamSignal.reason ?? new Error("Aborted");
    }
    if (!authToken?.trim()) {
        return {
            ok: false,
            reason: "no_auth_token",
            detail: "Token de autenticação local da Web UI indisponível.",
        };
    }
    if (inboxRequest.webReplyBlocked) {
        return {
            ok: false,
            reason: "web_reply_blocked",
            detail: inboxRequest.webReplyBlockedReason ?? "Este pedido exige interação direta no terminal.",
        };
    }
    const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    const timeoutMs = options.timeoutMs ?? DEFAULT_WEB_ONLY_TIMEOUT_MS;
    const inboxDir = resolveInboxDir(liveDir);
    const reqPath = requestFilePath(inboxDir, inboxRequest.requestId);
    const resPath = responseFilePath(inboxDir, inboxRequest.requestId);
    const lock = lockFilePath(inboxDir, inboxRequest.requestId);
    const signedReq = {
        ...inboxRequest,
        signature: signInboxRequest(authToken, inboxRequest),
    };
    let published = false;
    try {
        await ensureSafeInboxDir(inboxDir);
        void pruneDeadInboxEntries(liveDir).catch(() => { });
        await withFileLock(lock, "inbox HITL", async () => {
            await atomicWriteInboxJson(reqPath, signedReq);
        });
        published = true;
    }
    catch {
        return {
            ok: false,
            reason: "publish_failed",
            detail: "Não foi possível publicar o pedido na caixa de entrada da Web UI.",
        };
    }
    const tryConsumeValidWebResponseUnlocked = async () => {
        const envelope = await readSafeInboxJson(resPath);
        if (!envelope)
            return undefined;
        try {
            if (typeof envelope !== "object" ||
                envelope === null ||
                envelope.version !== LIVE_INBOX_VERSION ||
                envelope.source !== "web" ||
                envelope.requestId !== inboxRequest.requestId ||
                envelope.runId !== inboxRequest.runId ||
                envelope.instanceId !== inboxRequest.instanceId ||
                envelope.attempt !== inboxRequest.attempt ||
                envelope.kind !== inboxRequest.kind ||
                !envelope.payload ||
                typeof envelope.payload !== "object" ||
                Array.isArray(envelope.payload) ||
                envelope.payload.kind !== inboxRequest.kind ||
                typeof envelope.signature !== "string" ||
                !/^[a-f0-9]{64}$/.test(envelope.signature)) {
                await rm(resPath, { force: true }).catch(() => { });
                return undefined;
            }
            const expectedSig = signInboxEnvelope(authToken, {
                requestId: inboxRequest.requestId,
                runId: inboxRequest.runId,
                instanceId: inboxRequest.instanceId,
                attempt: inboxRequest.attempt,
                kind: inboxRequest.kind,
            }, envelope.payload);
            if (!constantTimeHexMatch(envelope.signature, expectedSig)) {
                await rm(resPath, { force: true }).catch(() => { });
                return undefined;
            }
            const revalidated = validateInboxWebPayload(inboxRequest, envelope.payload);
            if (!revalidated.ok) {
                await rm(resPath, { force: true }).catch(() => { });
                return undefined;
            }
            const materialized = materializeWebResponse(revalidated.submission);
            if (materialized === undefined) {
                await rm(resPath, { force: true }).catch(() => { });
                return undefined;
            }
            await rm(reqPath, { force: true }).catch(() => { });
            await rm(resPath, { force: true }).catch(() => { });
            return materialized;
        }
        catch {
            await rm(resPath, { force: true }).catch(() => { });
            return undefined;
        }
    };
    let settled = false;
    let pollTimer;
    let timeoutTimer;
    let pollRunning = false;
    try {
        return await new Promise((resolve, reject) => {
            let unsubscribeExternal;
            const cleanup = () => {
                if (unsubscribeExternal) {
                    const fn = unsubscribeExternal;
                    unsubscribeExternal = undefined;
                    try {
                        fn();
                    }
                    catch { }
                }
                if (pollTimer) {
                    clearInterval(pollTimer);
                    pollTimer = undefined;
                }
                if (timeoutTimer) {
                    clearTimeout(timeoutTimer);
                    timeoutTimer = undefined;
                }
                upstreamSignal?.removeEventListener("abort", onAbort);
            };
            const done = (result) => {
                if (settled)
                    return;
                settled = true;
                cleanup();
                resolve(result);
            };
            const onAbort = () => {
                if (settled)
                    return;
                settled = true;
                cleanup();
                reject(upstreamSignal?.reason ?? new Error("Aborted"));
            };
            if (upstreamSignal?.aborted) {
                onAbort();
                return;
            }
            upstreamSignal?.addEventListener("abort", onAbort, { once: true });
            if (options.onExternalResolve) {
                unsubscribeExternal = options.onExternalResolve((response) => {
                    if (!settled && !upstreamSignal?.aborted) {
                        done({ ok: true, response });
                    }
                });
                if (settled)
                    return;
            }
            timeoutTimer = setTimeout(() => {
                done({
                    ok: false,
                    reason: "timeout",
                    detail: "Tempo limite aguardando decisão pela Web UI esgotado.",
                });
            }, timeoutMs);
            timeoutTimer.unref?.();
            const pollOnce = async () => {
                if (settled || pollRunning)
                    return;
                pollRunning = true;
                try {
                    const webResp = await withFileLock(lock, "inbox HITL", tryConsumeValidWebResponseUnlocked);
                    if (webResp !== undefined && !settled && !upstreamSignal?.aborted) {
                        done({ ok: true, response: webResp });
                    }
                }
                catch {
                    // Erro transitório de lock: tenta no próximo tick.
                }
                finally {
                    pollRunning = false;
                }
            };
            pollTimer = setInterval(() => {
                void pollOnce();
            }, pollIntervalMs);
            pollTimer.unref?.();
            void pollOnce();
        });
    }
    finally {
        if (pollTimer)
            clearInterval(pollTimer);
        if (timeoutTimer)
            clearTimeout(timeoutTimer);
        if (published) {
            await withFileLock(lock, "inbox HITL", async () => {
                await rm(reqPath, { force: true }).catch(() => { });
                await rm(resPath, { force: true }).catch(() => { });
            }).catch(() => { });
        }
    }
}
//# sourceMappingURL=live-inbox.js.map