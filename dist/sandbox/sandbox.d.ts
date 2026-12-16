export type SandboxKind = "local" | "kubernetes";
export interface SandboxContext {
    kind: SandboxKind;
    sandboxId: string;
    workingDirectory: string;
    readonly: boolean;
    metadata?: Record<string, string>;
}
/**
 * Modular execution environment abstraction.
 * Starts with LocalSandbox (Windows/Linux/macOS) and is designed to plug in
 * isolated Kubernetes pod sandboxes without changing the workflow engine.
 */
export interface ExecutionSandbox {
    readonly kind: SandboxKind;
    prepare(workingDirectory: string): Promise<SandboxContext>;
    dispose(context: SandboxContext): Promise<void>;
}
