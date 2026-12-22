import React from "react";
import { Text as InkText, type TextProps } from "ink";
import { sanitizeTerminalDiffText } from "../../sandbox/git-worktree-sandbox.js";

/**
 * O Ink reserva uma célula por code point, mas o acento combinante não ocupa coluna e a tabulação
 * ocupa várias: a borda direita saía do lugar. Só a exibição muda. Emojis compostos e escritas em
 * que a marca não tem forma única continuam sujeitos a esse limite do Ink.
 */
function fitCells(text: string): string {
  return text
    .replace(/\P{M}\p{M}+|[\u1100-\u11ff]{2,}/gu, (cluster) => cluster.normalize("NFC"))
    .replaceAll("\t", "    ");
}

function clean(node: React.ReactNode): React.ReactNode {
  if (typeof node === "string") return fitCells(sanitizeTerminalDiffText(node));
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
