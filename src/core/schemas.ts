import { z } from "zod";

export const ComplexitySchema = z.enum(["simple", "standard", "complex"]);

export const GateModeSchema = z.enum(["none", "approval"]).default("none");

export const AgentIdSchema = z.string().regex(/^[a-z0-9-]+$/, "O ID do agente deve usar kebab-case");
export const WorkflowIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "O ID do workflow deve usar kebab-case (iniciando com letra ou número, até 64 caracteres)")
  .refine(
    (id) =>
      id !== "__proto__" &&
      id !== "constructor" &&
      id !== "prototype" &&
      !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(id),
    "ID de workflow reservado",
  );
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
export const ModelIdSchema = z.string().trim().regex(/^[^\s\p{Cc}=]+$/u, "ID de modelo inválido");

export const ReasoningEffortSchema = z.enum(["low", "medium", "high", "xhigh"], {
  error: "Nível de raciocínio inválido. Use low, medium, high ou xhigh.",
});
export type ReasoningEffort = z.infer<typeof ReasoningEffortSchema>;

export const AgentDefinitionSchema = z.object({
  id: AgentIdSchema,
  name: z.string().min(1),
  role: z.string().min(1),
  description: z.string().min(1),
  model: ModelIdSchema.optional(),
  reasoning_effort: ReasoningEffortSchema.optional(),
  max_tool_turns: z.number().int().positive().optional(),
  tools: z.array(z.string().min(1)).optional(),
  custom_tools: z.array(ToolIdSchema).default([]),
  mcp_servers: z.array(McpServerIdSchema).default([]),
  default_skills: z.array(z.string().min(1)).default([]),
  prompt: z.string().min(1),
});

export type AgentDefinition = z.infer<typeof AgentDefinitionSchema>;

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

export type ToolParameterDefinition = z.infer<typeof ToolParameterSchema>;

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
    parameters: z.unknown().refine(
      (value) => !value || typeof value !== "object" ||
        !["__proto__", "constructor", "prototype"].some((key) => Object.hasOwn(value, key)),
      "Nome de parâmetro reservado.",
    ).pipe(z.record(z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, "Nome de parâmetro inválido"), ToolParameterSchema))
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

export type ToolDefinition = z.infer<typeof ToolDefinitionSchema>;

export const WorkflowRoutingSchema = z.object({
  complexities: z.array(ComplexitySchema).min(1),
  keywords: z.array(z.string().min(1)).default([]),
  priority: z.number().int().default(0),
});

export const WorkflowArtifactsConfigSchema = z.object({
  dir: z.string().min(1).default(".devx/specs/{{run_slug}}"),
});

export type WorkflowArtifactsConfig = z.infer<typeof WorkflowArtifactsConfigSchema>;

export const StageArtifactInputSchema = z.object({
  key: ArtifactKeySchema,
  as: ArtifactKeySchema.optional(),
  inject: z.enum(["inline", "path"]).default("inline"),
  required: z.boolean().default(true),
  label: z.string().min(1).optional(),
});

export type StageArtifactInput = z.infer<typeof StageArtifactInputSchema>;

export const StageArtifactOutputSchema = z.object({
  key: ArtifactKeySchema,
  from: ArtifactKeySchema.optional(),
  path: z.string().min(1).optional(),
  mode: z.enum(["capture", "file"]).default("capture"),
  required: z.boolean().default(true),
  required_sections: z.array(z.string().trim().min(1)).default([]),
  description: z.string().min(1).optional(),
});

export type StageArtifactOutput = z.infer<typeof StageArtifactOutputSchema>;

export const StageKindSchema = z.enum(["agent", "script", "workflow"]).default("agent");
export type StageKind = z.infer<typeof StageKindSchema>;

export const WorkflowGatePolicySchema = z.enum(["inherit", "skip"]).default("inherit");
export type WorkflowGatePolicy = z.infer<typeof WorkflowGatePolicySchema>;

export const EnvVarNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "Nome de variável de ambiente inválido");

function safeStringRecordSchema(keySchema: z.ZodString, label: string) {
  return z
    .unknown()
    .refine(
      (value) =>
        !value ||
        typeof value !== "object" ||
        !["__proto__", "constructor", "prototype"].some((k) => Object.hasOwn(value, k)),
      `Chave reservada em ${label}.`,
    )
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

export type McpStdioServerDefinition = z.infer<typeof McpStdioServerSchema>;

export const MCP_ENV_PLACEHOLDER = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

export function isValidMcpUrl(value: string): boolean {
  return /^https?:\/\/[^/?#\\]/i.test(value) && !/[\s\\\p{Cc}]/u.test(value) &&
    !value.includes("${") && URL.canParse(value);
}

function isMcpUrlTemplate(value: string): boolean {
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

export type McpHttpServerDefinition = z.infer<typeof McpHttpServerSchema>;

export const McpServerDefinitionSchema = z.union([McpHttpServerSchema, McpStdioServerSchema]);

export type McpServerDefinition = z.infer<typeof McpServerDefinitionSchema>;

export const McpServerFileSchema = z.union([
  McpHttpServerSchema.extend({ id: McpServerIdSchema.optional() }),
  McpStdioServerSchema.extend({ id: McpServerIdSchema.optional() }),
]);

export type McpServerFileDefinition = z.infer<typeof McpServerFileSchema>;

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

export type StageHookDefinition = z.infer<typeof StageHookSchema>;

export const WorkflowStageSchema = z
  .object({
    id: z.string().min(1).regex(/^[a-z0-9-]+$/, "O ID da etapa deve usar kebab-case"),
    kind: StageKindSchema,
    title: z.string().min(1),
    description: z.string().optional(),
    workflow: WorkflowIdSchema.optional(),
    gates: WorkflowGatePolicySchema,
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
    optional: z.boolean({ error: "optional deve ser true ou false." }).default(false),
    optional_default: z.enum(["run", "skip"], { error: 'optional_default deve ser "run" ou "skip".' }).optional(),
    optional_message: z.string({ error: "optional_message deve ser texto." }).trim().min(1, "optional_message não pode ficar vazio.").optional(),
    max_attempts: z.number().int().min(1).max(10).default(2),
    on_fail: z.string().min(1).optional(),
    on_reject: z.string().min(1).optional(),
    when_complexity: z.array(ComplexitySchema).optional(),
    model: ModelIdSchema.optional(),
    reasoning_effort: ReasoningEffortSchema.optional(),
  })
  .superRefine((stage, ctx) => {
    for (const phase of ["before", "after"] as const) {
      const names = new Set<string>();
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
    if (stage.kind === "workflow") {
      if (!stage.workflow) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["workflow"],
          message: `Etapa de sub-workflow "${stage.id}" exige o campo "workflow".`,
        });
      }
      if (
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
        stage.reasoning_effort
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["kind"],
          message: `Etapa de sub-workflow "${stage.id}" não aceita campos de agente nem de script (agent, prompt_template, command, script, skills, tools, mcp_servers, model).`,
        });
      }
      if (stage.artifact_key) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["artifact_key"],
          message: `Etapa de sub-workflow "${stage.id}" deve exportar artefatos com outputs, sem artifact_key.`,
        });
      }
      const mappedInputTargets = new Set<string>();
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
    } else {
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
        if (
          stage.skills.length > 0 ||
          stage.optional_skills.length > 0 ||
          stage.subagents.length > 0 ||
          stage.custom_tools.length > 0 ||
          stage.mcp_servers.length > 0
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["kind"],
            message: `Etapa de script "${stage.id}" não usa skills, custom_tools, mcp_servers nem subagentes.`,
          });
        }
        if (stage.model || stage.reasoning_effort) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["kind"],
            message: `Etapa de script "${stage.id}" não usa modelo ou reasoning_effort.`,
          });
        }
      } else {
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

export type WorkflowStageDefinition = z.infer<typeof WorkflowStageSchema>;

/** Legacy captures use artifact_key (or the agent stage ID) only without outputs. */
export function artifactProducers(stages: WorkflowStageDefinition[], key: string) {
  return stages.filter((stage) => stage.outputs.length
    ? stage.outputs.some((output) => output.key === key)
    : (stage.artifact_key ?? (stage.kind === "agent" ? stage.id : undefined)) === key);
}

export function missingProducerComplexity(
  producers: WorkflowStageDefinition[], key: string, consumer: WorkflowStageDefinition,
) {
  const complexities = consumer.when_complexity?.length ? consumer.when_complexity : ComplexitySchema.options;
  return complexities.find((complexity) => !producers.some((stage) =>
    !stage.optional &&
    (!stage.when_complexity?.length || stage.when_complexity.includes(complexity)) &&
    (!stage.outputs.length || stage.outputs.some((output) => output.key === key && output.required)),
  ));
}

export const WorkflowDefinitionSchema = z
  .object({
    id: WorkflowIdSchema,
    name: z.string().min(1),
    description: z.string().min(1),
    version: z.string().default("1.0"),
    default_reasoning_effort: ReasoningEffortSchema.optional(),
    default_model: ModelIdSchema.optional(),
    artifacts: WorkflowArtifactsConfigSchema.optional(),
    routing: WorkflowRoutingSchema.optional(),
    dependencies: safeStringRecordSchema(WorkflowIdSchema, "dependencies").default({}),
    stages: z.array(WorkflowStageSchema).min(1),
  })
  .superRefine((workflow, ctx) => {
    const stageIds = new Set<string>();
    for (let i = 0; i < workflow.stages.length; i++) {
      const stage = workflow.stages[i]!;
      if (stageIds.has(stage.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["stages", i, "id"],
          message: `ID de etapa duplicado "${stage.id}"`,
        });
      }
      stageIds.add(stage.id);

      const outputKeys = new Set<string>();
      let captureCount = 0;
      for (let j = 0; j < stage.outputs.length; j++) {
        const output = stage.outputs[j]!;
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
      const stage = workflow.stages[i]!;
      for (let j = 0; j < stage.inputs.length; j++) {
        const inp = stage.inputs[j]!;
        if (!inp.required) continue;
        const producers = artifactProducers(workflow.stages.slice(0, i), inp.key);
        const optional = producers.find((producer) => producer.optional);
        const missing = missingProducerComplexity(producers, inp.key, stage);
        if (optional && missing) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["stages", i, "inputs", j, "required"],
            message: `A entrada obrigatória "${inp.key}" da etapa "${stage.id}" depende da etapa opcional "${optional.id}" e não é garantida para a complexidade "${missing}". Defina required = false na entrada ou garanta a produção do artefato.`,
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
    }
  });

export type WorkflowDefinition = z.infer<typeof WorkflowDefinitionSchema>;

export const SkillMetadataSchema = z.object({
  name: z.string().min(1).regex(/^[a-z0-9-]+$/, "O nome da skill deve usar kebab-case"),
  description: z.string().min(1),
  tags: z.array(z.string()).default([]),
  allowed_tools: z.array(z.string()).optional(),
});

export type SkillMetadata = z.infer<typeof SkillMetadataSchema>;

export interface LoadedSkill {
  metadata: SkillMetadata;
  body: string;
  rawContent: string;
  directory: string;
  filePath: string;
}
