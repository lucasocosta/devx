/**
 * Linhas fora de blocos cercados, pelas regras de CommonMark. A info string de uma cerca de
 * crases não contém crases: uma linha como "```npm test```" é código inline e não abre bloco.
 * A cerca aberta na linha de um item de lista ("- ```bash") termina, no máximo, com o item.
 */
export function linesOutsideFences(text) {
    const lines = [];
    let open;
    for (const line of text.split(/\r?\n/)) {
        if (open && line.trim() && line.search(/\S/) < open.indent)
            open = undefined;
        if (open) {
            const marker = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line.slice(open.indent))?.[1];
            if (marker?.startsWith(open.marker))
                open = undefined;
            continue;
        }
        const [, item = "", marker, info = ""] = /^( {0,3}(?:(?:[-*+]|\d{1,9}[.)]) {1,4})*)(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
        if (marker && !(marker.startsWith("`") && info.includes("`"))) {
            open = { marker, indent: item.trim() ? item.length : 0 };
        }
        else {
            lines.push(line);
        }
    }
    return lines;
}
//# sourceMappingURL=markdown.js.map