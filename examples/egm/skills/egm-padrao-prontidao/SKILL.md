---
name: egm-padrao-prontidao
description: Padrão de Prontidão de Implementação do EGM — Regra de Decisão Zero, faseamento, fronteira explícita de arquivos (Create/Modify/Delete) e plano de testes.
tags: [egm, revisao, implementacao]
allowed-tools: [view, grep, glob]
---

# Padrão de Prontidão de Implementação (EGM)

Um plano de implementação passa se um engenheiro competente (ou sessão de IA sem histórico) consegue executá-lo corretamente na primeira tentativa, sem adivinhar, sem fazer perguntas esclarecedoras e sem tomar decisões de design por conta própria.

## Regra de Decisão Zero (Obrigatória)
- O plano **não pode deixar decisões arquiteturais ou de design para o implementador**.
- Se o implementador precisar escolher esquema de dados, rota de API, dependência, formato de erro ou tratamento de caso extremo não especificado, o plano **falha** neste padrão.

## Faseamento e Checkpoints
- Divida mudanças amplas em fases incrementais lógicas; cada fase deve deixar o repositório compilável e testável.

## Requisitos Essenciais
- **Fronteira de Arquivos**: lista exata de caminhos relativos ao repositório marcados como `Create`, `Modify` ou `Delete`, adequada para restringir a escrita sem refatorações oportunistas. Use glob apenas para artefatos gerados de nome dinâmico.
- **Passos Acionáveis**: mudanças precisas de lógica, transformações de dados, assinaturas e contratos por arquivo.
- **Plano de Testes**: casos de teste concretos (caminho feliz, casos extremos e caminhos de erro) e comandos de verificação.
