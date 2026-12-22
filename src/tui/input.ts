import { useInput, useStdout, type Key } from "ink";
import { useCallback, useLayoutEffect, useRef, type MutableRefObject, useState } from "react";

const segmenter = new Intl.Segmenter("pt-BR", { granularity: "grapheme" });

export function eraseLast(value: string): string {
  const last = segmenter.segment(value).containing(value.length - 1);
  return last ? value.slice(0, last.index) : "";
}

export function useTerminalSize() {
  const { stdout } = useStdout();
  const [size, setSize] = useState({ rows: stdout.rows, columns: stdout.columns });
  useLayoutEffect(() => {
    const resize = () =>
      setSize((prev) =>
        prev.rows === stdout.rows && prev.columns === stdout.columns
          ? prev
          : { rows: stdout.rows, columns: stdout.columns },
      );
    resize();
    // Update dimensions before Ink redraws the old layout on a shrinking terminal.
    stdout.prependListener("resize", resize);
    return () => { stdout.off("resize", resize); };
  }, [stdout]);
  return size;
}

export function useVisibleRows(limit: number, reserved: number): number {
  const { rows } = useTerminalSize();
  return rows ? Math.max(1, Math.min(limit, rows - reserved)) : limit;
}

// Keep Ink's raw-mode subscription alive across modal transitions. Standalone
// previews still own their keyboard listener.
export type ModalInput = MutableRefObject<((input: string, key: Key) => void) | null>;

export function useModalInput(handler: NonNullable<ModalInput["current"]>, target?: ModalInput) {
  useInput(handler, { isActive: !target });
  useLayoutEffect(() => {
    if (!target) return;
    target.current = handler;
    return () => { target.current = null; };
  }, [handler, target]);
}

const PASTE_GAP_MS = 150;

/**
 * Atalhos de uma tecla não podem ser acionados pelo resto de um texto colado.
 * Um bloco com vários caracteres suspende as teclas até a entrada parar.
 */
export function usePasteGuard(): (input: string, key: Pick<Key, "ctrl" | "meta">) => boolean {
  const until = useRef(0);
  return useCallback((input, key) => {
    const now = Date.now();
    const pasted = !key.ctrl && !key.meta && Array.from(input).length > 1;
    if (!pasted && now >= until.current) return false;
    until.current = now + PASTE_GAP_MS;
    return true;
  }, []);
}

// Ink 5 clears the terminal for frames >= stdout.rows. Its normal renderer
// appends one newline, so keep the last physical row for the cursor.
export function frameHeight(rows: number): number {
  return Math.max(1, rows - 1);
}

export function feedLayout(rows: number, stages: number, details: boolean, streaming: boolean, error: boolean) {
  // Header (2), pipeline (5), tabs and margins (3), composer (6).
  const available = frameHeight(rows) - 16 - (error ? 4 : 0);
  const streamRows = streaming ? Math.min(2, Math.max(0, available - 1)) : 0;
  const detailRows = details ? Math.max(0, Math.min(stages + 4, available - streamRows - 1)) : 0;
  return { streamRows, detailRows, visibleRows: Math.max(1, available - streamRows - detailRows) };
}
