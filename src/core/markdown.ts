/**
 * Linhas fora de blocos cercados, pelas regras de CommonMark. A info string de uma cerca de
 * crases não contém crases: uma linha como "```npm test```" é código inline e não abre bloco.
 */
export function linesOutsideFences(text: string): string[] {
  const lines: string[] = [];
  let open: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    const [, marker, info = ""] = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    if (open) {
      if (marker?.startsWith(open) && !info.trim()) open = undefined;
    } else if (marker && !(marker.startsWith("`") && info.includes("`"))) {
      open = marker;
    } else {
      lines.push(line);
    }
  }
  return lines;
}
