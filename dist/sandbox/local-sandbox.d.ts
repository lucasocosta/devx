import type { ExecutionSandbox, SandboxContext } from "./sandbox.js";
export interface LocalSandboxOptions {
    readonly?: boolean;
}
export declare class LocalSandbox implements ExecutionSandbox {
    readonly kind: "local";
    private readonly readonlyMode;
    constructor(options?: LocalSandboxOptions);
    prepare(workingDirectory: string): Promise<SandboxContext>;
    dispose(_context: SandboxContext): Promise<void>;
}
