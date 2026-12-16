import { useStdout } from "ink";
import { useEffect, useState } from "react";

const segmenter = new Intl.Segmenter("pt-BR", { granularity: "grapheme" });

export function eraseLast(value: string): string {
  const last = segmenter.segment(value).containing(value.length - 1);
  return last ? value.slice(0, last.index) : "";
}

export function useVisibleRows(limit: number, reserved: number): number {
  const { stdout } = useStdout();
  const [rows, setRows] = useState(stdout.rows);
  useEffect(() => {
    const resize = () => setRows(stdout.rows);
    stdout.on("resize", resize);
    return () => { stdout.off("resize", resize); };
  }, [stdout]);
  return rows ? Math.max(1, Math.min(limit, rows - reserved)) : limit;
}
