export type VaultOptions = {
    library?: string;
    timeoutMs?: number;
    platform?: NodeJS.Platform;
};
/**
 * Mesmos serviço, contas, biblioteca e divisão das versões 1.2.0 e 1.2.1. O binário também é o mesmo, do que
 * depende o acesso no macOS.
 */
export declare function openVault(service: string, account: string, options?: VaultOptions): {
    getPassword: (signal?: AbortSignal) => Promise<string | null>;
    setPassword: (value: string, signal?: AbortSignal) => Promise<void>;
    deleteCredential: (signal?: AbortSignal) => Promise<boolean>;
};
