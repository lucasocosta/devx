import type { AsyncEntry } from "@napi-rs/keyring";
type Entry = Pick<AsyncEntry, "getPassword" | "setPassword" | "deleteCredential">;
export declare function windowsMcpStore(entry: (suffix: string) => Entry): Entry;
export {};
