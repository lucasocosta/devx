import stringWidth from "string-width";
import type { Key } from "ink";

export type MouseEventKind = "left_press" | "right_press" | "release" | "wheel_up" | "wheel_down";

export interface MouseEvent {
  kind: MouseEventKind;
  /** 1-based terminal column */
  x: number;
  /** 1-based terminal row */
  y: number;
  shift: boolean;
  meta: boolean;
  ctrl: boolean;
}

export const ENABLE_MOUSE_TRACKING = "\x1b[?1000h\x1b[?1006h";
export const DISABLE_MOUSE_TRACKING = "\x1b[?1006l\x1b[?1000l";

/**
 * Parses SGR mouse escape sequences out of a raw Ink `useInput` string.
 *
 * Note: Ink 5 strips a leading `\x1b` from unrecognized CSI sequences before
 * invoking `useInput`, so a single click arrives as `"[<0;12;5M"`, while
 * batched sequences in the same chunk keep `\x1b` before subsequent packets
 * (e.g. `"[<0;12;5M\x1b[<0;12;5m"`). Both forms are handled safely so mouse
 * bytes never leak into text inputs.
 */
const SGR_MOUSE_REGEX = /(?:\x1b)?\[<(\d+);(\d+);(\d+)([Mm])/g;

export function extractMouseEvents(input: string): {
  events: MouseEvent[];
  remainder: string;
} {
  if (!input.includes("[<")) {
    return { events: [], remainder: input };
  }

  const events: MouseEvent[] = [];
  let lastIndex = 0;
  let remainder = "";

  SGR_MOUSE_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SGR_MOUSE_REGEX.exec(input)) !== null) {
    if (match.index > lastIndex) {
      remainder += input.slice(lastIndex, match.index);
    }
    lastIndex = match.index + match[0].length;

    const code = Number.parseInt(match[1]!, 10);
    const x = Number.parseInt(match[2]!, 10);
    const y = Number.parseInt(match[3]!, 10);
    const suffix = match[4]!;

    const shift = Boolean(code & 4);
    const meta = Boolean(code & 8);
    const ctrl = Boolean(code & 16);
    const base = code & ~(4 | 8 | 16);

    let kind: MouseEventKind | undefined;
    if (base === 64) {
      kind = "wheel_up";
    } else if (base === 65) {
      kind = "wheel_down";
    } else if (suffix === "m") {
      kind = "release";
    } else if (base === 0) {
      kind = "left_press";
    } else if (base === 2) {
      kind = "right_press";
    }

    if (kind && Number.isFinite(x) && Number.isFinite(y)) {
      events.push({ kind, x, y, shift, meta, ctrl });
    }
  }

  if (lastIndex === 0) {
    return { events: [], remainder: input };
  }

  if (lastIndex < input.length) {
    remainder += input.slice(lastIndex);
  }

  return { events, remainder };
}

export function writeMouseTracking(
  enabled: boolean,
  stdout: NodeJS.WriteStream = process.stdout,
): void {
  if (!stdout.isTTY) return;
  try {
    stdout.write(enabled ? ENABLE_MOUSE_TRACKING : DISABLE_MOUSE_TRACKING);
  } catch {
    // Ignore write errors if stream is closed
  }
}

// Ink removes the leading ESC before useInput. Delay ambiguous ESC and "["
// briefly so a packet split at either boundary cannot close a dialog.
export function createMouseInput(
  keyboard: (input: string, key: Key) => void,
  mouse: (event: MouseEvent) => void,
) {
  let pending = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pendingKey: Key;
  const flush = () => {
    clearTimeout(timer);
    const part = pending;
    pending = "";
    if (part === "[" || part === "\x1b") keyboard(part === "[" ? part : "", pendingKey);
  };
  const handle = (input: string, key: Key) => {
    clearTimeout(timer);
    if (pending && (!input || (pending === "\x1b" && !input.startsWith("[")) ||
        (pending.endsWith("[") && !input.startsWith("<")) ||
        (pending.includes("[<") && !/^[\d;Mm]/.test(input)))) flush();
    const raw = pending + (key.escape ? "\x1b" : input);
    pending = "";
    const partial = raw.match(/(?:\x1b)?\[(?:<\d{0,8}(?:;\d{0,8}){0,2})?$|\x1b$/);
    if (partial) {
      pending = partial[0];
      pendingKey = key;
      timer = setTimeout(flush, pending.includes("[<") ? 500 : 35);
    }
    const complete = raw.slice(0, raw.length - pending.length);
    const { events, remainder } = extractMouseEvents(complete);
    for (const event of events) mouse(event);
    if (remainder || !raw) keyboard(remainder, key);
  };
  return { handle, dispose: () => clearTimeout(timer) };
}

export function clickedLabel(x: number, firstColumn: number, labels: string[], gap = 2): number {
  let start = firstColumn;
  return labels.findIndex((label) => {
    const end = start + stringWidth(label);
    const hit = x >= start && x < end;
    start = end + gap;
    return hit;
  });
}
