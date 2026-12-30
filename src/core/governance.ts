import { realpathSync } from "node:fs";
import path from "node:path";
import type { PermissionPolicyMode } from "./types.js";
import { compileExtraRedactPatterns } from "./redact.js";

export interface GovernanceBudgetConfig {
  maxAiCredits?: number;
  maxCalls?: number;
}

/**
 * Política de governança corporativa plugável para distribuições downstream do `devx`.
 * Todas as regras são opcionais e retrocompatíveis: omitir a política preserva 100% do comportamento padrão.
 */
export interface GovernancePolicy {
  /** Lista de IDs de modelos permitidos ou predicado validador. */
  allowedModels?: readonly string[] | ((model: string) => boolean);
  /** Origens permitidas no WorkflowStore (`workflow add` e dependências transitivas). */
  allowedWorkflowSources?: readonly (string | RegExp)[] | ((source: string) => boolean);
  /** Modos de permissão bloqueados (ex.: `["approve-all"]`). */
  blockedPermissionModes?: readonly PermissionPolicyMode[];
  /** Teto padrão corporativo aplicável quando o usuário/config não definir limite. */
  defaultBudget?: GovernanceBudgetConfig;
  /** Quando `true`, `defaultBudget` atua como teto intransponível (rejeita limites maiores). */
  enforceMaxBudget?: boolean;
  /** Padrões extras de mascaramento aplicados a logs, histórico JSONL, artefatos redigidos e eventos de observer. */
  extraRedactPatterns?: readonly RegExp[];
}

export class GovernanceViolationError extends Error {
  readonly rule:
    | "allowedModels"
    | "allowedWorkflowSources"
    | "blockedPermissionModes"
    | "defaultBudget"
    | "extraRedactPatterns";

  constructor(
    rule: GovernanceViolationError["rule"],
    message: string,
  ) {
    super(message);
    this.name = "GovernanceViolationError";
    this.rule = rule;
  }
}

export function isModelAllowedByGovernance(policy: GovernancePolicy | undefined, model: string): boolean {
  if (!policy?.allowedModels) return true;
  const trimmed = model.trim();
  if (!trimmed || trimmed !== model || trimmed === "auto") return false;
  if (typeof policy.allowedModels === "function") {
    return policy.allowedModels(trimmed) === true;
  }
  return policy.allowedModels.includes(trimmed);
}

export function assertModelAllowedByGovernance(
  policy: GovernancePolicy | undefined,
  model: string | undefined,
  contextLabel?: string,
  required = false,
): void {
  if (!policy?.allowedModels || (model === undefined && !required)) return;
  if (model !== undefined && isModelAllowedByGovernance(policy, model)) return;
  const trimmed = model?.trim() || "automático do runtime";
  const allowedNote = Array.isArray(policy.allowedModels)
    ? ` Modelos permitidos: ${policy.allowedModels.length > 0 ? policy.allowedModels.join(", ") : "(nenhum)"}.`
    : "";
  throw new GovernanceViolationError(
    "allowedModels",
    `Política de governança (allowedModels): o modelo "${trimmed}" não é permitido${contextLabel ? ` (${contextLabel})` : ""}.${allowedNote}`,
  );
}

function isLocalPathString(value: string): boolean {
  if (/^(?:github:|https?:\/\/|ssh:\/\/|file:\/\/)/i.test(value)) return false;
  if (/^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:/.test(value)) return false;
  return path.isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value);
}

function canonicalLocalPath(value: string): string {
  const resolved = path.resolve(value);
  try {
    return realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

function matchesLocalPathRule(rule: string, candidate: string): boolean {
  const normRule = canonicalLocalPath(rule);
  const normCandidate = canonicalLocalPath(candidate);
  const rel = path.relative(normRule, normCandidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function matchesSourceRule(rule: string | RegExp, candidate: string): boolean {
  if (rule instanceof RegExp) {
    const safe = new RegExp(rule.source, rule.flags);
    return safe.test(candidate);
  }
  const trimmed = rule.trim();
  if (!trimmed) return false;
  if (trimmed.endsWith("*")) {
    return candidate.startsWith(trimmed.slice(0, -1));
  }
  if (!trimmed.includes("#") && isLocalPathString(trimmed) && isLocalPathString(candidate)) {
    return matchesLocalPathRule(trimmed, candidate);
  }
  if (trimmed.includes("#")) return candidate === trimmed;
  if (trimmed.endsWith(":") || trimmed === "/") return candidate.startsWith(trimmed);
  if (trimmed.endsWith("/")) {
    return candidate === trimmed.slice(0, -1) || candidate.startsWith(trimmed);
  }
  return (
    candidate === trimmed ||
    candidate.startsWith(`${trimmed}/`) ||
    candidate.startsWith(`${trimmed}#`)
  );
}

export function isWorkflowSourceAllowedByGovernance(
  policy: GovernancePolicy | undefined,
  sources: string | readonly string[],
): boolean {
  if (!policy?.allowedWorkflowSources) return true;
  const candidates = (Array.isArray(sources) ? sources : [sources])
    .map((s) => s.trim())
    .filter(Boolean);
  if (candidates.length === 0) return false;
  const rules = policy.allowedWorkflowSources;
  if (typeof rules === "function") return candidates.some(candidate => rules(candidate) === true);
  return rules.some((rule) =>
    candidates.some((candidate) => matchesSourceRule(rule, candidate)),
  );
}

export function assertWorkflowSourceAllowedByGovernance(
  policy: GovernancePolicy | undefined,
  rawSource: string,
  canonicalSource?: string,
  options?: { isBuiltin?: boolean },
): void {
  if (!policy?.allowedWorkflowSources) return;
  if (options?.isBuiltin) return;
  // Compare apenas a origem efetiva. A grafia fornecida pode conter ".." ou symlinks.
  const source = canonicalSource ?? rawSource;
  const candidates = new Set([source]);
  const github = /^(?:github:|https:\/\/github\.com\/)([a-zA-Z0-9][\w.-]*\/[a-zA-Z0-9][\w.-]*?)(?:\.git)?(\/\/.*|#.*|)$/u.exec(source);
  if (github) {
    const [, repo, suffix] = github;
    candidates.add(`github:${repo}${suffix}`);
    candidates.add(`https://github.com/${repo}.git${suffix}`);
    candidates.add(`https://github.com/${repo}${suffix}`);
  }
  if (isWorkflowSourceAllowedByGovernance(policy, [...candidates])) return;
  throw new GovernanceViolationError(
    "allowedWorkflowSources",
    `Política de governança (allowedWorkflowSources): a origem de workflow "${rawSource}" não é permitida.`,
  );
}

export function isPermissionModeBlockedByGovernance(
  policy: GovernancePolicy | undefined,
  mode: PermissionPolicyMode | undefined,
): boolean {
  if (!policy?.blockedPermissionModes?.length || !mode) return false;
  return policy.blockedPermissionModes.includes(mode);
}

export function assertPermissionModeAllowedByGovernance(
  policy: GovernancePolicy | undefined,
  mode: PermissionPolicyMode | undefined,
  contextLabel?: string,
): void {
  if (!mode || !isPermissionModeBlockedByGovernance(policy, mode)) return;
  throw new GovernanceViolationError(
    "blockedPermissionModes",
    `Política de governança (blockedPermissionModes): o modo de permissão "${mode}" está bloqueado${contextLabel ? ` (${contextLabel})` : ""}.`,
  );
}

export function resolveGovernedBudget(
  policy: GovernancePolicy | undefined,
  requested: { maxAiCredits?: number; maxCalls?: number },
): { maxAiCredits?: number; maxCalls?: number } {
  const gov = policy?.defaultBudget;
  if (!gov) return { ...requested };

  if (gov.maxAiCredits !== undefined && (!Number.isFinite(gov.maxAiCredits) || gov.maxAiCredits <= 0)) {
    throw new GovernanceViolationError(
      "defaultBudget",
      "Política de governança (defaultBudget): maxAiCredits deve ser um número positivo.",
    );
  }
  if (gov.maxCalls !== undefined && (!Number.isSafeInteger(gov.maxCalls) || gov.maxCalls <= 0)) {
    throw new GovernanceViolationError(
      "defaultBudget",
      "Política de governança (defaultBudget): maxCalls deve ser um número inteiro positivo.",
    );
  }

  let maxAiCredits = requested.maxAiCredits;
  if (gov.maxAiCredits !== undefined) {
    if (policy.enforceMaxBudget && maxAiCredits !== undefined && maxAiCredits > gov.maxAiCredits) {
      throw new GovernanceViolationError(
        "defaultBudget",
        `Política de governança (defaultBudget / enforceMaxBudget): o limite solicitado de ${maxAiCredits} AI credits excede o teto corporativo de ${gov.maxAiCredits} AI credits.`,
      );
    }
    if (maxAiCredits === undefined) {
      maxAiCredits = gov.maxAiCredits;
    }
  }

  let maxCalls = requested.maxCalls;
  if (gov.maxCalls !== undefined) {
    if (policy.enforceMaxBudget && maxCalls !== undefined && maxCalls > gov.maxCalls) {
      throw new GovernanceViolationError(
        "defaultBudget",
        `Política de governança (defaultBudget / enforceMaxBudget): o limite solicitado de ${maxCalls} chamadas excede o teto corporativo de ${gov.maxCalls} chamadas.`,
      );
    }
    if (maxCalls === undefined) {
      maxCalls = gov.maxCalls;
    }
  }

  return {
    ...(maxAiCredits !== undefined ? { maxAiCredits } : {}),
    ...(maxCalls !== undefined ? { maxCalls } : {}),
  };
}

export function getGovernanceRedactPatterns(policy: GovernancePolicy | undefined): RegExp[] {
  if (!policy?.extraRedactPatterns?.length) return [];
  try {
    return compileExtraRedactPatterns(policy.extraRedactPatterns);
  } catch (error) {
    throw new GovernanceViolationError(
      "extraRedactPatterns",
      error instanceof Error ? error.message : String(error),
    );
  }
}
