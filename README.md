# devx

Orquestrador CLI/TUI para desenvolvimento de software assistido por IA com **Node.js 22+**, **TypeScript**, **Ink + React**, **Microsoft Copilot SDK 2.0** (`@microsoft/copilot-sdk`) e **TOML workflows** com carregamento estritamente sob demanda de agentes e skills (100% em PT-BR).

## Destaques

- **Workflows TOML em PT-BR** (`workflows/*.toml` e overrides por projeto em `.devx/workflows/*.toml`):
  - `quick-fix.toml` (`simple` — Correção Rápida)
  - `feature.toml` (`standard` — Entrega de Feature: analisar e planejar + gate HITL -> desenvolver -> testar <-> corrigir -> revisão de código + gate HITL)
  - `architecture.toml` (`complex` — Arquitetura e Alto Risco: plano arquitetural + subagentes + auditoria de segurança + gates críticos)
- **Roteamento Adaptativo**: classifica automaticamente a complexidade da tarefa (`simple` | `standard` | `complex`) e seleciona o workflow TOML correspondente (ou aceita `--workflow <id>`).
- **Carregamento Estritamente sob Demanda (Agentes e Skills)**:
  - `AgentRegistry` (`agents/*.toml`) e `SkillRegistry` (`skills/<id>/SKILL.md`) descobrem IDs sem ler os corpos completos antecipadamente.
  - Cada etapa carrega **apenas** os agentes e skills declarados para ela; skills opcionais ficam descarregadas e são expostas via `SkillProvider` do Copilot SDK 2.0.
- **TUI Stream-First (Ink + React)**:
  - Stepper horizontal em 1 linha com spinner e tempo por etapa, drawer expansível de detalhes (`[Ctrl+D]`), streaming ao vivo, abas `[Tab]` (`Atividade` / `Artefatos`) com scroll real (`↑/↓`, `PgUp/PgDn`).
  - **Canal interativo fixo** na base para enviar ajustes/orientações ao agente ao vivo durante a execução (`Enter`).
  - **Gates HITL** com leitura completa com scroll, revisão inline (`[r]`), aprovação (`[a]`), pular (`[s]`) e abortar (`[q]`).
  - **Seletor de Modelo interativo** (`[Ctrl+P]`) na tela inicial com persistência em `.devx/config.toml` / `~/.devx/config.toml` e suporte a modelos por papel (`[agent_models]`).
- **Arquitetura Extensível**: pronta para sandboxes isolados em Kubernetes (`src/sandbox/kubernetes-sandbox.ts`) e integrações GitLab/Jira (`src/integrations/provider.ts`).

## Uso

```bash
# Abrir a TUI interativa (Tab troca workflow, Ctrl+P troca modelo)
npm run dev

# Pré-visualização interativa de todas as cenas da TUI sem chamadas LLM
npm run ui:preview

# Listar modelos disponíveis na conta Copilot e configuração ativa
npm run dev -- models
npm run dev -- models set claude-sonnet-4.5
npm run dev -- models set planner=claude-opus-4.5
npm run dev -- models reset

# Validar workflows TOML e referências cruzadas (lazy, zero leituras de corpo)
npm run dev -- validate

# Listar workflows, agentes e skills descobertos
npm run dev -- list

# Executar tarefa diretamente na TUI com Copilot SDK 2.0 (ou override de modelo)
npm run dev -- run "Adicionar exportação CSV nos relatórios" --model claude-sonnet-4.5

# Preview local rápido sem chamadas LLM
npm run dev -- run "Adicionar exportação CSV nos relatórios" --mock

# Modo headless para CI / scripts
npm run dev -- run "Corrigir typo no README" --mock --headless --auto-approve

# Gravar sessão real em cassette e reproduzir offline em ms
npm run dev -- run "Corrigir typo no README" --record .devx/cassettes/quick-fix.json
npm run dev -- run "Corrigir typo no README" --replay .devx/cassettes/quick-fix.json
```

## Testes Automatizados (4 Camadas)

```bash
npm test          # Camadas 1-3: Unit + Engine/Mock + Record/Replay + Ink TUI (51 testes)
npm run typecheck # Verificação estrita de TypeScript
npm run test:live # Camada 4 (opt-in): Smoke test real no Copilot SDK 2.0
```
