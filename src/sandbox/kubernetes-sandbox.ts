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
export class KubernetesSandbox implements ExecutionSandbox {
  readonly kind = "kubernetes" as const;
  private readonly config: KubernetesSandboxConfig;

  constructor(config: KubernetesSandboxConfig) {
    this.config = config;
  }

  async prepare(_workingDirectory: string): Promise<SandboxContext> {
    throw new Error(
      `KubernetesSandbox (namespace=${this.config.namespace}, image=${this.config.image}) is a planned extension point and requires a cluster driver.`,
    );
  }

  async dispose(_context: SandboxContext): Promise<void> {
    // Future: delete ephemeral pod & PVC.
  }
}
