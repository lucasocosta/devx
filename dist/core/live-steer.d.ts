export declare const LIVE_STEER_VERSION: 1;
export declare const MAX_STEER_MESSAGE_BYTES: number;
export interface LiveSteerCommand {
    version: typeof LIVE_STEER_VERSION;
    commandId: string;
    runId: string;
    instanceId: string;
    message: string;
    createdAt: string;
    expiresAt: string;
    signature: string;
}
export type LiveSteerAckStatus = "immediate" | "queued" | "rejected" | "expired";
export interface LiveSteerAck {
    version: typeof LIVE_STEER_VERSION;
    commandId: string;
    runId: string;
    instanceId: string;
    status: LiveSteerAckStatus;
    messageHash?: string;
    stageId?: string;
    reason?: string;
    processedAt: string;
    signature: string;
}
export interface PublicSteerAck {
    version: typeof LIVE_STEER_VERSION;
    commandId: string;
    runId: string;
    instanceId: string;
    status: LiveSteerAckStatus;
    stageId?: string;
    reason?: string;
    processedAt: string;
}
export declare function isValidSteerCommandId(id: string): boolean;
export declare function resolveSteerDir(liveDir?: string, homeDir?: string): string;
export declare function submitSteerCommand(options: {
    liveDir?: string;
    homeDir?: string;
    authToken: string;
    runId: string;
    instanceId: string;
    message: string;
    commandId?: string;
    ttlMs?: number;
}): Promise<{
    ok: true;
    commandId: string;
    status: "pending" | LiveSteerAckStatus;
    ack?: PublicSteerAck;
} | {
    ok: false;
    status: 400 | 401 | 409;
    error: string;
}>;
export declare function readSteerCommandStatus(options: {
    liveDir?: string;
    homeDir?: string;
    authToken: string;
    commandId: string;
}): Promise<({
    commandId: string;
    status: "pending";
}) | PublicSteerAck | undefined>;
export interface LiveSteerWatcherOptions {
    liveDir: string;
    runId: string;
    instanceId: string;
    resolveAuthToken: () => Promise<string | undefined>;
    isHumanPromptActive: () => boolean;
    onSteer: (message: string) => Promise<{
        delivery: "immediate" | "queued";
        stageId?: string;
    } | undefined>;
    pollIntervalMs?: number;
}
/**
 * Observa `~/.devx/live/steer/` durante uma execução ativa com opt-in web,
 * validando assinatura HMAC, instância, expiração e deduplicação de `commandId`.
 */
export declare class LiveSteerWatcher {
    private readonly steerDir;
    private readonly runId;
    private readonly instanceId;
    private readonly resolveAuthToken;
    private readonly isHumanPromptActive;
    private readonly onSteer;
    private readonly pollIntervalMs;
    private readonly processed;
    private readonly pendingAcks;
    private timer?;
    private polling?;
    private stopped;
    constructor(options: LiveSteerWatcherOptions);
    start(): void;
    stop(): Promise<void>;
    private commitAckAndRemoveCmd;
    private writeAck;
    pollOnce(): Promise<void>;
    private pollOnceInternal;
}
