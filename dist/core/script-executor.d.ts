export interface ScriptExecutionRequest {
    /** Lookup label for mock/logging (e.g. "stage:ci-check", "hook:after:validate", "tool:jira"). */
    label?: string;
    /** Direct argv command (e.g. ["node", "scripts/check.mjs"]). Mutually exclusive with `script`. */
    command?: string[];
    /** Relative script file path (e.g. "scripts/check.mjs"). Mutually exclusive with `command`. */
    script?: string;
    /**
     * Internal root directory for resolving `script` (e.g. an installed workflow folder).
     * Defaults to `workingDirectory`. Process `cwd` always remains `workingDirectory`.
     */
    scriptRoot?: string;
    /** Optional extra arguments appended to `script` or `command`. */
    args?: string[];
    workingDirectory: string;
    stdin?: string;
    timeoutMs?: number;
    maxOutputBytes?: number;
    /** Explicit allowlist of process.env variable names to inherit. */
    allowEnv?: string[];
    /** Additional safe key/value environment variables (e.g. DEVX_*). */
    extraEnv?: Record<string, string>;
    /** Seções de captura usadas pelo executor simulado para preservar o contrato em --mock. */
    captureSections?: readonly string[];
    /** Marcadores do chamador apenas para respostas simuladas padrão. */
    mockParentVerdicts?: readonly string[];
    /** Veredito simulado emitido pelo executor mock quando a etapa usa [stages.on]. */
    verdictSpec?: {
        field: string;
        defaultValue: string;
    };
    signal?: AbortSignal;
}
export interface ScriptExecutionResult {
    exitCode: number | null;
    stdout: string;
    stderr: string;
    durationMs: number;
    timedOut: boolean;
    aborted: boolean;
    truncated?: boolean;
    error?: string;
}
export interface ScriptExecutor {
    readonly name: string;
    execute(request: ScriptExecutionRequest): Promise<ScriptExecutionResult>;
}
export declare function buildSanitizedEnv(allowEnv?: string[], extraEnv?: Record<string, string>, sourceEnv?: NodeJS.ProcessEnv): Record<string, string>;
export declare function resolveScriptInvocation(request: Pick<ScriptExecutionRequest, "command" | "script" | "scriptRoot" | "args" | "workingDirectory">): Promise<{
    bin: string;
    argv: string[];
    displayCommand: string;
}>;
export declare class LocalScriptExecutor implements ScriptExecutor {
    readonly name = "local-script";
    execute(request: ScriptExecutionRequest): Promise<ScriptExecutionResult>;
}
export type MockScriptHandler = Partial<ScriptExecutionResult> | ((request: ScriptExecutionRequest) => Partial<ScriptExecutionResult> | Promise<Partial<ScriptExecutionResult>>);
export declare class MockScriptExecutor implements ScriptExecutor {
    readonly name = "mock-script";
    readonly calls: ScriptExecutionRequest[];
    private readonly handlers;
    constructor(handlers?: Record<string, MockScriptHandler>);
    /** Indica se quem criou o executor definiu respostas. Sem elas, todo script simulado termina com sucesso. */
    get hasHandlers(): boolean;
    execute(request: ScriptExecutionRequest): Promise<ScriptExecutionResult>;
}
export declare class BlockedScriptExecutor implements ScriptExecutor {
    readonly name = "blocked-script";
    private readonly reason;
    constructor(reason?: string);
    execute(_request: ScriptExecutionRequest): Promise<ScriptExecutionResult>;
}
