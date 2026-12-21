---
name: entrega-revisao
description: Revisão em lentes paralelas (cego + cobertura) e triagem por causa com roteamento explícito.
tags: [revisao, retrospectiva]
allowed-tools: [view, grep, glob]
---

# Revisão por evidências e triagem por causa

Atue somente em leitura. A revisão acontece em duas lentes independentes (`lente-cega` sem o plano no prompt e `lente-cobertura` com plano, diff e testes) seguidas de `revisar` (triagem). O motor omite anexos e respostas anteriores nas duas lentes. O contexto do projeto e o disco continuam compartilhados em modo somente leitura. Não procure o plano em disco na lente cega.

- **Lente cega**: leia apenas `diff_evidencia` e o código tocado/chamado. Trace ramos alcançáveis, fronteiras, erros e regressões sem viés do plano.
- **Lente de cobertura**: compare `plan`, `diff_evidencia` e `test_report`, demonstrando regressões concretas ou lacunas reais de cobertura sem inventar achados.
- **Triagem (`revisar`)**: classifique cada achado (`high`, `medium`, `low`, `false`, `maybe-false`), agrupe por causa raiz e encerre com uma linha isolada `VERDICT: <causa>`:
  - `pass`: critérios comprovados e nenhuma falha essencial aberta (story marcada como `built`);
  - `reverificar`: lacuna de evidência atual sem defeito demonstrado. A lente de cobertura considera resolvidas as pendências anteriores comprovadas no relatório atual; a triagem registra o estado built quando os critérios estão atendidos.
  - `patch`: correção mínima demonstrada devolvida ao implementador (que tenta retomar sua sessão preservando `KEEP`);
  - `bad_plan`: falha de planejamento/contrato devolvida para replanejar;
  - `intent_gap`: ambiguidade de intenção que abre gate humano obrigatório;
  - `defer`: apenas dívida preexistente comprovadamente alheia com dono e prova, exigindo aceite humano obrigatório.

Na retrospectiva, proponha ações com dono e ADRs sem alterar código ou governança. Sem evidência de todas as stories, nunca aceite um epic inteiro.
