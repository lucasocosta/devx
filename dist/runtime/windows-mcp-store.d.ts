import type { AsyncEntry } from "@napi-rs/keyring";
type Entry = Pick<AsyncEntry, "getPassword" | "setPassword" | "deleteCredential">;
/** Existe o índice, mas falta uma das partes. */
export declare class IncompleteCredentialError extends Error {
}
export declare class CredentialTooLargeError extends Error {
}
/** `published` é chamada quando uma credencial gravada passa a valer. Uma falha posterior não a desfaz. */
export declare function windowsMcpStore(entry: (suffix: string) => Entry, published?: () => void): Entry;
export {};
