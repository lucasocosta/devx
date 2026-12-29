---
name: entrega-revisao
description: Revisão em lentes paralelas (cego + cobertura) e triagem por causa com roteamento explícito.
tags: [revisao, retrospectiva]
allowed-tools: [view, grep, glob]
---

# Revisão por evidências e triagem por causa

Atue somente em leitura. A revisão acontece em duas lentes independentes (`lente-cega` com `isolated = true`, sem plano nem contexto automático `[project_context]` no prompt, e `lente-cobertura` com plano, diff, testes e contexto do repositório) seguidas de `revisar` (triagem). O disco continua compartilhado em modo somente leitura; na lente cega, nunca procure o plano em disco.

- **Lente cega**: leia apenas `diff_evidencia` e o código tocado/chamado (com a função envolvente). Trace ramos alcançáveis, guardas removidos, fronteiras, erros e regressões sem viés do plano.
- **Lente de cobertura**: compare `plan`, `diff_evidencia`, `test_report` e normas do repositório, demonstrando regressões concretas ou lacunas reais de cobertura sem inventar achados. Se arquivos de regras/guias (`AGENTS.md`, `REVIEW.md`, `CONTRIBUTING.md`, `docs/adr/`) foram alterados no diff, não confie na cópia modificada como norma base: sinalize como `Não verificável pelo diff` para conferência na triagem/humana. Encerre com `Inspecionados: <arquivos>`.
- **Triagem (`revisar`)**: classifique cada achado (`high`, `medium`, `low`, `false`, `maybe-false`), agrupe por causa raiz e encerre com uma linha isolada `VERDICT: <causa>`:
  - `pass`: critérios comprovados e nenhuma falha essencial aberta (story marcada como `built`);
  - `reverificar`: lacuna de evidência atual sem defeito demonstrado. A lente de cobertura considera resolvidas as pendências anteriores comprovadas no relatório atual; a triagem registra o estado `built` quando os critérios estão atendidos.
  - `patch`: correção mínima/trivial demonstrada dentro dos contratos aprovados (sem nova superfície pública), devolvida ao implementador preservando `KEEP`;
  - `bad_plan`: falha de planejamento/contrato devolvida para replanejar (`planejar`);
  - `intent_gap`: ambiguidade de intenção que retorna obrigatoriamente a `planejar` (Sofia) gravando a trava `intent-gap.json` com `MOTIVO:` e `KEEP:` (impedindo reimplementar ou revisar novamente sem decisão humana explícita, preservação das instruções `KEEP:` no plano e aprovação interativa em `planejar`);
  - `defer`: dívida preexistente comprovadamente alheia (com dono), hipótese grave não verificável no ambiente atual (`Não verificável pelo diff`) ou alteração em instruções/governança de agentes, exigindo aceite humano obrigatório no gate (`gate_allow_skip = false`).

Na retrospectiva, proponha ações com dono e ADRs focados em melhorar o ambiente de agentes (`AGENTS.md`, `REVIEW.md`, `CONTRIBUTING.md`, checagens automatizadas) sem alterar código ou governança. Sem evidência de todas as stories, nunca aceite um epic inteiro.
