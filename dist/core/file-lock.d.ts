export declare function isLiveProcess(pid: number | undefined): boolean;
export declare class LockLostError extends Error {
    constructor(label: string);
}
/**
 * Chame antes de cada renomeação ou remoção protegida: falha se outro processo assumiu a trava.
 * Também a renova, para que só outra suspensão longa permita perdê-la entre a consulta e a gravação.
 * Sem `lockPath`, confere todas as travas em posse da operação atual.
 */
export declare function assertLockHeld(lockPath?: string): Promise<void>;
/** `signal` só cancela a espera: depois de obtida a trava, é a operação que trata o cancelamento. */
export declare function withFileLock<T>(lockPath: string, label: string, operation: () => Promise<T>, { signal, waitMs }?: {
    signal?: AbortSignal;
    waitMs?: number;
}): Promise<T>;
