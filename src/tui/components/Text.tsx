import React from "react";
import { Text as InkText, type TextProps } from "ink";
import { sanitizeTerminalDiffText } from "../../sandbox/git-worktree-sandbox.js";

function clean(node: React.ReactNode): React.ReactNode {
  if (typeof node === "string") return sanitizeTerminalDiffText(node);
  if (Array.isArray(node)) return React.Children.map(node, clean);
  if (React.isValidElement<{ children?: React.ReactNode }>(node) && node.type === React.Fragment) {
    return <React.Fragment key={node.key}>{clean(node.props.children)}</React.Fragment>;
  }
  return node;
}

/**
 * Único `Text` da TUI. O Ink repassa sequências de controle ao terminal, então
 * todo texto exibido (agente, ferramenta, arquivo, workflow ou issue) é filtrado aqui.
 */
export const Text: React.FC<TextProps> = ({ children, ...props }) => (
  <InkText {...props}>{clean(children)}</InkText>
);
