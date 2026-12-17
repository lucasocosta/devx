# devx

Orquestrador CLI/TUI para desenvolvimento de software assistido por IA com **Node.js 22+**, **TypeScript**, **Ink + React**, **Microsoft Copilot SDK 2.0** (`@microsoft/copilot-sdk`) e **TOML workflows** com carregamento estritamente sob demanda de agentes e skills (100% em PT-BR).

## Instalação (direto do GitHub)

Pré-requisito: **Node.js 22+** (`node -v`).

### Instalar globalmente no `PATH` (recomendado)

```bash
npm install -g https://github.com/lucasocosta/devx/releases/latest/download/devx.tgz
```

O `npm` baixa o pacote pré-compilado (`devx.tgz` da última GitHub Release) e registra o comando **`devx`** no seu `PATH` (Linux, macOS e Windows). Depois basta rodar `devx` em qualquer repositório:

```bash
devx --help
devx
```

Para instalar uma versão específica, atualizar ou remover:

```bash
# Fixar uma versão específica:
npm install -g https://github.com/lucasocosta/devx/releases/download/v0.2.7/devx.tgz

# Atualizar para a versão mais recente:
npm install -g https://github.com/lucasocosta/devx/releases/latest/download/devx.tgz

# Desinstalar:
npm uninstall -g devx
```

### Executar sem instalar via `npx`

```bash
npx github:lucasocosta/devx
npx github:lucasocosta/devx -- --help
npx github:lucasocosta/devx -- models --mock
```

### Desenvolvimento local (a partir do clone)

```bash
git clone https://github.com/lucasocosta/devx.git
cd devx
npm install
npm run dev              # executa via tsx sem precisar compilar
npm link                 # opcional: aponta o comando global `devx` para este repo local
```

## Destaques

- **Workflows TOML em PT-BR** (`workflows/*.toml` e overrides por projeto em `.devx/workflows/*.toml`):
  - `quick-fix.toml` (`simple` — Correção Rápida)
  - `feature.toml` (`standard` — Entrega de Feature: analisar e planejar + gate HITL -> desenvolver -> testar <-> corrigir -> revisão de código + gate HITL)
  - `architecture.toml` (`complex` — Arquitetura e Alto Risco: plano arquitetural + subagentes + auditoria de segurança + gates críticos)
  - `sdd.toml` (`standard`/`complex` — **Spec-Driven Development**: `spec` -> `plan` -> `tasks` -> `implement` -> `test` -> `review` com artefatos persistidos em `.devx/specs/<slug>/`, handoff `inline`/`path` e validação de seções obrigatórias)
- **Roteamento Adaptativo**: classifica automaticamente a complexidade da tarefa (`simple` | `standard` | `complex`) e seleciona o workflow TOML correspondente (ou aceita `--workflow <id>`).
- **Carregamento Estritamente sob Demanda (Agentes e Skills)**:
  - `AgentRegistry` (`agents/*.toml`) e `SkillRegistry` (`skills/<id>/SKILL.md`) descobrem IDs sem ler os corpos completos antecipadamente.
  - Cada etapa carrega **apenas** os agentes e skills declarados para ela; skills opcionais ficam descarregadas e são expostas via `SkillProvider` do Copilot SDK 2.0.
- **TUI Full-Screen Stream-First (Ink + React)**:
  - Modo tela cheia em alternate screen buffer (usa a largura do terminal, mantém a barra de comunicação no rodapé, reserva a última linha para a quebra de linha do Ink e restaura o shell ao sair).
  - Contador ao vivo de **AI Credits gastos na sessão** (`⚡ X AI credits`, lido de `assistant.usage` do Copilot SDK 2.0) no cabeçalho e resumo de chamadas e tokens em `[Ctrl+D]`.
  - **Feed agrupado por agente/etapa (accordion inline)** com chamadas de ferramentas unificadas e legíveis em PT-BR (`leu`, `editou`, `buscou`, `comando`), preview inline de ações, badge de pressão de contexto (`[XX% ctx]`) e linha viva para o agente em andamento.
  - **Modal do Agente (`[Ctrl+O]` ou clique na etapa / badge `[XX% ctx]`)** com 3 abas (`Visão Geral`, `Ações`, `Saída`), barra e detalhamento da **janela de contexto real** (`session.usage_info` / `session.compaction_complete`), consumo isolado da etapa, skills carregadas e arquivos modificados.
  - **Suporte a cliques e rolagem de mouse SGR** (com `[Ctrl+T]` para pausar/reativar captura de mouse e restauração garantida ao sair).
  - Stepper horizontal em 1 linha com spinner e tempo por etapa, drawer expansível de detalhes (`[Ctrl+D]`), streaming ao vivo, abas `[Tab]` (`Atividade` / `Artefatos`) com scroll real (`↑/↓`, `PgUp/PgDn`).
  - **Canal interativo fixo** na base para enviar ajustes/orientações ao agente ao vivo durante a execução (`Enter`).
  - **Gates HITL** com leitura completa com scroll, revisão inline (`[r]`), aprovação (`[a/Enter]`), pular (`[s]`) e abortar (`[q]`).
  - **Seletor de Modelo interativo** (`[Ctrl+P]`) na tela inicial com persistência em `.devx/config.toml` / `~/.devx/config.toml` e suporte a modelos por papel (`[agent_models]`).
- **Arquitetura Extensível**: pronta para sandboxes isolados em Kubernetes (`src/sandbox/kubernetes-sandbox.ts`) e integrações GitLab/Jira (`src/integrations/provider.ts`).

## Uso

> Se estiver rodando localmente sem instalação global, substitua `devx` por `npm run dev --`.

```bash
# Abrir a TUI interativa (Tab troca workflow, Ctrl+P troca modelo)
devx

# Listar modelos disponíveis na conta Copilot e configuração ativa
devx models
devx models set claude-sonnet-4.5
devx models set planner=claude-opus-4.5
devx models reset
devx models effort medium
devx models effort planner=high
devx models effort planner=auto
devx models effort reset

# Validar workflows TOML e referências cruzadas (lazy, zero leituras de corpo)
devx validate

# Listar workflows, agentes e skills descobertos
devx list

# Executar tarefa diretamente na TUI com Copilot SDK 2.0 (ou override de modelo)
devx run "Adicionar exportação CSV nos relatórios" --model claude-sonnet-4.5

# Executar fluxo Spec-Driven Development (salva spec.md, plan.md, tasks.md em .devx/specs/<slug>/)
devx run "Criar spec para exportação CSV" -w sdd

# Reaproveitar uma spec pré-existente (pula a etapa spec automaticamente) ou iniciar de uma etapa específica
devx run "Implementar exportação CSV" -w sdd -a spec=.devx/specs/csv/spec.md
devx run "Implementar exportação CSV" -w sdd --from-stage implement -a spec=spec.md -a plan=plan.md -a tasks=tasks.md

# Preview local rápido sem chamadas LLM
devx run "Adicionar exportação CSV nos relatórios" --mock

# Modo headless para CI / scripts
devx run "Corrigir typo no README" --mock --headless --auto-approve

# Gravar sessão real em cassette e reproduzir offline em ms
devx run "Corrigir typo no README" --record .devx/cassettes/quick-fix.json
devx run "Corrigir typo no README" --replay .devx/cassettes/quick-fix.json
```

### Modelo e nível de raciocínio

Abra o seletor com **Ctrl+P**. Use **↑/↓** para escolher o modelo e **←/→** para alternar entre `auto` e os níveis disponíveis. **Enter** salva as duas escolhas em `.devx/config.toml`, **Espaço** aplica apenas à próxima execução e **Esc** cancela. Modelos sem suporte mostram `n/a`. Consulte `devx models` para ver os níveis e o padrão informado pelo SDK.

Use `devx run "Revisar os testes" --model gpt-6-luna --effort high` ou a forma curta `-e high`. Os níveis são `low`, `medium`, `high` e `xhigh`. A opção `--effort auto` deixa a decisão com o SDK nesta execução. Para remover uma configuração local e voltar a herdar o padrão de `~/.devx/config.toml`, use `devx models effort auto` ou `devx models effort reset [agente]`.

Exemplo de configuração do projeto

```toml
default_reasoning_effort = "medium"

[agent_efforts]
planner = "high"
```

O primeiro valor definido prevalece, nesta ordem: opção da execução, `reasoning_effort` da etapa, `default_reasoning_effort` do workflow, `agent_efforts` para o agente, `reasoning_effort` do agente e `default_reasoning_effort` da configuração.

Na aprovação, **Enter** aprova ou envia a revisão se o campo de feedback estiver aberto. Use **↑/↓** ou **PgUp/PgDn** para ler todo o plano. Após a execução interativa, digite outra tarefa e pressione **Enter**, volte ao início com **Ctrl+N** ou saia com **Esc**. O comando `devx run "tarefa"` retorna ao terminal ao terminar, com código 0 em caso de sucesso e 1 em caso de falha ou aborto.

O limite de espera pela resposta do Copilot é de 10 minutos por tentativa. Para alterá-lo, defina `DEVX_STAGE_TIMEOUT_MS` em milissegundos, por exemplo `DEVX_STAGE_TIMEOUT_MS=900000 devx`.

### Pré-visualização da TUI (no repositório)

```bash
npm run ui:preview
```

### Retomar um workflow com artefatos

```bash
devx run "Exportar CSV" -w sdd -a spec=docs/spec.md -a plan=docs/plan.md --from-stage tasks
```

Use uma chave por arquivo dentro do diretório de trabalho. Os arquivos devem ter conteúdo e cumprir as seções exigidas pelo workflow. Caminhos com links simbólicos são recusados. O SDD exige os títulos `## Objetivo`, `## Requisitos` e `## Critérios de Aceite`. A validação ignora maiúsculas, acentos e numeração dos títulos.

Sem `--from-stage`, o motor pula na primeira passagem as etapas cujas saídas obrigatórias já foram fornecidas. Uma etapa com apenas saídas opcionais continua sendo executada. A etapa indicada em `--from-stage` é executada mesmo se já houver um artefato. Na TUI interativa, essas opções valem apenas para a primeira tarefa.

Durante a aprovação, você pode editar os arquivos salvos. Ao aprovar, o motor relê e valida as alterações antes de continuar. Se a pasta da tarefa já existir, o SDD acrescenta o ID da execução ao nome da nova pasta.

## Testes Automatizados (4 Camadas)

```bash
npm test          # Camadas 1-3: Unit + Engine/Mock + Record/Replay + Ink TUI (109 testes)
npm run typecheck # Verificação estrita de TypeScript
npm run test:live # Camada 4 (opt-in): Smoke test real no Copilot SDK 2.0
```
