import stringWidth from "string-width";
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
export function extractMouseEvents(input) {
    if (!input.includes("[<")) {
        return { events: [], remainder: input };
    }
    const events = [];
    let lastIndex = 0;
    let remainder = "";
    SGR_MOUSE_REGEX.lastIndex = 0;
    let match;
    while ((match = SGR_MOUSE_REGEX.exec(input)) !== null) {
        if (match.index > lastIndex) {
            remainder += input.slice(lastIndex, match.index);
        }
        lastIndex = match.index + match[0].length;
        const code = Number.parseInt(match[1], 10);
        const x = Number.parseInt(match[2], 10);
        const y = Number.parseInt(match[3], 10);
        const suffix = match[4];
        const shift = Boolean(code & 4);
        const meta = Boolean(code & 8);
        const ctrl = Boolean(code & 16);
        const base = code & ~(4 | 8 | 16);
        let kind;
        if (base === 64) {
            kind = "wheel_up";
        }
        else if (base === 65) {
            kind = "wheel_down";
        }
        else if (suffix === "m") {
            kind = "release";
        }
        else if (base === 0) {
            kind = "left_press";
        }
        else if (base === 2) {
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
export function writeMouseTracking(enabled, stdout = process.stdout) {
    if (!stdout.isTTY)
        return;
    try {
        stdout.write(enabled ? ENABLE_MOUSE_TRACKING : DISABLE_MOUSE_TRACKING);
    }
    catch {
        // Ignore write errors if stream is closed
    }
}
// Ink removes the leading ESC before useInput. Delay ambiguous ESC and "["
// briefly so a packet split at either boundary cannot close a dialog.
export function createMouseInput(keyboard, mouse) {
    let pending = "";
    let timer;
    let pendingKey;
    const flush = () => {
        clearTimeout(timer);
        const part = pending;
        pending = "";
        if (part === "[" || part === "\x1b")
            keyboard(part === "[" ? part : "", pendingKey);
    };
    const handle = (input, key) => {
        clearTimeout(timer);
        if (pending && (!input || (pending === "\x1b" && !input.startsWith("[")) ||
            (pending.endsWith("[") && !input.startsWith("<")) ||
            (pending.includes("[<") && !/^[\d;Mm]/.test(input))))
            flush();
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
        for (const event of events)
            mouse(event);
        if (remainder || !raw)
            keyboard(remainder, key);
    };
    return { handle, dispose: () => clearTimeout(timer) };
}
export function clickedLabel(x, firstColumn, labels, gap = 2) {
    let start = firstColumn;
    return labels.findIndex((label) => {
        const end = start + stringWidth(label);
        const hit = x >= start && x < end;
        start = end + gap;
        return hit;
    });
}
//# sourceMappingURL=mouse.js.map