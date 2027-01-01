import http from "node:http";
import { type LiveRunSnapshot } from "../core/live-state.js";
import { type LiveInboxRequest } from "../core/live-inbox.js";
import { SessionStore, type SessionSummary } from "../core/session-store.js";
export declare const DEFAULT_UI_PORT = 47321;
export declare const UI_ORIGIN_PROOF_HEADER = "x-devx-ui-proof";
export declare const UI_ADMIN_CHALLENGE_HEADER = "x-devx-ui-admin-challenge";
export declare const UI_ADMIN_PROOF_HEADER = "x-devx-ui-admin-proof";
export interface DevxUiServerOptions {
    /** Porta explícita. Quando omitida, tenta `DEFAULT_UI_PORT` (47321) e cai para porta efêmera se ocupada. */
    port?: number;
    homeDir?: string;
    liveDir?: string;
    sessionStore?: SessionStore;
    token?: string;
    staleMs?: number;
    /** Versão reportada em `/api/health` para detectar upgrades automáticos do daemon. */
    appVersion?: string;
    /** Callback executado quando o servidor encerra via `/api/shutdown`. */
    onShutdown?: (reason: "api") => void;
}
export interface DevxUiServerHandle {
    url: string;
    /** URL limpa com código descartável de uso único (60s) no `#fragmento` — nunca contém o Bearer permanente. */
    createLoginUrl(): string;
    createLoginCode(): string;
    port: number;
    token: string;
    server: http.Server;
    close(): Promise<void>;
}
export interface UiOverviewResponse {
    version: 1;
    generatedAt: string;
    active: LiveRunSnapshot[];
    recent: SessionSummary[];
    inbox: LiveInboxRequest[];
    totals: {
        activeCount: number;
        waitingHumanCount: number;
        blockedCount: number;
        recentCount: number;
    };
}
export declare function uiCookieNameForPort(port: number): string;
export declare function computeUiHealthProof(token: string, port: number, pid: number, nonce: string): string;
export declare function computeUiAdminProof(token: string, method: string, pathname: string, port: number, pid: number, challenge: string): string;
export declare function startDevxUiServer(options?: DevxUiServerOptions): Promise<DevxUiServerHandle>;
