import type { MessageOptions } from "@microsoft/copilot-sdk";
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
export declare function toSdkAttachments(attachments: readonly RunAttachment[]): NonNullable<MessageOptions["attachments"]>;
export declare function formatAttachmentBadge(count: number): string;
export declare function formatAttachmentSummary(meta: RunAttachmentMetadata): string;
