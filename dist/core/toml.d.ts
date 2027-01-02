import { z } from "zod";
export declare class TomlValidationError extends Error {
    readonly filePath?: string;
    readonly issues: string[];
    constructor(message: string, issues?: string[], filePath?: string);
}
export declare function parseTomlString<T>(content: string, schema: z.ZodType<T>, filePath?: string): T;
export declare function parseTomlFile<T>(filePath: string, schema: z.ZodType<T>): Promise<T>;
/**
 * Lê os bytes exatos do arquivo resolvido uma única vez e valida o TOML em memória,
 * devolvendo também `bytes` e `realPath` para cálculo de revisão sem janela de TOCTOU.
 */
export declare function parseTomlFileWithBytes<T>(filePath: string, schema: z.ZodType<T>): Promise<{
    data: T;
    bytes: Buffer;
    realPath: string;
}>;
