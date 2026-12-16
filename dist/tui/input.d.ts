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
