import { redactSecretsWithPatterns, redactSecretsInPayload } from "../core/redact.js";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { toAttachmentMetadata } from "../core/attachments.js";
import { getArrayEnumOptions, getFieldEnumOptions, formatElicitationAnswerSummary, normalizeElicitationSchema, validateElicitationResponse } from "../core/elicitation.js";
import { decodeJsonl, encodeJsonl, isJsonl, sameJsonDocument } from "../core/jsonl.js";
import { SecretFilter } from "../core/permissions.js";
// Mantém a identidade relativa das origens de uso sem persistir handles do SDK.
function sanitizeInteraction(item, previousId) {
    const ids = new Set([previousId, item.response.sdkSessionId]);
    for (const event of item.events) {
        if (event.type === "usage.recorded")
            ids.add(event.sourceSessionId);
    }
    const aliases = [...ids].filter((id) => !!id && !/^cassette-[a-f0-9]{64}$/.test(id))
        .sort((a, b) => b.length - a.length)
        .map(id => [id, `cassette-${createHash("sha256").update(id).digest("hex")}`]);
    const { sdkSessionId, sessionDetached, ...response } = item.response;
    if (!aliases.length)
        return { ...item, response };
    const payload = JSON.parse(JSON.stringify({ events: item.events, response }, (key, value) => {
        if (typeof value !== "string")
            return value;
        for (const [id, alias] of aliases) {
            if (key === "sourceSessionId" && value === id)
                return alias;
            if (id.length >= 8 || ["sessionFallbackReason", "error", "output", "content"].includes(key)) {
                value = value.replaceAll(id, alias);
            }
        }
        return value;
    }));
    return { ...item, ...payload };
}
// Identificadores que o replay compara com a etapa solicitada ou usa para associar pedidos e respostas.
const SCOPE = { workflowId: true, stageId: true, callPath: true, agentId: true, rootStageId: true, parentStageKey: true };
const REQUEST = { ...SCOPE, id: true };
// Duas opções distintas não podem virar a mesma máscara. Para texto livre com
// restrições de tamanho/formato, o replay aceita apenas o valor já mascarado.
function redactInteraction(item, patterns) {
    const redactSecrets = (text) => redactSecretsWithPatterns(text, patterns);
    const safe = redactSecretsInPayload(item, {
        ...SCOPE, key: true, requiredSkills: { "*": true }, response: { status: true, userInputs: { "*": REQUEST } },
        events: { "*": { ...SCOPE, type: true, timestamp: true, skillName: true, request: REQUEST, record: REQUEST } },
    }, patterns);
    const records = [
        ...safe.events.flatMap(e => e.type === "user_input.resolved" ? [e.record] : []),
        ...(safe.response.userInputs ?? []),
    ];
    for (const [index, event] of item.events.entries()) {
        const target = safe.events[index];
        if (event.type !== "elicitation.requested" || target?.type !== "elicitation.requested")
            continue;
        const answers = records.filter(r => r.mode === "elicitation" && r.id === target.request.id);
        const original = item.response.userInputs?.find(r => r.id === event.request.id);
        for (const [name, field] of Object.entries(event.request.requestedSchema.properties)) {
            const options = getArrayEnumOptions(field) ?? getFieldEnumOptions(field);
            const value = original?.fields?.[name];
            if (!options) {
                if (field.type !== "string")
                    continue;
                const values = [value, field.default].filter((v) => typeof v === "string");
                if (values.some(v => redactSecrets(v) !== v)) {
                    target.request.requestedSchema.properties[name] = {
                        type: "string", enum: [...new Set(values.map(redactSecrets))],
                    };
                }
                continue;
            }
            const masked = options.map(o => redactSecrets(o.value));
            if (new Set(masked).size === masked.length)
                continue;
            const used = new Set(masked);
            const aliases = new Map();
            let count = 0;
            for (const { value } of options) {
                if (redactSecrets(value) === value)
                    continue;
                let alias;
                do {
                    alias = `[REDACTED-${++count}]`;
                } while (used.has(alias));
                used.add(alias);
                aliases.set(value, alias);
            }
            const replace = (v) => aliases.get(v) ?? redactSecrets(v);
            target.request.requestedSchema.properties[name] = JSON.parse(JSON.stringify(field, (_, v) => typeof v === "string" ? replace(v) : v));
            for (const answer of answers) {
                if (!answer.fields)
                    continue;
                if (Array.isArray(value))
                    answer.fields[name] = value.map(replace);
                if (typeof value === "string")
                    answer.fields[name] = replace(value);
            }
        }
        for (const answer of answers) {
            if (answer.action)
                answer.answer = formatElicitationAnswerSummary(answer.action, answer.fields);
        }
    }
    return safe;
}
/** Uma linha por etapa gravada, com seus eventos e a resposta. */
const CASSETTE_JSONL = { kind: "cassette", fields: ["interactions"] };
export function serializeCassette(cassette) {
    return encodeJsonl(cassette, CASSETTE_JSONL);
}
/** Aceita JSON Lines e o documento JSON único gravado até a v1.2.1. */
export function parseCassette(raw) {
    return (isJsonl(raw, CASSETTE_JSONL) ? decodeJsonl(raw, CASSETTE_JSONL) : JSON.parse(raw));
}
function assertCassetteVersion(cassette, file) {
    if (cassette?.version !== 1 && cassette?.version !== 2 && cassette?.version !== 3) {
        throw new Error(`Versão de cassette não suportada (${String(cassette?.version)}) em ${file}.`);
    }
}
/**
 * Converte um cassette JSON em um novo arquivo `.jsonl` ao lado do original, que é preservado.
 * O conteúdo não muda. A cópia é relida e comparada com o original antes de retornar.
 */
export async function migrateCassette(file, options = {}) {
    const source = path.resolve(file);
    const raw = await readFile(source, "utf8");
    if (isJsonl(raw, CASSETTE_JSONL))
        throw new Error(`${source} já está em JSON Lines.`);
    let cassette;
    try {
        cassette = JSON.parse(raw);
    }
    catch {
        throw new Error(`${source} não contém um JSON válido.`);
    }
    assertCassetteVersion(cassette, source);
    if (!Array.isArray(cassette.interactions))
        throw new Error(`Cassette sem interações em ${source}.`);
    const content = serializeCassette(cassette);
    if (!sameJsonDocument(parseCassette(content), cassette))
        throw new Error(`Conversão divergente em ${source}.`);
    const target = `${source.replace(/\.json$/i, "")}.jsonl`;
    if (options.dryRun)
        return { source, target };
    await writeFile(target, content, { flag: "wx", mode: 0o600, flush: true }).catch((error) => {
        throw error.code === "EEXIST" ? new Error(`${target} já existe e não foi alterado.`) : error;
    });
    if (!sameJsonDocument(parseCassette(await readFile(target, "utf8")), cassette)) {
        await rm(target, { force: true });
        throw new Error(`A cópia gravada diverge de ${source}.`);
    }
    return { source, target };
}
/**
 * Record & Replay cassette runtime:
 * - In "record" mode, delegates to a real runtime (e.g., CopilotSdkRuntime) and saves
 *   all streaming events + responses into a JSON Lines cassette file.
 * - In "replay" mode, replays recorded stages offline in milliseconds with zero network/LLM cost.
 */
export class RecordReplayRuntime {
    name;
    scriptMode;
    extraRedactPatterns;
    mode;
    cassettePath;
    innerRuntime;
    recordedInteractions = [];
    inFlightRecordKeys = new Set();
    /** Credenciais obtidas em qualquer etapa: uma etapa seguinte também pode repeti-las. */
    obtainedSecrets = new Set();
    replayMap = new Map();
    loaded = false;
    replayVersion;
    constructor(options) {
        this.mode = options.mode;
        this.extraRedactPatterns = options.extraRedactPatterns;
        this.scriptMode = options.mode === "replay" ? "blocked" : options.innerRuntime?.scriptMode;
        this.cassettePath = path.resolve(options.cassettePath);
        this.innerRuntime = options.innerRuntime;
        this.name = options.mode === "record" && this.scriptMode === "mock"
            ? "mock-cassette-record"
            : `cassette-${options.mode}`;
        if (this.mode === "record" && !this.innerRuntime) {
            throw new Error('RecordReplayRuntime exige innerRuntime para gravar');
        }
    }
    fallbackModels() {
        return this.innerRuntime?.fallbackModels?.() ?? [];
    }
    async start() {
        this.loaded = false;
        if (this.mode === "record") {
            this.recordedInteractions = [];
            this.obtainedSecrets.clear();
            this.inFlightRecordKeys.clear();
            await this.innerRuntime?.start?.();
            this.loaded = true;
            return;
        }
        const raw = await readFile(this.cassettePath, "utf8");
        const cassette = parseCassette(raw);
        assertCassetteVersion(cassette, this.cassettePath);
        this.replayVersion = cassette.version;
        this.replayMap.clear();
        for (const item of cassette.interactions) {
            if (this.replayMap.has(item.key)) {
                throw new Error(`Chave duplicada "${item.key}" no cassette ${this.cassettePath}.`);
            }
            this.replayMap.set(item.key, sanitizeInteraction(item));
        }
        this.loaded = true;
    }
    async listModels() {
        if (this.innerRuntime?.listModels) {
            return this.innerRuntime.listModels();
        }
        return [];
    }
    async steer(targetKey, prompt) {
        if (this.mode === "record" && typeof this.innerRuntime?.steer === "function") {
            return this.innerRuntime.steer(targetKey, prompt);
        }
        return false;
    }
    async executeStage(request) {
        const key = request.callPath ?? `${request.workflowId}:${request.stageId}#${request.attempt}`;
        if (this.mode === "record") {
            if (this.inFlightRecordKeys.has(key) || this.recordedInteractions.some((item) => item.key === key)) {
                throw new Error(`Interação duplicada ao gravar cassette para "${key}".`);
            }
            this.inFlightRecordKeys.add(key);
            const capturedEvents = [];
            const capturedUserInputs = [];
            try {
                const wrappedOnUserInput = request.onUserInputRequest
                    ? async (userReq) => {
                        const answer = await request.onUserInputRequest(userReq);
                        if (!answer.cancelled && (!answer.deferred || answer.record)) {
                            const record = answer.record ?? {
                                id: userReq.requestId ?? `${request.stageId}-q${capturedUserInputs.length + 1}`,
                                timestamp: new Date().toISOString(),
                                workflowId: request.workflowId,
                                stageId: request.stageId,
                                attempt: request.attempt,
                                ...(request.callPath ? { callPath: request.callPath } : {}),
                                question: userReq.question,
                                ...(userReq.choices ? { choices: userReq.choices } : {}),
                                answer: answer.answer.trim(),
                                wasFreeform: answer.wasFreeform,
                            };
                            capturedUserInputs.push(record);
                            capturedEvents.push({
                                type: "user_input.resolved",
                                timestamp: record.timestamp,
                                stageId: request.stageId,
                                record,
                            });
                        }
                        return answer;
                    }
                    : undefined;
                const wrappedOnElicitation = request.onElicitationRequest
                    ? async (elReq) => {
                        if (elReq.mode === "url" || elReq.url !== undefined)
                            return { action: "decline" };
                        const requestedSchema = normalizeElicitationSchema(elReq.requestedSchema, secrets.redact);
                        const answer = await request.onElicitationRequest({ ...elReq, requestedSchema });
                        const cleanFields = answer.action === "accept" && answer.content
                            ? Object.fromEntries(Object.entries(answer.content).filter(([, v]) => v !== undefined))
                            : undefined;
                        const record = answer.record ?? {
                            id: elReq.requestId ?? `${request.stageId}-el${capturedUserInputs.length + 1}`,
                            timestamp: new Date().toISOString(),
                            workflowId: request.workflowId,
                            stageId: request.stageId,
                            attempt: request.attempt,
                            ...(request.callPath ? { callPath: request.callPath } : {}),
                            question: elReq.message,
                            answer: formatElicitationAnswerSummary(answer.action, cleanFields),
                            wasFreeform: true,
                            mode: "elicitation",
                            action: answer.action,
                            ...(cleanFields ? { fields: cleanFields } : {}),
                        };
                        capturedEvents.push({
                            type: "elicitation.requested",
                            timestamp: record.timestamp,
                            request: {
                                id: record.id, workflowId: request.workflowId, stageId: request.stageId,
                                stageTitle: request.stageId, agentId: request.agent.id, attempt: request.attempt,
                                message: record.question, requestedSchema,
                            },
                        });
                        capturedUserInputs.push(record);
                        capturedEvents.push({
                            type: "user_input.resolved",
                            timestamp: record.timestamp,
                            stageId: request.stageId,
                            record,
                        });
                        return answer;
                    }
                    : undefined;
                const secrets = new SecretFilter(request.permissionPolicy?.secret_env);
                for (const item of request.attachments ?? [])
                    if (item.kind === "blob")
                        secrets.add(item.data);
                secrets.collect(request.mcpServers, request.customTools?.flatMap(tool => tool.env));
                for (const value of this.obtainedSecrets)
                    secrets.add(value);
                const response = secrets.payload(await this.innerRuntime.executeStage({
                    ...request,
                    onSecret: (value) => {
                        this.obtainedSecrets.add(value);
                        secrets.add(value);
                        request.onSecret?.(value);
                    },
                    onShellAuthenticationRequest: request.onShellAuthenticationRequest && (async (req) => {
                        const response = await request.onShellAuthenticationRequest(req);
                        if (response.action === "accept" && req.inputKind !== "confirm")
                            secrets.add(response.value);
                        return response;
                    }),
                    onUserInputRequest: wrappedOnUserInput,
                    onElicitationRequest: wrappedOnElicitation,
                    emit: (event) => {
                        const safe = secrets.payload(event);
                        capturedEvents.push(safe);
                        request.emit(safe);
                    },
                }));
                const recordedResponse = capturedUserInputs.length && !response.userInputs?.length
                    ? { ...response, userInputs: capturedUserInputs }
                    : response;
                this.recordedInteractions.push(redactInteraction(sanitizeInteraction({
                    key,
                    ...(request.callPath ? { callPath: request.callPath } : {}),
                    workflowId: request.workflowId,
                    stageId: request.stageId,
                    attempt: request.attempt,
                    agentId: request.agent.id,
                    requiredSkills: request.requiredSkills.map((s) => s.metadata.name),
                    ...(request.attachments?.length ? { attachments: request.attachments.map(toAttachmentMetadata) } : {}),
                    events: secrets.payload(capturedEvents),
                    response: secrets.payload(recordedResponse),
                }, request.resumeSessionId), [...(this.extraRedactPatterns ?? []), ...(request.extraRedactPatterns ?? [])]));
                return response;
            }
            finally {
                this.inFlightRecordKeys.delete(key);
            }
        }
        if (!this.loaded) {
            await this.start();
        }
        let recorded = this.replayMap.get(key);
        // Before composition these two built-ins ran the tester directly at the parent attempt.
        if (!recorded && this.replayVersion === 1 &&
            (request.rootWorkflowId === "feature" || request.rootWorkflowId === "sdd")) {
            const legacy = request.callPath?.match(/^test#(\d+)\/verify-and-test\/test#1$/);
            if (legacy)
                recorded = this.replayMap.get(`${request.rootWorkflowId}:test#${legacy[1]}`);
        }
        if (!recorded) {
            throw new Error(`Gravação ausente para "${key}" em ${this.cassettePath}. Chaves disponíveis: ${Array.from(this.replayMap.keys()).join(", ")}`);
        }
        // Valide o conjunto inteiro antes de publicar qualquer decisão do replay.
        const forms = recorded.events.flatMap(event => event.type === "elicitation.requested" ? [event.request] : []);
        const decisions = recorded.events.flatMap(event => event.type === "user_input.resolved" && event.record.mode === "elicitation" ? [event.record] : []);
        const answers = recorded.response.userInputs?.filter(input => input.mode === "elicitation") ?? [];
        const mismatch = () => new Error(`Cassette incompatível: pedido ou resposta de formulário ausente ou inválido em "${key}".`);
        if (forms.length !== answers.length || forms.length !== decisions.length ||
            new Set(forms.map(form => form.id)).size !== forms.length ||
            (forms.length && (this.replayVersion !== 3 || !request.askUser || (request.readOnlyStrict && !request.readOnlyAllowAskUser) || request.askUserMode !== "elicitation"))) {
            throw mismatch();
        }
        for (const [index, form] of forms.entries()) {
            const answer = answers[index];
            if (answer.id !== form.id || answer.question !== form.message || !answer.action ||
                JSON.stringify(answer) !== JSON.stringify(decisions[index]) ||
                answer.answer !== formatElicitationAnswerSummary(answer.action, answer.fields) ||
                (answer.action !== "accept" && answer.fields !== undefined))
                throw mismatch();
            const result = validateElicitationResponse(normalizeElicitationSchema(form.requestedSchema), { action: answer.action, content: answer.fields });
            if (!result.ok || (result.action === "accept" && JSON.stringify(result.content) !== JSON.stringify(answer.fields)))
                throw mismatch();
        }
        const inputs = new Map();
        for (const event of recorded.events) {
            if (event.type === "user_input.resolved")
                inputs.set(event.record.id, event.record);
            request.signal?.throwIfAborted();
            if (event.type === "skill.invoked") {
                // Trigger lazy skill loading telemetry during replay as well.
                await request.skillProvider.readSkill(event.skillName, {
                    signal: request.signal ?? new AbortController().signal,
                });
            }
            request.emit(event);
        }
        for (const record of recorded.response.userInputs ?? []) {
            if (inputs.has(record.id))
                continue;
            inputs.set(record.id, record);
            request.emit({ type: "user_input.resolved", timestamp: record.timestamp, stageId: request.stageId, record });
        }
        return inputs.size ? { ...recorded.response, userInputs: [...inputs.values()] } : recorded.response;
    }
    async stop() {
        if (this.mode === "record") {
            try {
                await this.innerRuntime?.stop?.();
            }
            finally {
                // Uma falha ao encerrar o SDK não pode descartar a gravação.
                await this.saveCassette();
            }
        }
    }
    async saveCassette() {
        if (!this.loaded || !this.recordedInteractions.length)
            return;
        this.loaded = false;
        try {
            await mkdir(path.dirname(this.cassettePath), { recursive: true });
            const hasV3Features = this.recordedInteractions.some((i) => (i.response.userInputs?.length ?? 0) > 0 ||
                i.response.userInputFailure === "deferred" ||
                (i.attachments?.length ?? 0) > 0 ||
                (i.response.sessionMode && i.response.sessionMode !== "fresh") ||
                i.events.some((e) => e.type === "user_input.resolved"));
            const hasScoped = this.recordedInteractions.some((i) => Boolean(i.callPath));
            const cassette = {
                version: hasV3Features ? 3 : hasScoped ? 2 : 1,
                recordedAt: new Date().toISOString(),
                interactions: this.recordedInteractions,
            };
            const temporary = `${this.cassettePath}.${randomUUID()}.tmp`;
            try {
                await writeFile(temporary, serializeCassette(cassette), { flag: "wx", mode: 0o600 });
                await rename(temporary, this.cassettePath);
            }
            finally {
                await rm(temporary, { force: true });
            }
        }
        catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            throw new Error(`Não foi possível gravar o cassette em ${this.cassettePath}: ${reason}`, { cause: error });
        }
    }
}
//# sourceMappingURL=replay-runtime.js.map