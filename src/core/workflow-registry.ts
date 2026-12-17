import { readdir } from "node:fs/promises";
import path from "node:path";
import { WorkflowDefinitionSchema, type WorkflowDefinition } from "./schemas.js";
import { parseTomlFile } from "./toml.js";
import type { TaskComplexity } from "./types.js";
import type { AgentRegistry } from "./agent-registry.js";
import type { McpRegistry } from "./mcp-registry.js";
import type { SkillRegistry } from "./skill-registry.js";
import { toolIdError, type ToolRegistry } from "./tool-registry.js";

export interface WorkflowReferenceValidationResult {
  valid: boolean;
  errors: string[];
}

export interface AdaptiveSelectionResult {
  workflow: WorkflowDefinition;
  complexity: TaskComplexity;
  reason: string;
}

const COMPLEX_KEYWORDS = [
  "architecture",
  "arquitetura",
  "migrate",
  "migrar",
  "migration",
  "migração",
  "refactor",
  "refatorar",
  "distributed",
  "kubernetes",
  "security",
  "segurança",
  "auth",
  "autenticação",
  "multi-tenant",
  "microservices",
  "sandbox",
  "database schema",
  "redesign",
];

const SIMPLE_KEYWORDS = [
  "typo",
  "fix typo",
  "rename",
  "renomear",
  "hotfix",
  "quick fix",
  "small fix",
  "corrigir texto",
  "bump version",
  "update readme",
  "log message",
  "lint",
  "format",
];

export function classifyTaskComplexity(task: string): {
  complexity: TaskComplexity;
  reason: string;
} {
  const normalized = task.toLowerCase();

  for (const keyword of COMPLEX_KEYWORDS) {
    if (normalized.includes(keyword)) {
      return {
        complexity: "complex",
        reason: `Palavra-chave de alta complexidade "${keyword}"`,
      };
    }
  }

  const wordCount = normalized.split(/\s+/).filter(Boolean).length;
  if (wordCount >= 35) {
    return {
      complexity: "complex",
      reason: `Especificação extensa (${wordCount} palavras)`,
    };
  }

  for (const keyword of SIMPLE_KEYWORDS) {
    if (normalized.includes(keyword)) {
      return {
        complexity: "simple",
        reason: `Palavra-chave de baixa complexidade "${keyword}"`,
      };
    }
  }

  if (wordCount <= 8 && /\b(fix|corrigir|ajustar|trocar)\b/.test(normalized)) {
    return {
      complexity: "simple",
      reason: "Pedido curto de correção pontual",
    };
  }

  return {
    complexity: "standard",
    reason: "Complexidade padrão",
  };
}

export function scoreRoute(
  task: string,
  complexity: TaskComplexity,
  routing: { complexities: TaskComplexity[]; keywords?: string[]; priority?: number },
) {
  const normalized = task.toLowerCase();
  const matchedKeywords = routing.keywords?.filter((word) => normalized.includes(word.toLowerCase())) ?? [];
  const score = (routing.priority ?? 0) + (routing.complexities.includes(complexity) ? 100 : 0)
    + matchedKeywords.length * 25;
  return { score, matchedKeywords };
}

export class WorkflowRegistry {
  private readonly directories: string[];
  private readonly workflows = new Map<string, { workflow: WorkflowDefinition; filePath: string }>();
  private discovered = false;

  constructor(directories: string[]) {
    this.directories = directories.map((dir) => path.resolve(dir));
  }

  async discover(): Promise<void> {
    this.workflows.clear();
    for (const rootDir of this.directories) {
      let entries;
      try {
        entries = await readdir(rootDir, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith(".toml")) continue;
        const filePath = path.join(rootDir, entry.name);
        const workflow = await parseTomlFile(filePath, WorkflowDefinitionSchema);
        this.workflows.set(workflow.id, { workflow, filePath });
      }
    }
    this.discovered = true;
  }

  async ensureDiscovered(): Promise<void> {
    if (!this.discovered) {
      await this.discover();
    }
  }

  list(): WorkflowDefinition[] {
    return Array.from(this.workflows.values())
      .map((entry) => entry.workflow)
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  get(id: string): WorkflowDefinition | undefined {
    return this.workflows.get(id)?.workflow;
  }

  getFilePath(id: string): string | undefined {
    return this.workflows.get(id)?.filePath;
  }

  /**
   * Validates that every agent, subagent, skill, custom tool, and MCP server referenced in a TOML workflow
   * exists in the discovered registries — without eagerly loading their full bodies!
   */
  async validateReferences(
    workflow: WorkflowDefinition,
    agentRegistry: AgentRegistry,
    skillRegistry: SkillRegistry,
    toolRegistry?: ToolRegistry,
    options: {
      validateToolDefinitions?: boolean;
      mcpRegistry?: McpRegistry;
      validateMcpDefinitions?: boolean;
    } = {},
  ): Promise<WorkflowReferenceValidationResult> {
    const mcpRegistry = options.mcpRegistry;
    await Promise.all([
      agentRegistry.ensureDiscovered(),
      skillRegistry.ensureDiscovered(),
      toolRegistry?.ensureDiscovered(),
      mcpRegistry?.ensureDiscovered(),
    ]);
    const errors: string[] = [];

    for (const stage of workflow.stages) {
      if (stage.kind === "script") {
        continue;
      }
      if (!stage.agent || !agentRegistry.has(stage.agent)) {
        errors.push(`A etapa "${stage.id}" referencia um agente inexistente "${stage.agent ?? "(ausente)"}"`);
      }
      for (const sub of stage.subagents) {
        if (!agentRegistry.has(sub)) {
          errors.push(`A etapa "${stage.id}" referencia um subagente inexistente "${sub}"`);
        }
      }
      for (const skill of stage.skills) {
        if (!skillRegistry.has(skill)) {
          errors.push(`A etapa "${stage.id}" referencia uma skill obrigatória inexistente "${skill}"`);
        }
      }
      for (const optSkill of stage.optional_skills) {
        if (!skillRegistry.has(optSkill)) {
          errors.push(`A etapa "${stage.id}" referencia uma skill opcional inexistente "${optSkill}"`);
        }
      }
      const toolIds = new Set(stage.custom_tools);
      const mcpIds = new Set(stage.mcp_servers);
      const shouldValidateDefinitions = Boolean(options.validateToolDefinitions || options.validateMcpDefinitions);
      // Only explicit CLI validation reads definitions. Running a workflow stays lazy.
      if (shouldValidateDefinitions && stage.agent && agentRegistry.has(stage.agent)) {
        try {
          const agent = await agentRegistry.loadAgent(stage.agent, { stageId: stage.id });
          for (const id of agent.custom_tools) toolIds.add(id);
          for (const id of agent.mcp_servers) mcpIds.add(id);
        } catch (err) {
          errors.push(`Etapa "${stage.id}", agente "${stage.agent}": ${err instanceof Error ? err.message : err}`);
        }
      }
      for (const toolId of toolIds) {
        const context = `Etapa "${stage.id}", agente "${stage.agent}"`;
        const error = toolIdError(toolId);
        if (error) {
          errors.push(`${context}: ${error}`);
        } else if (!toolRegistry?.has(toolId)) {
          errors.push(`${context}: tool customizada inexistente "${toolId}".`);
        } else if (options.validateToolDefinitions) {
          try {
            await toolRegistry.loadTool(toolId, { stageId: stage.id });
          } catch (err) {
            errors.push(`${context}: ${err instanceof Error ? err.message : err}`);
          }
        }
      }
      for (const mcpId of mcpIds) {
        const context = `Etapa "${stage.id}", agente "${stage.agent}"`;
        if (!mcpRegistry?.has(mcpId)) {
          errors.push(`${context}: servidor MCP inexistente "${mcpId}".`);
        } else if (options.validateMcpDefinitions) {
          try {
            await mcpRegistry.loadServer(mcpId, { stageId: stage.id });
          } catch (err) {
            errors.push(`${context}: ${err instanceof Error ? err.message : err}`);
          }
        }
      }
    }

    return {
      valid: errors.length === 0,
      errors,
    };
  }

  /**
   * Adaptively picks the best TOML workflow for a task, or resolves an explicit workflow ID.
   */
  async selectWorkflow(
    task: string,
    options: {
      workflowId?: string;
      complexityOverride?: TaskComplexity;
    } = {},
  ): Promise<AdaptiveSelectionResult> {
    await this.ensureDiscovered();

    const classified = options.complexityOverride
      ? { complexity: options.complexityOverride, reason: "Complexidade definida explicitamente" }
      : classifyTaskComplexity(task);

    if (options.workflowId) {
      const explicit = this.get(options.workflowId);
      if (!explicit) {
        const available = this.list()
          .map((w) => w.id)
          .join(", ");
        throw new Error(`Workflow desconhecido "${options.workflowId}". Disponíveis: ${available || "(nenhum)"}`);
      }
      return {
        workflow: explicit,
        complexity: classified.complexity,
        reason: `Workflow selecionado explicitamente "${explicit.id}"`,
      };
    }

    const candidates = this.list();
    if (candidates.length === 0) {
      throw new Error("Nenhum workflow TOML encontrado");
    }

    let bestWorkflow: WorkflowDefinition | undefined;
    let bestScore = -Infinity;
    let bestReason = classified.reason;

    for (const wf of candidates) {
      const { score, matchedKeywords } = scoreRoute(task, classified.complexity, wf.routing);
      if (score > bestScore) {
        bestScore = score;
        bestWorkflow = wf;
        bestReason =
          matchedKeywords.length > 0
            ? `${classified.reason}. Palavras-chave encontradas: ${matchedKeywords.join(", ")}`
            : `${classified.reason}. Rota por complexidade "${classified.complexity}"`;
      }
    }

    return {
      workflow: bestWorkflow!,
      complexity: classified.complexity,
      reason: bestReason,
    };
  }
}
