import type { SessionRecord, SessionStats, SessionSummary } from "./session-store.js";
export declare function formatSessionDuration(ms?: number): string;
export declare function formatSessionShortDate(iso?: string): string;
export declare function formatSessionFullDate(iso?: string): string;
export declare function sessionStatusIcon(status: string): string;
export declare function truncateSingleLine(text: string, maxLen: number): string;
export declare function formatSessionListCli(sessions: SessionSummary[], options: {
    scopeLabel: string;
    showProject?: boolean;
}): string;
export declare function formatSessionDetailCli(session: SessionRecord): string;
export declare function formatSessionStatsCli(stats: SessionStats, scopeLabel: string): string;
