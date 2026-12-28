import type { ImageMimeType, RunAttachment, RunAttachmentLineRange, RunAttachmentMetadata } from "./types.js";
export declare const MAX_TOTAL_BYTES: number;
export declare const MAX_ATTACHMENTS_PER_RUN = 10;
export declare const MAX_BLOB_BYTES: number;
export declare const MAX_SELECTION_FILE_BYTES: number;
export declare const MAX_SELECTION_BYTES: number;
export declare function isSensitiveAttachmentPath(filePath: string): boolean;
export declare function detectImageMimeFromMagicBytes(buf: Buffer): ImageMimeType | null;
export interface ParsedAttachmentSpec {
    rawPath: string;
    lineRange?: RunAttachmentLineRange;
}
export declare function parseAttachmentSpec(spec: string): ParsedAttachmentSpec;
export declare function resolveRunAttachment(spec: string, workingDirectory: string): Promise<RunAttachment>;
export declare function resolveRunAttachments(specs: readonly string[], workingDirectory: string): Promise<RunAttachment[]>;
export declare function checkAttachmentLimits(items: readonly RunAttachment[]): void;
export declare function verifyAttachments(items: readonly RunAttachment[], cwd: string): Promise<RunAttachment[]>;
export declare function toAttachmentMetadata(attachment: RunAttachment): RunAttachmentMetadata;
export type RuntimeMessageAttachment = {
    type: "file";
    path: string;
    displayName: string;
} | {
    type: "directory";
    path: string;
    displayName: string;
} | {
    type: "selection";
    filePath: string;
    displayName: string;
    selection: {
        start: {
            line: number;
            character: number;
        };
        end: {
            line: number;
            character: number;
        };
    };
    text: string;
} | {
    type: "blob";
    data: string;
    mimeType: string;
    displayName: string;
};
export declare function toRuntimeAttachments(attachments: readonly RunAttachment[]): RuntimeMessageAttachment[];
/** Alias legado de `toRuntimeAttachments` mantido por compatibilidade. */
export declare const toSdkAttachments: typeof toRuntimeAttachments;
export declare function formatAttachmentBadge(count: number): string;
export declare function formatAttachmentSummary(meta: RunAttachmentMetadata): string;
