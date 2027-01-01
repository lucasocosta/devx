/**
 * Renderiza a SPA autocontida do `devx ui` (sem dependências externas nem CDN).
 * Todo dado dinâmico é inserido via `textContent` para evitar XSS.
 */
export declare function renderUiPage(): string;
