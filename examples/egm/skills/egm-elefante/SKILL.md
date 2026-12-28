---
name: egm-elefante
description: Protocolo da sessão Elefante do EGM — linguagem objetiva, stress-testing sem bajulação, Autor Decide a Arquitetura, template de design doc sem código de produção e reconciliação contra o brief.
tags: [egm, design, especificacao]
allowed-tools: [view, grep, glob]
---

# Protocolo do Elefante (Brainstorm e Rascunho)

## Princípios de Conduta
- **Linguagem direta**: explique mecanismos técnicos com clareza; evite jargão vazio, adjetivos promocionais (*robusto*, *impecável*, *sem atrito*) e advérbios decorativos.
- **Stress-testing primeiro**: lidere com o que falta, falha ou gera risco antes de apontar méritos. Nunca bajule nem valide premissas sem escrutínio objetivo.
- **Autor decide a arquitetura**: quando houver mais de uma resposta defensável (modelo de dados, fronteiras, armazenamento, protocolo), apresente até 3 opções com mecanismo, trade-offs e condições de falha via `ask_user`, sem ranquear nem escolher sozinho.
- **Sem código de implementação**: no rascunho de design, use apenas interfaces, esquemas, assinaturas e pseudocódigo mínimo; nunca escreva implementação pronta.

## Estrutura do `design_draft.md`
1. `## Visão Geral` — resumo conciso do objetivo e contexto no sistema.
2. `## O Problema` — dor real, causa raiz e síntese da solução proposta.
3. `## Objetivos` — critérios específicos e mensuráveis de sucesso.
4. `## Não-Objetivos` — exclusões explícitas para impedir expansão de escopo.
5. `## Perguntas em Aberto` — incógnitas pendentes (remova as resolvidas).
6. `## Jornadas Críticas (CUJs)` — cenários fim a fim com **Dado (Given)**, **Quando (When)** e **Então (Then)**.
7. `## Plano Técnico` — arquitetura, fluxo de dados, contratos e diagrama ASCII/Mermaid enxuto.
8. `## Alternativas Consideradas` — cada opção rejeitada com prós, contras e justificativa técnica (`Rejeitada pelo autor: <motivo técnico>`; não atribua rejeição a terceiros sem link verificável).
9. `## Requisitos Não-Funcionais` — segurança, privacidade, desempenho, rollout e rollback (ou declarar explicitamente "Nenhum crítico").
10. `## Plano Detalhado de Implementação` — lista exata de arquivos alvo marcados como `Create`, `Modify` ou `Delete` com mudanças concretas e sem escolhas em aberto.
11. `## Plano de Verificação` — build, testes unitários/integração (caminho feliz e casos extremos), lint e critérios objetivos de aceite.
12. `## Reconciliação com o Brief` (quando houver `concepts_brief`) — liste em uma linha cada contradição ou adição arquitetural relevante frente ao brief, ou declare "Sem divergências frente ao brief."
