import { z } from "zod";
export declare class TomlValidationError extends Error {
    readonly filePath?: string;
    readonly issues: string[];
    constructor(message: string, issues?: string[], filePath?: string);
}
export declare function parseTomlString<T>(content: string, schema: z.ZodType<T>, filePath?: string): T;
export declare function parseTomlFile<T>(filePath: string, schema: z.ZodType<T>): Promise<T>;
