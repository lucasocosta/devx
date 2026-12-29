---
name: revisar-e-entregar
description: Revisa diff real, impacto e evidências na etapa revisar e consolida entrega e decisões de exclusão na etapa entregar preservando o ambiente.
---

# Revisão e entrega

Aplique estritamente a seção correspondente à etapa atual.

## Fase: Revisão (`revisar` — recebe `spec`, `plan`, `implementation`, `test_report` e `diff_evidencia`)
Com Git, revise o diff completo fornecido em `diff_evidencia` (incluindo arquivos novos e alterações pós-testes) e compare com desenho, plano e `test_report`.
Com `VCS: NO_VCS`, use o manifesto e o pseudo-diff de `diff_evidencia` quando disponível e inspecione diretamente código, implementação e testes. A ausência de Git não justifica `fix` ou `decidir`, nem exige criar repositório.
A revisão é somente leitura e sem outros revisores. Verifique interfaces, erros, segurança, compatibilidade, migrações, testes reais e classes de entrada ausentes. A ausência de um caso no desenho não autoriza quebrar expectativas razoáveis.
Liste forças, achados por gravidade (crítico/importante/menor), arquivo:linha, impacto e ação, além do que decidiu não julgar em `## Fora do julgamento` (uma linha numerada por comportamento `- FJ-1: <comportamento> — <motivo>`, ou `Nenhum.` quando nada foi deixado de lado).
Encerre a revisão com uma linha isolada `VERDICT: pass` (apenas sem bloqueantes e com verificação comprovada), `VERDICT: reverificar` (falta apenas evidência atual), `VERDICT: fix` (quando houver bloqueantes objetivos para devolver à implementação) ou `VERDICT: decidir` (quando houver dilema que exija aprovação humana obrigatória). Um waiver exige decisão humana explícita, nunca silencia falha de testes.

## Fase: Entrega (`entregar` — recebe `implementation`, `test_report`, `diff_evidencia` e `review`, sem `spec`/`plan`)
Apresente resumo, evidências recentes, branch (ou diretório de trabalho em `VCS: NO_VCS`, dispensando ações de branch/PR), decisões com custo e pendências, além das alternativas de integração em texto (manter, preparar PR ou integrar à base confirmada).
Para CADA item listado em `## Fora do julgamento` de `review`, registre uma linha dedicada em `## Decisões e pendências` no formato `- FJ-N — Decisão: <aceitar fora de escopo | reclassificar/corrigir> · Custo se errada: <impacto>` (sem omitir nem duplicar itens; sinalize claramente quando exigir rejeição do gate para `implementar`). Nunca descarte exclusões em silêncio.
Preserve branch, worktree e arquivos; jamais exclua trabalho alheio nem confunda aprovação do relatório com autorização de push/merge/remoção.
