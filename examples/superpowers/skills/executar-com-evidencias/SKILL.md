---
name: executar-com-evidencias
description: Executa plano com TDD, registro recuperável e diagnóstico por causa raiz.
---

# Execução com evidências
Execute as tarefas sequencialmente no diretório de trabalho da execução; não delegue por tarefa.
Leia desenho e plano, confira conflitos entre interfaces e registre decisões.
O desenho é autoridade; correções menores do plano exigem decisão documentada,
razão e custo se errada. Mudança de escopo bloqueia implementação até nova aprovação.

Antes de editar, confira o modo registrado na `baseline` e a suíte do projeto alvo:
- Em repositório Git com `HEAD` válido: verifique branch, `HEAD` e status. Com `--worktree`, mantenha a branch gerenciada pelo devx e deixe os checkpoints para o motor. Fora desse modo, em main/master sem autorização explícita para trabalhar na branch, crie uma branch no mesmo diretório. Registre `BASE` e `HEAD` reais e os arquivos alterados.
- Em repositório `UNBORN` ou pasta sem Git (`VCS: NO_VCS`): registre o modo (`UNBORN` ou `NO_VCS`) e os caminhos dos arquivos alterados/criados, preservando a baseline e sem exigir histórico Git ou criação de branch.
Não misture alterações preexistentes; não faça commits, push, merge ou limpeza sem a autorização aplicável ao projeto.

Para comportamento novo: teste mínimo de comportamento real, observe falha pelo
motivo esperado, implemente o mínimo, observe sucesso e só então refatore mantendo
a suíte verde. Erro de infraestrutura não é RED. Não apague trabalho preexistente.
Não declare TDD se não observou a falha; registre exceções autorizadas.

Mantenha registro por tarefa em progresso.md no diretório de artefatos informado no prompt, identificado pelo
plano e execução: concluídas, modo VCS (`BASE`/`HEAD` quando houver Git com `HEAD` válido, ou `UNBORN`/`NO_VCS` com caminhos alterados), comandos, saídas/códigos,
decisões com custo e pendências menores. Leia esse registro antes de repetir tarefas
após interrupção. Não marque tarefa concluída sem seu contrato de verificação.
Esse arquivo é operacional; o artefato capturado implementation consolida o estado
necessário à revisão. Preserve registros; não confunda rascunho com publicação.

Em falhas: reproduza, leia mensagens e alterações recentes, trace a origem através
das interfaces, compare com caso funcional, formule uma hipótese por vez, teste
minimamente e corrija causa com regressão RED→GREEN. Após três tentativas sem
progresso, peça decisão sobre arquitetura; não siga aplicando remendos.

Na devolução por gate, trate feedback como portador dos achados explicitamente
fornecidos pelo humano; review pode não estar publicado ou ainda conter uma versão anterior.
Confira criticidade pelo impacto real, não só pela literalidade da especificação.
Preserve os relatórios do tester e os documentos aprovados. Corrija bloqueantes com regressões; registre justificativas técnicas e pendências
menores. Execute suíte completa, build/lint/tipos aplicáveis e compare resultados
esperados. Relate inclusive falhas preexistentes; não alegue sucesso sem evidências.
