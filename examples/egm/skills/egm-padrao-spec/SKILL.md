---
name: egm-padrao-spec
description: Padrão de Especificação de Funcionalidade do EGM — Regra das Alternativas, Riscos e Limites e cobertura estrutural obrigatória.
tags: [egm, revisao, especificacao]
allowed-tools: [view, grep, glob]
---

# Padrão de Especificação de Funcionalidade (EGM)

Uma especificação passa se um engenheiro competente (ou uma sessão de IA sem histórico) consegue compreender a funcionalidade, a motivação de negócio e os trade-offs de design, confirmando que alternativas e riscos principais foram tratados.

## Regra das Alternativas (Obrigatória)
- A especificação **falha** se propuser um único caminho sem comprovar que outras opções viáveis foram avaliadas e rejeitadas por motivos técnicos ou de escopo documentados (complexidade, custo, desempenho, escalabilidade, manutenção).
- Justificativas válidas incluem `Rejeitada pelo autor: <motivo técnico>`. Não atribua rejeição a outra pessoa/mantenedor sem link verificável.

## Riscos e Limites
- A especificação precisa declarar explicitamente suas próprias restrições: modos de falha, implicações de segurança, limites de escalabilidade e como cada risco será mitigado.

## Áreas Essenciais
- **Problema**: dor concreta de negócio ou usuário.
- **Objetivos e Não-Objetivos**: fronteira clara entre o que entra e o que fica de fora.
- **Arquitetura Proposta**: componentes, fluxo de dados e integração com o ecossistema existente.
- **Alternativas Consideradas**: opções descartadas e racional técnico.
- **Riscos e Mitigações**: segurança, escalabilidade, operação e complexidade.
