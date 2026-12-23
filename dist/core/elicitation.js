import { z } from "zod";
import { stripVTControlCharacters } from "node:util";
function cleanText(text) {
    return stripVTControlCharacters(text)
        .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, "")
        .trim();
}
export function getFieldEnumOptions(field) {
    if (field.type === "string" && "enum" in field && Array.isArray(field.enum)) {
        return field.enum.map((value, idx) => ({
            value,
            label: field.enumNames?.[idx] ?? value,
        }));
    }
    if (field.type === "string" && "oneOf" in field && Array.isArray(field.oneOf)) {
        return field.oneOf.map((opt) => ({
            value: opt.const,
            label: opt.title || opt.const,
        }));
    }
    return undefined;
}
export function getArrayEnumOptions(field) {
    if (field.type !== "array")
        return undefined;
    if ("enum" in field.items && Array.isArray(field.items.enum)) {
        return field.items.enum.map((value) => ({ value, label: value }));
    }
    if ("anyOf" in field.items && Array.isArray(field.items.anyOf)) {
        return field.items.anyOf.map((opt) => ({ value: opt.const, label: opt.title || opt.const }));
    }
    return undefined;
}
const formats = {
    email: z.email(),
    uri: z.url(),
    date: z.iso.date(),
    "date-time": z.iso.datetime({ offset: true }),
};
export function normalizeElicitationSchema(rawSchema, redact) {
    const invalid = () => new Error("Esquema de formulário inválido ou não suportado (até 32 campos e 100 opções por campo).");
    if (!rawSchema?.properties || Object.keys(rawSchema.properties).length > 32)
        throw invalid();
    const text = z.string().max(4096).transform(value => cleanText(redact ? redact(value) : value).replace(/\s+/gu, " "));
    const base = { title: text.optional(), description: text.optional() };
    const option = text.pipe(z.string().min(1).max(512));
    const options = z.array(option).min(1).max(100);
    const choices = z.array(z.strictObject({ const: option, title: option })).min(1).max(100);
    const string = { ...base, type: z.literal("string"), default: text.optional() };
    const array = { ...base, type: z.literal("array"), minItems: z.int().nonnegative().optional(),
        maxItems: z.int().nonnegative().optional(), default: z.array(option).max(100).optional() };
    const field = z.union([
        z.strictObject({ ...base, type: z.literal("boolean"), default: z.boolean().optional() }),
        z.strictObject({ ...base, type: z.enum(["integer", "number"]), minimum: z.number().optional(),
            maximum: z.number().optional(), default: z.number().optional() }),
        z.strictObject({ ...array, items: z.strictObject({ type: z.literal("string"), enum: options }) }),
        z.strictObject({ ...array, items: z.strictObject({ anyOf: choices }) }),
    ]);
    const key = z.string().min(1).max(128).refine(value => !Object.hasOwn(Object.prototype, value) && value !== "prototype" &&
        !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value) && value === value.trim() && (!redact || redact(value) === value));
    const keys = Object.keys(rawSchema.properties);
    if (!keys.length || keys.some(name => !key.safeParse(name).success))
        throw invalid();
    const result = z.strictObject({
        type: z.literal("object"),
        required: z.array(key).max(32).optional(),
        properties: z.record(key, z.union([
            field,
            z.strictObject({ ...string, enum: options, enumNames: options.optional() }),
            z.strictObject({ ...string, oneOf: choices }),
            z.strictObject({ ...string, minLength: z.int().nonnegative().optional(),
                maxLength: z.int().nonnegative().optional(), format: z.enum(["email", "uri", "date", "date-time"]).optional() }),
        ])),
    }).safeParse(rawSchema);
    if (!result.success)
        throw invalid();
    const schema = result.data;
    const required = schema.required ?? [];
    if (new Set(required).size !== required.length || required.some(k => !Object.hasOwn(schema.properties, k)))
        throw invalid();
    for (const [name, f] of Object.entries(schema.properties)) {
        const values = getFieldEnumOptions(f) ?? getArrayEnumOptions(f);
        if ((values && new Set(values.map(o => o.value)).size !== values.length) ||
            ("enumNames" in f && f.enumNames && f.enumNames.length !== f.enum.length) ||
            ("minimum" in f && f.minimum !== undefined && f.maximum !== undefined && f.minimum > f.maximum) ||
            ("minLength" in f && f.minLength !== undefined && f.maxLength !== undefined && f.minLength > f.maxLength) ||
            (f.type === "array" && Math.max(required.includes(name) ? 1 : 0, f.minItems ?? 0) >
                Math.min(f.maxItems ?? Infinity, values?.length ?? 0)))
            throw invalid();
        if (f.default !== undefined && !validateElicitationResponse({ type: "object", properties: { [name]: f }, required: required.filter(k => k === name) }, { action: "accept", content: { [name]: f.default } }).ok)
            throw invalid();
    }
    return schema;
}
export function validateElicitationResponse(schema, response) {
    if (!response || (response.action !== "accept" && response.action !== "decline" && response.action !== "cancel" && response.action !== "defer")) {
        return { ok: false, error: "Ação de formulário inválida (esperado: accept, decline, cancel ou defer)." };
    }
    if (response.action === "decline" || response.action === "cancel" || response.action === "defer") {
        return { ok: true, action: response.action };
    }
    const rawContent = response.content ?? {};
    if (typeof rawContent !== "object" || Array.isArray(rawContent) ||
        Object.keys(rawContent).some(key => !Object.hasOwn(schema.properties, key))) {
        return { ok: false, error: "Campos desconhecidos ou conteúdo inválido no formulário." };
    }
    const requiredSet = new Set(schema.required ?? []);
    const validated = {};
    for (const [key, field] of Object.entries(schema.properties)) {
        const label = field.title || key;
        const isRequired = requiredSet.has(key);
        const rawValue = rawContent[key];
        if (rawValue === undefined) {
            if (isRequired) {
                return { ok: false, error: `Campo obrigatório "${label}" não preenchido.` };
            }
            continue;
        }
        if (field.type === "boolean") {
            if (typeof rawValue !== "boolean") {
                return { ok: false, error: `Campo "${label}" deve ser booleano (sim/não).` };
            }
            validated[key] = rawValue;
            continue;
        }
        if (field.type === "number" || field.type === "integer") {
            if (typeof rawValue !== "number" || !Number.isFinite(rawValue)) {
                return { ok: false, error: `Campo "${label}" deve ser um número válido.` };
            }
            if (field.type === "integer" && !Number.isInteger(rawValue)) {
                return { ok: false, error: `Campo "${label}" deve ser um número inteiro.` };
            }
            if (field.minimum !== undefined && rawValue < field.minimum) {
                return { ok: false, error: `Campo "${label}" deve ser >= ${field.minimum}.` };
            }
            if (field.maximum !== undefined && rawValue > field.maximum) {
                return { ok: false, error: `Campo "${label}" deve ser <= ${field.maximum}.` };
            }
            validated[key] = rawValue;
            continue;
        }
        if (field.type === "array") {
            if (!Array.isArray(rawValue) || rawValue.some((item) => typeof item !== "string")) {
                return { ok: false, error: `Campo "${label}" deve ser uma lista de opções.` };
            }
            const allowed = new Set((getArrayEnumOptions(field) ?? []).map((o) => o.value));
            const cleanedItems = rawValue.map((item) => cleanText(item));
            if (new Set(cleanedItems).size !== cleanedItems.length) {
                return { ok: false, error: `Opções repetidas no campo "${label}".` };
            }
            for (const item of cleanedItems) {
                if (!allowed.has(item)) {
                    return { ok: false, error: `Opção inválida "${item}" no campo "${label}".` };
                }
            }
            if (isRequired && cleanedItems.length === 0) {
                return { ok: false, error: `Campo obrigatório "${label}" exige ao menos uma opção.` };
            }
            if (field.minItems !== undefined && cleanedItems.length < field.minItems) {
                return { ok: false, error: `Campo "${label}" exige ao menos ${field.minItems} opções.` };
            }
            if (field.maxItems !== undefined && cleanedItems.length > field.maxItems) {
                return { ok: false, error: `Campo "${label}" permite no máximo ${field.maxItems} opções.` };
            }
            validated[key] = cleanedItems;
            continue;
        }
        // String (plain, enum or oneOf)
        if (typeof rawValue !== "string") {
            return { ok: false, error: `Campo "${label}" deve ser texto.` };
        }
        const cleaned = cleanText(rawValue);
        const enumOpts = getFieldEnumOptions(field);
        if (enumOpts) {
            if (!cleaned) {
                if (isRequired) {
                    return { ok: false, error: `Campo obrigatório "${label}" não preenchido.` };
                }
                continue;
            }
            if (!enumOpts.some((opt) => opt.value === cleaned)) {
                return {
                    ok: false,
                    error: `Valor inválido "${cleaned}" para "${label}". Opções válidas: ${enumOpts.map((o) => o.value).join(", ")}.`,
                };
            }
            validated[key] = cleaned;
            continue;
        }
        if (!cleaned) {
            if (isRequired) {
                return { ok: false, error: `Campo obrigatório "${label}" não pode ficar vazio.` };
            }
            continue;
        }
        if ("minLength" in field && field.minLength !== undefined && Array.from(cleaned).length < field.minLength) {
            return { ok: false, error: `Campo "${label}" deve ter ao menos ${field.minLength} caracteres.` };
        }
        if ("maxLength" in field && field.maxLength !== undefined && Array.from(cleaned).length > field.maxLength) {
            return { ok: false, error: `Campo "${label}" deve ter no máximo ${field.maxLength} caracteres.` };
        }
        if ("format" in field && field.format && !formats[field.format].safeParse(cleaned).success) {
            return { ok: false, error: `Formato inválido para "${label}" (${field.format}).` };
        }
        validated[key] = cleaned;
    }
    return { ok: true, action: "accept", content: validated };
}
export function formatElicitationActionLabel(action) {
    switch (action) {
        case "accept":
            return "aceito";
        case "decline":
            return "recusado";
        case "cancel":
            return "cancelado";
        case "defer":
            return "adiado (bloqueado)";
    }
}
export function formatElicitationAnswerSummary(action, content) {
    if (action === "decline")
        return "(formulário recusado)";
    if (action === "cancel")
        return "(formulário cancelado)";
    if (action === "defer")
        return "(formulário adiado para resposta posterior)";
    const entries = Object.entries(content ?? {});
    if (entries.length === 0)
        return "(formulário aceito sem campos)";
    return entries
        .map(([key, value]) => {
        if (typeof value === "boolean")
            return `${key}=${value ? "sim" : "não"}`;
        if (Array.isArray(value))
            return `${key}=[${value.join(", ")}]`;
        return `${key}=${String(value)}`;
    })
        .join(", ");
}
//# sourceMappingURL=elicitation.js.map