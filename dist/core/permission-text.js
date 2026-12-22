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
/** Onde um comando pode começar. */
const COMMAND_START = new RegExp(`(?:[;|&({${NEWLINE}]|(?<!\\S)(?:!|if|elif|then|else|while|until|do|time|coproc)(?=\\s)|^)\\s*`, "gi");
const ASSIGNMENT = /\w+\+?=(?:"[^"]*"|'[^']*'|[^\s"'])*/y;
const EXPANSION = /["']*[$`]/y;
/** Só um texto feito para isso esgota a análise. O que ficar sem analisar aparece por inteiro. */
const analysisBudget = (text, base = 1_000_000) => base + 50 * text.length;
const PLAIN_URL = new RegExp(`^[a-z][a-z0-9+.-]*://[^\\s;|<>$\`(){}\\\\${NEWLINE}]+$`, "i");
/** Formatos conhecidos de credencial. */
export const KNOWN_TOKEN = /\b(?:github_pat_|gh[pousr]_|sk-|AKIA|ASIA)[\w-]{16,}/g;
/** Endereço sem "https://", em que o nome depois da barra pode ser um token. */
export const HOST_PATH = /^(?:localhost|[\w-]+(?:\.[\w-]+)*\.[a-z]{2,})[\\/]/i;
/** Pastas seguidas de um nome com forma de token, como "bin/ghp_...": um token não tem barras. */
const RELATIVE_PATH = /^(?:[\w.+-]{1,64}\/)+(?:github_pat_|gh[pousr]_|sk-|AKIA|ASIA)[\w-]{16,}(?:[./][\w./-]*)?$/;
/** A palavra depois do nome é o programa, como em "exec -a nome programa". */
const RUNS_NEXT = /(?:^|[\s;|&({"'/])(?:exec\s+-a|(?:sudo|doas|runuser)\s+-u|env\s+-u)\s+$/;
/** Forma típica de credencial, que não se confunde com um programa, caminho ou palavra. */
export function looksLikeCredential(value) {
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
    if (RELATIVE_PATH.test(value) && !HOST_PATH.test(value) && !value.split("/").slice(0, -1).some(looksLikeCredential))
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
/** Um pipeline pode executar só um dos campos de "a:b:c": cada um precisa ter forma de credencial para ser oculto. */
export function maskParts(run) {
    return run.split(/([:@,]+)/).map(part => part && looksLikeCredential(part) && !looksLikeProgram(part) ? MASK : part).join("");
}
/**
 * Expansões no lugar do programa, a partir do "$" ou da crase: o que será executado vem de um dado, que
 * pode estar no próprio comando. Devolve undefined se a análise ficar cara demais.
 */
function commandExpansions(text) {
    const found = [];
    let budget = analysisBudget(text);
    let next = 0;
    for (const match of text.matchAll(COMMAND_START)) {
        if (match.index < next)
            continue;
        let index = match.index + match[0].length;
        while (true) {
            const assignment = runAt(ASSIGNMENT, text, index);
            const end = index + assignment.length;
            // Uma aspa sem par faz a busca ir até o fim do texto.
            budget -= assignment.length + (/["']/.test(text[end] ?? "") ? text.length - end : 0);
            const space = assignment ? runAt(/\s+/y, text, end) : "";
            if (!space)
                break;
            index = end + space.length;
        }
        if (budget < 0)
            return undefined;
        const expansion = runAt(EXPANSION, text, index);
        if (!expansion)
            continue;
        next = index + expansion.length;
        found.push(text.slice(next - 1, next + 99));
    }
    return found;
}
function dataUse(text) {
    const candidates = commandExpansions(text);
    if (!candidates)
        return { runs: true, slices: true };
    let bare;
    const expansions = candidates.filter(expansion => {
        // "$nome = valor" é atribuição no PowerShell, salvo se o nome também aparecer sem "$", como no bash.
        const name = /^\$(?:\w+:)?([a-z_]\w*)\s*[+-]?=/i.exec(expansion)?.[1];
        if (!name)
            return true;
        bare ??= new Set(Array.from(text.matchAll(/(?<![$\w:])[a-z_]\w*/gi), ([word]) => word.toLowerCase()));
        return bare.has(name.toLowerCase());
    });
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
function maskAfterNames(text, names, use, isPath = false) {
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
    let budget = analysisBudget(text, 300_000_000);
    /** Fim do último valor em que nenhum campo foi oculto e posição do último dígito dele. */
    let checkedEnd = -1;
    let checkedDigit = -1;
    for (const match of matches) {
        if (budget < 0)
            break;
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
        budget -= match.index - wordStart + run.length;
        if (!run)
            continue;
        // Um arquivo pode se chamar "secret santa.txt"; o pedido precisa dizer qual é.
        if (isPath && /^\s+$/.test(separator) && (!looksLikeCredential(run) || /[a-z]\.[a-z]\w{1,4}$/i.test(run)))
            continue;
        let masked = MASK;
        if (command) {
            if (variable && !(quote && opens && /=/.test(separator)))
                continue;
            if (!quoted && !variable && /=\s+$/.test(separator))
                continue;
            if (launches && !quoted && !/^\w+=/.test(run) && /^\s+$/.test(separator) && RUNS_NEXT.test(text.slice(Math.max(0, wordStart - 40), wordStart)))
                continue;
            const attached = quoted || variable || !spaced;
            // Em "./token mkfs.ext4", o nome é o próprio programa e o valor pode ser outro comando.
            const invoked = !attached &&
                (wordStart === 0 || /[;|&({\u23ce] ?$/.test(text.slice(Math.max(0, wordStart - 2), wordStart)));
            const mayRun = risky || invoked || (launches && !attached);
            let shown = run;
            if (!use.slices && mayRun) {
                // Um valor que termina no mesmo ponto só traz de novo o primeiro campo: relê-los seria quadrático.
                const end = start + run.length;
                if (end !== checkedEnd || start <= checkedDigit) {
                    const first = end === checkedEnd ? run.search(/[:@,]/) : -1;
                    shown = first < 0 ? maskParts(run) : maskParts(run.slice(0, first)) + run.slice(first);
                }
                if (shown === run && end !== checkedEnd) {
                    checkedEnd = end;
                    for (checkedDigit = end - 1; checkedDigit >= start && !/\d/.test(text[checkedDigit]);)
                        checkedDigit--;
                }
            }
            else if (!use.slices && looksLikeCredential(run)) {
                shown = MASK;
            }
            if (shown !== run)
                masked = shown;
            else if (risky || !(attached || flag))
                continue;
        }
        parts.push(text.slice(cursor, start), masked);
        cursor = start + run.length;
    }
    return parts.length ? parts.join("") + text.slice(cursor) : text;
}
function maskUrlCredentials(text, use) {
    // Em "docker://alpine:3@sha256:..." a parte antes da arroba é a imagem.
    return text.replace(/(?<=(https?)?)(:\/\/)([^/\s?#]+)@(?!sha\d+:)/gi, (match, http, separator, user) => {
        // Em "ssh://git@servidor" só há o nome do usuário.
        if (!http && !user.includes(":"))
            return match;
        const run = runAt(UNQUOTED_RUN, user, 0);
        if (!run || user[run.length] === "\\")
            return match;
        const masked = use?.slices && use.runs ? run : use?.runs ? maskParts(run) : MASK;
        if (masked === run)
            return match;
        return `${separator}${masked}${user.slice(run.length)}@`;
    });
}
function showInvisible(char) {
    const code = char.codePointAt(0);
    return code <= 0xff ? `\\x${code.toString(16).padStart(2, "0")}` : `\\u{${code.toString(16)}}`;
}
/**
 * Prepara textos de permissão para tela, eventos e histórico.
 * `kind: "command"` nunca oculta algo que o shell possa executar ou expandir.
 * `kind: "text"` serve a URLs e descrições, que não são executadas, e `kind: "path"`, a caminhos de arquivos.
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
    cleaned = maskAfterNames(cleaned, CREDENTIAL_NAME, use, kind === "path");
    return redact ? redact(cleaned) : cleaned;
}
//# sourceMappingURL=permission-text.js.map