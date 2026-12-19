---
name: entrega-construcao
description: Implementação rastreável de uma story com notas de progresso e verificações proporcionais.
tags: [implementacao, testes]
---

# Construção rastreável

Leia o plano e seus contratos por caminho no cwd do projeto. Mantenha intenção/invariantes aprovados e preserve alterações alheias. Baseline é o identificador completo obtido do VCS antes de editar; preserve a baseline original em correções. Sem VCS, declare NO_VCS e a limitação de comparação.

Implemente tarefas em ordem, preferindo a menor solução que entrega o comportamento. Prove casos da matriz e cada critério com testes executados; teste não registrado, filtrado ou pulado não prova cobertura. Execute verificações proporcionais à mudança e exigidas pelo projeto; registre comandos, saídas e códigos. Não enfraqueça expectativas para encaixar o código. Falha essencial é trabalho incompleto.

A saída capturada descreve delta/progresso, decisões técnicas, arquivos, tarefas restantes, evidências e desvios; nunca edite capturas anteriores para simular estado mutável. Preserve histórico relevante na nova tentativa. Questões de intenção exigem replanejamento com feedback explícito. Não faça reversões amplas, commits, pushes ou modificações de tickets/governança por conta própria. Status máximo proposto é built; done é decisão posterior da pessoa.
