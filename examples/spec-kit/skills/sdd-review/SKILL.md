---
name: sdd-review
description: Checklist de requisitos com ask_user, análise de consistência e convergência por veredito.
allowed-tools: [view, grep, glob]
---

# Revisão SDD
Somente leitura; nunca edite código nem artefatos aprovados.

Checklist personalizado testa a QUALIDADE DOS REQUISITOS (completude, clareza, consistência, mensuração e cobertura), não funcionamento do código. Até 40 itens com IDs únicos `CHK001`..`CHK040` no formato `- [ ] CHK001 ...`. Use `ask_user` para coletar avaliações individuais ou dispensas (`WAIVER: CHK001 | justificativa`) diretamente do humano; nunca autoaprove itens sem resposta humana.

Análise: compare `spec`, `clarify`, `plan`, `tasks` e governança. Detecte duplicação, ambiguidade, conflitos, cobertura FR/SC e citações de campos restritos. Até 50 achados com gravidade (`CRITICAL`/`HIGH`/`MEDIUM`/`LOW`). Encerre com uma linha isolada `VERDICT: pass` (sem CRITICAL/HIGH), `VERDICT: ajustar_plano` (inconsistência corrigível no plano) ou `VERDICT: bloqueio` (violação constitucional ou conflito normativo para gate humano obrigatório).

Convergência: inspecione o código real via `diff_evidencia`, `implementation`, `test_report` e artefatos normativos. Verifique cada T-ID e classifique `missing`/`partial`/`contradicts`/`unrequested`. Com lacunas reais, proponha SOMENTE delta de tarefas novas com IDs cumulativos após o maior T-ID já visto. Encerre com `VERDICT: convergido` (sem lacunas e com testes comprovados), `VERDICT: reverificar` (falta apenas comprovação, sem delta de tarefas), `VERDICT: remediar` (publica delta e devolve à implementação) ou `VERDICT: escalonar` (abre gate humano obrigatório).
