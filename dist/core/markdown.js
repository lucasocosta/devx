/** Evita custo quadrático em uma linha com milhares de marcadores de lista. */
const MAX_NESTING = 100;
const expandTabs = (line) => line.replace(/^[^\t]*\t.*$/, () => {
    let out = "";
    for (const char of line)
        out += char === "\t" ? " ".repeat(4 - (out.length % 4)) : char;
    return out;
});
/**
 * Lê as cercas pelas regras de CommonMark. A info string de uma cerca de crases não contém
 * crases: uma linha como "```npm test```" é código inline e não abre bloco. Uma cerca dentro de
 * um item de lista termina, no máximo, com o item. Com `loose`, só o marcador a encerra.
 */
function readFences(text, loose) {
    const lines = [];
    // Como `lines`, mas com o conteúdo das cercas de listas que nenhum marcador encerrou.
    const visible = [];
    let hidden = [];
    // Coluna em que começa o conteúdo de cada item de lista aberto.
    let items = [];
    let open;
    let paragraph = false;
    let quoted = false;
    let emptyItem = false;
    let unfinished = false;
    let dangling = false;
    for (const line of text.split(/\r?\n/)) {
        const source = expandTabs(line);
        const blank = !source.trim();
        let start = source.search(/\S/);
        if (open) {
            if (blank || loose || start >= open.column) {
                const marker = start - open.column <= 3 && /^(`{3,}|~{3,})\s*$/.exec(source.trimStart())?.[1];
                if (marker && marker.startsWith(open.marker))
                    open = undefined;
                else
                    hidden.push(line);
                continue;
            }
            unfinished = true;
            for (const item of hidden)
                visible.push(item);
            open = undefined;
        }
        if (blank) {
            if (emptyItem)
                items.pop();
            emptyItem = paragraph = quoted = false;
            lines.push(line);
            visible.push(line);
            continue;
        }
        emptyItem = false;
        let matched = items.filter((column) => column <= start);
        let nextParagraph = false;
        for (;;) {
            const column = matched.at(-1) ?? 0;
            const lazy = paragraph && (quoted || matched.length < items.length);
            const rest = source.slice(start);
            if (start - column >= 4) {
                if (lazy)
                    matched = items;
                nextParagraph = paragraph;
                break;
            }
            const fence = /^(?:(`{3,})([^`]*)|(~{3,})(.*))$/.exec(rest);
            if (fence) {
                const marker = fence[1] ?? fence[3];
                open = { marker, column };
                hidden = [];
                dangling ||= unfinished;
                break;
            }
            if (rest.startsWith(">")) {
                // Só o texto comum da citação continua na linha seguinte sem ">".
                quoted = nextParagraph = /^>\s{0,4}(?![-+*]\s|\d+[.)]\s|[#>`~])\S/.test(rest);
                break;
            }
            if (/^(?:([-*_])\s*)(?:\1\s*){2,}$|^#{1,6}(?:\s|$)/.test(rest))
                break;
            const item = /^(?:[-+*]|(\d{1,9})[.)])(\s+|$)/.exec(rest);
            const content = item ? rest.slice(item[0].length) : "";
            // Um item vazio, ou numerado a partir de outro número, não interrompe um parágrafo. A exceção é
            // "2. ```bash": lido como texto, o fechamento dele abriria um bloco e esconderia o resto da resposta.
            const interrupts = !paragraph || lazy ||
                (content !== "" && (Number(item?.[1] ?? 1) === 1 || /^(?:`{3,}[^`]*|~{3,}.*)$/.test(content)));
            if (!item || !interrupts || matched.length >= MAX_NESTING) {
                if (lazy)
                    matched = items;
                // "===" ou "-" sob um parágrafo faz dele um título.
                nextParagraph = !(paragraph && !lazy && /^(?:=+|-+)\s*$/.test(rest));
                break;
            }
            const marker = item[0].length - item[2].length;
            const wide = !content || item[2].length > 4;
            matched = [...matched, start + (wide ? marker + 1 : item[0].length)];
            items = matched;
            paragraph = quoted = false;
            if (!content) {
                emptyItem = true;
                break;
            }
            start += item[0].length;
        }
        items = matched;
        paragraph = nextParagraph;
        quoted &&= paragraph;
        if (!open) {
            lines.push(line);
            visible.push(line);
        }
    }
    if (open && (open.column || dangling))
        for (const item of hidden)
            visible.push(item);
    return { lines, visible, open: Boolean(open), dangling };
}
/**
 * Leituras possíveis das cercas do texto; a primeira é a de CommonMark. As outras cobrem erros
 * comuns em listas, para que um marcador de falha não suma sem aviso:
 * - Um item termina com a cerca aberta e outra cerca aparece depois. Ela abre um bloco novo, mas
 *   o autor pode ter escrito o conteúdo ou o fechamento do bloco anterior sem recuo.
 * - Nenhum marcador encerra a cerca, e o texto depois dela pode não ser código.
 */
export function fenceReadings(text) {
    const strict = readFences(text, false);
    const readings = strict.dangling ? [strict, readFences(text, true)] : [strict];
    return readings.flatMap(({ lines, visible, open }) => [
        { lines, open },
        ...(visible.length > lines.length ? [{ lines: visible, open, unclosed: true }] : []),
    ]);
}
//# sourceMappingURL=markdown.js.map