import { useInput, useStdout } from "ink";
import { useEffect, useLayoutEffect, useState } from "react";
const segmenter = new Intl.Segmenter("pt-BR", { granularity: "grapheme" });
export function eraseLast(value) {
    const last = segmenter.segment(value).containing(value.length - 1);
    return last ? value.slice(0, last.index) : "";
}
export function useTerminalSize() {
    const { stdout } = useStdout();
    const [size, setSize] = useState({ rows: stdout.rows, columns: stdout.columns });
    useEffect(() => {
        const resize = () => setSize((prev) => prev.rows === stdout.rows && prev.columns === stdout.columns
            ? prev
            : { rows: stdout.rows, columns: stdout.columns });
        resize();
        stdout.on("resize", resize);
        return () => { stdout.off("resize", resize); };
    }, [stdout]);
    return size;
}
export function useVisibleRows(limit, reserved) {
    const { rows } = useTerminalSize();
    return rows ? Math.max(1, Math.min(limit, rows - reserved)) : limit;
}
export function useModalInput(handler, target) {
    useInput(handler, { isActive: !target });
    useLayoutEffect(() => {
        if (!target)
            return;
        target.current = handler;
        return () => { target.current = null; };
    }, [handler, target]);
}
//# sourceMappingURL=input.js.map