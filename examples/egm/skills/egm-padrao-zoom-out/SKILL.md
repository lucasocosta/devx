---
name: egm-padrao-zoom-out
description: Padrão Zoom Out do EGM para auditoria de alta altitude — suficiência de contexto, causa raiz, simplicidade/YAGNI, anti-detalhes prematuros e reuso no codebase.
tags: [egm, revisao, arquitetura]
allowed-tools: [view, grep, glob]
---

# Padrão Zoom Out (EGM)

Um design passa se resolve o problema raiz da forma mais simples possível, aproveita a infraestrutura existente, evita otimizações ou recursos especulativos (YAGNI) e mantém fronteiras limpas sem mergulhar em detalhes prematuros de implementação.

## 0. Suficiência de Contexto (Pré-requisito)
- O documento precisa deixar claro *o quê* está sendo construído e *por quê*. Se não for possível determinar o objetivo, reporte imediatamente como `Blocker`.

## 1. Foco no Problema Raiz
- **Sintoma vs. Causa Raiz**: resolva a causa estrutural em vez de remendar sintomas locais.
- **Alinhamento ao Projeto**: confira coerência com a arquitetura e documentação raiz do repositório.

## 2. Simplicidade e Extensibilidade
- **YAGNI**: rejeite abstrações, flags ou caminhos de código criados apenas para requisitos futuros hipotéticos.
- **Otimização Prematura**: rejeite cache, sharding ou filas assíncronas sem gargalo comprovado.
- **Fluxo Minimalista**: minimize o número de componentes atravessados pelos dados.
- **Sem Becos Sem Saída**: mantenha interfaces limpas que permitam evolução sem construir especulação hoje.

## 3. Controle de Altitude (Anti-Weeds)
- Seções de alto nível devem focar em arquitetura, interfaces e fluxos, não em variáveis locais ou helpers triviais.
- Prefira correção estrutural no componente certo a contornos frágeis em camadas erradas.

## 4. Aproveitar o Existente
- **Busca obrigatória no codebase**: antes de aceitar utilitários ou módulos novos, busque no repositório se já existe solução equivalente estável e compatível com as fronteiras de dependência.
- Sinalize anti-padrões conhecidos (burla de autenticação, configuração hardcoded, duplicação de contrato).
