---
name: egm-drift
description: Protocolo egm-drift-report do EGM — detecção de divergências entre documento de design e código-fonte real, somente leitura, com evidência dupla e ação proposta.
tags: [egm, drift, auditoria]
allowed-tools: [view, grep, glob]
---

# Detecção de Drift Design vs. Código (`egm-drift-report`)

Atue estritamente em modo somente leitura: **nunca edite código nem documentos**.

## Procedimento
1. Leia integralmente o documento de design alvo e identifique intenções, comportamentos, arquivos, campos, símbolos e contratos citados.
2. Localize no repositório os arquivos reais correspondentes via `glob`/`grep` e leia o estado atual com `view`.
3. Reporte **APENAS divergências reais** (não descreva o que já bate):
   - Funcionalidades ausentes no código;
   - Modelos/esquemas incompletos ou campos divergentes;
   - Atalhos/hardcoding onde lógica dinâmica foi especificada;
   - Divergência arquitetural de padrão ou biblioteca.
4. Se o código corresponder integralmente ao design, escreva `"Nenhum drift detectado."`.

## Formato Obrigatório por Divergência (ordenado: `High` → `Medium` → `Low`)
- **`[High | Medium | Low] <Classificação>`**: `<descrição objetiva da divergência>`
  - **Design**: `<caminho/seção/linha e requisito>`
  - **Código**: `<arquivo:linha ou buscas realizadas sem correspondência>`
  - **Registro** *(apenas para `Intentional deviation`)*: `<commit, issue, comentário ou design posterior que documenta o desvio>`
  - **Prioridade**: `<justificativa em uma frase>`
  - **Ação proposta**: `Code change` | `Design correction` | `Accept deviation` *(nunca proponha `Code change` para `Intentional deviation`)*

Classificações permitidas:
- `Missing implementation` — o design exige e o código não tem vestígio.
- `Intentional deviation` — o código diverge intencionalmente com registro rastreável.
- `Unexplained deviation` — o código diverge sem registro que explique o motivo.
