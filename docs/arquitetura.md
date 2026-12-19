# Arquitetura e Conceitos do `devx`

O **`devx`** é um orquestrador CLI/TUI para desenvolvimento assistido por IA construído sobre **Node.js 22+**, **TypeScript**, **Ink + React** e **Microsoft Copilot SDK 2.0** (`@microsoft/copilot-sdk`).

Ele separa **orquestração determinística** (workflows TOML, artefatos, gates humanos, scripts de validação) de **execução inteligente** (agentes com prompts, ferramentas, skills e servidores MCP isolados por etapa).

---

## 1. Visão Geral da Arquitetura

```text
devx CLI / TUI (Ink + React)
        │
        ▼
WorkflowEngine (src/core/workflow-engine.ts)
  ├── WorkflowRegistry   -> workflows/<id>/workflow.toml + raízes de ~/.devx/workflows.lock.toml
  ├── WorkflowStore      -> ~/.devx/store/<id>@<hash>/ e dependências fixadas
  ├── AgentRegistry      -> agents/*.toml do workflow ou do pacote
  ├── SkillRegistry      -> skills/<id>/SKILL.md do workflow ou do pacote
  ├── ToolRegistry       -> tools/*.toml do workflow ou do pacote
  ├── McpRegistry        -> [mcp_servers] nos arquivos config.toml global e local
  ├── ScriptExecutor     -> etapas script, hooks before/after, tools
  ├── ExecutionSandbox   -> LocalSandbox (pronto para Kubernetes)
  └── AgentRuntime
        ├── CopilotSdkRuntime   (produção — Microsoft Copilot SDK 2.0)
        ├── MockAgentRuntime    (--mock — determinístico sem LLM)
        └── RecordReplayRuntime (--record / --replay — cassettes offline)
```

---

## 2. Como funcionam os Agentes e o Isolamento de Contexto

No `devx`, **cada etapa de agente (`kind = "agent"`) cria uma nova sessão isolada no Copilot SDK 2.0** (`client.createSession(...)`):

- **Janela de contexto própria**: o `planner`, o `developer`, o `tester` e o `reviewer` não compartilham o histórico bruto de conversa entre si. Isso evita poluição de contexto e reduz consumo de tokens.
- **Escopo restrito de ferramentas**: cada agente declara quais ferramentas nativas pode usar (`tools = ["view", "grep", "glob"]` para agentes somente leitura, ou omitido para acesso completo).
- **Prompts, modelo e esforço independentes**: cada agente define seu prompt de sistema em `agents/<id>.toml`, podendo ter modelo (`[agent_models]`) e `reasoning_effort` (`[agent_efforts]`) próprios.
- **Carregamento estritamente sob demanda (lazy loading)**:
  - Na descoberta, o catálogo verifica os bytes dos pacotes instalados pelo SHA-256 do lockfile. A interpretação dos agentes, skills e ferramentas continua sob demanda.
  - O pré-gate de uma etapa opcional ocorre antes do carregamento de recursos e dos hooks. O histórico registra decisões humanas com `kind = "optional_stage"`. Pular emite `stage.completed` com tentativa zero, sem criar uma tentativa de execução.
  - A etapa carrega agentes e skills obrigatórias antes de `before`. As definições de ferramentas e MCP são carregadas após o sucesso de `before`. O comando `devx validate` verifica também os recursos referenciados e os caminhos de scripts, sem executá-los.
  - O `CopilotSdkRuntime` também inicia de forma preguiçosa (*lazy start*): um workflow composto apenas por etapas `kind = "script"` (ou cujo `before` falhe antes do agente) **não inicializa o SDK do Copilot**.

---

## 3. Handoff entre Etapas (Artefatos)

Como cada etapa roda em uma sessão isolada, o contexto passa de um agente para o próximo de forma **explícita e controlada** via artefatos:

1. **Legado (`artifact_key`)**: a resposta textual da etapa é salva sob `artifact_key` (ou o ID da etapa de agente quando omitido) e injetada via `{{artifacts.<chave>}}`.
2. **Declarativo (`[artifacts]`, `[[stages.inputs]]`, `[[stages.outputs]]`)**:
   - Artefatos podem ser gravados em disco (ex.: `.devx/specs/<slug>/spec.md`).
   - Etapas seguintes declaram se querem receber o artefato **`inline`** (conteúdo completo no prompt) ou **`path`** (apenas o caminho do arquivo para o agente abrir sob demanda).
   - A publicação do artefato no estado compartilhado e o evento `artifact.saved` só acontecem **depois** que os hooks `after` e o gate de aprovação humana (se houver) forem aprovados.

Consulte [Workflows e Artefatos](./workflows-e-artefatos.md) para a referência completa.

---

## 4. Catálogo Global vs Contexto do Projeto

Desde a **`v0.4.0`**, o `devx` separa claramente o **catálogo global da máquina (`~/.devx/`)** do **contexto local do repositório (`<cwd>/.devx/`)** — sem sobrescrita local de workflows, agentes, skills ou tools:

| Escopo | Caminho | O que guarda |
| --- | --- | --- |
| **Built-ins do `devx`** | `<pacote>/workflows/<id>/`, `agents/`, `skills/`, `tools/` | 6 workflows padrão (`quick-fix`, `feature`, `architecture`, `sdd`, `verify-and-test`, `workflow-author`) e agentes/skills base |
| **Store global** | `~/.devx/store/<id>@<hash>/` + `~/.devx/workflows.lock.toml` | Workflows auto-contidos instalados via `devx workflow add` e suas dependências versionadas |
| **Config global** | `~/.devx/config.toml` | Modelo padrão, `reasoning_effort` e servidores MCP globais |
| **Histórico global** | `~/.devx/sessions/` | Histórico de sessões (`index.json` + `<runId>.json`) com passos, artefatos e métricas de gastos |
| **Config do projeto** | `<cwd>/.devx/config.toml` | Overrides de modelo/effort e servidores MCP específicos deste repositório |
| **Artefatos do projeto** | `<cwd>/.devx/specs/<slug>/` | Artefatos gerados durante a execução (ex.: `spec.md`, `plan.md`, `tasks.md`) |

Cada workflow em pasta (`<id>/workflow.toml`) resolve seus recursos primeiro na sua própria pasta (`agents/`, `skills/`, `tools/`) e usa os recursos embutidos como alternativa. O caminho de `script` é sempre relativo à pasta do pacote que o declara. Consulte [Distribuição e Sub-workflows](./distribuicao-e-subworkflows.md).

---

## 5. Interface TUI e Atalhos

A TUI roda em tela cheia (*alternate screen buffer*) e restaura o terminal automaticamente em qualquer caminho de saída (normal, erro, `Esc`, `Ctrl+C`, `SIGINT`, `SIGTERM`).

### Organização da tela
- **Cabeçalho**: workflow ativo, complexidade, runtime, contador ao vivo de **AI Credits** (`⚡ X AI credits`) e seletor de modelo/effort.
- **Stepper horizontal**: todas as etapas do workflow em 1 linha com status, spinner e duração.
- **Feed agrupado por etapa (accordion inline)**:
  - Por padrão, cada etapa exibe apenas o cabeçalho com resumo compacto das ações (ex.: `3 leituras · 2 edições · 1 comando`), badge de pressão de contexto (`[42% ctx]`) e a ação ao vivo enquanto está rodando.
  - Expandir a etapa mostra as chamadas formatadas em PT-BR; expandir uma chamada mostra os detalhes completos/diff.
- **Modal do Agente (`Ctrl+O` ou clique)**:
  - **Aba `Visão Geral`**: barra e breakdown da janela de contexto real (`session.usage_info` / `session.compaction_complete`), consumo de tokens/créditos da etapa, skills carregadas, tools customizadas, servidores MCP e arquivos modificados.
  - **Aba `Ações`**: lista rolável de todas as chamadas de ferramentas/hooks/scripts da etapa.
  - **Aba `Saída`**: saída completa da etapa com rolagem.
- **Barra de comunicação fixa no rodapé**: permite enviar orientações ao vivo durante a execução ou digitar a próxima tarefa ao terminar.

### Atalhos principais

| Atalho / Ação | O que faz |
| --- | --- |
| `Ctrl+P` | Abre o seletor de modelo e nível de raciocínio (`↑/↓` modelo, `←/→` effort, `Enter` salva, `Espaço` aplica só na próxima execução) |
| `Ctrl+L` | Abre o **Histórico de Sessões e Métricas** (inspecionar sessões passadas, ver gastos agregados, excluir ou retomar com `r` / `Ctrl+R`) |
| `Tab` | Na tela inicial: troca o workflow. Em execução: alterna entre `Atividade` e `Artefatos` |
| `↑` / `↓` / `PgUp` / `PgDn` | Seleciona etapas/ações e rola o feed, artefatos ou modal |
| `Enter` (no feed, com o campo de mensagem vazio) | Expande ou recolhe o accordion da etapa ou os detalhes da chamada |
| `Ctrl+O` | Abre a **Modal do Agente** da etapa selecionada (ou da etapa em andamento) |
| `Ctrl+D` | Abre/fecha o drawer de detalhes de uso, tokens e recursos carregados |
| `Ctrl+T` | Pausa/reativa captura de cliques do mouse SGR (útil para selecionar texto nativamente no terminal) |
| `Ctrl+N` | Após a execução interativa, volta para a tela inicial |
| `Esc` / `Ctrl+C` | `Esc` fecha o painel aberto ou limpa a mensagem durante a execução. `Ctrl+C` encerra a TUI |

### Cliques do Mouse (SGR)
- Clique em uma etapa no feed → seleciona e expande/recolhe o accordion.
- Clique no badge `[XX% ctx]` ou no stepper → abre a **Modal do Agente**.
- Roda do mouse → rola o painel ativo (feed, modal, artefatos ou gate de aprovação).

---

## 6. Modos de Execução da CLI

| Comando | Uso |
| --- | --- |
| `devx` | Abre a TUI interativa |
| `devx run "<tarefa>"` | Executa diretamente na TUI (ou em texto se sem TTY) |
| `devx run "<tarefa>" --headless -y` | Execução não interativa para CI e automações |
| `devx run "<tarefa>" --mock` | Executa sem chamar LLM (usa `MockAgentRuntime` e `MockScriptExecutor`) |
| `devx run "<tarefa>" --record <arquivo.json>` | Grava eventos do Copilot SDK em cassette |
| `devx run "<tarefa>" --replay <arquivo.json>` | Reproduz offline (scripts locais ficam bloqueados por segurança) |
| `devx workflow add <origem>` | Instala workflow auto-contido globalmente em `~/.devx/store/` (Git ou pasta local) |
| `devx workflow list`, `devx workflow update [id]`, `devx workflow remove <id>` | Gerencia workflows instalados e dependências no lockfile global |
| `devx list` | Lista workflows built-in e instalados, agentes/skills base e servidores MCP |
| `devx validate` | Valida workflows, referências e definições de ferramentas e MCP usadas pelos agentes principais e etapas |
| `devx doctor [-w <id>] [--check-network] [--mock] [--json]` | Diagnóstico preflight de ambiente, config, contexto do projeto, variáveis MCP, scripts e autenticação Copilot |
| `devx models` | Lista modelos disponíveis e configuração ativa de modelo/effort |
| `devx history [list \| show \| stats \| delete \| prune]` | Consulta histórico de sessões e métricas de gastos (`~/.devx/sessions/`, filtrado pelo projeto ou `--all`) |
| `devx resume <runId>` | Retoma a primeira etapa pendente ou reexecuta a etapa indicada por `--from-stage` |


### Contexto automático e diagnóstico

O `WorkflowEngine` examina a árvore de workflows e resolve as instruções uma vez no diretório de trabalho do sandbox quando há agentes. A opção `projectContext` da API aceita a configuração já resolvida. Na ausência dela, o motor lê `[project_context]` global e local. Use `disableProjectContext` na API ou `--no-project-context` em `run`, `tui` e `resume` para pular a leitura. A retomada considera o diretório efetivo, inclusive após mudança com `--cwd`.

O runtime inclui o bloco em `systemMessage`. O campo `projectContextSources` no evento inicial e no histórico guarda caminhos relativos, origem, contagens e indicação de truncamento. O conteúdo dos arquivos fica fora desse campo.

O `doctor` percorre as dependências instaladas, valida agentes e subagentes e verifica scripts, hooks e ferramentas sem executá-los. Assim como na execução, os servidores MCP e ferramentas vêm da etapa e do agente principal. Use `--mock` para pular a consulta ao Copilot. A sondagem HTTP dos servidores MCP depende de `--check-network`.

### Persistência e retomada de sessões

O `SessionRecorder` começa em `workflow.started`. Erros de configuração anteriores a esse evento não geram sessões. Cada execução grava um arquivo JSON local com permissões `0600`. A fila agrupa eventos enquanto há uma gravação em andamento. Uma trava de arquivo serializa alterações entre processos e cada arquivo é publicado por renomeação atômica. Os registros individuais permitem reconstruir o índice, inclusive após interrupção entre duas gravações. O motor aguarda a gravação final antes de notificar os assinantes de `workflow.completed`. Uma falha de gravação gera um aviso sem interromper o workflow. A API aceita `sessionStore: null` no harness ou `recordHistory: false` em uma execução.

As métricas somam o uso registrado por sessão e por modelo. O par `sourceSessionId` e `usageId` identifica chamadas repetidas. A taxa de sucesso considera apenas sessões concluídas, abortadas ou com falha. Gravações reais com `--record` entram nos totais. Simulações com `--mock` e reproduções com `--replay` exigem `history stats --include-simulated`.

A retomada cria uma sessão com `resumedFromRunId`. O plano reaproveita entradas pré-carregadas e saídas das etapas anteriores. Arquivos válidos no projeto têm preferência sobre a cópia do histórico. Uma cópia truncada exige substituição por `--artifact` se o arquivo não estiver disponível. A TUI permite consultar outros projetos e restringe a retomada ao projeto aberto. A CLI usa o diretório original ou `--cwd` para um projeto movido. A listagem e as métricas também estão disponíveis por `devx sessions`.
