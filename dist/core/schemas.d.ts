import { z } from "zod";
export declare const ComplexitySchema: z.ZodEnum<{
    simple: "simple";
    standard: "standard";
    complex: "complex";
}>;
export declare const GateModeSchema: z.ZodDefault<z.ZodEnum<{
    none: "none";
    approval: "approval";
}>>;
export declare const AgentIdSchema: z.ZodString;
export declare const RuntimeIdSchema: z.ZodString;
export declare const WorkflowIdSchema: z.ZodString;
export declare const ToolIdSchema: z.ZodString;
export declare const McpServerIdSchema: z.ZodString;
export declare const ArtifactKeySchema: z.ZodString;
export declare const VerdictFieldSchema: z.ZodString;
export declare const VerdictKeySchema: z.ZodString;
export declare const ModelIdSchema: z.ZodString;
export declare const ReasoningEffortSchema: z.ZodEnum<{
    low: "low";
    medium: "medium";
    high: "high";
    xhigh: "xhigh";
}>;
export type ReasoningEffort = z.infer<typeof ReasoningEffortSchema>;
export declare const AgentDefinitionSchema: z.ZodObject<{
    id: z.ZodString;
    name: z.ZodString;
    role: z.ZodString;
    description: z.ZodString;
    model: z.ZodOptional<z.ZodString>;
    reasoning_effort: z.ZodOptional<z.ZodEnum<{
        low: "low";
        medium: "medium";
        high: "high";
        xhigh: "xhigh";
    }>>;
    max_tool_turns: z.ZodOptional<z.ZodNumber>;
    tools: z.ZodOptional<z.ZodArray<z.ZodString>>;
    custom_tools: z.ZodDefault<z.ZodArray<z.ZodString>>;
    mcp_servers: z.ZodDefault<z.ZodArray<z.ZodString>>;
    default_skills: z.ZodDefault<z.ZodArray<z.ZodString>>;
    prompt: z.ZodString;
}, z.core.$strip>;
export type AgentDefinition = z.infer<typeof AgentDefinitionSchema>;
export declare const ToolParameterSchema: z.ZodObject<{
    type: z.ZodDefault<z.ZodEnum<{
        string: "string";
        number: "number";
        boolean: "boolean";
        object: "object";
        array: "array";
    }>>;
    description: z.ZodString;
    required: z.ZodDefault<z.ZodBoolean>;
    enum: z.ZodOptional<z.ZodArray<z.ZodString>>;
    items_type: z.ZodOptional<z.ZodEnum<{
        string: "string";
        number: "number";
        boolean: "boolean";
    }>>;
}, z.core.$strip>;
export type ToolParameterDefinition = z.infer<typeof ToolParameterSchema>;
export declare const ToolDefinitionSchema: z.ZodObject<{
    id: z.ZodString;
    title: z.ZodOptional<z.ZodString>;
    description: z.ZodString;
    command: z.ZodOptional<z.ZodArray<z.ZodString>>;
    script: z.ZodOptional<z.ZodString>;
    args: z.ZodDefault<z.ZodArray<z.ZodString>>;
    timeout_ms: z.ZodDefault<z.ZodNumber>;
    env: z.ZodDefault<z.ZodArray<z.ZodString>>;
    read_only: z.ZodDefault<z.ZodBoolean>;
    parameters: z.ZodDefault<z.ZodPipe<z.ZodUnknown, z.ZodRecord<z.ZodString, z.ZodObject<{
        type: z.ZodDefault<z.ZodEnum<{
            string: "string";
            number: "number";
            boolean: "boolean";
            object: "object";
            array: "array";
        }>>;
        description: z.ZodString;
        required: z.ZodDefault<z.ZodBoolean>;
        enum: z.ZodOptional<z.ZodArray<z.ZodString>>;
        items_type: z.ZodOptional<z.ZodEnum<{
            string: "string";
            number: "number";
            boolean: "boolean";
        }>>;
    }, z.core.$strip>>>>;
}, z.core.$strip>;
export type ToolDefinition = z.infer<typeof ToolDefinitionSchema>;
export declare const WorkflowRoutingSchema: z.ZodObject<{
    complexities: z.ZodArray<z.ZodEnum<{
        simple: "simple";
        standard: "standard";
        complex: "complex";
    }>>;
    keywords: z.ZodDefault<z.ZodArray<z.ZodString>>;
    priority: z.ZodDefault<z.ZodNumber>;
}, z.core.$strip>;
export declare const WorkflowArtifactsConfigSchema: z.ZodObject<{
    dir: z.ZodDefault<z.ZodString>;
}, z.core.$strip>;
export type WorkflowArtifactsConfig = z.infer<typeof WorkflowArtifactsConfigSchema>;
export declare const StageArtifactInputSchema: z.ZodObject<{
    key: z.ZodString;
    as: z.ZodOptional<z.ZodString>;
    inject: z.ZodDefault<z.ZodEnum<{
        path: "path";
        inline: "inline";
    }>>;
    required: z.ZodDefault<z.ZodBoolean>;
    label: z.ZodOptional<z.ZodString>;
}, z.core.$strip>;
export type StageArtifactInput = z.infer<typeof StageArtifactInputSchema>;
export declare const StageArtifactOutputSchema: z.ZodObject<{
    key: z.ZodString;
    from: z.ZodOptional<z.ZodString>;
    path: z.ZodOptional<z.ZodString>;
    mode: z.ZodDefault<z.ZodEnum<{
        file: "file";
        capture: "capture";
    }>>;
    required: z.ZodDefault<z.ZodBoolean>;
    required_sections: z.ZodDefault<z.ZodArray<z.ZodString>>;
    description: z.ZodOptional<z.ZodString>;
}, z.core.$strip>;
export type StageArtifactOutput = z.infer<typeof StageArtifactOutputSchema>;
export declare const StageKindSchema: z.ZodDefault<z.ZodEnum<{
    script: "script";
    agent: "agent";
    workflow: "workflow";
    parallel: "parallel";
}>>;
export type StageKind = z.infer<typeof StageKindSchema>;
/** Allowlist estrita de ferramentas embutidas somente leitura aceitas em branches paralelos. */
export declare const READ_ONLY_BUILTIN_TOOLS: Set<string>;
export declare const ParallelBranchSchema: z.ZodObject<{
    id: z.ZodString;
    title: z.ZodString;
    description: z.ZodOptional<z.ZodString>;
    agent: z.ZodString;
    skills: z.ZodDefault<z.ZodArray<z.ZodString>>;
    optional_skills: z.ZodDefault<z.ZodArray<z.ZodString>>;
    prompt_template: z.ZodString;
    inputs: z.ZodDefault<z.ZodArray<z.ZodObject<{
        key: z.ZodString;
        as: z.ZodOptional<z.ZodString>;
        inject: z.ZodDefault<z.ZodEnum<{
            path: "path";
            inline: "inline";
        }>>;
        required: z.ZodDefault<z.ZodBoolean>;
        label: z.ZodOptional<z.ZodString>;
    }, z.core.$strip>>>;
    outputs: z.ZodArray<z.ZodObject<{
        key: z.ZodString;
        from: z.ZodOptional<z.ZodString>;
        path: z.ZodOptional<z.ZodString>;
        mode: z.ZodDefault<z.ZodEnum<{
            file: "file";
            capture: "capture";
        }>>;
        required: z.ZodDefault<z.ZodBoolean>;
        required_sections: z.ZodDefault<z.ZodArray<z.ZodString>>;
        description: z.ZodOptional<z.ZodString>;
    }, z.core.$strip>>;
    model: z.ZodOptional<z.ZodString>;
    reasoning_effort: z.ZodOptional<z.ZodEnum<{
        low: "low";
        medium: "medium";
        high: "high";
        xhigh: "xhigh";
    }>>;
    max_tool_turns: z.ZodOptional<z.ZodNumber>;
    isolated: z.ZodOptional<z.ZodBoolean>;
}, z.core.$strict>;
export type ParallelBranchDefinition = z.infer<typeof ParallelBranchSchema>;
export declare const WorkflowGatePolicySchema: z.ZodDefault<z.ZodEnum<{
    inherit: "inherit";
    skip: "skip";
}>>;
export type WorkflowGatePolicy = z.infer<typeof WorkflowGatePolicySchema>;
export declare const EnvVarNameSchema: z.ZodString;
export declare const McpStdioServerSchema: z.ZodObject<{
    tools: z.ZodOptional<z.ZodArray<z.ZodString>>;
    timeout: z.ZodOptional<z.ZodNumber>;
    defer_tools: z.ZodOptional<z.ZodEnum<{
        never: "never";
        auto: "auto";
    }>>;
    type: z.ZodDefault<z.ZodEnum<{
        stdio: "stdio";
        local: "local";
    }>>;
    command: z.ZodString;
    args: z.ZodDefault<z.ZodArray<z.ZodString>>;
    env: z.ZodDefault<z.ZodPipe<z.ZodUnknown, z.ZodRecord<z.ZodString, z.ZodString>>>;
    working_directory: z.ZodOptional<z.ZodString>;
}, z.core.$strict>;
export type McpStdioServerDefinition = z.infer<typeof McpStdioServerSchema>;
export declare const MCP_ENV_PLACEHOLDER: RegExp;
export declare function isValidMcpUrl(value: string): boolean;
export declare const McpHttpServerSchema: z.ZodObject<{
    tools: z.ZodOptional<z.ZodArray<z.ZodString>>;
    timeout: z.ZodOptional<z.ZodNumber>;
    defer_tools: z.ZodOptional<z.ZodEnum<{
        never: "never";
        auto: "auto";
    }>>;
    type: z.ZodEnum<{
        http: "http";
        sse: "sse";
    }>;
    url: z.ZodString;
    headers: z.ZodDefault<z.ZodPipe<z.ZodUnknown, z.ZodRecord<z.ZodString, z.ZodString>>>;
}, z.core.$strict>;
export type McpHttpServerDefinition = z.infer<typeof McpHttpServerSchema>;
export declare const McpServerDefinitionSchema: z.ZodUnion<readonly [z.ZodObject<{
    tools: z.ZodOptional<z.ZodArray<z.ZodString>>;
    timeout: z.ZodOptional<z.ZodNumber>;
    defer_tools: z.ZodOptional<z.ZodEnum<{
        never: "never";
        auto: "auto";
    }>>;
    type: z.ZodEnum<{
        http: "http";
        sse: "sse";
    }>;
    url: z.ZodString;
    headers: z.ZodDefault<z.ZodPipe<z.ZodUnknown, z.ZodRecord<z.ZodString, z.ZodString>>>;
}, z.core.$strict>, z.ZodObject<{
    tools: z.ZodOptional<z.ZodArray<z.ZodString>>;
    timeout: z.ZodOptional<z.ZodNumber>;
    defer_tools: z.ZodOptional<z.ZodEnum<{
        never: "never";
        auto: "auto";
    }>>;
    type: z.ZodDefault<z.ZodEnum<{
        stdio: "stdio";
        local: "local";
    }>>;
    command: z.ZodString;
    args: z.ZodDefault<z.ZodArray<z.ZodString>>;
    env: z.ZodDefault<z.ZodPipe<z.ZodUnknown, z.ZodRecord<z.ZodString, z.ZodString>>>;
    working_directory: z.ZodOptional<z.ZodString>;
}, z.core.$strict>]>;
export type McpServerDefinition = z.infer<typeof McpServerDefinitionSchema>;
export declare const McpServerFileSchema: z.ZodUnion<readonly [z.ZodObject<{
    tools: z.ZodOptional<z.ZodArray<z.ZodString>>;
    timeout: z.ZodOptional<z.ZodNumber>;
    defer_tools: z.ZodOptional<z.ZodEnum<{
        never: "never";
        auto: "auto";
    }>>;
    type: z.ZodEnum<{
        http: "http";
        sse: "sse";
    }>;
    url: z.ZodString;
    headers: z.ZodDefault<z.ZodPipe<z.ZodUnknown, z.ZodRecord<z.ZodString, z.ZodString>>>;
    id: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    tools: z.ZodOptional<z.ZodArray<z.ZodString>>;
    timeout: z.ZodOptional<z.ZodNumber>;
    defer_tools: z.ZodOptional<z.ZodEnum<{
        never: "never";
        auto: "auto";
    }>>;
    type: z.ZodDefault<z.ZodEnum<{
        stdio: "stdio";
        local: "local";
    }>>;
    command: z.ZodString;
    args: z.ZodDefault<z.ZodArray<z.ZodString>>;
    env: z.ZodDefault<z.ZodPipe<z.ZodUnknown, z.ZodRecord<z.ZodString, z.ZodString>>>;
    working_directory: z.ZodOptional<z.ZodString>;
    id: z.ZodOptional<z.ZodString>;
}, z.core.$strict>]>;
export type McpServerFileDefinition = z.infer<typeof McpServerFileSchema>;
export declare const StageHookSchema: z.ZodObject<{
    name: z.ZodString;
    command: z.ZodOptional<z.ZodArray<z.ZodString>>;
    script: z.ZodOptional<z.ZodString>;
    args: z.ZodDefault<z.ZodArray<z.ZodString>>;
    timeout_ms: z.ZodOptional<z.ZodNumber>;
    env: z.ZodDefault<z.ZodArray<z.ZodString>>;
}, z.core.$strip>;
export type StageHookDefinition = z.infer<typeof StageHookSchema>;
export declare const WorkflowStageSchema: z.ZodObject<{
    id: z.ZodString;
    kind: z.ZodDefault<z.ZodEnum<{
        script: "script";
        agent: "agent";
        workflow: "workflow";
        parallel: "parallel";
    }>>;
    title: z.ZodString;
    description: z.ZodOptional<z.ZodString>;
    workflow: z.ZodOptional<z.ZodString>;
    gates: z.ZodDefault<z.ZodEnum<{
        inherit: "inherit";
        skip: "skip";
    }>>;
    for_each: z.ZodOptional<z.ZodString>;
    max_items: z.ZodOptional<z.ZodNumber>;
    max_item_steps: z.ZodOptional<z.ZodNumber>;
    branches: z.ZodDefault<z.ZodArray<z.ZodObject<{
        id: z.ZodString;
        title: z.ZodString;
        description: z.ZodOptional<z.ZodString>;
        agent: z.ZodString;
        skills: z.ZodDefault<z.ZodArray<z.ZodString>>;
        optional_skills: z.ZodDefault<z.ZodArray<z.ZodString>>;
        prompt_template: z.ZodString;
        inputs: z.ZodDefault<z.ZodArray<z.ZodObject<{
            key: z.ZodString;
            as: z.ZodOptional<z.ZodString>;
            inject: z.ZodDefault<z.ZodEnum<{
                path: "path";
                inline: "inline";
            }>>;
            required: z.ZodDefault<z.ZodBoolean>;
            label: z.ZodOptional<z.ZodString>;
        }, z.core.$strip>>>;
        outputs: z.ZodArray<z.ZodObject<{
            key: z.ZodString;
            from: z.ZodOptional<z.ZodString>;
            path: z.ZodOptional<z.ZodString>;
            mode: z.ZodDefault<z.ZodEnum<{
                file: "file";
                capture: "capture";
            }>>;
            required: z.ZodDefault<z.ZodBoolean>;
            required_sections: z.ZodDefault<z.ZodArray<z.ZodString>>;
            description: z.ZodOptional<z.ZodString>;
        }, z.core.$strip>>;
        model: z.ZodOptional<z.ZodString>;
        reasoning_effort: z.ZodOptional<z.ZodEnum<{
            low: "low";
            medium: "medium";
            high: "high";
            xhigh: "xhigh";
        }>>;
        max_tool_turns: z.ZodOptional<z.ZodNumber>;
        isolated: z.ZodOptional<z.ZodBoolean>;
    }, z.core.$strict>>>;
    concurrency: z.ZodOptional<z.ZodNumber>;
    reuse_session: z.ZodOptional<z.ZodBoolean>;
    session_group: z.ZodOptional<z.ZodString>;
    read_only: z.ZodOptional<z.ZodBoolean>;
    agent: z.ZodOptional<z.ZodString>;
    subagents: z.ZodDefault<z.ZodArray<z.ZodString>>;
    skills: z.ZodDefault<z.ZodArray<z.ZodString>>;
    optional_skills: z.ZodDefault<z.ZodArray<z.ZodString>>;
    custom_tools: z.ZodDefault<z.ZodArray<z.ZodString>>;
    mcp_servers: z.ZodDefault<z.ZodArray<z.ZodString>>;
    prompt_template: z.ZodOptional<z.ZodString>;
    command: z.ZodOptional<z.ZodArray<z.ZodString>>;
    script: z.ZodOptional<z.ZodString>;
    args: z.ZodDefault<z.ZodArray<z.ZodString>>;
    timeout_ms: z.ZodOptional<z.ZodNumber>;
    env: z.ZodDefault<z.ZodArray<z.ZodString>>;
    artifact_key: z.ZodOptional<z.ZodString>;
    inputs: z.ZodDefault<z.ZodArray<z.ZodObject<{
        key: z.ZodString;
        as: z.ZodOptional<z.ZodString>;
        inject: z.ZodDefault<z.ZodEnum<{
            path: "path";
            inline: "inline";
        }>>;
        required: z.ZodDefault<z.ZodBoolean>;
        label: z.ZodOptional<z.ZodString>;
    }, z.core.$strip>>>;
    outputs: z.ZodDefault<z.ZodArray<z.ZodObject<{
        key: z.ZodString;
        from: z.ZodOptional<z.ZodString>;
        path: z.ZodOptional<z.ZodString>;
        mode: z.ZodDefault<z.ZodEnum<{
            file: "file";
            capture: "capture";
        }>>;
        required: z.ZodDefault<z.ZodBoolean>;
        required_sections: z.ZodDefault<z.ZodArray<z.ZodString>>;
        description: z.ZodOptional<z.ZodString>;
    }, z.core.$strip>>>;
    before: z.ZodDefault<z.ZodArray<z.ZodObject<{
        name: z.ZodString;
        command: z.ZodOptional<z.ZodArray<z.ZodString>>;
        script: z.ZodOptional<z.ZodString>;
        args: z.ZodDefault<z.ZodArray<z.ZodString>>;
        timeout_ms: z.ZodOptional<z.ZodNumber>;
        env: z.ZodDefault<z.ZodArray<z.ZodString>>;
    }, z.core.$strip>>>;
    after: z.ZodDefault<z.ZodArray<z.ZodObject<{
        name: z.ZodString;
        command: z.ZodOptional<z.ZodArray<z.ZodString>>;
        script: z.ZodOptional<z.ZodString>;
        args: z.ZodDefault<z.ZodArray<z.ZodString>>;
        timeout_ms: z.ZodOptional<z.ZodNumber>;
        env: z.ZodDefault<z.ZodArray<z.ZodString>>;
    }, z.core.$strip>>>;
    gate: z.ZodDefault<z.ZodEnum<{
        none: "none";
        approval: "approval";
    }>>;
    gate_message: z.ZodOptional<z.ZodString>;
    gate_allow_skip: z.ZodDefault<z.ZodBoolean>;
    verdict_field: z.ZodOptional<z.ZodString>;
    verdict_from: z.ZodOptional<z.ZodString>;
    on: z.ZodOptional<z.ZodPipe<z.ZodUnknown, z.ZodRecord<z.ZodString, z.ZodString>>>;
    ask_user: z.ZodDefault<z.ZodBoolean>;
    isolated: z.ZodOptional<z.ZodBoolean>;
    ask_user_mode: z.ZodOptional<z.ZodEnum<{
        legacy: "legacy";
        elicitation: "elicitation";
    }>>;
    optional: z.ZodDefault<z.ZodBoolean>;
    optional_default: z.ZodOptional<z.ZodEnum<{
        skip: "skip";
        run: "run";
    }>>;
    optional_message: z.ZodOptional<z.ZodString>;
    max_attempts: z.ZodDefault<z.ZodNumber>;
    on_fail: z.ZodOptional<z.ZodString>;
    on_reject: z.ZodOptional<z.ZodString>;
    when_complexity: z.ZodOptional<z.ZodArray<z.ZodEnum<{
        simple: "simple";
        standard: "standard";
        complex: "complex";
    }>>>;
    model: z.ZodOptional<z.ZodString>;
    reasoning_effort: z.ZodOptional<z.ZodEnum<{
        low: "low";
        medium: "medium";
        high: "high";
        xhigh: "xhigh";
    }>>;
    max_tool_turns: z.ZodOptional<z.ZodNumber>;
}, z.core.$strip>;
export type WorkflowStageDefinition = z.infer<typeof WorkflowStageSchema>;
/** Legacy captures use artifact_key (or the agent stage ID) only without outputs. */
export declare function artifactProducers(stages: WorkflowStageDefinition[], key: string): {
    id: string;
    kind: "script" | "agent" | "workflow" | "parallel";
    title: string;
    gates: "inherit" | "skip";
    branches: {
        id: string;
        title: string;
        agent: string;
        skills: string[];
        optional_skills: string[];
        prompt_template: string;
        inputs: {
            key: string;
            inject: "path" | "inline";
            required: boolean;
            as?: string | undefined;
            label?: string | undefined;
        }[];
        outputs: {
            key: string;
            mode: "file" | "capture";
            required: boolean;
            required_sections: string[];
            from?: string | undefined;
            path?: string | undefined;
            description?: string | undefined;
        }[];
        description?: string | undefined;
        model?: string | undefined;
        reasoning_effort?: "low" | "medium" | "high" | "xhigh" | undefined;
        max_tool_turns?: number | undefined;
        isolated?: boolean | undefined;
    }[];
    subagents: string[];
    skills: string[];
    optional_skills: string[];
    custom_tools: string[];
    mcp_servers: string[];
    args: string[];
    env: string[];
    inputs: {
        key: string;
        inject: "path" | "inline";
        required: boolean;
        as?: string | undefined;
        label?: string | undefined;
    }[];
    outputs: {
        key: string;
        mode: "file" | "capture";
        required: boolean;
        required_sections: string[];
        from?: string | undefined;
        path?: string | undefined;
        description?: string | undefined;
    }[];
    before: {
        name: string;
        args: string[];
        env: string[];
        command?: string[] | undefined;
        script?: string | undefined;
        timeout_ms?: number | undefined;
    }[];
    after: {
        name: string;
        args: string[];
        env: string[];
        command?: string[] | undefined;
        script?: string | undefined;
        timeout_ms?: number | undefined;
    }[];
    gate: "none" | "approval";
    gate_allow_skip: boolean;
    ask_user: boolean;
    optional: boolean;
    max_attempts: number;
    description?: string | undefined;
    workflow?: string | undefined;
    for_each?: string | undefined;
    max_items?: number | undefined;
    max_item_steps?: number | undefined;
    concurrency?: number | undefined;
    reuse_session?: boolean | undefined;
    session_group?: string | undefined;
    read_only?: boolean | undefined;
    agent?: string | undefined;
    prompt_template?: string | undefined;
    command?: string[] | undefined;
    script?: string | undefined;
    timeout_ms?: number | undefined;
    artifact_key?: string | undefined;
    gate_message?: string | undefined;
    verdict_field?: string | undefined;
    verdict_from?: string | undefined;
    on?: Record<string, string> | undefined;
    isolated?: boolean | undefined;
    ask_user_mode?: "legacy" | "elicitation" | undefined;
    optional_default?: "skip" | "run" | undefined;
    optional_message?: string | undefined;
    on_fail?: string | undefined;
    on_reject?: string | undefined;
    when_complexity?: ("simple" | "standard" | "complex")[] | undefined;
    model?: string | undefined;
    reasoning_effort?: "low" | "medium" | "high" | "xhigh" | undefined;
    max_tool_turns?: number | undefined;
}[];
export declare function missingProducerComplexity(producers: WorkflowStageDefinition[], key: string, consumer: WorkflowStageDefinition): "simple" | "standard" | "complex" | undefined;
export declare const BudgetConfigSchema: z.ZodObject<{
    max_ai_credits: z.ZodOptional<z.ZodNumber>;
    max_calls: z.ZodOptional<z.ZodNumber>;
}, z.core.$strict>;
export type BudgetConfig = z.infer<typeof BudgetConfigSchema>;
export declare const WorkflowDefinitionSchema: z.ZodObject<{
    id: z.ZodString;
    name: z.ZodString;
    description: z.ZodString;
    version: z.ZodDefault<z.ZodString>;
    default_reasoning_effort: z.ZodOptional<z.ZodEnum<{
        low: "low";
        medium: "medium";
        high: "high";
        xhigh: "xhigh";
    }>>;
    default_model: z.ZodOptional<z.ZodString>;
    budget: z.ZodOptional<z.ZodObject<{
        max_ai_credits: z.ZodOptional<z.ZodNumber>;
        max_calls: z.ZodOptional<z.ZodNumber>;
    }, z.core.$strict>>;
    artifacts: z.ZodOptional<z.ZodObject<{
        dir: z.ZodDefault<z.ZodString>;
    }, z.core.$strip>>;
    routing: z.ZodOptional<z.ZodObject<{
        complexities: z.ZodArray<z.ZodEnum<{
            simple: "simple";
            standard: "standard";
            complex: "complex";
        }>>;
        keywords: z.ZodDefault<z.ZodArray<z.ZodString>>;
        priority: z.ZodDefault<z.ZodNumber>;
    }, z.core.$strip>>;
    dependencies: z.ZodDefault<z.ZodPipe<z.ZodUnknown, z.ZodRecord<z.ZodString, z.ZodString>>>;
    stages: z.ZodArray<z.ZodObject<{
        id: z.ZodString;
        kind: z.ZodDefault<z.ZodEnum<{
            script: "script";
            agent: "agent";
            workflow: "workflow";
            parallel: "parallel";
        }>>;
        title: z.ZodString;
        description: z.ZodOptional<z.ZodString>;
        workflow: z.ZodOptional<z.ZodString>;
        gates: z.ZodDefault<z.ZodEnum<{
            inherit: "inherit";
            skip: "skip";
        }>>;
        for_each: z.ZodOptional<z.ZodString>;
        max_items: z.ZodOptional<z.ZodNumber>;
        max_item_steps: z.ZodOptional<z.ZodNumber>;
        branches: z.ZodDefault<z.ZodArray<z.ZodObject<{
            id: z.ZodString;
            title: z.ZodString;
            description: z.ZodOptional<z.ZodString>;
            agent: z.ZodString;
            skills: z.ZodDefault<z.ZodArray<z.ZodString>>;
            optional_skills: z.ZodDefault<z.ZodArray<z.ZodString>>;
            prompt_template: z.ZodString;
            inputs: z.ZodDefault<z.ZodArray<z.ZodObject<{
                key: z.ZodString;
                as: z.ZodOptional<z.ZodString>;
                inject: z.ZodDefault<z.ZodEnum<{
                    path: "path";
                    inline: "inline";
                }>>;
                required: z.ZodDefault<z.ZodBoolean>;
                label: z.ZodOptional<z.ZodString>;
            }, z.core.$strip>>>;
            outputs: z.ZodArray<z.ZodObject<{
                key: z.ZodString;
                from: z.ZodOptional<z.ZodString>;
                path: z.ZodOptional<z.ZodString>;
                mode: z.ZodDefault<z.ZodEnum<{
                    file: "file";
                    capture: "capture";
                }>>;
                required: z.ZodDefault<z.ZodBoolean>;
                required_sections: z.ZodDefault<z.ZodArray<z.ZodString>>;
                description: z.ZodOptional<z.ZodString>;
            }, z.core.$strip>>;
            model: z.ZodOptional<z.ZodString>;
            reasoning_effort: z.ZodOptional<z.ZodEnum<{
                low: "low";
                medium: "medium";
                high: "high";
                xhigh: "xhigh";
            }>>;
            max_tool_turns: z.ZodOptional<z.ZodNumber>;
            isolated: z.ZodOptional<z.ZodBoolean>;
        }, z.core.$strict>>>;
        concurrency: z.ZodOptional<z.ZodNumber>;
        reuse_session: z.ZodOptional<z.ZodBoolean>;
        session_group: z.ZodOptional<z.ZodString>;
        read_only: z.ZodOptional<z.ZodBoolean>;
        agent: z.ZodOptional<z.ZodString>;
        subagents: z.ZodDefault<z.ZodArray<z.ZodString>>;
        skills: z.ZodDefault<z.ZodArray<z.ZodString>>;
        optional_skills: z.ZodDefault<z.ZodArray<z.ZodString>>;
        custom_tools: z.ZodDefault<z.ZodArray<z.ZodString>>;
        mcp_servers: z.ZodDefault<z.ZodArray<z.ZodString>>;
        prompt_template: z.ZodOptional<z.ZodString>;
        command: z.ZodOptional<z.ZodArray<z.ZodString>>;
        script: z.ZodOptional<z.ZodString>;
        args: z.ZodDefault<z.ZodArray<z.ZodString>>;
        timeout_ms: z.ZodOptional<z.ZodNumber>;
        env: z.ZodDefault<z.ZodArray<z.ZodString>>;
        artifact_key: z.ZodOptional<z.ZodString>;
        inputs: z.ZodDefault<z.ZodArray<z.ZodObject<{
            key: z.ZodString;
            as: z.ZodOptional<z.ZodString>;
            inject: z.ZodDefault<z.ZodEnum<{
                path: "path";
                inline: "inline";
            }>>;
            required: z.ZodDefault<z.ZodBoolean>;
            label: z.ZodOptional<z.ZodString>;
        }, z.core.$strip>>>;
        outputs: z.ZodDefault<z.ZodArray<z.ZodObject<{
            key: z.ZodString;
            from: z.ZodOptional<z.ZodString>;
            path: z.ZodOptional<z.ZodString>;
            mode: z.ZodDefault<z.ZodEnum<{
                file: "file";
                capture: "capture";
            }>>;
            required: z.ZodDefault<z.ZodBoolean>;
            required_sections: z.ZodDefault<z.ZodArray<z.ZodString>>;
            description: z.ZodOptional<z.ZodString>;
        }, z.core.$strip>>>;
        before: z.ZodDefault<z.ZodArray<z.ZodObject<{
            name: z.ZodString;
            command: z.ZodOptional<z.ZodArray<z.ZodString>>;
            script: z.ZodOptional<z.ZodString>;
            args: z.ZodDefault<z.ZodArray<z.ZodString>>;
            timeout_ms: z.ZodOptional<z.ZodNumber>;
            env: z.ZodDefault<z.ZodArray<z.ZodString>>;
        }, z.core.$strip>>>;
        after: z.ZodDefault<z.ZodArray<z.ZodObject<{
            name: z.ZodString;
            command: z.ZodOptional<z.ZodArray<z.ZodString>>;
            script: z.ZodOptional<z.ZodString>;
            args: z.ZodDefault<z.ZodArray<z.ZodString>>;
            timeout_ms: z.ZodOptional<z.ZodNumber>;
            env: z.ZodDefault<z.ZodArray<z.ZodString>>;
        }, z.core.$strip>>>;
        gate: z.ZodDefault<z.ZodEnum<{
            none: "none";
            approval: "approval";
        }>>;
        gate_message: z.ZodOptional<z.ZodString>;
        gate_allow_skip: z.ZodDefault<z.ZodBoolean>;
        verdict_field: z.ZodOptional<z.ZodString>;
        verdict_from: z.ZodOptional<z.ZodString>;
        on: z.ZodOptional<z.ZodPipe<z.ZodUnknown, z.ZodRecord<z.ZodString, z.ZodString>>>;
        ask_user: z.ZodDefault<z.ZodBoolean>;
        isolated: z.ZodOptional<z.ZodBoolean>;
        ask_user_mode: z.ZodOptional<z.ZodEnum<{
            legacy: "legacy";
            elicitation: "elicitation";
        }>>;
        optional: z.ZodDefault<z.ZodBoolean>;
        optional_default: z.ZodOptional<z.ZodEnum<{
            skip: "skip";
            run: "run";
        }>>;
        optional_message: z.ZodOptional<z.ZodString>;
        max_attempts: z.ZodDefault<z.ZodNumber>;
        on_fail: z.ZodOptional<z.ZodString>;
        on_reject: z.ZodOptional<z.ZodString>;
        when_complexity: z.ZodOptional<z.ZodArray<z.ZodEnum<{
            simple: "simple";
            standard: "standard";
            complex: "complex";
        }>>>;
        model: z.ZodOptional<z.ZodString>;
        reasoning_effort: z.ZodOptional<z.ZodEnum<{
            low: "low";
            medium: "medium";
            high: "high";
            xhigh: "xhigh";
        }>>;
        max_tool_turns: z.ZodOptional<z.ZodNumber>;
    }, z.core.$strip>>;
}, z.core.$strip>;
export type WorkflowDefinition = z.infer<typeof WorkflowDefinitionSchema>;
export declare const SkillMetadataSchema: z.ZodObject<{
    name: z.ZodString;
    description: z.ZodString;
    tags: z.ZodDefault<z.ZodArray<z.ZodString>>;
    allowed_tools: z.ZodOptional<z.ZodArray<z.ZodString>>;
    argument_hint: z.ZodOptional<z.ZodString>;
    user_invocable: z.ZodOptional<z.ZodBoolean>;
    disable_model_invocation: z.ZodOptional<z.ZodBoolean>;
}, z.core.$strip>;
export type SkillMetadata = z.infer<typeof SkillMetadataSchema>;
export interface LoadedSkill {
    metadata: SkillMetadata;
    body: string;
    rawContent: string;
    directory: string;
    filePath: string;
}
