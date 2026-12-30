import { realpathSync } from "node:fs";
import path from "node:path";
import { compileExtraRedactPatterns } from "./redact.js";
export class GovernanceViolationError extends Error {
    rule;
    constructor(rule, message) {
        super(message);
        this.name = "GovernanceViolationError";
        this.rule = rule;
    }
}
export function isModelAllowedByGovernance(policy, model) {
    if (!policy?.allowedModels)
        return true;
    const trimmed = model.trim();
    if (!trimmed || trimmed !== model || trimmed === "auto")
        return false;
    if (typeof policy.allowedModels === "function") {
        return policy.allowedModels(trimmed) === true;
    }
    return policy.allowedModels.includes(trimmed);
}
export function assertModelAllowedByGovernance(policy, model, contextLabel, required = false) {
    if (!policy?.allowedModels || (model === undefined && !required))
        return;
    if (model !== undefined && isModelAllowedByGovernance(policy, model))
        return;
    const trimmed = model?.trim() || "automático do runtime";
    const allowedNote = Array.isArray(policy.allowedModels)
        ? ` Modelos permitidos: ${policy.allowedModels.length > 0 ? policy.allowedModels.join(", ") : "(nenhum)"}.`
        : "";
    throw new GovernanceViolationError("allowedModels", `Política de governança (allowedModels): o modelo "${trimmed}" não é permitido${contextLabel ? ` (${contextLabel})` : ""}.${allowedNote}`);
}
function isLocalPathString(value) {
    if (/^(?:github:|https?:\/\/|ssh:\/\/|file:\/\/)/i.test(value))
        return false;
    if (/^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:/.test(value))
        return false;
    return path.isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value);
}
function canonicalLocalPath(value) {
    const resolved = path.resolve(value);
    try {
        return realpathSync.native(resolved);
    }
    catch {
        return resolved;
    }
}
function matchesLocalPathRule(rule, candidate) {
    const normRule = canonicalLocalPath(rule);
    const normCandidate = canonicalLocalPath(candidate);
    const rel = path.relative(normRule, normCandidate);
    return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}
function matchesSourceRule(rule, candidate) {
    if (rule instanceof RegExp) {
        const safe = new RegExp(rule.source, rule.flags);
        return safe.test(candidate);
    }
    const trimmed = rule.trim();
    if (!trimmed)
        return false;
    if (trimmed.endsWith("*")) {
        return candidate.startsWith(trimmed.slice(0, -1));
    }
    if (!trimmed.includes("#") && isLocalPathString(trimmed) && isLocalPathString(candidate)) {
        return matchesLocalPathRule(trimmed, candidate);
    }
    if (trimmed.includes("#"))
        return candidate === trimmed;
    if (trimmed.endsWith(":") || trimmed === "/")
        return candidate.startsWith(trimmed);
    if (trimmed.endsWith("/")) {
        return candidate === trimmed.slice(0, -1) || candidate.startsWith(trimmed);
    }
    return (candidate === trimmed ||
        candidate.startsWith(`${trimmed}/`) ||
        candidate.startsWith(`${trimmed}#`));
}
export function isWorkflowSourceAllowedByGovernance(policy, sources) {
    if (!policy?.allowedWorkflowSources)
        return true;
    const candidates = (Array.isArray(sources) ? sources : [sources])
        .map((s) => s.trim())
        .filter(Boolean);
    if (candidates.length === 0)
        return false;
    const rules = policy.allowedWorkflowSources;
    if (typeof rules === "function")
        return candidates.some(candidate => rules(candidate) === true);
    return rules.some((rule) => candidates.some((candidate) => matchesSourceRule(rule, candidate)));
}
export function assertWorkflowSourceAllowedByGovernance(policy, rawSource, canonicalSource, options) {
    if (!policy?.allowedWorkflowSources)
        return;
    if (options?.isBuiltin)
        return;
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
    if (isWorkflowSourceAllowedByGovernance(policy, [...candidates]))
        return;
    throw new GovernanceViolationError("allowedWorkflowSources", `Política de governança (allowedWorkflowSources): a origem de workflow "${rawSource}" não é permitida.`);
}
export function isPermissionModeBlockedByGovernance(policy, mode) {
    if (!policy?.blockedPermissionModes?.length || !mode)
        return false;
    return policy.blockedPermissionModes.includes(mode);
}
export function assertPermissionModeAllowedByGovernance(policy, mode, contextLabel) {
    if (!mode || !isPermissionModeBlockedByGovernance(policy, mode))
        return;
    throw new GovernanceViolationError("blockedPermissionModes", `Política de governança (blockedPermissionModes): o modo de permissão "${mode}" está bloqueado${contextLabel ? ` (${contextLabel})` : ""}.`);
}
export function resolveGovernedBudget(policy, requested) {
    const gov = policy?.defaultBudget;
    if (!gov)
        return { ...requested };
    if (gov.maxAiCredits !== undefined && (!Number.isFinite(gov.maxAiCredits) || gov.maxAiCredits <= 0)) {
        throw new GovernanceViolationError("defaultBudget", "Política de governança (defaultBudget): maxAiCredits deve ser um número positivo.");
    }
    if (gov.maxCalls !== undefined && (!Number.isSafeInteger(gov.maxCalls) || gov.maxCalls <= 0)) {
        throw new GovernanceViolationError("defaultBudget", "Política de governança (defaultBudget): maxCalls deve ser um número inteiro positivo.");
    }
    let maxAiCredits = requested.maxAiCredits;
    if (gov.maxAiCredits !== undefined) {
        if (policy.enforceMaxBudget && maxAiCredits !== undefined && maxAiCredits > gov.maxAiCredits) {
            throw new GovernanceViolationError("defaultBudget", `Política de governança (defaultBudget / enforceMaxBudget): o limite solicitado de ${maxAiCredits} AI credits excede o teto corporativo de ${gov.maxAiCredits} AI credits.`);
        }
        if (maxAiCredits === undefined) {
            maxAiCredits = gov.maxAiCredits;
        }
    }
    let maxCalls = requested.maxCalls;
    if (gov.maxCalls !== undefined) {
        if (policy.enforceMaxBudget && maxCalls !== undefined && maxCalls > gov.maxCalls) {
            throw new GovernanceViolationError("defaultBudget", `Política de governança (defaultBudget / enforceMaxBudget): o limite solicitado de ${maxCalls} chamadas excede o teto corporativo de ${gov.maxCalls} chamadas.`);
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
export function getGovernanceRedactPatterns(policy) {
    if (!policy?.extraRedactPatterns?.length)
        return [];
    try {
        return compileExtraRedactPatterns(policy.extraRedactPatterns);
    }
    catch (error) {
        throw new GovernanceViolationError("extraRedactPatterns", error instanceof Error ? error.message : String(error));
    }
}
//# sourceMappingURL=governance.js.map