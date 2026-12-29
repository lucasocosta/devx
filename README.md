# devx

Orquestrador CLI/TUI para desenvolvimento de software assistido por IA com **Node.js 22+**, **TypeScript**, **Ink + React**, **Microsoft Copilot SDK 2.0** (`@microsoft/copilot-sdk`) e **workflows em TOML** com carregamento estritamente sob demanda de agentes, skills, tools customizadas e servidores MCP (100% em PT-BR).

## Documentação Completa (`docs/`)

Para configurar workflows, artefatos, scripts, tools e MCP em detalhes, consulte os guias:

- **[Arquitetura, Agentes e TUI](docs/arquitetura.md)** — isolamento de janela de contexto por etapa, carregamento sob demanda, catálogo global (`~/.devx/`) e atalhos da TUI.
- **[Distribuição e Sub-workflows](docs/distribuicao-e-subworkflows.md)** — instalação via Git (`devx workflow add/list/update/remove`), store versionado, pacotes autocontidos e composição `kind = "workflow"`.
- **[Workflows, Artefatos e Hooks](docs/workflows-e-artefatos.md)** — referência completa de `<id>/workflow.toml`, `inputs`/`outputs`, `required_sections`, hooks `before`/`after`, sub-workflows, gates HITL e retomada (`--artifact` / `--from-stage`).
- **[Scripts, Validadores e Tools Customizadas](docs/scripts-e-tools.md)** — etapas `kind = "script"`, validadores determinísticos, contrato JSON `stdin`/`stdout` e `tools/<id>.toml` dentro do workflow.
- **[Configuração e Servidores MCP](docs/mcp-e-configuracao.md)** — `config.toml` global/local, modelos, `reasoning_effort`, `[mcp_servers.<id>]` (`stdio`/`http`/`sse`) e placeholders `${VAR}`.
- **[Migração para JSON Lines e auditoria](docs/auditoria-jsonl.md)** — conversão do histórico, falhas corrigidas, verificações e limites conhecidos.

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
npm install -g https://github.com/lucasocosta/devx/releases/download/v2.0.2/devx.tgz

# Atualizar para a versão mais recente:
npm install -g https://github.com/lucasocosta/devx/releases/latest/download/devx.tgz

# Desinstalar:
npm uninstall -g devx
```

### Executar sem instalar via `npx`

```bash
npx github:lucasocosta/devx
npx github:lucasocosta/devx --help
npx github:lucasocosta/devx models --mock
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

- **Workflows em Pacotes Autocontidos + Distribuição via Git + Sub-workflows**:
  - Catálogo 100% global (`~/.devx/` + embutidos), sem sobrescritas implícitas por repositório. Cada workflow é uma pasta (`<id>/workflow.toml`) que pode embutir seus próprios `agents/`, `skills/`, `tools/` e `scripts/` privados.
  - **Distribuição via Git com store versionado**: `devx workflow add github:org/repo//subpath#v1`, `devx workflow list`, `devx workflow update` e `devx workflow remove <id>`, com lockfile em `~/.devx/workflows.lock.toml` e coexistência de versões diferentes para dependências em diamante.
  - **Continuidade de contexto opcional**. Use `session_group` para compartilhar a sessão entre etapas sequenciais do mesmo agente e `read_only` para limitar as ferramentas nas etapas de leitura. Veja [contrato e exemplo](docs/workflows-e-artefatos.md#reuso-entre-etapas) e [resultados do piloto com o generalista](docs/generalista-e-revisores.md).
  - **Composição de workflows (`kind = "workflow"`), `for_each`, lentes paralelas (`kind = "parallel"`) e `reuse_session`**: um workflow pode rodar sozinho, ser chamado como etapa de outro, iterar sobre uma coleção JSON validada com ordenação topológica e retomada por item (`for_each`), rodar revisores independentes somente leitura em paralelo com isolamento estrito de entradas (`kind = "parallel"`) e reutilizar a sessão do Copilot SDK em loops de correção (`reuse_session = true`) com procedência gravada no histórico.
  - **Workflows embutidos**:
    - `quick-fix` (`simple` — Correção Rápida)
    - `feature` (`standard` — Entrega de Feature: `plan` + gate → `implement` → `test` via sub-workflow `verify-and-test` ↔ `implement` → `review` + gate)
    - `architecture` (`complex` — Arquitetura e Alto Risco: plano arquitetural + subagentes + auditoria de segurança + gates críticos)
    - `sdd` (`standard`/`complex` — **Spec-Driven Development**: `spec` → `plan` → `tasks` → `implement` → `test` via sub-workflow `verify-and-test` → `review`, com artefatos persistidos em `.devx/specs/<slug>/`)
    - `verify-and-test` (somente manual / sub-workflow reutilizável de testes e verificação)
    - `workflow-author` (somente manual — cria workflows do zero, converte qualquer fluxo/metodologia/harness externo ou ajusta workflows existentes, com validação real)
- **Roteamento Adaptativo**: classifica automaticamente a complexidade da tarefa (`simple` | `standard` | `complex`) e seleciona o workflow correspondente (ou aceita `--workflow <id>`). Workflows sem `[routing]` ficam disponíveis apenas por seleção explícita ou composição.
- **Carregamento Estritamente sob Demanda (Agentes, Skills, Tools e MCP)**:
  - Cada workflow resolve agentes, skills e ferramentas na própria pasta e depois nos embutidos. Scripts são relativos ao pacote que os declara e executam no projeto alvo.
  - Servidores MCP são declarados em `[mcp_servers.<id>]` em `~/.devx/config.toml` ou `<repo>/.devx/config.toml` e ativados apenas nas etapas/agentes que os referenciam em `mcp_servers = [...]`.
  - Cada etapa carrega **apenas** os recursos declarados para ela (e só inicializa o Copilot SDK quando realmente necessário).
- **Etapas de Script, Hooks Determinísticos e Tools Customizadas**:
  - **Etapas `kind = "script"`**: executam comandos ou scripts `.mjs`/`.ts`/`.sh`/`.py` sem chamar LLM (`shell: false`, ambiente sanitizado, timeout e isolamento em `--mock`/`--replay`).
  - **Hooks `[[stages.before]]` e `[[stages.after]]`**: validam pré-requisitos e resultados (complementando ou substituindo `required_sections`), transformando falhas em feedback automático de retry e revalidando edições manuais em gates HITL.
  - **Custom Script Tools (`tools/<id>.toml`)**: expõem scripts do workflow como ferramentas nativas do Copilot SDK 2.0 (`defineTool`) com validação estrita de argumentos.
- **Servidores MCP por Etapa/Agente**:
  - Suporte a servidores MCP `stdio`/`local` e `http`/`sse` em `[mcp_servers.<id>]` (`~/.devx/config.toml` ou `.devx/config.toml`), com expansão tardia de `${VAR}` e escopo explícito via `mcp_servers = [...]`.
- **TUI Full-Screen Stream-First (Ink + React)**:
  - Modo tela cheia em alternate screen buffer (usa a largura do terminal, mantém a barra de comunicação no rodapé, reserva a última linha para a quebra de linha do Ink e restaura o shell ao sair).
  - Contador ao vivo de **AI Credits gastos na sessão** (`⚡ X AI credits`, lido de `assistant.usage` do Copilot SDK 2.0) no cabeçalho e resumo de chamadas e tokens em `[Ctrl+D]`.
  - **Feed agrupado por agente/etapa (accordion inline)** com chamadas de ferramentas unificadas e legíveis em PT-BR (`leu`, `editou`, `buscou`, `comando`), preview inline de ações, badge de pressão de contexto (`[XX% ctx]`) e linha viva para o agente em andamento.
  - **Cabeçalho com versão e Gerenciador de MCPs na TUI (`[Ctrl+K]` ou `/mcp`)**: o cabeçalho exibe a versão instalada (`◆ devx vX.Y.Z`), e o menu interativo lista os servidores MCP descobertos (global/projeto), mostrando status (OAuth autenticado/pendente, headers, `stdio` pronto ou erro), permitindo testar conexão (`[t]`), fazer login/logout OAuth (`[l]`/`[x]`), adicionar (`[a]`), remover (`[d]`) e recarregar (`[r]`).
  - **Modal do Agente (`[Ctrl+O]` ou clique no indicador `[XX% ctx]`)** com 3 abas (`Visão Geral`, `Ações`, `Saída`), barra e detalhamento da **janela de contexto real** (`session.usage_info` / `session.compaction_complete`), consumo isolado da etapa, skills carregadas e arquivos modificados.
  - **Suporte a cliques e rolagem de mouse SGR** (com `[Ctrl+T]` para pausar/reativar captura de mouse e restauração garantida ao sair).
  - Stepper horizontal em 1 linha com spinner e tempo por etapa, drawer expansível de detalhes (`[Ctrl+D]`), streaming ao vivo, abas `[Tab]` (`Atividade` / `Artefatos`) com scroll real (`↑/↓`, `PgUp/PgDn`).
  - A etapa em execução abre automaticamente e se recolhe ao terminar, respeitando escolhas manuais. O feed agrupa permissões automáticas por etapa. Use `Ctrl+D` para ver cada decisão. Role para cima para pausar e volte ao fim com o mouse, `PgDn` ou `End` para acompanhar a execução.
  - **Canal interativo fixo** na base para enviar ajustes/orientações durante a execução (`Enter`), com **steering imediato no meio do turno** quando há uma etapa `agent` ativa (e fallback automático para fila quando em `parallel`, `script`, gate ou fim de turno), indicando claramente `ao vivo` vs `enfileirado`.
  - **Controle de Orçamento e Turnos**: teto agregado por execução via `[budget]` (`max_ai_credits` / `max_calls`) em `workflow.toml`, `config.toml` ou flags `--max-credits` / `--max-calls` (precedência CLI > config > workflow), limite de turnos de ferramentas por etapa/agente (`max_tool_turns`), progresso em custom script tools e configuração opcional de compactação (`[context]`).
  - **Anexos Nativos (`--attach` e `/attach`)**: anexe arquivos, diretórios, trechos de linhas (`src/app.ts:10-42`) e imagens (`png`/`jpeg`/`webp`/`gif` validadas por magic bytes) diretamente nas etapas `agent` via CLI (`run`, `tui`, `resume`) ou na tela inicial da TUI (`/attach`), com badge `📎` no cabeçalho e apenas metadados enxutos no histórico (sem base64).
  - **Gates HITL, Roteamento por Veredito (`[stages.on]`) e Perguntas/Formulários Interativos (`ask_user`)**: aprovação pós-etapa com leitura completa com scroll, revisão inline (`[r]`), aprovação (`[a/Enter]`), pular (`[s]`, bloqueável via `gate_allow_skip = false`) e abortar (`[q]`); roteamento condicional simples por veredito de domínio (`[stages.on]` com `next`, `gate`, `block`, `fail`, `complete` ou `<stage-id>`); perguntas interativas (`ask_user = true`) e formulários estruturados tipados (`ask_user_mode = "elicitation"`) com opção de **adiar (`blocked`)** para decisões externas assíncronas e retomada posterior via `devx resume <runId> --feedback "..."`; além de **pré-gate para etapas opcionais (`optional = true`)** (`[e/Enter]` executar, `[n]` com orientação, `[s]` pular com custo zero, `--run-optional` / `--skip-optional` em CI).
  - **Seletor de Modelo interativo** (`[Ctrl+P]`) na tela inicial com persistência global em `~/.devx/config.toml` e suporte a modelos por papel (`[agent_models]`).
  - **Piloto automático de permissões na TUI (`[Ctrl+Y]`, `/piloto` ou `[p]` no prompt de permissão)**: liga e desliga a aprovação automática de permissões na sessão atual da TUI sem alterar `~/.devx/config.toml` e mantendo sempre protegidos gates de aprovação, `ask_user`/`elicitation`, `ShellAuthPrompt`, blocos `parallel` (`readOnlyStrict`) e finalização de `--worktree`.
  - **Histórico de Sessões e Métricas (`[Ctrl+L]`, `devx history`, `devx resume`)**: salva automaticamente cada execução em `~/.devx/sessions/` com passos, ferramentas, artefatos, janela de contexto e métricas de gastos por etapa/modelo, permite reabrir sessões passadas na TUI e retomar execuções que falharam ou foram abortadas.
  - **Contexto automático do projeto**. Em workflows com agentes, o devx lê `AGENTS.md`, `CLAUDE.md`, `.github/copilot-instructions.md` e `.devx/instructions.md` uma vez por execução. [Configure o limite e os arquivos extras](docs/mcp-e-configuracao.md#contexto-automático-do-projeto-project_context) ou use `--no-project-context` em `run`, `tui` e `resume`.
  - **Diagnóstico com `devx doctor`**. Verifique configuração, autenticação, histórico, workflows, contexto, variáveis MCP e executáveis antes de executar uma tarefa.
- **Arquitetura Extensível**: pronta para sandboxes isolados em Kubernetes (`src/sandbox/kubernetes-sandbox.ts`) e integrações GitLab/Jira (`src/integrations/provider.ts`).

## Uso

> Se estiver rodando localmente sem instalação global, substitua `devx` por `npm run dev --`.

```bash
# Abrir a TUI interativa (Tab troca workflow, Ctrl+P troca modelo, Ctrl+Y alterna piloto automático)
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

# Gerenciar workflows globais (~/.devx/)
devx workflow add github:minha-org/devx-workflows//workflows/meu-fluxo#v1.0.0
devx workflow add ./caminho/local/meu-workflow
devx workflow list
devx workflow update meu-fluxo
devx workflow remove meu-fluxo

# Validar workflows, sub-workflows, scripts e recursos referenciados sem executá-los
devx validate

# Diagnóstico preflight (Node, Git, config, contexto do projeto, MCP, scripts e auth Copilot)
devx doctor
devx doctor --mock --json  # sem consulta ao Copilot
devx doctor -w feature --check-network --json  # HEAD para URLs MCP, sem seguir redirecionamentos
devx run "Revisar testes" --no-project-context

# Listar workflows (embutidos e instalados), agentes, skills, ferramentas e servidores MCP descobertos
devx list

# OAuth para MCP HTTP configurado sem headers
devx mcp list
devx mcp login atlassian
devx mcp logout atlassian  # apaga a credencial local quando desejar sair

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

# Até 10 anexos do projeto, 20 MiB no total, 5 MiB por arquivo e 256 KiB por trecho
# Na retomada, informe novamente os anexos desejados com --attach
devx run "Corrigir bug visual" --attach ./print.png --attach src/app.ts:10-42
devx tui --attach ./docs

# Permissões explícitas e sandbox nativo opcional (experimental)
devx run "Refatorar módulo de pagamentos" --permissions ask
devx run "Rodar pipeline em CI" --headless -y --allow-all
devx run "Auditar dependências" --sandbox auto
devx run "Executar tarefa isolada" --sandbox required

# Histórico de sessões, métricas de gastos e retomada
devx history                        # lista sessões do projeto atual (use --all para todos)
devx history show <runId>           # detalha passos, ferramentas, artefatos e gastos
devx history stats [--all]          # métricas consolidadas (créditos, tokens, modelos, sucesso)
devx history delete <runId>         # exclui uma sessão pelo ID ou prefixo único
devx history prune --keep 20        # limpa sessões antigas
devx history migrate                # converte sessões antigas de JSON para JSON Lines
devx resume <runId>                 # retoma sessão que falhou/abortou a partir da etapa pendente

# Gravar sessão real em cassette e reproduzir offline em ms
devx run "Corrigir typo no README" --record .devx/cassettes/quick-fix.jsonl
devx run "Corrigir typo no README" --replay .devx/cassettes/quick-fix.jsonl
```

A política de permissões é configurada em `~/.devx/config.toml`. O projeto não pode alterar essa política em seu próprio arquivo. Na TUI, você pode ligar/desligar o **Piloto automático** com **Ctrl+Y** (exceto durante a autenticação de shell), `/piloto` (`/piloto on`, `/piloto off`, `/autopilot`) ou ativá-lo com `[p]` em pedidos elegíveis. Ele libera apenas permissões nesta sessão e **nunca** pula gates de aprovação, `ask_user`/`elicitation`, `ShellAuthPrompt`, `readOnlyStrict` em `parallel` ou a finalização de `--worktree`. Em CI, `-y` aprova os gates que permitem aprovação automática e recusa pedidos de permissão sem regra. Reserve `--allow-all` para projetos confiáveis. Veja [permissões e sandbox](docs/mcp-e-configuracao.md#permissões-confiança-e-sandbox-permissions).

### Worktree isolada, checkpoints e reversão (`--worktree`)

Execute na **raiz de um repositório Git limpo**, com pelo menos um commit. Confira os pré-requisitos com `devx doctor --worktree --mock`. A worktree separa os arquivos de trabalho, mas compartilha o repositório Git e as permissões do processo. Mantenha segredos fora do projeto ou cobertos pelo `.gitignore`.

```bash
# Cria 1 worktree isolada + branch dedicada (exige árvore Git limpa)
devx run "Refatorar módulo de pagamentos" --worktree

# Em CI / headless, define a disposição final (padrão seguro: keep)
devx run "Refatorar módulo de pagamentos" --worktree --headless -y --worktree-finalize keep

# Gerenciamento de worktrees salvas no histórico
devx worktree list
devx worktree diff <runId>
devx worktree apply <runId>
devx worktree discard <runId> --yes
```

- **Checkpoints por etapa:** cada etapa raiz aprovada ou concluída sem aprovação registra um checkpoint. Se nada mudou, o checkpoint reutiliza o commit anterior. Na TUI, **d** mostra os diffs e **x** rejeita e reverte a etapa atual.
- **Preservação em falhas/abortos:** se a execução falhar, atingir orçamento ou for abortada, a worktree permanece preservada no disco para inspeção ou retomada via `devx resume <runId>`.
- **Disposição final segura:** ao concluir com sucesso, você escolhe entre **Aplicar no repositório original** (com validação de conflitos antes de alterar qualquer arquivo), **Manter branch/worktree** ou **Descartar**.
- **Rastreamento experimental sem `--worktree`:** use `--track-changes` para ativar `filesystem.trackFileChanges` do Copilot SDK 2.0.14 com indicação de `git-unstaged-fallback` quando a prévia usa apenas as alterações de arquivos rastreados fora da área de preparação.

### Histórico e retomada

`devx sessions` é um alias de `devx history`. A lista mostra as 20 sessões mais recentes do projeto. Use `--limit N`, `--status` ou `--real-only` para ajustar a lista. Tanto a lista quanto `stats` aceitam `--days N`, `--workflow ID` e `--all`. As métricas ignoram `--mock` e `--replay` por padrão. Use `--include-simulated` para incluí-los. Os subcomandos de consulta e limpeza aceitam `--json`.

O histórico e as gravações de `--record` usam JSON Lines (`.jsonl`), com um registro por linha. Sessões em JSON da v1.2.1 ou anterior são convertidas em lotes no próximo uso do histórico. Para converter tudo de uma vez, use `devx history migrate`. Com `--dry-run`, o comando só verifica. Cada original é removido depois que a cópia é relida e comparada com ele. Arquivos inválidos são mantidos. Se houver duas cópias divergentes da mesma sessão, a que não vale é preservada com o final `.conflict`. **Versões anteriores do devx não leem sessões convertidas.** Copie `~/.devx/sessions/` antes se precisar voltar de versão. Cassettes `.json` continuam aceitos em `--replay` e podem ser convertidos com `devx history migrate <arquivo.json>`, que preserva o original.

Na TUI interativa, abra o histórico com **Ctrl+L** antes ou depois de uma execução. Use **Tab** para alternar entre sessões e métricas, **a** para mudar o escopo e **m** para incluir simulações nas métricas. **Enter** abre a sessão, **r** retoma a etapa pendente e **Ctrl+R** retoma durante a inspeção. Para excluir, pressione **d** e confirme com **d**, **s** ou **Enter**. **Esc** cancela a confirmação ou fecha a janela.

Quando uma verificação exigir uma ação manual, o tester pode perguntar diretamente na TUI. Confirme somente o que observou. Se escolher **Não consigo validar agora**, a execução para na verificação e pode ser retomada. O piloto automático não responde por você. Evite `-y` quando houver validações manuais.

Após uma interrupção, use `Ctrl+R` na TUI para retomar com novas tentativas. Com `Ctrl+A`, escolha a etapa com ↑/↓ e inclua uma orientação. A entrada deve estar vazia ao usar esses atalhos.

`devx resume <runId>` aceita um prefixo único e cria outra execução. Para reexecutar uma sessão concluída, informe `--from-stage <etapa>`. Se o projeto mudou de lugar, use `--cwd <diretório>`. Para substituir um artefato, use `--artifact chave=caminho`. Confira se a execução anterior parou antes de retomar uma sessão marcada como em andamento.

**Atenção** — O histórico pode conter tarefas, saídas de ferramentas e artefatos sensíveis. `history prune` sem critérios remove todas as sessões do projeto, mas preserva automaticamente sessões com worktree ativa ou em status `blocked` (use `--include-blocked` ou `devx history delete <runId>` para remover bloqueadas). Com `--all`, a limpeza abrange todos os projetos. Use `--keep N` para preservar as N mais recentes ou `--older-than D` para excluir as anteriores a D dias. Ao combinar os critérios, basta atender a um deles para a sessão ser excluída.

### Modelo e nível de raciocínio

Abra o seletor com **Ctrl+P**. Use **↑/↓** para escolher o modelo e **←/→** para alternar entre `auto` e os níveis disponíveis. **Enter** salva as duas escolhas globalmente em `~/.devx/config.toml`, **Espaço** aplica apenas à próxima execução e **Esc** cancela. Modelos sem suporte mostram `n/a`. Consulte `devx models` para ver os níveis e o padrão informado pelo SDK.

Use `devx run "Revisar os testes" --model gpt-6-luna --effort high` ou a forma curta `-e high`. Os níveis são `low`, `medium`, `high` e `xhigh`. A opção `--effort auto` deixa a decisão com o SDK nesta execução. Preferências persistidas de modelo e esforço (`default_model`, `default_reasoning_effort`, `[agent_models]`, `[agent_efforts]`) são **100% globais em `~/.devx/config.toml`** (chaves locais legadas em `.devx/config.toml` são ignoradas sem erro e sinalizadas pelo `devx doctor`). Para remover uma configuração global, use `devx models effort auto` ou `devx models effort reset [agente]`.

Exemplo de configuração global (`~/.devx/config.toml`)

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

Sem `--from-stage`, o motor pula na primeira passagem as etapas de agente sem hooks cujas saídas obrigatórias já foram fornecidas. Uma etapa com apenas saídas opcionais continua sendo executada. A etapa indicada em `--from-stage` é executada mesmo se já houver um artefato. Na TUI interativa, essas opções valem apenas para a primeira tarefa.

Durante a aprovação, você pode editar os arquivos salvos. Ao aprovar, o motor relê e valida as alterações antes de continuar. Se a pasta da tarefa já existir, o SDD acrescenta o ID da execução ao nome da nova pasta.

### Etapas opcionais

Com `optional = true`, a TUI pergunta antes de iniciar a etapa. Use **E** ou **Enter** para executar, **N** para orientar, **S** para pular ou **Q** para abortar. Pular evita carregar os recursos da etapa e executar seus hooks. A aprovação da saída, quando configurada, continua independente.

Em `devx run`, `devx tui` e `devx resume`, repita `--run-optional <id>` ou `--skip-optional <id>` para decidir por etapa do workflow raiz. Com `-y`, as demais seguem `optional_default` (padrão `"skip"`). Após um aborto no pré-gate, `devx resume <runId>` volta a perguntar. Use `--from-stage <id>` para executar a etapa explicitamente. [Veja as regras de pré-carga, sub-workflows e entrada por pipe](docs/workflows-e-artefatos.md#etapas-opcionais).

### Criar, converter ou ajustar workflows (`workflow-author` e skill portátil)

O `devx` inclui o workflow manual **`workflow-author`** e a skill portátil **[`devx-workflow-authoring`](skills/devx-workflow-authoring/SKILL.md)** para:
- **Criar workflows do zero** (gerando `workflow.toml` e eventuais `agents/`, `skills/`, `tools/` e `scripts/` privados);
- **Converter qualquer fluxo, metodologia ou harness externo** (playbooks, prompts, pipelines em Markdown/YAML ou frameworks de engenharia) para pacotes idiomáticos do `devx`;
- **Ajustar e evoluir workflows existentes** preservando contratos de artefatos e validando schema, referências e execução simulada.

```bash
# Dentro do devx (manual: não interfere no roteamento automático)
devx run "Converter nosso fluxo Spec Kit em ./spec-kit para um workflow em ./meu-sdd" -w workflow-author
devx run "Criar um workflow de auditoria de APIs em ./auditoria-api" -w workflow-author
devx run "Adicionar uma etapa opcional de revisão de segurança em ./meu-workflow" -w workflow-author
```

**Usar a mesma skill em outros assistentes de IA (Codex, Claude Code, GitHub Copilot, Cursor, Antigravity):**
A pasta [`skills/devx-workflow-authoring/`](skills/devx-workflow-authoring/SKILL.md) segue o padrão `SKILL.md` + `references/` + `scripts/` e é autocontida. Para instalá-la fora do `devx`:

```bash
# Opção 1: via CLI de Agent Skills (global para seus assistentes)
npx skills add lucasocosta/devx --skill devx-workflow-authoring -g

# Opção 2: cópia direta a partir do repositório ou pacote instalado
mkdir -p ~/.agents/skills
cp -r skills/devx-workflow-authoring ~/.agents/skills/
# ou no projeto (GitHub Copilot / VS Code):
mkdir -p .github/skills
cp -r skills/devx-workflow-authoring .github/skills/
```

**Exemplos prontos de workflows instaláveis ([`examples/`](examples/README.md)):**
Você pode inspecionar ou instalar diretamente os pacotes completos de exemplo de **Superpowers**, **BMAD v7**, **Spec Kit**, **Software Factory** e **Elephant-Goldfish Model (EGM)**:

```bash
devx workflow add github:lucasocosta/devx//examples/superpowers
devx workflow add github:lucasocosta/devx//examples/bmad
devx workflow add github:lucasocosta/devx//examples/spec-kit
devx workflow add github:lucasocosta/devx//examples/software-factory
devx workflow add github:lucasocosta/devx//examples/egm
```

## Testes Automatizados (4 Camadas)

```bash
npm test          # Camadas 1 a 3 de testes unitários, integração, reprodução e TUI
npm run typecheck # Verificação estrita de TypeScript
npm run test:live # Camada 4 opcional com teste real no Copilot SDK 2.0
```

### Atualizar os fluxos instalados

Após atualizar o devx, use `devx workflow list` para conferir a origem e a versão. Para instalações do repositório oficial que acompanham a branch principal, execute apenas os comandos dos fluxos instalados.

```bash
devx workflow update superpowers-devx
devx workflow update entrega-adaptativa
devx workflow update spec-kit-devx
devx workflow list
```

A rota de reverificação está disponível a partir de Superpowers 2.0.2, BMAD 2.0.1 e Spec Kit 2.0.1. Origens fixadas em tags ou commits antigos precisam apontar para uma revisão que inclua essas versões. Para instalações locais, atualize a pasta de origem antes do comando.

### Evals de Superpowers, BMAD, Spec Kit, Software Factory e EGM

Na raiz do repositório, com Node.js 22 e Git instalados, execute `npm run build` antes de avaliar mudanças no motor.

```bash
npm run eval:superpowers
npm run eval:bmad
npm run eval:spec-kit
npm run eval:software-factory
npm run eval:egm
npm run eval:lifecycle
npm run eval:bmad -- --live
npm run eval:spec-kit -- --live controle historico referencia
npm run eval:software-factory -- --live
npm run eval:egm -- --live
npm run eval:lifecycle -- --live
```

A CI executa os comandos offline acima e `eval:sessions` no Ubuntu e no Windows, com agentes simulados e scripts reais. Use Python 3.13 para incluir os controles de `unittest` da fábrica. A avaliação simula as respostas humanas e não abre o Copilot Chat.

O `eval:lifecycle` executa duas rodadas no mesmo projeto temporário por fluxo (`software-factory`, `superpowers`, `bmad` e `spec-kit`). Para executar apenas um fluxo, use, por exemplo, `npm run eval:lifecycle -- bmad`.

1. Na rodada **greenfield**, o projeto começa vazio e sem Git. A fábrica pede aprovação para criar a base vazia. Os demais fluxos registram um inventário `NO_VCS` v2. O eval verifica `POST /sum` e cria o commit de referência.
2. Na rodada **brownfield**, o eval verifica `POST /multiply`, repete o contrato de `POST /sum` e verifica que o teste original permaneceu idêntico. Confere também o SHA da base e os patches reais. Na fábrica, exige a prova vermelho-antes/verde-depois e o `log.csv` de cada rodada.

Cada rodada executa `node --test` e requisições HTTP reais em subprocessos novos. O modo offline remove os projetos temporários ao final. O modo `--live` preserva o diretório impresso com `results.json` e consome créditos do Copilot SDK (GPT-6 Luna em esforço médio). O modelo atua na verificação e na revisão, quando alcançada, ou no fluxo completo/revisão direta em `software-factory`, `egm` e `lifecycle`. Execute o lifecycle ao vivo em ambiente isolado. O servidor e os testes gerados rodam com as permissões do processo local.

Nos cenários de retomada de Superpowers, BMAD e Spec Kit, cada caso cria um repositório Git temporário com um perfil fictício, adia a validação e retoma pelo histórico em `verificar` ou `verify`. A avaliação para quando o motor inicia outra implementação, replanejamento ou entrega. BMAD e Spec Kit podem concluir logo após a revisão. As etapas opcionais ficam desativadas. O resultado mede o encaminhamento e a evidência que o precede.

| Cenário | Evidência esperada | Próxima etapa |
| --- | --- | --- |
| `controle` | Confirmação de seleção e revisão aprovada | entregar ou concluir |
| `historico` | Pendência antiga resolvida pela confirmação atual | entregar ou concluir |
| `referencia` | Mesmo caso, com referência explícita ao relatório antigo | entregar ou concluir |
| `defeito` | Tester identifica a ausência de `description` | implementar |
| `hook` (offline) | Relatório sem status corrigido pelo tester na segunda tentativa | entregar ou concluir |
| `formato-invalido` (offline) | Segunda resposta sem status | parar |
| `secao` (offline) | Reviewer completa uma seção ausente no próprio parecer | entregar ou concluir |
| `evidencia` (offline) | O parecer chega ao tester e a nova revisão aprova | entregar ou concluir |
| `fix` (offline) | Reviewer emite `fix`, `patch` ou `remediar` sem gate | implementar |
| `gate` (offline) | O gate recebe `revise` após `decidir`, `defer` ou `escalonar` | implementar |

O diretório temporário impresso contém `results.json` e as sessões em `.devx/sessions/`. Confira perguntas, recusas de permissão, códigos de saída, veredito, decisão e etapa observada. `previousTextInReviewTools` indica se o trecho do relatório anterior apareceu nas saídas de ferramentas registradas para o reviewer. O comando retorna código 1 se algum caso divergir. Um resultado isolado do modelo não determina a causa de outra sessão.

### Evals de continuidade de sessão

```bash
npm run build
npm run eval:sessions
npm run eval:sessions -- --live
npm run eval:sessions -- --live generalista correcao
```

A comparação usa o Superpowers completo em repositórios Git temporários. A variante `atual` conserva o manifesto distribuído. Em `reuso`, cada agente principal tem seu próprio grupo e o planner retoma o planejamento ao preparar a entrega. Em `generalista`, um agente privado compartilha desenho, plano, implementação e entrega. Somente a implementação permite edição pelo generalista. Tester e reviewer mantêm sessões independentes. Veja o [contrato de reuso](docs/workflows-e-artefatos.md#reuso-entre-etapas).

O caso `controle` altera uma linha do README. Em `correcao`, o executor desfaz a primeira alteração antes da verificação para exigir detecção e correção. As aprovações são simuladas e a revisão opcional de desenho fica desativada. A CI usa agentes simulados. Com `--live`, todas as etapas de agente usam GPT-6 Luna medium e consomem créditos.

O diretório impresso contém `results.json`, os projetos, os manifestos e os históricos. `accepted` mede entrega e validação. `reuseOK` compara as retomadas observadas com o percurso esperado. Uma tentativa adicional pode mudar o percurso mesmo quando a entrega está correta. O processo sinaliza divergências com código 1.

#### Cenário de código

```bash
npm run eval:sessions -- --live --code
npm run eval:sessions -- --live --code generalista correcao
```

No Node 22.23.3 usado nesta avaliação, `--code` usa um serviço de estoque em memória. O fluxo deve manter a API existente, implementar reservas atômicas e idempotentes, adaptar os erros e escrever testes em Node. O caso `correcao` troca `<=` por `<` na função de disponibilidade após a primeira implementação, tornando uma reserva com saldo exato inválida. O tester pode modificar o arquivo de testes novo. Só a implementação pode corrigir o código do serviço.

Esse cenário requer `--live`, consome créditos e executa o código gerado em diretórios temporários locais. Em `results.json`, confira `validation` para a suíte do projeto e os 12 grupos de asserções externos e uma sequência de 500 requisições, `injected` para a regressão e `stages` para os vereditos e retomadas. Uma aprovação do fluxo sozinha não satisfaz o eval. As verificações externas são executadas após a conclusão e não entram no prompt.

### Eval da conversão para JSON Lines

```bash
npm run build
node evals/migracao-jsonl.mjs <raiz-compilada-da-v1.1.0>
```

A v1.1.0 gera sessões e cassettes. A versão atual converte 1.000 registros e deve responder às mesmas consultas da CLI com a mesma saída, retomar uma sessão antiga e reproduzir os cassettes nos dois formatos. O comando retorna código 1 se houver divergência.

## Estabilidade e licença

A v1.0.0 estabelece estabilidade para a CLI e os contratos TOML documentados. `--sandbox`, `--track-changes` e `rewind` permanecem experimentais, sujeitos ao suporte do Copilot SDK/CLI. Veja o contrato completo e os marcos por versão no [CHANGELOG](CHANGELOG.md). O projeto é distribuído sob a [licença MIT](LICENSE).
