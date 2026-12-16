---
name: code-review
description: Lista estruturada de revisão de código focada em corretude, casos extremos, segurança de tipos e cobertura de testes.
tags: [review, quality]
allowed-tools: [view, grep, glob]
---

# Skill de Revisão de Código

Avalie a alteração considerando:
1. **Corretude**: a implementação atende todos os requisitos do plano aprovado?
2. **Casos extremos**: caminhos de erro, arquivos ausentes, TOML inválido, tratamento de novas tentativas e cancelamento e caminhos multiplataforma.
3. **Modularidade**: as responsabilidades de SDK, sandbox, UI e orquestração estão bem desacopladas?
4. **Testes**: os testes automatizados comprovam o novo comportamento sem desacelerar o CI nem exigir cliques manuais?
5. **Idioma**: apresente o parecer e as recomendações sempre em português do Brasil (PT-BR).
