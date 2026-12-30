import { z } from "zod";
import { RESERVED_TRANSITION_TARGETS } from "./verdict.js";
export const ComplexitySchema = z.enum(["simple", "standard", "complex"]);
export const GateModeSchema = z.enum(["none", "approval"]).default("none");
export const AgentIdSchema = z.string().regex(/^[a-z0-9-]+$/, "O ID do agente deve usar kebab-case");
export const RuntimeIdSchema = z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "O ID do runtime deve usar kebab-case (iniciando com letra ou número, até 64 caracteres)")
    .refine((id) => id !== "__proto__" && id !== "constructor" && id !== "prototype", "ID de runtime reservado");
export const WorkflowIdSchema = z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "O ID do workflow deve usar kebab-case (iniciando com letra ou número, até 64 caracteres)")
    .refine((id) => id !== "__proto__" &&
    id !== "constructor" &&
    id !== "prototype" &&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(id), "ID de workflow reservado");
export const ToolIdSchema = z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]*$/, "O ID da tool deve usar letras minúsculas, números, '-' ou '_'")
    .refine((id) => id !== "__proto__" && id !== "constructor" && id !== "prototype", "ID de tool reservado");
export const McpServerIdSchema = z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]*$/, "O ID do servidor MCP deve usar letras minúsculas, números, '-' ou '_'")
    .refine((id) => id !== "__proto__" && id !== "constructor" && id !== "prototype", "ID de servidor MCP reservado");
export const ArtifactKeySchema = z
    .string()
    .regex(/^[a-zA-Z0-9_-]+$/, "A chave do artefato deve usar apenas letras, números, '-' ou '_'")
    .refine((key) => key !== "__proto__", "Chave de artefato reservada");
export const VerdictFieldSchema = z
    .string()
    .trim()
    .regex(/^[A-Za-z][A-Za-z0-9_-]{0,31}$/, "verdict_field deve iniciar com letra e usar apenas letras, números, '-' ou '_' (até 32 caracteres)");
export const VerdictKeySchema = z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{0,31}$/, "As chaves de on devem usar letras minúsculas, números, '-' ou '_' (até 32 caracteres)")
    .refine((key) => key !== "__proto__" && key !== "constructor" && key !== "prototype", "Chave de veredito reservada");
export const ModelIdSchema = z.string().trim().regex(/^[^\s\p{Cc}=]+$/u, "ID de modelo inválido");
export const ReasoningEffortSchema = z.enum(["low", "medium", "high", "xhigh"], {
    error: "Nível de raciocínio inválido. Use low, medium, high ou xhigh.",
});
export const AgentDefinitionSchema = z.object({
    id: AgentIdSchema,
    name: z.string().min(1),
    role: z.string().min(1),
    description: z.string().min(1),
    model: ModelIdSchema.optional(),
    reasoning_effort: ReasoningEffortSchema.optional(),
    max_tool_turns: z.number().int().min(1).max(200).optional(),
    tools: z.array(z.string().min(1)).optional(),
    custom_tools: z.array(ToolIdSchema).default([]),
    mcp_servers: z.array(McpServerIdSchema).default([]),
    default_skills: z.array(z.string().min(1)).default([]),
    prompt: z.string().min(1),
});
export const ToolParameterSchema = z.object({
    type: z.enum(["string", "number", "boolean", "array", "object"]).default("string"),
    description: z.string().trim().min(1),
    required: z.boolean().default(false),
    enum: z.array(z.string().min(1)).min(1).optional(),
    items_type: z.enum(["string", "number", "boolean"]).optional(),
}).superRefine((param, ctx) => {
    if (param.enum && param.type !== "string") {
        ctx.addIssue({ code: "custom", path: ["enum"], message: "enum exige um parâmetro do tipo string." });
    }
    if (param.enum && new Set(param.enum).size !== param.enum.length) {
        ctx.addIssue({ code: "custom", path: ["enum"], message: "enum não aceita valores repetidos." });
    }
    if (param.items_type && param.type !== "array") {
        ctx.addIssue({ code: "custom", path: ["items_type"], message: "items_type exige um parâmetro do tipo array." });
    }
});
export const ToolDefinitionSchema = z
    .object({
    id: ToolIdSchema,
    title: z.string().trim().min(1).optional(),
    description: z.string().trim().min(1),
    command: z.array(z.string().min(1)).min(1).optional(),
    script: z.string().trim().min(1).optional(),
    args: z.array(z.string()).default([]),
    timeout_ms: z.number().int().positive().max(300_000).default(30_000),
    env: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "Nome de variável de ambiente inválido")).default([]),
    read_only: z.boolean().default(false),
    parameters: z.unknown().refine((value) => !value || typeof value !== "object" ||
        !["__proto__", "constructor", "prototype"].some((key) => Object.hasOwn(value, key)), "Nome de parâmetro reservado.").pipe(z.record(z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, "Nome de parâmetro inválido"), ToolParameterSchema))
        .default({}),
})
    .superRefine((tool, ctx) => {
    if (Boolean(tool.command) === Boolean(tool.script)) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["command"],
            message: `Tool "${tool.id}" deve informar exatamente um entre "command" ou "script".`,
        });
    }
    if (tool.command && !tool.command[0]?.trim()) {
        ctx.addIssue({ code: "custom", path: ["command"], message: "O executável não pode ser vazio." });
    }
});
export const WorkflowRoutingSchema = z.object({
    complexities: z.array(ComplexitySchema).min(1),
    keywords: z.array(z.string().min(1)).default([]),
    priority: z.number().int().default(0),
});
export const WorkflowArtifactsConfigSchema = z.object({
    dir: z.string().min(1).default(".devx/specs/{{run_slug}}"),
});
export const StageArtifactInputSchema = z.object({
    key: ArtifactKeySchema,
    as: ArtifactKeySchema.optional(),
    inject: z.enum(["inline", "path"]).default("inline"),
    required: z.boolean().default(true),
    label: z.string().min(1).optional(),
});
export const StageArtifactOutputSchema = z.object({
    key: ArtifactKeySchema,
    from: ArtifactKeySchema.optional(),
    path: z.string().min(1).optional(),
    mode: z.enum(["capture", "file"]).default("capture"),
    required: z.boolean().default(true),
    required_sections: z.array(z.string().trim().min(1)).default([]),
    description: z.string().min(1).optional(),
});
export const StageKindSchema = z.enum(["agent", "script", "workflow", "parallel"]).default("agent");
/** Allowlist estrita de ferramentas embutidas somente leitura aceitas em branches paralelos. */
export const READ_ONLY_BUILTIN_TOOLS = new Set(["view", "grep", "glob", "read_file", "list_dir"]);
export const ParallelBranchSchema = z
    .strictObject({
    id: z.string().min(1).regex(/^[a-z0-9-]+$/, "O ID do branch paralelo deve usar kebab-case"),
    title: z.string().min(1),
    description: z.string().optional(),
    agent: z.string().min(1),
    skills: z.array(z.string().min(1)).default([]),
    optional_skills: z.array(z.string().min(1)).default([]),
    prompt_template: z.string().min(1),
    inputs: z.array(StageArtifactInputSchema).default([]),
    outputs: z.array(StageArtifactOutputSchema).min(1, "Cada branch paralelo deve declarar uma saída com mode=\"capture\"."),
    model: ModelIdSchema.optional(),
    reasoning_effort: ReasoningEffortSchema.optional(),
    max_tool_turns: z.number().int().min(1).max(200).optional(),
    isolated: z.boolean({ error: "isolated deve ser true ou false." }).optional(),
})
    .superRefine((branch, ctx) => {
    branch.inputs.forEach((inp, idx) => {
        if (inp.as) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["inputs", idx, "as"],
                message: `O campo "as" em inputs não é aceito em branches paralelos ("${branch.id}").`,
            });
        }
    });
    if (branch.outputs.length > 1) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["outputs"],
            message: `Branch paralelo "${branch.id}" deve declarar exatamente uma saída com mode="capture".`,
        });
    }
    branch.outputs.forEach((out, idx) => {
        if (out.mode !== "capture") {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["outputs", idx, "mode"],
                message: `Branch paralelo "${branch.id}" só aceita saída com mode="capture" (somente leitura).`,
            });
        }
        if (out.from) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["outputs", idx, "from"],
                message: `O campo "from" em outputs não é aceito em branches paralelos ("${branch.id}").`,
            });
        }
    });
});
export const WorkflowGatePolicySchema = z.enum(["inherit", "skip"]).default("inherit");
export const EnvVarNameSchema = z
    .string()
    .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "Nome de variável de ambiente inválido");
function safeStringRecordSchema(keySchema, label) {
    return z
        .unknown()
        .refine((value) => !value ||
        typeof value !== "object" ||
        !["__proto__", "constructor", "prototype"].some((k) => Object.hasOwn(value, k)), `Chave reservada em ${label}.`)
        .pipe(z.record(keySchema, z.string()));
}
const McpServerBaseFields = {
    tools: z.array(z.string().trim().min(1)).optional(),
    timeout: z.number().int().positive().max(3_600_000).optional(),
    defer_tools: z.enum(["auto", "never"]).optional(),
};
export const McpStdioServerSchema = z.strictObject({
    type: z.enum(["stdio", "local"]).default("stdio"),
    command: z.string().trim().min(1, "command do servidor MCP não pode ser vazio"),
    args: z.array(z.string()).default([]),
    env: safeStringRecordSchema(EnvVarNameSchema, "env").default({}),
    working_directory: z.string().trim().min(1).optional(),
    ...McpServerBaseFields,
});
export const MCP_ENV_PLACEHOLDER = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
export function isValidMcpUrl(value) {
    return /^https?:\/\/[^/?#\\]/i.test(value) && !/[\s\\\p{Cc}]/u.test(value) &&
        !value.includes("${") && URL.canParse(value);
}
function isMcpUrlTemplate(value) {
    // A variável inicial pode representar o endereço inteiro, inclusive o protocolo.
    const sample = value.replace(/^\$\{[A-Za-z_][A-Za-z0-9_]*\}/, "https://example.org")
        .replace(/:\$\{[A-Za-z_][A-Za-z0-9_]*\}/g, ":1")
        .replace(MCP_ENV_PLACEHOLDER, "example");
    return isValidMcpUrl(sample);
}
export const McpHttpServerSchema = z.strictObject({
    type: z.enum(["http", "sse"]),
    url: z
        .string()
        .trim()
        .refine(isMcpUrlTemplate, "URL de servidor MCP inválida. Use http:// ou https://."),
    headers: safeStringRecordSchema(z.string().trim().min(1), "headers").default({}),
    ...McpServerBaseFields,
});
export const McpServerDefinitionSchema = z.union([McpHttpServerSchema, McpStdioServerSchema]);
export const McpServerFileSchema = z.union([
    McpHttpServerSchema.extend({ id: McpServerIdSchema.optional() }),
    McpStdioServerSchema.extend({ id: McpServerIdSchema.optional() }),
]);
export const StageHookSchema = z
    .object({
    name: z.string().trim().min(1),
    command: z.array(z.string().min(1)).min(1).optional(),
    script: z.string().trim().min(1).optional(),
    args: z.array(z.string()).default([]),
    timeout_ms: z.number().int().positive().max(3_600_000).optional(),
    env: z.array(EnvVarNameSchema).default([]),
})
    .superRefine((hook, ctx) => {
    if (Boolean(hook.command) === Boolean(hook.script)) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["command"],
            message: `Hook "${hook.name}" deve informar exatamente um entre "command" ou "script".`,
        });
    }
});
export const WorkflowStageSchema = z
    .object({
    id: z.string().min(1).regex(/^[a-z0-9-]+$/, "O ID da etapa deve usar kebab-case"),
    kind: StageKindSchema,
    title: z.string().min(1),
    description: z.string().optional(),
    workflow: WorkflowIdSchema.optional(),
    gates: WorkflowGatePolicySchema,
    for_each: ArtifactKeySchema.optional(),
    max_items: z.number().int().min(1).max(50).optional(),
    max_item_steps: z.number().int().min(1).max(20).optional(),
    branches: z.array(ParallelBranchSchema).default([]),
    concurrency: z.number().int().min(1).max(4).optional(),
    reuse_session: z.boolean({ error: "reuse_session deve ser true ou false." }).optional(),
    session_group: z.string().trim().min(1).regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/, "session_group deve ser um identificador não vazio.").optional(),
    read_only: z.boolean({ error: "read_only deve ser true ou false." }).optional(),
    agent: z.string().min(1).optional(),
    subagents: z.array(z.string().min(1)).default([]),
    skills: z.array(z.string().min(1)).default([]),
    optional_skills: z.array(z.string().min(1)).default([]),
    custom_tools: z.array(ToolIdSchema).default([]),
    mcp_servers: z.array(McpServerIdSchema).default([]),
    prompt_template: z.string().min(1).optional(),
    command: z.array(z.string().min(1)).min(1).optional(),
    script: z.string().trim().min(1).optional(),
    args: z.array(z.string()).default([]),
    timeout_ms: z.number().int().positive().max(3_600_000).optional(),
    env: z.array(EnvVarNameSchema).default([]),
    artifact_key: ArtifactKeySchema.optional(),
    inputs: z.array(StageArtifactInputSchema).default([]),
    outputs: z.array(StageArtifactOutputSchema).default([]),
    before: z.array(StageHookSchema).default([]),
    after: z.array(StageHookSchema).default([]),
    gate: GateModeSchema,
    gate_message: z.string().optional(),
    gate_allow_skip: z.boolean({ error: "gate_allow_skip deve ser true ou false." }).default(true),
    verdict_field: VerdictFieldSchema.optional(),
    verdict_from: ArtifactKeySchema.optional(),
    on: safeStringRecordSchema(VerdictKeySchema, "on").optional(),
    ask_user: z.boolean({ error: "ask_user deve ser true ou false." }).default(false),
    isolated: z.boolean({ error: "isolated deve ser true ou false." }).optional(),
    ask_user_mode: z.enum(["legacy", "elicitation"], { error: 'ask_user_mode deve ser "legacy" ou "elicitation".' }).optional(),
    optional: z.boolean({ error: "optional deve ser true ou false." }).default(false),
    optional_default: z.enum(["run", "skip"], { error: 'optional_default deve ser "run" ou "skip".' }).optional(),
    optional_message: z.string({ error: "optional_message deve ser texto." }).trim().min(1, "optional_message não pode ficar vazio.").optional(),
    max_attempts: z.number().int().min(1).max(10).default(2),
    on_fail: z.string().min(1).optional(),
    on_reject: z.string().min(1).optional(),
    when_complexity: z.array(ComplexitySchema).optional(),
    model: ModelIdSchema.optional(),
    reasoning_effort: ReasoningEffortSchema.optional(),
    max_tool_turns: z.number().int().min(1).max(200).optional(),
})
    .superRefine((stage, ctx) => {
    if (stage.session_group !== undefined && (stage.kind !== "agent" || stage.isolated || stage.reuse_session !== undefined)) {
        ctx.addIssue({ code: "custom", path: ["session_group"], message: 'session_group exige etapa agent sequencial, sem isolated=true nem reuse_session explícito.' });
    }
    if (stage.read_only !== undefined && stage.kind !== "agent") {
        ctx.addIssue({ code: "custom", path: ["read_only"], message: 'read_only só é aceito em etapas kind="agent".' });
    }
    for (const phase of ["before", "after"]) {
        const names = new Set();
        stage[phase].forEach(({ name }, index) => {
            if (names.has(name)) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: [phase, index, "name"],
                    message: `Hook ${phase} duplicado "${name}" na etapa "${stage.id}".`,
                });
            }
            names.add(name);
        });
    }
    if (!stage.optional && (stage.optional_default !== undefined || stage.optional_message !== undefined)) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [stage.optional_default !== undefined ? "optional_default" : "optional_message"],
            message: `Os campos "optional_default" e "optional_message" só são aceitos quando optional = true (etapa "${stage.id}").`,
        });
    }
    if (stage.on !== undefined) {
        const entries = Object.entries(stage.on);
        if (entries.length === 0) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["on"],
                message: `A tabela "on" da etapa "${stage.id}" deve declarar ao menos um veredito.`,
            });
        }
        for (const [verdictKey, target] of entries) {
            if (!target.trim()) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ["on", verdictKey],
                    message: `O destino do veredito "${verdictKey}" na etapa "${stage.id}" não pode ficar vazio.`,
                });
            }
        }
    }
    if (stage.verdict_field !== undefined && stage.on === undefined) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["verdict_field"],
            message: `O campo "verdict_field" só é aceito quando a tabela "on" está definida (etapa "${stage.id}").`,
        });
    }
    if (stage.verdict_from !== undefined && stage.kind !== "workflow") {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["verdict_from"],
            message: `O campo "verdict_from" só é aceito em etapas kind="workflow" (etapa "${stage.id}").`,
        });
    }
    if (stage.verdict_from !== undefined && stage.on === undefined) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["verdict_from"],
            message: `O campo "verdict_from" só é aceito quando a tabela "on" está definida (etapa "${stage.id}").`,
        });
    }
    const canOpenApprovalGate = stage.gate === "approval" || Boolean(stage.on && Object.values(stage.on).some((target) => target.trim() === "gate"));
    if (!stage.gate_allow_skip && !canOpenApprovalGate) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["gate_allow_skip"],
            message: `gate_allow_skip = false só é aceito quando gate = "approval" ou algum veredito em "on" aponta para "gate" (etapa "${stage.id}").`,
        });
    }
    if (stage.kind !== "agent" && stage.ask_user) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["ask_user"],
            message: `ask_user = true só é aceito em etapas kind="agent" (etapa "${stage.id}").`,
        });
    }
    if (stage.isolated !== undefined && stage.kind !== "agent" && stage.kind !== "parallel") {
        ctx.addIssue({ code: "custom", path: ["isolated"], message: 'isolated só é aceito em etapas kind="agent" ou kind="parallel".' });
    }
    if (stage.ask_user_mode !== undefined && (!stage.ask_user || stage.kind !== "agent")) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["ask_user_mode"],
            message: `ask_user_mode só é aceito quando ask_user = true em etapas kind="agent" (etapa "${stage.id}").`,
        });
    }
    if (stage.kind !== "agent" && stage.reuse_session) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["reuse_session"],
            message: `reuse_session = true só é aceito em etapas kind="agent" (etapa "${stage.id}").`,
        });
    }
    if (!stage.for_each && (stage.max_items !== undefined || stage.max_item_steps !== undefined)) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [stage.max_items !== undefined ? "max_items" : "max_item_steps"],
            message: `"max_items" e "max_item_steps" só são aceitos quando for_each está definido (etapa "${stage.id}").`,
        });
    }
    if (stage.kind !== "workflow" && stage.for_each) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["for_each"],
            message: `O campo "for_each" só é aceito em etapas kind="workflow" (etapa "${stage.id}").`,
        });
    }
    if (stage.kind !== "parallel" && (stage.branches.length > 0 || stage.concurrency !== undefined)) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [stage.branches.length > 0 ? "branches" : "concurrency"],
            message: `Os campos "branches" e "concurrency" só são aceitos em etapas kind="parallel" (etapa "${stage.id}").`,
        });
    }
    if (stage.kind === "parallel") {
        if (stage.before.length || stage.after.length) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Etapa paralela somente leitura não aceita hooks de shell." });
        }
        if (stage.on !== undefined || stage.verdict_field !== undefined) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: [stage.on !== undefined ? "on" : "verdict_field"],
                message: `Etapa paralela "${stage.id}" não suporta roteamento por veredito ("on" / "verdict_field"); agregue os pareceres na etapa seguinte.`,
            });
        }
        if (stage.branches.length < 2) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["branches"],
                message: `Etapa paralela "${stage.id}" exige ao menos 2 branches em [[stages.branches]].`,
            });
        }
        if (stage.workflow ||
            stage.gates === "skip" ||
            stage.agent ||
            stage.prompt_template ||
            stage.command ||
            stage.script ||
            stage.args.length > 0 ||
            stage.timeout_ms !== undefined ||
            stage.env.length > 0 ||
            stage.skills.length > 0 ||
            stage.optional_skills.length > 0 ||
            stage.subagents.length > 0 ||
            stage.custom_tools.length > 0 ||
            stage.mcp_servers.length > 0 ||
            stage.model ||
            stage.reasoning_effort ||
            stage.max_tool_turns !== undefined ||
            stage.artifact_key ||
            stage.inputs.length > 0 ||
            stage.outputs.length > 0) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["kind"],
                message: `Etapa paralela "${stage.id}" deve declarar agente, inputs, outputs e prompt apenas dentro de [[stages.branches]].`,
            });
        }
        const seenBranchIds = new Set();
        const seenOutputKeys = new Set();
        const seenOutputPaths = new Set();
        stage.branches.forEach((branch, bIdx) => {
            if (seenBranchIds.has(branch.id)) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ["branches", bIdx, "id"],
                    message: `ID de branch duplicado "${branch.id}" na etapa paralela "${stage.id}".`,
                });
            }
            seenBranchIds.add(branch.id);
            branch.outputs.forEach((out, oIdx) => {
                if (seenOutputKeys.has(out.key)) {
                    ctx.addIssue({
                        code: z.ZodIssueCode.custom,
                        path: ["branches", bIdx, "outputs", oIdx, "key"],
                        message: `Chave de saída duplicada "${out.key}" entre branches da etapa paralela "${stage.id}".`,
                    });
                }
                seenOutputKeys.add(out.key);
                const normPath = (out.path ?? `{{artifacts_dir}}/${out.key}.md`).trim().replace(/\\/g, "/");
                if (seenOutputPaths.has(normPath)) {
                    ctx.addIssue({
                        code: z.ZodIssueCode.custom,
                        path: ["branches", bIdx, "outputs", oIdx, "path"],
                        message: `Caminho de saída colidente "${normPath}" entre branches da etapa paralela "${stage.id}".`,
                    });
                }
                seenOutputPaths.add(normPath);
            });
        });
    }
    else if (stage.kind === "workflow") {
        if (stage.for_each !== undefined &&
            (stage.on !== undefined || stage.verdict_field !== undefined || stage.verdict_from !== undefined)) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: [stage.on !== undefined ? "on" : stage.verdict_field !== undefined ? "verdict_field" : "verdict_from"],
                message: `Etapa de sub-workflow "${stage.id}" com "for_each" não suporta roteamento por veredito ("on" / "verdict_field" / "verdict_from").`,
            });
        }
        if (stage.verdict_from !== undefined) {
            const verdictOut = stage.outputs.find((out) => out.key === stage.verdict_from);
            if (!verdictOut) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ["verdict_from"],
                    message: `Etapa de sub-workflow "${stage.id}": "verdict_from" ("${stage.verdict_from}") deve corresponder a uma chave declarada em [[stages.outputs]].`,
                });
            }
            else if (verdictOut.required === false) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ["verdict_from"],
                    message: `Etapa de sub-workflow "${stage.id}": o artefato "${stage.verdict_from}" usado em "verdict_from" não pode ter required = false.`,
                });
            }
        }
        if (!stage.workflow) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["workflow"],
                message: `Etapa de sub-workflow "${stage.id}" exige o campo "workflow".`,
            });
        }
        if (stage.agent ||
            stage.prompt_template ||
            stage.command ||
            stage.script ||
            stage.args.length > 0 ||
            stage.timeout_ms !== undefined ||
            stage.env.length > 0 ||
            stage.skills.length > 0 ||
            stage.optional_skills.length > 0 ||
            stage.subagents.length > 0 ||
            stage.custom_tools.length > 0 ||
            stage.mcp_servers.length > 0 ||
            stage.model ||
            stage.reasoning_effort ||
            stage.max_tool_turns !== undefined) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["kind"],
                message: `Etapa de sub-workflow "${stage.id}" não aceita campos de agente nem de script (agent, prompt_template, command, script, skills, tools, mcp_servers, model, max_tool_turns).`,
            });
        }
        if (stage.artifact_key) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["artifact_key"],
                message: `Etapa de sub-workflow "${stage.id}" deve exportar artefatos com outputs, sem artifact_key.`,
            });
        }
        const mappedInputTargets = new Set();
        stage.inputs.forEach((inp, idx) => {
            const targetKey = inp.as ?? inp.key;
            if (mappedInputTargets.has(targetKey)) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ["inputs", idx, inp.as ? "as" : "key"],
                    message: `Chave de entrada mapeada duplicada "${targetKey}" na etapa "${stage.id}".`,
                });
            }
            mappedInputTargets.add(targetKey);
        });
    }
    else {
        if (stage.gates === "skip") {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["gates"],
                message: `O campo "gates" só é aceito em etapas kind="workflow" (etapa "${stage.id}").`,
            });
        }
        if (stage.workflow) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["workflow"],
                message: `O campo "workflow" só é aceito em etapas com kind="workflow" (etapa "${stage.id}").`,
            });
        }
        stage.inputs.forEach((inp, idx) => {
            if (inp.as) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ["inputs", idx, "as"],
                    message: `O campo "as" em inputs só é aceito em etapas kind="workflow" (etapa "${stage.id}").`,
                });
            }
        });
        stage.outputs.forEach((out, idx) => {
            if (out.from) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ["outputs", idx, "from"],
                    message: `O campo "from" em outputs só é aceito em etapas kind="workflow" (etapa "${stage.id}").`,
                });
            }
        });
        if (stage.kind === "script") {
            if (Boolean(stage.command) === Boolean(stage.script)) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ["command"],
                    message: `Etapa de script "${stage.id}" deve informar exatamente um entre "command" ou "script".`,
                });
            }
            if (stage.skills.length > 0 ||
                stage.optional_skills.length > 0 ||
                stage.subagents.length > 0 ||
                stage.custom_tools.length > 0 ||
                stage.mcp_servers.length > 0) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ["kind"],
                    message: `Etapa de script "${stage.id}" não usa skills, custom_tools, mcp_servers nem subagentes.`,
                });
            }
            if (stage.model || stage.reasoning_effort || stage.max_tool_turns !== undefined) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ["kind"],
                    message: `Etapa de script "${stage.id}" não usa modelo, reasoning_effort ou max_tool_turns.`,
                });
            }
        }
        else {
            if (!stage.agent) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ["agent"],
                    message: `Etapa "${stage.id}" (kind="agent") exige o campo "agent".`,
                });
            }
            if (!stage.prompt_template) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ["prompt_template"],
                    message: `Etapa "${stage.id}" (kind="agent") exige o campo "prompt_template".`,
                });
            }
            if (stage.command || stage.script) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ["command"],
                    message: `Etapa "${stage.id}" (kind="agent") não aceita "command" nem "script"; use kind="script".`,
                });
            }
        }
    }
});
/** Legacy captures use artifact_key (or the agent stage ID) only without outputs. */
export function artifactProducers(stages, key) {
    return stages.filter((stage) => {
        if (stage.kind === "parallel") {
            return stage.branches.some((branch) => branch.outputs.some((output) => output.key === key));
        }
        return stage.outputs.length
            ? stage.outputs.some((output) => output.key === key)
            : (stage.artifact_key ?? (stage.kind === "agent" ? stage.id : undefined)) === key;
    });
}
export function missingProducerComplexity(producers, key, consumer) {
    const complexities = consumer.when_complexity?.length ? consumer.when_complexity : ComplexitySchema.options;
    return complexities.find((complexity) => !producers.some((stage) => !stage.optional &&
        (!stage.when_complexity?.length || stage.when_complexity.includes(complexity)) &&
        (stage.kind === "parallel"
            ? stage.branches.some((branch) => branch.outputs.some((output) => output.key === key && output.required))
            : !stage.outputs.length || stage.outputs.some((output) => output.key === key && output.required))));
}
function jumpLosesInput(stages, i, targetIdx, consumer, key) {
    // Follow all forward paths to this jump, then all paths from its target.
    // A path stops being unsafe as soon as a required producer executes.
    return ComplexitySchema.options.some((level) => {
        const applies = (item) => !item.when_complexity?.length || item.when_complexity.includes(level);
        if (!applies(stages[i]) || !applies(consumer))
            return false;
        const reachable = new Set([0]);
        for (const [idx, item] of stages.entries()) {
            if (!reachable.has(idx))
                continue;
            if (item === consumer)
                return true;
            if (idx > i && idx < targetIdx)
                continue;
            if (!applies(item)) {
                reachable.add(idx + 1);
                continue;
            }
            if ((!item.optional || idx === i) && artifactProducers([item], key).length &&
                (item.kind === "parallel"
                    ? item.branches.some((b) => b.outputs.some((o) => o.key === key && o.required))
                    : !item.outputs.length || item.outputs.some(o => o.key === key && o.required)))
                continue;
            if (idx === i) {
                reachable.add(targetIdx);
                continue;
            }
            if (item.optional || !item.on)
                reachable.add(idx + 1);
            for (const raw of Object.values(item.on ?? {})) {
                const dest = raw.trim();
                const next = dest === "next" || dest === "gate" ? idx + 1
                    : RESERVED_TRANSITION_TARGETS.has(dest) ? -1
                        : stages.findIndex(candidate => candidate.id === dest);
                if (next > idx && (idx > i || next <= i))
                    reachable.add(next);
            }
        }
        return false;
    });
}
export const BudgetConfigSchema = z.strictObject({
    max_ai_credits: z.number().finite().positive("max_ai_credits deve ser um número positivo.").optional(),
    max_calls: z.number().int().positive("max_calls deve ser um número inteiro positivo.").optional(),
});
export const WorkflowDefinitionSchema = z
    .object({
    id: WorkflowIdSchema,
    name: z.string().min(1),
    description: z.string().min(1),
    version: z.string().default("1.0"),
    default_reasoning_effort: ReasoningEffortSchema.optional(),
    default_model: ModelIdSchema.optional(),
    budget: BudgetConfigSchema.optional(),
    artifacts: WorkflowArtifactsConfigSchema.optional(),
    routing: WorkflowRoutingSchema.optional(),
    dependencies: safeStringRecordSchema(WorkflowIdSchema, "dependencies").default({}),
    stages: z.array(WorkflowStageSchema).min(1),
})
    .superRefine((workflow, ctx) => {
    const groupAgents = new Map();
    workflow.stages.forEach((stage, i) => {
        if (!stage.session_group)
            return;
        if (groupAgents.has(stage.session_group) && groupAgents.get(stage.session_group) !== stage.agent) {
            ctx.addIssue({ code: "custom", path: ["stages", i, "session_group"], message: 'session_group deve usar um único agente.' });
        }
        groupAgents.set(stage.session_group, stage.agent);
    });
    const stageIds = new Set();
    for (let i = 0; i < workflow.stages.length; i++) {
        const stage = workflow.stages[i];
        if (RESERVED_TRANSITION_TARGETS.has(stage.id)) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["stages", i, "id"],
                message: `ID de etapa reservado "${stage.id}". Escolha outro ID que não colida com os destinos de [stages.on] (next, gate, block, fail, complete).`,
            });
        }
        if (stageIds.has(stage.id)) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["stages", i, "id"],
                message: `ID de etapa duplicado "${stage.id}"`,
            });
        }
        stageIds.add(stage.id);
        const outputKeys = new Set();
        let captureCount = 0;
        for (let j = 0; j < stage.outputs.length; j++) {
            const output = stage.outputs[j];
            if (outputKeys.has(output.key)) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ["stages", i, "outputs", j, "key"],
                    message: `Chave de artefato de saída duplicada "${output.key}" na etapa "${stage.id}"`,
                });
            }
            outputKeys.add(output.key);
            if (stage.kind !== "workflow" && output.mode === "capture") {
                captureCount += 1;
                if (captureCount > 1) {
                    ctx.addIssue({
                        code: z.ZodIssueCode.custom,
                        path: ["stages", i, "outputs", j, "mode"],
                        message: `A etapa "${stage.id}" possui mais de uma saída com mode="capture"; use mode="file" para arquivos extras.`,
                    });
                }
            }
        }
    }
    for (let i = 0; i < workflow.stages.length; i++) {
        const stage = workflow.stages[i];
        const allRequiredInputs = [];
        for (let j = 0; j < stage.inputs.length; j++) {
            const inp = stage.inputs[j];
            if (inp.required) {
                allRequiredInputs.push({ key: inp.key, path: ["stages", i, "inputs", j, "required"] });
            }
        }
        if (stage.for_each) {
            allRequiredInputs.push({ key: stage.for_each, path: ["stages", i, "for_each"] });
        }
        if (stage.kind === "parallel") {
            stage.branches.forEach((branch, bIdx) => {
                branch.inputs.forEach((inp, j) => {
                    if (inp.required) {
                        allRequiredInputs.push({
                            key: inp.key,
                            path: ["stages", i, "branches", bIdx, "inputs", j, "required"],
                        });
                    }
                });
            });
        }
        for (const reqInp of allRequiredInputs) {
            const producers = artifactProducers(workflow.stages.slice(0, i), reqInp.key);
            const optional = producers.find((producer) => producer.optional);
            const missing = missingProducerComplexity(producers, reqInp.key, stage);
            if (optional && missing) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: reqInp.path,
                    message: `A entrada obrigatória "${reqInp.key}" da etapa "${stage.id}" depende da etapa opcional "${optional.id}" e não é garantida para a complexidade "${missing}". Defina required = false na entrada ou garanta a produção do artefato.`,
                });
            }
        }
        if (stage.on_fail && !stageIds.has(stage.on_fail)) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["stages", i, "on_fail"],
                message: `A etapa "${stage.id}" indica um destino on_fail desconhecido "${stage.on_fail}"`,
            });
        }
        if (stage.on_reject && !stageIds.has(stage.on_reject)) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["stages", i, "on_reject"],
                message: `A etapa "${stage.id}" indica um destino on_reject desconhecido "${stage.on_reject}"`,
            });
        }
        for (const field of ["on_fail", "on_reject"]) {
            const target = stage[field];
            if (!target)
                continue;
            const targetIdx = workflow.stages.findIndex(item => item.id === target);
            if (targetIdx <= i)
                continue;
            const blocked = workflow.stages.slice(i, targetIdx).find(item => !item.gate_allow_skip &&
                ComplexitySchema.options.some(level => (!stage.when_complexity?.length || stage.when_complexity.includes(level)) &&
                    (!item.when_complexity?.length || item.when_complexity.includes(level))));
            if (blocked)
                ctx.addIssue({
                    code: z.ZodIssueCode.custom, path: ["stages", i, field],
                    message: `O salto por ${field} não pode ignorar a aprovação obrigatória "${blocked.id}".`,
                });
        }
        if (stage.on) {
            for (const [verdictKey, rawTarget] of Object.entries(stage.on)) {
                const target = rawTarget.trim();
                if (RESERVED_TRANSITION_TARGETS.has(target))
                    continue;
                const targetIdx = workflow.stages.findIndex((candidate) => candidate.id === target);
                if (targetIdx === -1) {
                    ctx.addIssue({
                        code: z.ZodIssueCode.custom,
                        path: ["stages", i, "on", verdictKey],
                        message: `O veredito "${verdictKey}" da etapa "${stage.id}" indica destino desconhecido "${target}". Use "next", "gate", "block", "fail", "complete" ou o ID de uma etapa.`,
                    });
                    continue;
                }
                if (targetIdx > i + 1) {
                    const skippedStages = workflow.stages.slice(i + 1, targetIdx);
                    const skippedMandatoryGate = skippedStages.find((skipped) => !skipped.gate_allow_skip && ComplexitySchema.options.some((level) => (!stage.when_complexity?.length || stage.when_complexity.includes(level)) &&
                        (!skipped.when_complexity?.length || skipped.when_complexity.includes(level))));
                    if (skippedMandatoryGate) {
                        ctx.addIssue({
                            code: z.ZodIssueCode.custom,
                            path: ["stages", i, "on", verdictKey],
                            message: `O veredito "${verdictKey}" da etapa "${stage.id}" não pode saltar sobre a aprovação obrigatória "${skippedMandatoryGate.id}" (gate_allow_skip = false).`,
                        });
                    }
                    for (const consumer of workflow.stages.slice(targetIdx)) {
                        const consumerReqKeys = new Set();
                        for (const inp of consumer.inputs) {
                            if (inp.required)
                                consumerReqKeys.add(inp.key);
                        }
                        if (consumer.for_each)
                            consumerReqKeys.add(consumer.for_each);
                        if (consumer.kind === "parallel") {
                            for (const branch of consumer.branches) {
                                for (const inp of branch.inputs) {
                                    if (inp.required)
                                        consumerReqKeys.add(inp.key);
                                }
                            }
                        }
                        for (const reqKey of consumerReqKeys) {
                            if (!artifactProducers(skippedStages, reqKey).length)
                                continue;
                            const missing = jumpLosesInput(workflow.stages, i, targetIdx, consumer, reqKey);
                            if (missing) {
                                ctx.addIssue({
                                    code: z.ZodIssueCode.custom,
                                    path: ["stages", i, "on", verdictKey],
                                    message: `O salto do veredito "${verdictKey}" (${stage.id} -> ${target}) pula a produção da entrada obrigatória "${reqKey}" exigida pela etapa "${consumer.id}".`,
                                });
                            }
                        }
                    }
                }
            }
        }
    }
});
export const SkillMetadataSchema = z.object({
    name: z.string().regex(/^[^\x00-\x1f\x7f-\x9f\u2028\u2029]+$/, "Nome de skill inválido").trim().min(1).max(64),
    description: z.string().regex(/\S/),
    tags: z.array(z.string()).default([]),
    allowed_tools: z.array(z.string()).optional(),
    argument_hint: z.string().regex(/\S/).optional(),
    user_invocable: z.boolean().optional(),
    disable_model_invocation: z.boolean().optional(),
});
//# sourceMappingURL=schemas.js.map