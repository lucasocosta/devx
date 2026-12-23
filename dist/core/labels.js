export const statusLabels = {
    completed: "concluído", blocked: "bloqueado", failed: "falhou", aborted: "abortado",
    running: "em execução", awaiting_approval: "aguardando aprovação", idle: "pronto",
    passed: "aprovada", skipped: "pulada", pending: "pendente",
};
export const decisionLabels = {
    approve: "aprovar", skip: "pular", revise: "revisar", abort: "abortar",
};
export const optionalDecisionLabels = {
    approve: "executar", skip: "pular", revise: "executar", abort: "abortar",
};
export const complexityLabels = { simple: "simples", standard: "padrão", complex: "complexa" };
const triggerLabels = new Map([
    ["stage-required", "exigido pela etapa"],
    ["stage-optional", "opcional da etapa"],
    ["agent-default", "padrão do agente"],
    ["runtime-on-demand", "sob demanda"],
    ["agent-invoked", "pelo agente"],
    ["context-load", "carregamento do contexto"],
]);
export function triggerLabel(trigger) {
    return triggerLabels.get(trigger) ?? trigger;
}
//# sourceMappingURL=labels.js.map