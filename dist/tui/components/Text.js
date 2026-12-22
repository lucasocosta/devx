import { jsx as _jsx } from "react/jsx-runtime";
import React from "react";
import { Text as InkText } from "ink";
import { sanitizeTerminalDiffText } from "../../sandbox/git-worktree-sandbox.js";
function clean(node) {
    if (typeof node === "string")
        return sanitizeTerminalDiffText(node);
    if (Array.isArray(node))
        return React.Children.map(node, clean);
    if (React.isValidElement(node) && node.type === React.Fragment) {
        return _jsx(React.Fragment, { children: clean(node.props.children) }, node.key);
    }
    return node;
}
/**
 * Único `Text` da TUI. O Ink repassa sequências de controle ao terminal, então
 * todo texto exibido (agente, ferramenta, arquivo, workflow ou issue) é filtrado aqui.
 */
export const Text = ({ children, ...props }) => (_jsx(InkText, { ...props, children: clean(children) }));
//# sourceMappingURL=Text.js.map