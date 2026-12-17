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
export declare const ArtifactKeySchema: z.ZodString;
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
    default_skills: z.ZodDefault<z.ZodArray<z.ZodString>>;
    prompt: z.ZodString;
}, z.core.$strip>;
export type AgentDefinition = z.infer<typeof AgentDefinitionSchema>;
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
export declare const WorkflowStageSchema: z.ZodObject<{
    id: z.ZodString;
    title: z.ZodString;
    description: z.ZodOptional<z.ZodString>;
    agent: z.ZodString;
    subagents: z.ZodDefault<z.ZodArray<z.ZodString>>;
    skills: z.ZodDefault<z.ZodArray<z.ZodString>>;
    optional_skills: z.ZodDefault<z.ZodArray<z.ZodString>>;
    prompt_template: z.ZodString;
    artifact_key: z.ZodOptional<z.ZodString>;
    inputs: z.ZodDefault<z.ZodArray<z.ZodObject<{
        key: z.ZodString;
        inject: z.ZodDefault<z.ZodEnum<{
            path: "path";
            inline: "inline";
        }>>;
        required: z.ZodDefault<z.ZodBoolean>;
        label: z.ZodOptional<z.ZodString>;
    }, z.core.$strip>>>;
    outputs: z.ZodDefault<z.ZodArray<z.ZodObject<{
        key: z.ZodString;
        path: z.ZodOptional<z.ZodString>;
        mode: z.ZodDefault<z.ZodEnum<{
            file: "file";
            capture: "capture";
        }>>;
        required: z.ZodDefault<z.ZodBoolean>;
        required_sections: z.ZodDefault<z.ZodArray<z.ZodString>>;
        description: z.ZodOptional<z.ZodString>;
    }, z.core.$strip>>>;
    gate: z.ZodDefault<z.ZodEnum<{
        none: "none";
        approval: "approval";
    }>>;
    gate_message: z.ZodOptional<z.ZodString>;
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
}, z.core.$strip>;
export type WorkflowStageDefinition = z.infer<typeof WorkflowStageSchema>;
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
    artifacts: z.ZodOptional<z.ZodObject<{
        dir: z.ZodDefault<z.ZodString>;
    }, z.core.$strip>>;
    routing: z.ZodObject<{
        complexities: z.ZodArray<z.ZodEnum<{
            simple: "simple";
            standard: "standard";
            complex: "complex";
        }>>;
        keywords: z.ZodDefault<z.ZodArray<z.ZodString>>;
        priority: z.ZodDefault<z.ZodNumber>;
    }, z.core.$strip>;
    stages: z.ZodArray<z.ZodObject<{
        id: z.ZodString;
        title: z.ZodString;
        description: z.ZodOptional<z.ZodString>;
        agent: z.ZodString;
        subagents: z.ZodDefault<z.ZodArray<z.ZodString>>;
        skills: z.ZodDefault<z.ZodArray<z.ZodString>>;
        optional_skills: z.ZodDefault<z.ZodArray<z.ZodString>>;
        prompt_template: z.ZodString;
        artifact_key: z.ZodOptional<z.ZodString>;
        inputs: z.ZodDefault<z.ZodArray<z.ZodObject<{
            key: z.ZodString;
            inject: z.ZodDefault<z.ZodEnum<{
                path: "path";
                inline: "inline";
            }>>;
            required: z.ZodDefault<z.ZodBoolean>;
            label: z.ZodOptional<z.ZodString>;
        }, z.core.$strip>>>;
        outputs: z.ZodDefault<z.ZodArray<z.ZodObject<{
            key: z.ZodString;
            path: z.ZodOptional<z.ZodString>;
            mode: z.ZodDefault<z.ZodEnum<{
                file: "file";
                capture: "capture";
            }>>;
            required: z.ZodDefault<z.ZodBoolean>;
            required_sections: z.ZodDefault<z.ZodArray<z.ZodString>>;
            description: z.ZodOptional<z.ZodString>;
        }, z.core.$strip>>>;
        gate: z.ZodDefault<z.ZodEnum<{
            none: "none";
            approval: "approval";
        }>>;
        gate_message: z.ZodOptional<z.ZodString>;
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
    }, z.core.$strip>>;
}, z.core.$strip>;
export type WorkflowDefinition = z.infer<typeof WorkflowDefinitionSchema>;
export declare const SkillMetadataSchema: z.ZodObject<{
    name: z.ZodString;
    description: z.ZodString;
    tags: z.ZodDefault<z.ZodArray<z.ZodString>>;
    allowed_tools: z.ZodOptional<z.ZodArray<z.ZodString>>;
}, z.core.$strip>;
export type SkillMetadata = z.infer<typeof SkillMetadataSchema>;
export interface LoadedSkill {
    metadata: SkillMetadata;
    body: string;
    rawContent: string;
    directory: string;
    filePath: string;
}
