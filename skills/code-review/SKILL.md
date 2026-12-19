---
name: code-review
description: Lista estruturada de revisão de código focada em corretude, casos extremos, modularidade, rigor da verificação e segurança.
tags: [review, quality]
allowed-tools: [view, grep, glob]
---

# Skill de Revisão de Código

Atue em modo somente leitura (`view`, `grep`, `glob` — não tente executar comandos de shell) e avalie a alteração considerando:
1. **Corretude**: a implementação atende todos os requisitos e critérios de aceite da especificação/plano aprovado?
2. **Casos extremos**: caminhos de erro, entradas inválidas, dados nulos ou ausentes, limites, novas tentativas, cancelamento e portabilidade entre sistemas operacionais.
3. **Modularidade e clareza**: responsabilidades bem separadas, código legível e idiomático na stack do projeto, sem complexidade desnecessária.
4. **Rigor da verificação**: os testes realmente fazem asserções sobre os comportamentos críticos (e não apenas cobrem o caminho feliz), e o relatório comprova a execução das verificações aplicáveis, incluindo build e testes quando pertinentes?
5. **Segurança básica**: tratamento seguro de entradas, URLs, caminhos de arquivo, comandos externos e segredos.
6. **Idioma**: apresente o parecer e as recomendações sempre em português do Brasil (PT-BR), citando arquivos e correções sugeridas.
