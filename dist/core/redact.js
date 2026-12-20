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
/** Mascara formatos reconhecíveis de credenciais antes de gravar histórico ou cassettes. */
export function redactSecrets(text) {
    return redactPrivateKeys(text)
        .replace(/(\bhttps?:\/\/)([^\s/?#]+)/gi, (url, scheme, authority) => {
        const at = authority.lastIndexOf("@");
        const colon = authority.indexOf(":");
        if (colon < 0 || colon >= at)
            return url;
        return scheme + authority.slice(0, colon + 1) + MASK + authority.slice(at);
    })
        .replace(/(\b(?:Authorization[ \t]*:[ \t]*)?Bearer[ \t]+)([A-Za-z0-9._~+/-]+=*)/gi, (match, prefix, token) => {
        // Evita tratar uma palavra curta no fim da frase como credencial avulsa.
        if (!prefix.includes(":") && /^[a-z]{1,12}\.$/i.test(token))
            return match;
        return prefix + MASK;
    })
        .replace(/\b(?:github_pat_|gh[pousr]_)[A-Za-z0-9_]{20,}/g, MASK)
        .replace(/\bsk-[A-Za-z0-9_-]{20,}/g, MASK)
        .replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, MASK);
}
/** Produz uma cópia JSON, incluindo strings dentro de listas de respostas. */
export function redactSecretsInPayload(data) {
    return JSON.parse(JSON.stringify(data, (_key, value) => typeof value === "string" ? redactSecrets(value) : value));
}
//# sourceMappingURL=redact.js.map