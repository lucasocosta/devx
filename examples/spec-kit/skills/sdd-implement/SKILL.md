---
name: sdd-implement
description: Execução disciplinada das tarefas T001, T002... do Spec Kit preservando documentos aprovados, baseline, TDD e deltas cumulativos de convergência.
tags: [sdd, implementacao]
---

# Execução de Tarefas SDD

1. **Contexto antes de editar**: leia `spec`, `clarify` (se existir), `plan` (incluindo Modelo de Dados, Contratos e Guia de Validação), `tasks`, `checklist`/`analysis` (se existirem) e `baseline` no diretório de trabalho real.
2. **Documentos aprovados são somente leitura**: nunca altere `spec.md`, `plan.md`, `tasks.md`, `checklist.md` (nem seus marcadores `[ ]`/`[x]`) ou `test_report.md`. Preserve alterações alheias listadas na baseline.
3. **Execução fase a fase por ID (`T001`, `T002`, ...)**: siga a ordem de preparação, fundação bloqueante, histórias priorizadas e acabamento respeitando dependências entre tarefas. Quando TDD ou testes específicos forem exigidos pelo plano/constituição, escreva o teste e observe a falha antes da implementação.
4. **Higiene de projeto**: respeite a stack real e verifique arquivos de ignore essenciais (`.gitignore`, etc.) sem incluir artefatos transitórios ou segredos na entrega.
5. **Remediação por convergência**: ao receber retorno de `convergence`, trate o delta de novas tarefas como extensão cumulativa preservando todos os IDs anteriores (`T001`, `T002`, ...) e o progresso já validado.
6. **Captura de evidências**: registre em `## Alterações`, `## Progresso` (com status de cada tarefa `T001`, `T002`, ...) e `## Evidências` os comandos realmente executados, seus resultados e eventuais pendências reais.
