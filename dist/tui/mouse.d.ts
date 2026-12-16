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
export declare const ENABLE_MOUSE_TRACKING = "\u001B[?1000h\u001B[?1006h";
export declare const DISABLE_MOUSE_TRACKING = "\u001B[?1006l\u001B[?1000l";
export declare function extractMouseEvents(input: string): {
    events: MouseEvent[];
    remainder: string;
};
export declare function writeMouseTracking(enabled: boolean, stdout?: NodeJS.WriteStream): void;
export declare function createMouseInput(keyboard: (input: string, key: Key) => void, mouse: (event: MouseEvent) => void): {
    handle: (input: string, key: Key) => void;
    dispose: () => void;
};
export declare function clickedLabel(x: number, firstColumn: number, labels: string[], gap?: number): number;
