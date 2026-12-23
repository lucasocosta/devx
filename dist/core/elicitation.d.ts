import type { ElicitationAction, ElicitationFieldValue, ElicitationResponse, ElicitationSchema, ElicitationSchemaField } from "./types.js";
export declare function getFieldEnumOptions(field: ElicitationSchemaField): Array<{
    value: string;
    label: string;
}> | undefined;
export declare function getArrayEnumOptions(field: ElicitationSchemaField): Array<{
    value: string;
    label: string;
}> | undefined;
export declare function normalizeElicitationSchema(rawSchema: ElicitationSchema | undefined, redact?: (value: string) => string): ElicitationSchema;
export type ElicitationValidationResult = {
    ok: true;
    action: "decline" | "cancel" | "defer";
} | {
    ok: true;
    action: "accept";
    content: Record<string, ElicitationFieldValue>;
} | {
    ok: false;
    error: string;
};
export declare function validateElicitationResponse(schema: ElicitationSchema, response: ElicitationResponse): ElicitationValidationResult;
export declare function formatElicitationActionLabel(action: ElicitationAction): string;
export declare function formatElicitationAnswerSummary(action: ElicitationAction, content?: Record<string, ElicitationFieldValue>): string;
