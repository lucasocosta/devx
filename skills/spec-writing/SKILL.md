---
name: spec-writing
description: Produz especificações funcionais claras e verificáveis (Spec-Driven Development) em PT-BR com requisitos, escopo, casos extremos e critérios de aceite.
tags: [spec, sdd, planning, requirements]
---

# Skill de Especificação (Spec-Driven Development)

Redija especificações objetivas, sem ambiguidade e **em português do Brasil (PT-BR)**, estruturadas para servir como contrato único para planejamento técnico, quebra em tarefas, implementação e revisão:

- `## Objetivo`: problema de negócio/usuário, resultado esperado e o que está explicitamente **fora de escopo**.
- `## Requisitos`: requisitos funcionais numerados (`RF-01`, `RF-02`...) e não-funcionais (`RNF-01`...) — contratos de entrada/saída, comportamento de erro, compatibilidade e segurança.
- `## Casos Extremos`: entradas inválidas, limites, concorrência, ausência de dados e cenários de falha.
- `## Critérios de Aceite`: lista verificável (Given/When/Then ou checklist objetivo) que os testes e a revisão usarão para validar a entrega.

Evite detalhes prematuros de implementação na especificação; foque em **o quê** e **por quê**, mantendo caminhos e símbolos do repositório exatos quando citados. Em repositórios vazios sem stack definida pelo usuário, não presuma a stack do `devx` — registre a escolha tecnológica como decisão aberta para o plano técnico.
