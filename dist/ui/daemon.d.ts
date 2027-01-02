import { type GovernancePolicy } from "../core/governance.js";
import { LOCAL_BOOT_ID, LOCAL_MACHINE_ID } from "../core/live-state.js";
import { type DevxUiServerHandle } from "./server.js";
declare const UI_STATE_VERSION: 1;
export interface UiDaemonState {
    version: typeof UI_STATE_VERSION;
    appVersion?: string;
    pid: number;
    pidSpace?: string;
    /** Identidade estável da máquina entre reboots (para distinguir reinício local de outro host). */
    machineId?: string;
    /** Identidade do boot atual do kernel (ex.: /proc/sys/kernel/random/boot_id no Linux). */
    bootId?: string;
    host: string;
    port: number;
    startedAt: string;
}
export { LOCAL_BOOT_ID, LOCAL_MACHINE_ID };
export interface EnsureUiRunningResult {
    url: string;
    port: number;
    pid: number;
    started: boolean;
    appVersion?: string;
}
export type ProbeUiDaemonResult = {
    status: "none";
} | {
    status: "live";
    state: UiDaemonState;
    url: string;
    token: string;
    appVersion?: string;
    autopilotAllowed?: boolean;
} | {
    status: "unhealthy";
    reason: "token_insecure_or_missing" | "timeout_or_unreachable" | "protocol_or_auth_mismatch" | "invalid_state";
    state?: UiDaemonState;
    pidAlive: boolean;
    detail: string;
};
export interface StopUiDaemonResult {
    stopped: boolean;
    status: "stopped" | "not_running" | "error";
    port?: number;
    error?: string;
}
export declare function resolveUiDir(homeDir?: string): string;
export declare function resolveUiTokenPath(homeDir?: string): string;
export declare function resolveUiStatePath(homeDir?: string): string;
export declare function isUiDaemonStateFromDeadProcess(state: UiDaemonState, env?: {
    host?: string;
    pidSpace?: string;
    machineId?: string;
    bootId?: string;
    isPidLive?: (pid: number) => boolean;
}): boolean;
/**
 * Lê ou cria atomicamente o token administrativo em `~/.devx/ui.token` (modo estrito `0600`).
 * Serializado via trava dedicada e publicado via `rename`, nunca expondo arquivo vazio nem aceitando `0644`.
 * Se um arquivo existente tiver permissões abertas (`0644`) ou conteúdo inválido:
 * - Quando NÃO há daemon ativo, rotaciona atomicamente para um novo segredo `0600`.
 * - Quando HÁ um daemon com PID ativo em `ui.json`, recusa rotacionar silenciosamente (evita deixar
 *   o processo antigo vivo com segredo exposto ou órfão).
 */
export declare function loadOrCreateUiToken(homeDir?: string): Promise<string>;
export declare function readUiDaemonState(homeDir?: string): Promise<UiDaemonState | undefined>;
export declare function writeUiDaemonState(state: UiDaemonState, homeDir?: string): Promise<void>;
export declare function removeUiDaemonStateIfOwned(pid: number, port: number, homeDir?: string): Promise<void>;
/**
 * Inspeciona o estado do daemon distinguindo claramente:
 * - `"none"`: sem `ui.json` ou PID local comprovadamente morto.
 * - `"live"`: daemon autenticado criptograficamente via desafio HMAC (`GET /api/health?nonce=...`).
 * - `"unhealthy"`: `ui.json` presente com processo não comprovadamente morto, mas token inseguro (`0644`),
 *   timeout, porta inalcançável ou protocolo/prova incompatível.
 */
export declare function probeUiDaemonDetailed(homeDir?: string): Promise<ProbeUiDaemonResult>;
/**
 * Autentica o daemon em `state.port` via desafio HMAC (`GET /api/health?nonce=...`)
 * SEM enviar o Bearer antes de provar criptograficamente que o processo na porta é o nosso `devx ui`.
 */
export declare function probeUiDaemon(homeDir?: string): Promise<{
    state: UiDaemonState;
    url: string;
    token: string;
    appVersion?: string;
} | undefined>;
/**
 * Solicita ao daemon já verificado um código descartável de uso único (60s) no MESMO socket autenticado
 * (sem reconexão e sem enviar o Bearer permanente na rede).
 */
export declare function createDaemonLoginUrl(homeDir?: string): Promise<{
    url: string;
    loginUrl: string;
} | undefined>;
export declare function stopDevxUiDaemon(homeDir?: string): Promise<StopUiDaemonResult>;
/**
 * Executa o servidor da UI em modo daemon (serializado por `~/.devx/.ui.lock`,
 * token estrito `0600` em `~/.devx/ui.token` e estado em `~/.devx/ui.json`).
 * Fica ativo em segundo plano até `devx ui stop` (ou até ser substituído em um upgrade de versão).
 * Retorna `undefined` se outra instância saudável da mesma versão já estiver no ar.
 * Recusa iniciar uma segunda instância se houver processo anterior vivo porém não autenticável/responsivo.
 */
export declare function runDevxUiBackgroundServer(options?: {
    port?: number;
    homeDir?: string;
    appVersion?: string;
    extraRedactPatterns?: readonly RegExp[];
    governance?: GovernancePolicy;
    onShutdown?: (reason: "api") => void;
}): Promise<DevxUiServerHandle | undefined>;
export declare function safeForwardExecArgv(execArgv: readonly string[]): string[];
export declare function shouldAutoStartUi(options: {
    mock?: boolean;
    replay?: boolean;
    nonInteractive?: boolean;
    interactive?: boolean;
    inCI?: boolean;
    env?: NodeJS.ProcessEnv;
}): boolean;
/**
 * Garante que o servidor da Torre de Controle está ativo em segundo plano.
 * - Se já houver instância viva da mesma versão, retorna imediatamente.
 * - Se houver instância anterior viva em estado inconsistente, recusa duplicar.
 * - Caso contrário, dispara um processo `detached` (`devx ui --serve-background`) preservando
 *   loaders necessários (ex.: tsx), propagando `homeDir`/`appVersion` e sem expor tokens em `argv`.
 */
export declare function ensureDevxUiRunning(options?: {
    port?: number;
    homeDir?: string;
    appVersion?: string;
    cliEntryPath?: string;
    governance?: GovernancePolicy;
    waitForReady?: boolean;
}): Promise<EnsureUiRunningResult | undefined>;
