import type { ExecutionSandbox, SandboxContext } from "./sandbox.js";
export interface KubernetesSandboxConfig {
    namespace: string;
    image: string;
    serviceAccount?: string;
    cpuLimit?: string;
    memoryLimit?: string;
}
/**
 * Extension point for future isolated Kubernetes sandbox execution.
 * Implements ExecutionSandbox so the orchestration engine remains unchanged
 * when switching from local execution to ephemeral K8s pods.
 */
export declare class KubernetesSandbox implements ExecutionSandbox {
    readonly kind: "kubernetes";
    private readonly config;
    constructor(config: KubernetesSandboxConfig);
    prepare(_workingDirectory: string): Promise<SandboxContext>;
    dispose(_context: SandboxContext): Promise<void>;
}
