---
name: repo-analysis
description: Exploração sistemática do repositório, identificação da stack real, mapeamento de dependências e coleta de contexto antes de propor alterações.
tags: [analysis, discovery, planning]
allowed-tools: [view, grep, glob]
---

# Skill de Análise de Repositório

1. Inspecione a estrutura do repositório, manifestos de projeto/dependências, scripts de build/lint/teste e arquivos de instruções já existentes para identificar a stack real.
2. Se o repositório estiver vazio (projeto novo), registre isso explicitamente e não assuma a stack do orquestrador `devx` como padrão oculto — respeite a linguagem/stack solicitada pelo usuário ou trate a escolha como decisão arquitetural explícita.
3. Rastreie pontos de chamada, contratos e interfaces que tocam o comportamento solicitado antes de propor edições.
4. Identifique convenções já adotadas no projeto e premissas de plataforma (ex.: caminhos entre Windows e POSIX) antes de sugerir mudanças.
5. Mantenha a análise baseada em evidências: cite caminhos concretos de arquivos e símbolos, sempre redigindo em português do Brasil (PT-BR).
