import { readdir } from "node:fs/promises";
import path from "node:path";
import { WorkflowDefinitionSchema, type WorkflowDefinition } from "./schemas.js";
import { parseTomlFile } from "./toml.js";
import type { TaskComplexity } from "./types.js";
import type { AgentRegistry } from "./agent-registry.js";
import type { SkillRegistry } from "./skill-registry.js";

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
        reason: `Matched complex keyword "${keyword}"`,
      };
    }
  }

  const wordCount = normalized.split(/\s+/).filter(Boolean).length;
  if (wordCount >= 35) {
    return {
      complexity: "complex",
      reason: `Long multi-part specification (${wordCount} words)`,
    };
  }

  for (const keyword of SIMPLE_KEYWORDS) {
    if (normalized.includes(keyword)) {
      return {
        complexity: "simple",
        reason: `Matched simple keyword "${keyword}"`,
      };
    }
  }

  if (wordCount <= 8 && /\b(fix|corrigir|ajustar|trocar)\b/.test(normalized)) {
    return {
      complexity: "simple",
      reason: "Short targeted fix request",
    };
  }

  return {
    complexity: "standard",
    reason: "Default standard feature/task complexity",
  };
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
   * Validates that every agent, subagent, and skill referenced in a TOML workflow
   * exists in the discovered registries — without eagerly loading their full bodies!
   */
  async validateReferences(
    workflow: WorkflowDefinition,
    agentRegistry: AgentRegistry,
    skillRegistry: SkillRegistry,
  ): Promise<WorkflowReferenceValidationResult> {
    await Promise.all([agentRegistry.ensureDiscovered(), skillRegistry.ensureDiscovered()]);
    const errors: string[] = [];

    for (const stage of workflow.stages) {
      if (!agentRegistry.has(stage.agent)) {
        errors.push(`Stage "${stage.id}" references missing agent "${stage.agent}"`);
      }
      for (const sub of stage.subagents) {
        if (!agentRegistry.has(sub)) {
          errors.push(`Stage "${stage.id}" references missing subagent "${sub}"`);
        }
      }
      for (const skill of stage.skills) {
        if (!skillRegistry.has(skill)) {
          errors.push(`Stage "${stage.id}" references missing required skill "${skill}"`);
        }
      }
      for (const optSkill of stage.optional_skills) {
        if (!skillRegistry.has(optSkill)) {
          errors.push(`Stage "${stage.id}" references missing optional skill "${optSkill}"`);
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
      ? { complexity: options.complexityOverride, reason: "Explicit complexity override" }
      : classifyTaskComplexity(task);

    if (options.workflowId) {
      const explicit = this.get(options.workflowId);
      if (!explicit) {
        const available = this.list()
          .map((w) => w.id)
          .join(", ");
        throw new Error(`Unknown workflow "${options.workflowId}". Available: ${available || "(none)"}`);
      }
      return {
        workflow: explicit,
        complexity: classified.complexity,
        reason: `Explicitly selected workflow "${explicit.id}"`,
      };
    }

    const normalizedTask = task.toLowerCase();
    const candidates = this.list();
    if (candidates.length === 0) {
      throw new Error("No TOML workflows discovered");
    }

    let bestWorkflow: WorkflowDefinition | undefined;
    let bestScore = -Infinity;
    let bestReason = classified.reason;

    for (const wf of candidates) {
      let score = wf.routing.priority;
      const matchesComplexity = wf.routing.complexities.includes(classified.complexity);
      if (matchesComplexity) {
        score += 100;
      }

      const matchedKeywords = wf.routing.keywords.filter((kw) =>
        normalizedTask.includes(kw.toLowerCase()),
      );
      score += matchedKeywords.length * 25;

      if (score > bestScore) {
        bestScore = score;
        bestWorkflow = wf;
        bestReason =
          matchedKeywords.length > 0
            ? `${classified.reason}; workflow keywords matched: ${matchedKeywords.join(", ")}`
            : `${classified.reason}; routed by complexity "${classified.complexity}"`;
      }
    }

    return {
      workflow: bestWorkflow!,
      complexity: classified.complexity,
      reason: bestReason,
    };
  }
}
