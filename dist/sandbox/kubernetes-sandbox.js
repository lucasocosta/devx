/**
 * Extension point for future isolated Kubernetes sandbox execution.
 * Implements ExecutionSandbox so the orchestration engine remains unchanged
 * when switching from local execution to ephemeral K8s pods.
 */
export class KubernetesSandbox {
    kind = "kubernetes";
    config;
    constructor(config) {
        this.config = config;
    }
    async prepare(_workingDirectory) {
        throw new Error(`KubernetesSandbox (namespace=${this.config.namespace}, image=${this.config.image}) é uma extensão planejada e exige um driver de cluster.`);
    }
    async dispose(_context) {
        // Future: delete ephemeral pod & PVC.
    }
}
//# sourceMappingURL=kubernetes-sandbox.js.map