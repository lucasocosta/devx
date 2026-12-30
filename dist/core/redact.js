const MASK = "[REDACTED]";
// Consome cada bloco uma única vez. Um PEM truncado também pode conter a chave.
function redactPrivateKeys(text) {
    const begin = /-----BEGIN ([A-Z0-9 -]{0,64}PRIVATE KEY)-----/g;
    const parts = [];
    let cursor = 0;
    for (let match; (match = begin.exec(text));) {
        parts.push(text.slice(cursor, match.index), MASK);
        const end = `-----END ${match[1]}-----`;
        const index = text.indexOf(end, begin.lastIndex);
        if (index < 0)
            return parts.join("");
        cursor = begin.lastIndex = index + end.length;
    }
    return cursor ? parts.join("") + text.slice(cursor) : text;
}
// "Bearer token na API" é prosa. Só palavras conhecidas são poupadas: um token pode ser curto e
// alfabético. A palavra precisa terminar ali, para não poupar "token-a1b2" nem "token.a1b2".
const PROSE = "(?:" + [
    "tokens?", "auth", "authenticat(?:ion|ed)", "authoriz(?:ation|ed)", "authoris(?:ation|ed)", "headers?",
    "schemes?", "schemas?", "credentials?", "formats?", "prefix(?:es)?", "types?", "flows?", "strings?",
    "values?", "support", "errors?", "challenges?", "a", "an", "and", "are", "as", "for", "from", "in", "is",
    "must", "not", "of", "on", "or", "should", "the", "to", "via", "was", "when", "will", "with", "without",
    "autenticação", "autenticad[ao]s?", "autorização", "autorizad[ao]s?", "cabeçalhos?", "esquemas?",
    "credencial", "credenciais", "formatos?", "prefixos?", "tipos?", "fluxos?", "valor(?:es)?", "suporte",
    "erros?", "ausentes?", "expirad[ao]s?", "inválid[ao]s?", "válid[ao]s?", "ao", "com", "como", "d[aeo]s?",
    "deve", "e", "em", "foi", "n[ao]s?", "não", "o", "ou", "para", "pel[ao]s?", "por", "quando", "que",
    "sem", "será", "via",
].join("|") + ")(?!\\.*[\\p{L}\\p{M}\\p{N}_~+/=-])";
const BEARER_HEADER = /(\bAuthorization[\\"'`]*[ \t]*[:=][ \t]*[\\"'`]*Bearer[ \t]+)[A-Za-z0-9._~+/-]+=*/gi;
const BEARER = new RegExp(`(\\bBearer[ \\t]+)(?!${PROSE})([A-Za-z0-9._~+/-]+=*)`, "giu");
/**
 * Compila padrões extras de redação de forma segura:
 * - clona cada RegExp sem compartilhar estado `lastIndex` e sem flag sticky (`y`);
 * - garante flag `g` e proteção contra match de comprimento zero (evita loop infinito).
 */
export function compileExtraRedactPatterns(patterns) {
    if (!patterns?.length)
        return [];
    const compiled = [];
    for (const pattern of patterns) {
        if (!(pattern instanceof RegExp)) {
            throw new Error("Política de governança (extraRedactPatterns): cada padrão deve ser uma instância de RegExp.");
        }
        compiled.push(new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, "") + "g"));
    }
    return compiled;
}
function applyExtraRedactPatterns(text, patterns) {
    let out = text;
    for (const pattern of patterns) {
        const re = new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, "") + "g");
        out = out.replace(re, (match) => (match.length > 0 ? MASK : match));
    }
    return out;
}
/** Mascara formatos reconhecíveis de credenciais antes de gravar histórico ou cassettes. */
export function redactSecrets(text) {
    return redactPrivateKeys(text)
        // Qualquer esquema. O ":" final fica de fora: em "a://u:s@h,b://u:s@h" ele abre a URL seguinte.
        .replace(/(:\/\/)([^\s/?#]*[^\s/?#:])/g, (url, separator, authority) => {
        const at = authority.lastIndexOf("@");
        const colon = authority.indexOf(":");
        if (colon < 0 || colon >= at)
            return url;
        return separator + authority.slice(0, colon + 1) + MASK + authority.slice(at);
    })
        .replace(BEARER_HEADER, `$1${MASK}`)
        // Evita tratar uma palavra curta no fim da frase como credencial avulsa.
        .replace(BEARER, (match, prefix, token) => /^[a-z]{1,12}\.$/i.test(token) ? match : prefix + MASK)
        .replace(/\b(?:github_pat_|gh[pousr]_)[A-Za-z0-9_]{20,}/g, MASK)
        .replace(/\bsk-[A-Za-z0-9_-]{20,}/g, MASK)
        .replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, MASK);
}
/** Mascara credenciais padrão e padrões extras (ex.: `GovernancePolicy.extraRedactPatterns`). */
export function redactSecretsWithPatterns(text, extraPatterns) {
    const base = redactSecrets(text);
    return extraPatterns?.length ? applyExtraRedactPatterns(base, extraPatterns) : base;
}
/**
 * Produz uma cópia JSON com todas as strings ocultadas, inclusive dentro de listas de respostas.
 * `keep` indica, pela posição no documento, campos estruturais que não podem mudar.
 */
export function redactSecretsInPayload(data, keep = {}, extraPatterns, redactText) {
    const compiled = extraPatterns?.length ? compileExtraRedactPatterns(extraPatterns) : undefined;
    const visit = (value, fields) => {
        if (typeof value === "string")
            return fields === true ? value : redactSecretsWithPatterns(redactText?.(value) ?? value, compiled);
        if (typeof value !== "object" || value === null)
            return value;
        const inner = typeof fields === "object" ? fields : {};
        if (Array.isArray(value))
            return value.map((item) => visit(item, inner["*"]));
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, visit(item, Object.hasOwn(inner, key) ? inner[key] : inner["*"])]));
    };
    const json = JSON.stringify(data);
    return json === undefined ? undefined : visit(JSON.parse(json), keep);
}
//# sourceMappingURL=redact.js.map