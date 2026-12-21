---
name: revisar-e-entregar
description: Revisa diff real, impacto, evidências e prepara entrega preservando o ambiente.
---

# Revisão e entrega
Com Git, revise o diff completo fornecido em `diff_evidencia` (incluindo arquivos novos e alterações pós-testes) e compare com desenho, plano e `test_report`.
Com `VCS: NO_VCS`, o diff é dispensado. Inspecione diretamente código, implementação e testes. Não solicite snapshots, inventário ou criação de repositório. Na entrega, informe o diretório de trabalho e dispense ações de branch ou PR.
A revisão é somente leitura e sem outros revisores. Verifique interfaces, erros, segurança, compatibilidade, migrações, testes reais e classes de entrada ausentes. A ausência de um caso no desenho não autoriza quebrar expectativas razoáveis.
Liste forças, achados por gravidade (crítico/importante/menor), arquivo:linha, impacto e ação, além do que decidiu não julgar e por quê.
Encerre a revisão com uma linha isolada `VERDICT: pass` (apenas sem bloqueantes e com verificação comprovada), `VERDICT: reverificar` (falta apenas evidência atual), `VERDICT: fix` (quando houver bloqueantes objetivos para devolver à implementação) ou `VERDICT: decidir` (quando houver dilema que exija aprovação humana obrigatória). Um waiver exige decisão humana explícita, nunca silencia falha de testes.

Na entrega, apresente resumo, evidências recentes, branch/cwd, decisões com custo e pendências, além das alternativas de integração em texto (manter, preparar PR ou integrar à base confirmada). Preserve branch, worktree e arquivos; jamais exclua trabalho alheio nem confunda aprovação do relatório com autorização de push/merge/remoção.
