---
name: automated-testing
description: Verificação independente com testes automatizados rápidos e determinísticos, auditoria de asserções, checagem de build e smoke tests do entregável.
tags: [testing, verification, quality]
---

# Skill de Verificação e Testes Automatizados

- **Não confie só no resumo da implementação nem nos nomes dos testes**: leia os arquivos alterados e o corpo das asserções para confirmar se cada requisito, critério de aceite e caso extremo está realmente verificado.
- **Cubra lacunas ativamente**: para mudanças de comportamento, se faltarem testes ou se algum teste não fizer asserção sobre um comportamento importante (ex.: flags parciais, códigos de saída, erros, valores nulos/limites), adicione ou fortaleça os testes usando as ferramentas do projeto. Na ausência de uma suíte, prefira os recursos nativos da linguagem ou um exemplo reproduzível.
- **Mantenha a suíte padrão rápida e determinística**: use fakes, stubs ou servidores locais para isolar rede, APIs externas e serviços pagos; proteja testes de integração ao vivo atrás de opt-in explícito (ex.: variável de ambiente).
- **Valide o artefato real, não apenas mocks**: além da suíte automatizada, execute as checagens aplicáveis do projeto (ex.: typecheck/lint e build) e, quando houver entregável executável (CLI, script ou serviço), rode um teste prático de fumaça (ex.: ajuda, validação de erro, fluxo principal em ambiente controlado).
- **Relatório baseado em evidências**: liste exatamente os comandos executados, o que passou ou falhou e o que eventualmente não pôde ser executado — nunca afirme que algo passou apenas com base no resumo de outra etapa.
- Escreva os relatórios e diagnósticos sempre em português do Brasil (PT-BR).
