export function isCheckpointableSandbox(sandbox) {
    return (typeof sandbox.createCheckpoint === "function" &&
        typeof sandbox.restoreCheckpoint === "function" &&
        typeof sandbox.getCumulativeDiff === "function");
}
//# sourceMappingURL=sandbox.js.map