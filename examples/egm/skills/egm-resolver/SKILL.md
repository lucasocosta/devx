---
name: egm-resolver
description: Protocolo egm-resolve do Elefante — classificação estrita por ID (F-NNN) de achados Goldfish em CONTEST, ESCALATE, PROPOSE FIX ou DECLINE com evidência verificável.
tags: [egm, resolucao]
allowed-tools: [view, grep, glob]
---

# Protocolo de Resolução Goldfish (`egm-resolve`)

Classifique **cada** achado `F-NNN` da `## Matriz de Rastreabilidade` de `consolidated_review_report.md` com **exatamente uma** categoria no formato obrigatório:

`- **F-001** [Blocker|Major|Nit] — DECISION: CONTEST|ESCALATE|PROPOSE FIX|DECLINE — <detalhe>`

Categorias permitidas:
- **`CONTEST`**: a crítica é imprecisa ou interpreta incorretamente o código/documento. **Obrigatório citar evidência verificável** que o revisor poderia ler (arquivo/símbolo entre crases, caminho ou seção/linha do documento). *"Foi intencional"* sem citação NÃO é evidência válida.
- **`ESCALATE`**: a crítica parece imprecisa, mas a evidência está fora de todos os arquivos que o revisor pôde ler (convenção implícita do time, decisão verbal ou escolha de produto). Não corrija por conta própria; entregue ao humano.
- **`PROPOSE FIX`**: a crítica é válida. Especifique exatamente a seção/localização e a alteração textual ou estrutural proposta para o `design_draft.md`.
- **`DECLINE`**: exclusivamente para achados de severidade `Nit` que não valem a alteração. (Um `Nit` útil pode receber `PROPOSE FIX`.)

## Regras Invioláveis
1. **Nunca conteste uma lacuna de compreensão** do Estágio 6 (`Teste de Compreensão`): se um leitor sem histórico não entendeu, falta contexto no documento (use `PROPOSE FIX` ou `ESCALATE`).
2. **Não altere a severidade** de um achado: preserve exatamente `[Blocker]`, `[Major]` ou `[Nit]` da matriz.
3. **Não acrescente ruído apenas para agradar um subagente**: só adicione contexto quando um leitor humano real precisa dele; se só um subagente sem contexto precisaria, use `ESCALATE`.
4. **Prioridade de exibição**: liste todos os itens `ESCALATE` primeiro em `## Itens Escalados (ESCALATE)` (citando cada ID `F-NNN`).
5. **Aprovação humana antes da edição**: o humano revisa e aprova este relatório no gate de `resolver`; em seguida, o script determinístico `julgar-resolucao` reconcilia todos os IDs e aplica precedência estrita (`ESCALATE > PROPOSE FIX > aprovado`).
