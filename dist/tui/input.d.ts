import { type Key } from "ink";
import { type MutableRefObject } from "react";
export declare function eraseLast(value: string): string;
export declare function useTerminalSize(): {
    rows: number;
    columns: number;
};
export declare function useVisibleRows(limit: number, reserved: number): number;
export type ModalInput = MutableRefObject<((input: string, key: Key) => void) | null>;
export declare function useModalInput(handler: NonNullable<ModalInput["current"]>, target?: ModalInput): void;
export declare function frameHeight(rows: number): number;
export declare function feedLayout(rows: number, stages: number, details: boolean, streaming: boolean, error: boolean): {
    streamRows: number;
    detailRows: number;
    visibleRows: number;
};
