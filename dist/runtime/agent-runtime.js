const STANDARD_MODEL_EFFORTS = {
    supportsReasoningEffort: true,
    supportedReasoningEfforts: ["low", "medium", "high"],
    defaultReasoningEffort: "medium",
};
const EXTENDED_MODEL_EFFORTS = {
    ...STANDARD_MODEL_EFFORTS,
    supportedReasoningEfforts: [...STANDARD_MODEL_EFFORTS.supportedReasoningEfforts, "xhigh"],
};
/** Lista neutra de referência local para runtimes quando `listModels()` não está disponível. */
export const DEFAULT_FALLBACK_MODELS = [
    { id: "claude-sonnet-4.5", name: "Claude Sonnet 4.5", vendor: "Anthropic", maxContextWindowTokens: 200_000, ...STANDARD_MODEL_EFFORTS },
    { id: "claude-opus-4.5", name: "Claude Opus 4.5", vendor: "Anthropic", maxContextWindowTokens: 200_000, ...STANDARD_MODEL_EFFORTS },
    { id: "gpt-5.4", name: "GPT-5.4", vendor: "OpenAI", maxContextWindowTokens: 256_000, ...EXTENDED_MODEL_EFFORTS },
    { id: "gpt-6-luna", name: "GPT-6 Luna", vendor: "OpenAI", maxContextWindowTokens: 256_000, ...EXTENDED_MODEL_EFFORTS },
    { id: "gpt-5-mini", name: "GPT-5 mini", vendor: "OpenAI", maxContextWindowTokens: 128_000, supportsReasoningEffort: false },
];
export function resolveFallbackModels(runtime) {
    const provided = runtime?.fallbackModels?.();
    return provided && provided.length > 0 ? [...provided] : [...DEFAULT_FALLBACK_MODELS];
}
//# sourceMappingURL=agent-runtime.js.map