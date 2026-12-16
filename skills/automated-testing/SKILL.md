---
name: automated-testing
description: Criação de testes Vitest rápidos e determinísticos usando fakes, testes de contrato, replay de cassettes e ink-testing-library.
tags: [testing, vitest, quality]
---

# Skill de Testes Automatizados

- Mantenha a suíte de testes padrão rodando em poucos segundos e 100% determinística (zero chamadas reais de LLM ou rede).
- Teste o comportamento pelos contratos públicos: validação de schema TOML, invariantes de carregamento sob demanda, transições de estado do workflow e interações na TUI Ink.
- Use `MockAgentRuntime` roteirizado para ciclos multi-etapa (rejeitar/revisar, falha de teste -> correção do dev) e `RecordReplayRuntime` para reproduzir rastros capturados do SDK.
- Proteja testes smoke ao vivo do SDK atrás de uma flag explícita de opt-in (`DEVX_LIVE_TESTS=1`).
- Escreva os relatórios e diagnósticos sempre em português do Brasil (PT-BR).
