export interface FenceReading {
  /** Linhas fora de blocos cercados. */
  lines: string[];
  /** `lines` sem as que continuam o parágrafo de uma citação, mesmo não começando por ">". */
  unquoted: string[];
  /** Uma cerca ficou aberta até o fim do texto. */
  open: boolean;
  /** `lines` inclui o conteúdo de cercas sem fechamento. */
  unclosed?: boolean;
}

/** Evita custo quadrático em uma linha com milhares de marcadores de lista. */
const MAX_NESTING = 100;

const expandTabs = (line: string) =>
  line.replace(/^[^\t]*\t.*$/, () => {
    let out = "";
    for (const char of line) out += char === "\t" ? " ".repeat(4 - (out.length % 4)) : char;
    return out;
  });

interface Line {
  text: string;
  /** Continuação implícita de uma citação: em CommonMark, faz parte do texto citado. */
  quoted: boolean;
}

interface FenceReader {
  /** Lê a próxima linha e informa se ela deixa um parágrafo aberto. */
  feed(line: string): boolean;
  finish(): { lines: Line[]; visible: Line[]; open: boolean; dangling: boolean };
}

/**
 * Lê as cercas pelas regras de CommonMark. A info string de uma cerca de crases não contém
 * crases: uma linha como "```npm test```" é código inline e não abre bloco. Uma cerca dentro de
 * um item de lista termina, no máximo, com o item. Com `loose`, só o marcador a encerra.
 * Cada citação tem o próprio leitor, em `depth` maior, para saber se um parágrafo dela continua.
 */
function fenceReader(loose: boolean, depth = 0): FenceReader {
  const lines: Line[] = [];
  // Como `lines`, mas com o conteúdo das cercas de listas que nenhum marcador encerrou.
  const visible: Line[] = [];
  let hidden: Line[] = [];
  // Coluna em que começa o conteúdo de cada item de lista aberto.
  let items: number[] = [];
  let open: { marker: string; column: number } | undefined;
  let paragraph = false;
  // Citação aberta, e se `paragraph` está dentro dela.
  let quote: FenceReader | undefined;
  let quoted = false;
  let emptyItem = false;
  let unfinished = false;
  let dangling = false;
  const read = (line: string) => {
    const source = expandTabs(line);
    // Só espaço e tabulação contam como espaço: um U+00A0 é texto e continua um parágrafo.
    let start = source.search(/[^ ]/);
    const blank = start < 0;
    if (open) {
      if (blank || loose || start >= open.column) {
        const marker = start - open.column <= 3 && /^(`{3,}|~{3,}) *$/.exec(source.slice(Math.max(start, 0)))?.[1];
        if (marker && marker.startsWith(open.marker)) open = undefined;
        else hidden.push({ text: line, quoted: false });
        return;
      }
      unfinished = true;
      for (const item of hidden) visible.push(item);
      open = undefined;
    }
    if (blank) {
      if (emptyItem) items.pop();
      emptyItem = paragraph = quoted = false;
      quote = undefined;
      lines.push({ text: line, quoted: false });
      visible.push({ text: line, quoted: false });
      return;
    }
    emptyItem = false;
    let matched = items.filter((column) => column <= start);
    let nextParagraph = false;
    let quoteLine = false;
    for (;;) {
      const column = matched.at(-1) ?? 0;
      const lazy: boolean = paragraph && (quoted || matched.length < items.length);
      const rest = source.slice(start);
      if (start - column >= 4) {
        if (lazy) matched = items;
        nextParagraph = paragraph;
        break;
      }
      const fence = /^(?:(`{3,})([^`]*)|(~{3,})(.*))$/.exec(rest);
      if (fence) {
        const marker = fence[1] ?? fence[3]!;
        open = { marker, column };
        hidden = [];
        dangling ||= unfinished;
        break;
      }
      if (rest.startsWith(">")) {
        // Só um parágrafo da citação continua na linha seguinte sem ">".
        quoteLine = true;
        if (matched.length < items.length) quote = undefined;
        const level = depth + matched.length + 1;
        nextParagraph = level > MAX_NESTING || (quote ??= fenceReader(false, level)).feed(rest.replace(/^> ?/, ""));
        break;
      }
      if (/^(?:([-*_]) *)(?:\1 *){2,}$|^#{1,6}(?: |$)/.test(rest)) break;
      const item = /^(?:[-+*]|(\d{1,9})[.)])( +|$)/.exec(rest);
      const content = item ? rest.slice(item[0].length) : "";
      // Um item vazio, ou numerado a partir de outro número, não interrompe um parágrafo. A exceção é
      // "2. ```bash": lido como texto, o fechamento dele abriria um bloco e esconderia o resto da resposta.
      const interrupts = !paragraph || lazy ||
        (content !== "" && (Number(item?.[1] ?? 1) === 1 || !depth && /^(?:`{3,}[^`]*|~{3,}.*)$/.test(content)));
      if (!item || !interrupts || depth + matched.length >= MAX_NESTING) {
        if (lazy) matched = items;
        // "===" ou "-" sob um parágrafo faz dele um título.
        nextParagraph = !(paragraph && !lazy && /^(?:=+|-+) *$/.test(rest));
        break;
      }
      const marker = item[0].length - item[2]!.length;
      const wide = !content || item[2]!.length > 4;
      matched = [...matched, start + (wide ? marker + 1 : item[0].length)];
      items = matched;
      paragraph = quoted = false;
      quote = undefined;
      if (!content) {
        emptyItem = true;
        break;
      }
      start += item[0].length;
    }
    items = matched;
    paragraph = nextParagraph;
    const continues = quoted && paragraph && !quoteLine;
    quoted = continues || (quoteLine && paragraph);
    if (!quoteLine && !continues) quote = undefined;
    if (!open) {
      lines.push({ text: line, quoted: continues });
      visible.push({ text: line, quoted: continues });
    }
  };
  return {
    feed(line) {
      read(line);
      return paragraph;
    },
    finish() {
      if (open && (open.column || dangling)) for (const item of hidden) visible.push(item);
      return { lines, visible, open: Boolean(open), dangling };
    },
  };
}

function readFences(text: string, loose: boolean) {
  const reader = fenceReader(loose);
  for (const line of text.split(/\r?\n/)) reader.feed(line);
  return reader.finish();
}

/**
 * Leituras possíveis das cercas do texto; a primeira é a de CommonMark. As outras cobrem erros
 * comuns em listas, para que um marcador de falha não suma sem aviso:
 * - Um item termina com a cerca aberta e outra cerca aparece depois. Ela abre um bloco novo, mas
 *   o autor pode ter escrito o conteúdo ou o fechamento do bloco anterior sem recuo.
 * - Nenhum marcador encerra a cerca, e o texto depois dela pode não ser código.
 */
export function fenceReadings(text: string): FenceReading[] {
  const strict = readFences(text, false);
  const readings = strict.dangling ? [strict, readFences(text, true)] : [strict];
  const reading = (lines: Line[]) => ({
    lines: lines.map(({ text }) => text),
    unquoted: lines.filter(({ quoted }) => !quoted).map(({ text }) => text),
  });
  return readings.flatMap(({ lines, visible, open }) => [
    { ...reading(lines), open },
    ...(visible.length > lines.length ? [{ ...reading(visible), open, unclosed: true }] : []),
  ]);
}
