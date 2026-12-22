const MASK = "[oculto]";
/** Quebras de linha ficam visíveis e em uma só linha, para não imitar outra parte do prompt. */
const NEWLINE = "⏎";
// Aspas tipográficas também abrem e fecham texto no PowerShell.
const SMART_QUOTES = "\\u2018-\\u201f";
const MASKED = "\\[oculto\\]";
const UNQUOTED_RUN = new RegExp(`(?:${MASKED}|[^\\s"'\`$;|&<>(){}*?[\\]\\\\${SMART_QUOTES}${NEWLINE}])+`, "y");
const TEXT_RUN = new RegExp(`(?:${MASKED}|[^\\s"'\`$;|&<>\\\\${SMART_QUOTES}${NEWLINE}])+`, "y");
const DOUBLE_RUN = new RegExp(`[^"\`$;|&<>\\\\${SMART_QUOTES}${NEWLINE}]+`, "y");
// Entre aspas simples, "$x" e "\\" são literais, salvo se outra parte do comando os reinterpretar.
const SINGLE_RUN = new RegExp(`(?:\\$(?![({])|[^'\`$;|&<>${SMART_QUOTES}${NEWLINE}])+`, "y");
const REINTERPRETED_RUN = new RegExp(`[^'\`$;|&<>\\\\${SMART_QUOTES}${NEWLINE}]+`, "y");
const CREDENTIAL_NAME = /\b(?:access[_-]?token|token|password|passwd|secret|api[_-]?key)(?=\s*[=:]|\s)/gi;
const BEARER = /\bBearer(?=\s)/gi;
const SEPARATOR = /\s*[=:]\s*|\s+/y;
/** Construções que executam o conteúdo de um texto, e não só o programa visível. */
const REINTERPRETS = new RegExp(`(?:^|[;|&({${NEWLINE}])\\s*\\.\\s|(?<!&)&\\s*\\(|\\|\\s*cmd\\b|` +
    "\\$\\{!|(?:^|[\\s;|&({\"'/\\\\])(?:eval|iex|invoke-expression|source|alias|trap|ssh|xargs|parallel|" +
    "(?:ba|z|da|k|fi|c|tc)?sh|cmd(?=(?:\\.exe)?\\s+/)|pwsh|powershell)(?:\\.exe)?(?=$|[\\s;|&)\"'])", "i");
const SUBSTITUTION = /\$\(|`|[<>]\(/;
const INTERPRETER = /(?:^|[\s;|&({"'/\\])(?:python[\d.]*|node|perl|ruby|php|bun|deno|lua|rscript|osascript)(?:\.exe)?\s/i;
const INLINE_CODE = /\s(?:-[a-z]*[cepr]\b|--eval\b|--print\b|eval\b)/i;
const AWK_EXECUTES = /\b(?:system|getline|ENVIRON)\b/;
/** Programas cujos argumentos incluem outro comando. */
const LAUNCHES = new RegExp("(?:^|[\\s;|&({\"'/\\\\])(?:env|exec|sudo|doas|su|nohup|time|nice|ionice|command|builtin|timeout|stdbuf|setsid|" +
    "watch|find|runuser|chroot|unshare|busybox|start|start-process)(?:\\.exe)?(?=$|\\s)", "i");
/** Expansão no lugar do programa: o que será executado vem de um dado, que pode estar no próprio comando. */
const COMMAND_EXPANSION = new RegExp(`(?:(?:^|[;|&({${NEWLINE}])|(?<!\\S)(?:!|if|elif|then|else|while|until|do|time|coproc)(?=\\s))\\s*` +
    `(?:\\w+\\+?=(?:"[^"]*"|'[^']*'|[^\\s"'])*\\s+)*["']*[$\`]`, "gi");
const PLAIN_URL = new RegExp(`^[a-z][a-z0-9+.-]*://[^\\s;|<>$\`(){}\\\\${NEWLINE}]+$`, "i");
/** Forma típica de credencial, que não se confunde com um programa, caminho ou palavra. */
function looksLikeCredential(value) {
    if (value.includes(MASK))
        value = value.replaceAll(MASK, "");
    if (!value)
        return true;
    if (value.length < 8 || /\s/.test(value) || !/\d/.test(value) || !/[a-z]/i.test(value))
        return false;
    if (/^[a-z][a-z_+-]*\d*(?:\.\d+)+$/i.test(value) || /^[.~]/.test(value))
        return false;
    if (/\.(?:[cm]?[jt]s|py|sh|rb|pl|ps1|bat|cmd|exe|com)$/i.test(value))
        return false;
    return !/[/\\]/.test(value) ||
        (value.length >= 20 && !/^(?:[/\\]|[a-z]:)/i.test(value) && /[a-z]/.test(value) && /[A-Z]/.test(value));
}
/** Letras com um só grupo de dígitos também formam nomes de programa, como "mkfs.ext4" e "ip6tables". */
function looksLikeProgram(value) {
    if (value.includes(MASK))
        return false;
    return /[(){}*?[\]]/.test(value) ||
        value.length < 20 && /^[a-z_.+-]*\d*[a-z_.+-]*$/i.test(value.replace(/^x86_64/i, ""));
}
function dataUse(text) {
    const names = new Map();
    const expansions = [];
    for (const match of text.matchAll(COMMAND_EXPANSION)) {
        const end = match.index + match[0].length;
        const expansion = text.slice(end - 1, end + 100);
        // "$nome = valor" é atribuição no PowerShell, salvo se o nome também aparecer sem "$", como no bash.
        const name = /^\$(?:\w+:)?([a-z_]\w*)\s*[+-]?=/i.exec(expansion)?.[1];
        if (name && !names.has(name))
            names.set(name, new RegExp(`(?<![$\\w:])${name}(?!\\w)`, "i").test(text));
        if (!name || names.get(name))
            expansions.push(expansion);
    }
    const launched = LAUNCHES.test(text) && text.split(/[;|&\u23ce]/).some(part => {
        const launcher = LAUNCHES.exec(part);
        return launcher && /\s["']*[$`]/.test(part.slice(launcher.index + launcher[0].length));
    });
    return {
        runs: expansions.length > 0 || launched || REINTERPRETS.test(text) ||
            (INTERPRETER.test(text) && INLINE_CODE.test(text)) || (/awk\b/.test(text) && AWK_EXECUTES.test(text)),
        slices: expansions.some(value => /^\$\{\w+(?:\[[^\]]*\])?[^\w}]/.test(value)) ||
            (expansions.length > 0 && /\bIFS=\S/.test(text)),
    };
}
/** Acompanha as aspas da esquerda para a direita. O que não for trivial vira "unknown". */
function quoteTracker(text) {
    let state = "none";
    let index = 0;
    return end => {
        for (; index < end && state !== "unknown"; index++) {
            const char = text[index];
            if (state === "single") {
                if (char === "'")
                    state = "none";
            }
            else if (/[\\`\u2018-\u201f]/.test(char) || (char === "$" && /[({'"]/.test(text[index + 1] ?? "")) ||
                (state === "none" && ((char === "<" && text[index + 1] === "<") ||
                    (char === "#" && /^$|[\s;|&(]/.test(text[index - 1] ?? ""))))) {
                state = "unknown";
            }
            else if (char === '"') {
                state = state === "double" ? "none" : "double";
            }
            else if (char === "'" && state === "none") {
                state = "single";
            }
        }
        return state;
    };
}
function runAt(pattern, text, index) {
    pattern.lastIndex = index;
    return pattern.exec(text)?.[0] ?? "";
}
/**
 * Oculta só o trecho literal da credencial. A partir da primeira construção que o shell
 * possa executar ou expandir, o texto fica visível. Na dúvida entre credencial e comando, mostra.
 */
function maskAfterNames(text, names, use) {
    const command = use !== undefined;
    const matches = [...text.matchAll(names)];
    if (!matches.length)
        return text;
    const keyOf = (name) => name.toLowerCase().replace(/[_-]/g, "");
    const seen = new Map();
    if (command) {
        for (const [name] of text.matchAll(/\b(?:access[_-]?token|token|password|passwd|secret|api[_-]?key)\b/gi)) {
            seen.set(keyOf(name), (seen.get(keyOf(name)) ?? 0) + 1);
        }
    }
    const reinterprets = use && (use.runs || SUBSTITUTION.test(text));
    const launches = command && LAUNCHES.test(text);
    const stateAt = quoteTracker(text);
    const parts = [];
    let cursor = 0;
    for (const match of matches) {
        const nameEnd = match.index + match[0].length;
        if (nameEnd < cursor)
            continue;
        const separator = runAt(SEPARATOR, text, nameEnd);
        let start = nameEnd + separator.length;
        const state = stateAt(start);
        const quoted = state === "single" || state === "double";
        const wordStart = text.lastIndexOf(" ", match.index - 1) + 1;
        const variable = /\$\{?(?:\w+:)?$/.test(text.slice(Math.max(0, match.index - 40), match.index));
        const spaced = /\s/.test(separator);
        // Em "exec -a --token programa", a opção é valor de "-a" e a palavra seguinte é o comando.
        const flag = /^\s+$/.test(separator) && /^--?[\w-]*$/.test(text.slice(wordStart, match.index)) &&
            !(launches && text[text.lastIndexOf(" ", wordStart - 2) + 1] === "-");
        // Se o nome reaparece, o valor pode ser usado como comando (por exemplo, $token).
        const risky = reinterprets || (seen.get(keyOf(match[0])) ?? 0) > 1;
        const quote = text[start] === '"' || text[start] === "'" ? text[start] : undefined;
        // Uma aspa só abre o valor quando se sabe que ela não está fechando outro texto.
        const opens = quote !== undefined && (!command || state === "none" ||
            (state === "single" && quote === '"') || (state === "double" && quote === "'"));
        let run = "";
        if (quote)
            start++;
        if (quote && opens) {
            run = runAt(quote === '"' ? DOUBLE_RUN : risky ? REINTERPRETED_RUN : SINGLE_RUN, text, start);
            const outer = state === "double" ? run.search(/["\\$]/) : state === "single" ? run.indexOf("'") : -1;
            if (outer >= 0)
                run = run.slice(0, outer);
            // Sem a aspa final, só a primeira palavra pertence com certeza ao valor.
            if (text[start + run.length] !== quote)
                run = runAt(command ? UNQUOTED_RUN : TEXT_RUN, text, start);
        }
        else {
            run = runAt(!command || (quoted && !risky) ? TEXT_RUN : UNQUOTED_RUN, text, start);
        }
        if (!run)
            continue;
        if (command) {
            if (variable && !(quote && opens && /=/.test(separator)))
                continue;
            if (!quoted && !variable && /=\s+$/.test(separator))
                continue;
            const attached = quoted || variable || !spaced;
            // Em "./token mkfs.ext4", o nome é o próprio programa e o valor pode ser outro comando.
            const invoked = !attached &&
                (wordStart === 0 || /[;|&({\u23ce] ?$/.test(text.slice(Math.max(0, wordStart - 2), wordStart)));
            const strong = !use.slices && looksLikeCredential(run) &&
                !((risky || invoked || (launches && !attached)) && looksLikeProgram(run));
            if (!strong && (risky || !(attached || flag)))
                continue;
        }
        parts.push(text.slice(cursor, start), MASK);
        cursor = start + run.length;
    }
    return parts.length ? parts.join("") + text.slice(cursor) : text;
}
function maskUrlCredentials(text, use) {
    return text.replace(/(https?:\/\/)([^/\s?#]+)@/gi, (match, scheme, user) => {
        const run = runAt(UNQUOTED_RUN, user, 0);
        if (!run || user[run.length] === "\\")
            return match;
        if (use?.runs && (use.slices ||
            !run.split(":").some(part => looksLikeCredential(part) && !looksLikeProgram(part))))
            return match;
        return `${scheme}${MASK}${user.slice(run.length)}@`;
    });
}
function showInvisible(char) {
    const code = char.codePointAt(0);
    return code <= 0xff ? `\\x${code.toString(16).padStart(2, "0")}` : `\\u{${code.toString(16)}}`;
}
/**
 * Prepara textos de permissão para tela, eventos e histórico.
 * `kind: "command"` nunca oculta algo que o shell possa executar ou expandir.
 * `kind: "text"` serve a caminhos, URLs e descrições, que não são executados.
 */
export function sanitizePermissionText(text, redact, kind = "command") {
    let cleaned = (redact ? redact(text) : text)
        // Removê-los esconderia texto que o shell recebe, como o conteúdo de uma sequência de escape.
        // Um espaço especial faz parte do nome do programa ou do arquivo, mas parece separar palavras.
        .replace(/(?![ \t\r\n])(?!(?<=\p{Extended_Pictographic})\ufe0f)[\p{Cc}\p{Cf}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/gu, showInvisible)
        .trim()
        .replace(/\s+/g, space => /[\r\n]/.test(space) ? ` ${NEWLINE} ` : " ");
    const use = kind === "command" && !PLAIN_URL.test(cleaned) ? dataUse(cleaned) : undefined;
    cleaned = maskUrlCredentials(cleaned, use);
    cleaned = maskAfterNames(cleaned, BEARER, use);
    cleaned = maskAfterNames(cleaned, CREDENTIAL_NAME, use);
    return redact ? redact(cleaned) : cleaned;
}
//# sourceMappingURL=permission-text.js.map