import type { PermissionPolicyMode } from "./types.js";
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
export declare class GovernanceViolationError extends Error {
    readonly rule: "allowedModels" | "allowedWorkflowSources" | "blockedPermissionModes" | "defaultBudget" | "extraRedactPatterns";
    constructor(rule: GovernanceViolationError["rule"], message: string);
}
export declare function isModelAllowedByGovernance(policy: GovernancePolicy | undefined, model: string): boolean;
export declare function assertModelAllowedByGovernance(policy: GovernancePolicy | undefined, model: string | undefined, contextLabel?: string, required?: boolean): void;
export declare function isWorkflowSourceAllowedByGovernance(policy: GovernancePolicy | undefined, sources: string | readonly string[]): boolean;
export declare function assertWorkflowSourceAllowedByGovernance(policy: GovernancePolicy | undefined, rawSource: string, canonicalSource?: string, options?: {
    isBuiltin?: boolean;
}): void;
export declare function isPermissionModeBlockedByGovernance(policy: GovernancePolicy | undefined, mode: PermissionPolicyMode | undefined): boolean;
export declare function assertPermissionModeAllowedByGovernance(policy: GovernancePolicy | undefined, mode: PermissionPolicyMode | undefined, contextLabel?: string): void;
export declare function resolveGovernedBudget(policy: GovernancePolicy | undefined, requested: {
    maxAiCredits?: number;
    maxCalls?: number;
}): {
    maxAiCredits?: number;
    maxCalls?: number;
};
export declare function getGovernanceRedactPatterns(policy: GovernancePolicy | undefined): RegExp[];
