---
name: revisar-e-entregar
description: Revisa impacto, evidências e prepara entrega preservando o ambiente.
---

# Revisão e entrega
Revise o diff completo com BASE/HEAD e compare com desenho, plano e evidências.
A revisão é somente leitura e sem outros revisores. Verifique interfaces, erros,
segurança, compatibilidade, migrações, testes reais e classes de entrada ausentes.
A ausência de um caso no desenho não autoriza quebrar expectativas razoáveis.
Liste forças, achados por gravidade (crítico/importante/menor), arquivo:linha,
impacto e ação, além do que decidiu não julgar e por quê. Dê veredito explícito.
STATUS: PASS apenas sem bloqueantes e com verificação comprovada; senão FAIL.
Um waiver deve ser explícito e justificado, nunca uma aprovação genérica que
silencia falha de testes. Pendências menores e decisões seguem até a entrega.

Entregue resumo, evidências recentes, branch/cwd, decisões com custo e pendências.
Apresente alternativas de integração em texto: manter, preparar PR ou integrar à
base confirmada. Nesta execução apenas prepare a recomendação, preserve branch,
worktree e arquivos; integração é operação posterior explicitamente autorizada.
Jamais exclua arquivos não commitados, ignorados, artefatos ou worktrees alheios.
Não confunda aprovação do relatório com autorização para push/merge/remoção.
