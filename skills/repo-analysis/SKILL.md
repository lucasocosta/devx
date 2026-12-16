---
name: repo-analysis
description: Exploração sistemática do repositório, mapeamento de dependências e coleta de contexto antes de propor alterações.
tags: [analysis, discovery, planning]
allowed-tools: [view, grep, glob]
---

# Skill de Análise de Repositório

1. Inspecione a estrutura do repositório, manifestos de pacotes, configuração TypeScript e testes existentes.
2. Rastreie pontos de chamada e interfaces que tocam o comportamento solicitado antes de propor edições.
3. Identifique premissas de plataforma (separadores de caminho no Windows, convenções ESM no Node 22+) e padrões já adotados.
4. Mantenha a análise baseada em evidências: cite caminhos concretos de arquivos e símbolos, sempre redigindo em português do Brasil (PT-BR).
