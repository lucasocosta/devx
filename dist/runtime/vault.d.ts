export type VaultOptions = {
    library?: string;
    timeoutMs?: number;
};
/** Mesmos serviço, conta e biblioteca da v1.2.0. O binário também é o mesmo, do que depende o acesso no macOS. */
export declare function openVault(service: string, account: string, options?: VaultOptions): {
    getPassword: (signal?: AbortSignal) => Promise<string | null>;
    setPassword: (value: string, signal?: AbortSignal) => Promise<void>;
    deleteCredential: (signal?: AbortSignal) => Promise<boolean>;
};
