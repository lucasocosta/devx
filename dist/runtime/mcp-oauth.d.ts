import type { McpRegistry } from "../core/mcp-registry.js";
import { type McpServerDefinition } from "../core/schemas.js";
export type LoginPrompt = (server: string, origin: string, signal: AbortSignal) => Promise<boolean>;
type Store = {
    getPassword(signal?: AbortSignal): Promise<string | null>;
    setPassword(value: string, signal?: AbortSignal): Promise<void>;
    deleteCredential(signal?: AbortSignal): Promise<boolean>;
};
type Options = {
    signal?: AbortSignal;
    prompt?: LoginPrompt;
    store?: Store;
    browser?: (url: string) => Promise<void>;
};
export declare function authorize(id: string, url: URL, options?: Options): Promise<string | undefined>;
export type McpServerScope = "global" | "project" | "file";
export type McpServerAuthMode = "oauth" | "headers" | "stdio";
export type McpConnectionStatus = "connected" | "authenticated" | "needs_login" | "configured" | "ready" | "error";
export interface McpServerStatusItem {
    id: string;
    type: McpServerDefinition["type"];
    scope: McpServerScope;
    sourcePath: string;
    /** Alvo seguro para exibição (origin HTTP/SSE sem credenciais ou comando stdio redigido). */
    target: string;
    authMode: McpServerAuthMode;
    status: McpConnectionStatus;
    statusLabel: string;
    detail?: string;
    missingEnvVars?: string[];
    toolsFilter?: string[];
    canLogin: boolean;
    canLogout: boolean;
    canRemove: boolean;
    /** True quando testar a conexão envolve enviar headers/variáveis de um MCP definido no projeto/arquivo. */
    testRequiresConfirmation?: boolean;
}
export interface McpTestResult {
    ok: boolean;
    status: McpConnectionStatus;
    statusLabel: string;
    message: string;
    latencyMs?: number;
    requiresConfirmation?: boolean;
}
/**
 * Inspeciona todos os servidores MCP configurados sem abrir navegador nem fazer chamadas de rede.
 * Para MCPs HTTP OAuth, consulta o cofre local (com timeout curto) para saber se há login salvo.
 */
export declare function inspectMcpServers(registry: McpRegistry, options?: {
    workingDirectory?: string;
    homeDir?: string;
    signal?: AbortSignal;
    sourceEnv?: NodeJS.ProcessEnv;
    openStore?: (id: string, url: URL) => Promise<Store>;
}): Promise<{
    items: McpServerStatusItem[];
    discoveryErrors: string[];
}>;
/** Testa a conectividade/prontidão real de um servidor MCP configurado. */
export declare function testMcpServer(registry: McpRegistry, id: string, options?: {
    workingDirectory?: string;
    homeDir?: string;
    signal?: AbortSignal;
    sourceEnv?: NodeJS.ProcessEnv;
    store?: Store;
    /** Obrigatório para autorizar o envio de headers/variáveis expandidos de um MCP definido no projeto/arquivo. */
    allowUntrustedNetwork?: boolean;
}): Promise<McpTestResult>;
/** Executa o login OAuth interativo pelo navegador para um MCP HTTP sem headers estáticos. */
export declare function loginMcpServer(registry: McpRegistry, id: string, options?: {
    workingDirectory?: string;
    homeDir?: string;
    sourceEnv?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
    onStatus?: (message: string) => void;
    store?: Store;
    browser?: (url: string) => Promise<void>;
    allowUntrustedNetwork?: boolean;
}): Promise<{
    ok: boolean;
    tokenPresent: boolean;
    message: string;
}>;
/** Remove a credencial OAuth local de um MCP HTTP sob trava exclusiva. */
export declare function logoutMcpServer(registry: McpRegistry, id: string, options?: {
    workingDirectory?: string;
    signal?: AbortSignal;
    store?: Store;
}): Promise<{
    removed: boolean;
    message: string;
}>;
/** Adiciona um servidor MCP em `~/.devx/config.toml` (global) ou `<cwd>/.devx/config.toml` (projeto). */
export declare function saveMcpServerConfig(registry: McpRegistry, input: {
    id: string;
    definition: McpServerDefinition;
    scope: "global" | "project";
    workingDirectory?: string;
    homeDir?: string;
    overwrite?: boolean;
}): Promise<{
    filePath: string;
}>;
/** Remove um servidor MCP de `~/.devx/config.toml` ou `<cwd>/.devx/config.toml` e limpa eventual credencial OAuth local. */
export declare function removeMcpServerConfig(registry: McpRegistry, id: string, options: {
    scope: "global" | "project";
    workingDirectory?: string;
    homeDir?: string;
    signal?: AbortSignal;
    store?: Store;
}): Promise<{
    filePath: string;
    credentialRemoved: boolean;
}>;
export declare function mcpCommand(registry: McpRegistry, args: string[]): Promise<void>;
export {};
