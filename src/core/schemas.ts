import { z } from "zod";

export const ComplexitySchema = z.enum(["simple", "standard", "complex"]);

export const GateModeSchema = z.enum(["none", "approval"]).default("none");

export const AgentIdSchema = z.string().regex(/^[a-z0-9-]+$/, "O ID do agente deve usar kebab-case");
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
  default_skills: z.array(z.string().min(1)).default([]),
  prompt: z.string().min(1),
});

export type AgentDefinition = z.infer<typeof AgentDefinitionSchema>;

export const WorkflowRoutingSchema = z.object({
  complexities: z.array(ComplexitySchema).min(1),
  keywords: z.array(z.string().min(1)).default([]),
  priority: z.number().int().default(0),
});

export const WorkflowStageSchema = z.object({
  id: z.string().min(1).regex(/^[a-z0-9-]+$/, "O ID da etapa deve usar kebab-case"),
  title: z.string().min(1),
  description: z.string().optional(),
  agent: z.string().min(1),
  subagents: z.array(z.string().min(1)).default([]),
  skills: z.array(z.string().min(1)).default([]),
  optional_skills: z.array(z.string().min(1)).default([]),
  prompt_template: z.string().min(1),
  artifact_key: z.string().min(1).optional(),
  gate: GateModeSchema,
  gate_message: z.string().optional(),
  max_attempts: z.number().int().min(1).max(10).default(2),
  on_fail: z.string().min(1).optional(),
  on_reject: z.string().min(1).optional(),
  when_complexity: z.array(ComplexitySchema).optional(),
  model: ModelIdSchema.optional(),
  reasoning_effort: ReasoningEffortSchema.optional(),
});

export type WorkflowStageDefinition = z.infer<typeof WorkflowStageSchema>;

export const WorkflowDefinitionSchema = z
  .object({
    id: z.string().min(1).regex(/^[a-z0-9-]+$/, "O ID do workflow deve usar kebab-case"),
    name: z.string().min(1),
    description: z.string().min(1),
    version: z.string().default("1.0"),
    default_reasoning_effort: ReasoningEffortSchema.optional(),
    default_model: ModelIdSchema.optional(),
    routing: WorkflowRoutingSchema,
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
    }

    for (let i = 0; i < workflow.stages.length; i++) {
      const stage = workflow.stages[i]!;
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
