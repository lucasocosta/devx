# Arquitetura e Conceitos do `devx`

O **`devx`** é um orquestrador CLI/TUI para desenvolvimento assistido por IA construído sobre **Node.js 22+**, **TypeScript**, **Ink + React** e **Microsoft Copilot SDK 2.0** (`@microsoft/copilot-sdk`).

Ele separa **orquestração determinística** (workflows TOML, artefatos, gates humanos, scripts de validação) de **execução inteligente** (agentes com prompts, ferramentas, skills e servidores MCP isolados por etapa).

Veja o [piloto de generalista com revisões independentes](generalista-e-revisores.md) para comparar o consumo de contexto no Superpowers.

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
  ├── ExecutionSandbox   -> LocalSandbox / GitWorktreeSandbox / KubernetesSandbox
  └── RuntimeRegistry    -> AgentRuntime (contrato neutro; único adaptador SDK em src/runtime/copilot-runtime.ts)
        ├── copilot             (CopilotSdkRuntime — Microsoft Copilot SDK 2.0)
        ├── mock                (MockAgentRuntime — --mock / --runtime mock)
        └── RecordReplayRuntime (--record / --replay — cassettes offline)
```

---

## 2. Como funcionam os Agentes e o Isolamento de Contexto

Por padrão, cada etapa de agente (`kind = "agent"`) cria uma sessão isolada no Copilot SDK 2.0 (`client.createSession(...)`). A opção `reuse_session = true` permite retomar uma sessão compatível da mesma etapa (`resumeSession(...)`), após execução limpa e `disconnect()` confirmado:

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

Entre etapas distintas, o contexto passa de um agente para o próximo de forma **explícita e controlada** via artefatos:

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
| **Config global** | `~/.devx/config.toml` | Modelo/effort, permissões, MCP, orçamento, contexto e finalização da worktree |
| **Histórico global** | `~/.devx/sessions/` | Histórico de sessões (`index.jsonl` + `<runId>.jsonl`) com passos, artefatos e métricas de gastos |
| **Config do projeto** | `<cwd>/.devx/config.toml` | MCP, orçamento e contexto do repositório. Modelo, esforço e `[permissions]` locais são ignorados |
| **Artefatos do projeto** | `<cwd>/.devx/specs/<slug>/` | Artefatos gerados durante a execução (ex.: `spec.md`, `plan.md`, `tasks.md`) |

Cada workflow em pasta (`<id>/workflow.toml`) resolve seus recursos primeiro na sua própria pasta (`agents/`, `skills/`, `tools/`) e usa os recursos embutidos como alternativa. O caminho de `script` é sempre relativo à pasta do pacote que o declara. Consulte [Distribuição e Sub-workflows](./distribuicao-e-subworkflows.md).

---

## 5. Interface TUI e Atalhos

A TUI roda em tela cheia (*alternate screen buffer*) e restaura o terminal automaticamente em qualquer caminho de saída (normal, erro, `Esc`, `Ctrl+C`, `SIGINT`, `SIGTERM`, `SIGHUP`).

O texto de agentes, ferramentas, arquivos, workflows e issues é exibido sem sequências de controle do terminal, tanto na TUI quanto em `--headless`. O histórico e os artefatos guardam o conteúdo original.

### Organização da tela
- **Cabeçalho**: workflow ativo, complexidade, runtime, contador ao vivo de **AI Credits** (`⚡ X AI credits`) e seletor de modelo/effort. Sem orçamento, o contador soma as tarefas abertas na mesma TUI. Com orçamento, mostra o consumo da execução atual contra o teto, incluindo uma única vez o uso anterior de uma retomada.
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
| `Ctrl+Y` / `/piloto on` / `/piloto off` | Alterna o Piloto automático da sessão para permissões elegíveis |
| `Ctrl+P` | Abre o seletor de modelo e nível de raciocínio (`↑/↓` modelo, `←/→` effort, `Enter` salva, `Espaço` aplica só na próxima execução) |
| `Ctrl+L` | Abre o **Histórico de Sessões e Métricas** (inspecionar sessões passadas, ver gastos agregados, excluir ou retomar com `r` / `Ctrl+R`) |
| `Tab` | Na tela inicial: troca o workflow. Em execução: alterna entre `Atividade` e `Artefatos` |
| `↑` / `↓` / `PgUp` / `PgDn` | Seleciona etapas/ações e rola o feed, artefatos ou modal |
| `Ctrl+R` / `Ctrl+A` | Com a entrada vazia após uma interrupção, retoma ou permite escolher a etapa com ↑/↓ e digitar uma orientação. Enter confirma e Esc cancela. |
| `End` | Volta ao fim da atividade e retoma a rolagem automática |
| `Enter` (no feed, com o campo de mensagem vazio) | Expande ou recolhe o accordion da etapa ou os detalhes da chamada |
| `Ctrl+O` | Abre a **Modal do Agente** da etapa selecionada (ou da etapa em andamento) |
| `Ctrl+D` | Mostra ou oculta permissões individuais, uso, tokens e recursos carregados |
| `Ctrl+T` | Pausa/reativa captura de cliques do mouse SGR (útil para selecionar texto nativamente no terminal) |
| `Ctrl+N` | Após a execução interativa, volta para a tela inicial |
| `Esc` / `Ctrl+C` | `Esc` fecha o painel aberto ou limpa a mensagem durante a execução. `Ctrl+C` encerra a TUI, inclusive em um formulário; em um pedido de permissão aborta a execução e em uma senha cancela só a autenticação |

Quando um pedido (gate, permissão, pergunta, formulário, senha ou finalização da worktree) abre enquanto há uma mensagem em edição, o teclado continua na mensagem. Ela aparece no topo com o aviso `Enter envia · Esc descarta`, e os atalhos do pedido só valem depois de uma dessas teclas. Se o campo estiver vazio, mas houve digitação no último segundo, a TUI ignora as teclas até uma pausa de 0,4 s. Nos atalhos de uma tecla, texto colado não conta como resposta. `Ctrl+C` funciona em todos esses casos.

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
| `devx run "<tarefa>" --runtime <id>` | Seleciona o runtime registrado no `RuntimeRegistry` (`copilot`, `mock` ou customizado; também via `runtime = "<id>"` em `~/.devx/config.toml`) |
| `devx run "<tarefa>" --mock` | Executa sem chamar LLM (atalho para `--runtime mock`, com `MockAgentRuntime` e `MockScriptExecutor`) |
| `devx run "<tarefa>" --record <arquivo.jsonl>` | Grava eventos do Copilot SDK em cassette JSON Lines |
| `devx run "<tarefa>" --replay <arquivo.jsonl>` | Reproduz offline (scripts locais ficam bloqueados por segurança) |
| `devx workflow add <origem>` | Instala workflow auto-contido globalmente em `~/.devx/store/` (Git ou pasta local) |
| `devx workflow list`, `devx workflow update [id]`, `devx workflow remove <id>` | Gerencia workflows instalados e dependências no lockfile global |
| `devx list` | Lista workflows built-in e instalados, agentes/skills base e servidores MCP |
| `devx validate` | Valida workflows, referências e definições de ferramentas e MCP usadas pelos agentes principais e etapas |
| `devx doctor [-w <id>] [--check-network] [--mock] [--json]` | Diagnóstico preflight de ambiente, config, contexto do projeto, variáveis MCP, scripts e autenticação Copilot |
| `devx models` | Lista modelos disponíveis e configuração ativa de modelo/effort |
| `devx history [list \| show \| stats \| delete \| prune \| migrate]` | Consulta histórico de sessões e métricas de gastos (`~/.devx/sessions/`, filtrado pelo projeto ou `--all`) |
| `devx resume <runId>` | Retoma a primeira etapa pendente ou reexecuta a etapa indicada por `--from-stage` |

### Código de saída da TUI

| Como terminou | `devx run` e `devx resume` | `devx` (TUI interativa) |
| --- | --- | --- |
| `Ctrl+C` durante a execução, inclusive em um pedido | 130 | 130 |
| Execução concluída | 0 | 0 |
| Bloqueio controlado (`status = "blocked"` — ex.: veredito `block` ou adiamento de `ask_user`) | 2 | 2, se foi a última tarefa |
| Falha ou `[q]` / `Esc` que aborta a execução | 1 | 1, se foi a última tarefa |
| Saída sem tarefa em andamento | – | o da última tarefa, ou 0 se não houve nenhuma |

`Ctrl+C` em um pedido de senha cancela só a autenticação e não altera o código. Na TUI interativa, `Ctrl+C` em um pedido de permissão aborta a tarefa e mantém a TUI aberta.

### Interrupção em `--headless`

Um `Ctrl+C`, em um pedido (inclusive de senha) ou entre pedidos, aborta a execução: a etapa ativa é cancelada, a sessão é gravada como abortada e a CLI mostra em stderr o comando `devx resume <runId>`. Se só faltava finalizar a worktree, mostra `devx worktree apply <runId>` e `devx worktree discard <runId>`. O código de saída é 130. `SIGTERM` faz o mesmo e termina com 143. Um segundo `Ctrl+C` encerra o processo e os scripts em execução na hora, sem esperar a gravação.

Fechar o terminal (`SIGHUP`) também aborta a execução, na TUI e em `--headless`, encerra o script da etapa e termina com 129. Para manter a execução, use `nohup devx run ... --headless &`. O Node não informa se herdou o sinal ignorado, por isso a CLI reconhece o `nohup` pela variável `_` do Bash e do Zsh, por um shell pai que ignora `SIGHUP` ou, no Linux, pela entrada que o `nohup` desvia do terminal. Fora do Linux e do Windows, também continua quando nem entrada nem saída são um terminal. No Linux, com outro shell e a entrada já redirecionada, prefira `setsid`.

Quando quem lê a saída fecha o pipe (`devx run ... --headless | head -2`), a CLI aborta a execução na próxima linha que escrever, grava a sessão e termina com 141. Sem leitor, ninguém veria os pedidos nem o gasto de créditos. Para continuar, use `devx resume <runId>`. Para manter a execução, grave tudo em um arquivo e leia o arquivo. Os outros comandos terminam o trabalho, param de escrever e mantêm o código de saída normal.


### Contexto automático e diagnóstico

O `WorkflowEngine` examina a árvore de workflows e resolve as instruções uma vez no diretório de trabalho do sandbox quando há agentes. A opção `projectContext` da API aceita a configuração já resolvida. Na ausência dela, o motor lê `[project_context]` global e local. Use `disableProjectContext` na API ou `--no-project-context` em `run`, `tui` e `resume` para pular a leitura. A retomada considera o diretório efetivo, inclusive após mudança com `--cwd`.

O runtime inclui o bloco em `systemMessage`. O campo `projectContextSources` no evento inicial e no histórico guarda caminhos relativos, origem, contagens e indicação de truncamento. O conteúdo dos arquivos fica fora desse campo.

O `doctor` percorre as dependências instaladas, valida agentes e subagentes e verifica scripts, hooks e ferramentas sem executá-los. Assim como na execução, os servidores MCP e ferramentas vêm da etapa e do agente principal. Use `--mock` para pular a consulta ao Copilot. A sondagem HTTP dos servidores MCP depende de `--check-network`.

### Persistência e retomada de sessões

O `SessionRecorder` começa em `workflow.started`. Erros de configuração anteriores a esse evento não geram sessões. Cada execução grava um arquivo JSON Lines local com modo `0600` em sistemas POSIX. No Windows, o controle de acesso depende das permissões do diretório. A fila agrupa eventos enquanto há uma gravação em andamento. Uma trava de arquivo serializa alterações entre processos e cada arquivo é publicado por renomeação atômica. Se o dono da trava for encerrado, ela é recuperada na hora pelo PID gravado. Se o PID não puder ser consultado, como o de outra máquina ou contêiner, ou se a máquina foi reiniciada, a trava só é recuperada após 60 segundos sem ser renovada pelo dono. Quem espera entra em uma fila por ordem de chegada (pasta `<trava>.queue`), e quem morre ou fica suspenso nela perde a vez em até um segundo. Um dono que ficou suspenso confere a trava antes de cada renomeação ou remoção e para com erro se outro processo a assumiu; o temporário que ele já tinha escrito é apagado pelo novo dono. O arquivo temporário de uma gravação interrompida é removido pela próxima gravação ou exclusão, que só o faz com a trava. Os registros individuais permitem reconstruir o índice, inclusive após interrupção entre duas gravações. Um registro ilegível fica fora do histórico sem ser excluído: `devx doctor` mostra o ID, e `devx history delete <id>` remove o arquivo. O motor aguarda a gravação final antes de notificar os assinantes de `workflow.completed`. Uma falha de gravação gera um aviso sem interromper o workflow. Há exceções, em que seguir comprometeria a retomada: respostas de `ask_user`, itens de `for_each`, reutilização de sessão e o momento em que uma etapa vai regravar um arquivo já aprovado. Neste último caso, a execução para antes de a etapa começar, com o arquivo aprovado intacto, e pode ser retomada. Se nenhuma gravação da sessão chegou ao disco e ela não é uma retomada, se a worktree já está em um commit que o histórico não registrou (a sessão não poderia ser retomada) ou se o histórico está desativado, a falha continua sendo só um aviso. A API aceita `sessionStore: null` no harness ou `recordHistory: false` em uma execução.

#### Formato JSON Lines

Sessões, índice e cassettes usam o mesmo envelope, definido em `src/core/jsonl.ts`:

```jsonl
{"type":"session","format":1,"data":{"version":1,"runId":"run-1a2b","stages":[],"artifacts":{}}}
{"type":"stages","data":{"id":"plan","title":"Planejar","status":"completed"}}
{"type":"artifacts","key":"plan","data":"# Plano"}
{"type":"end","lines":3}
```

A primeira linha traz os metadados e indica quais listas e mapas existem. Cada item ocupa uma linha, na ordem original: etapas, passos, eventos, artefatos e decisões nas sessões, resumos no índice e etapas gravadas nos cassettes. A última linha registra quantas a antecedem, e a leitura recusa arquivos truncados. O arquivo é regravado por inteiro a cada checkpoint, pois o estado das etapas muda durante a execução. Assim, `grep '"type":"decisions"'` ou `jq -c 'select(.type == "stageRuns") | .data'` funcionam sem carregar o documento todo.

Registros JSON da v1.2.1 ou anterior são convertidos sob a trava do histórico, em lotes de 50, ou de uma vez com `devx history migrate`. A cópia é sincronizada com o disco, relida e comparada com o original antes da remoção dele. O índice é reconstruído a partir dos registros convertidos.

Os dois formatos da mesma sessão só coexistem após uma conversão interrompida, se uma versão antiga do devx gravou depois da conversão ou se uma cópia foi restaurada. O devx lê e valida os dois arquivos:

- Se forem iguais, ou se um for um estado anterior do outro, vale o estado mais avançado, qualquer que seja a data dos arquivos, e o outro é removido. Entre dois momentos da mesma etapa em andamento, vale o mais recente.
- Se um deles for inválido, vale o válido. Se os dois se contradisserem, vale o de data mais recente. Nesses casos, o outro é preservado como `<arquivo>.<uuid>.conflict`, fora do histórico. `history migrate` informa o nome, em `conflicts` com `--json`, e `devx doctor` lista essas cópias. `history delete` e `history prune` as excluem junto com a sessão.
- Se um deles não puder ser lido por falha de acesso ou de disco, ou se os dois forem inválidos, nada muda, e o `devx doctor` mostra o ID.

O `devx doctor` informa as conversões pendentes sem marcar um aviso, pois elas são automáticas e as sessões continuam legíveis.

As métricas somam o uso registrado por sessão e por modelo. O par `sourceSessionId` e `usageId` identifica chamadas repetidas. A taxa de sucesso considera apenas sessões concluídas, abortadas ou com falha. Gravações reais com `--record` entram nos totais. Simulações com `--mock` e reproduções com `--replay` exigem `history stats --include-simulated`.

A retomada cria uma sessão com `resumedFromRunId` e reinicia as tentativas. Quando um limite impede o retorno solicitado por um veredito, por `on_fail` ou por uma rejeição no gate, a retomada propõe a etapa de destino com o parecer ou o diagnóstico da falha. O mesmo vale quando o retorno acontece, mas o destino falha ou é interrompido antes de concluir. Em um sub-workflow, o parecer entra na sessão assim que surge, em `pendingReviews`, e sai dela quando a etapa interna o atende. Enquanto isso, ele segue para o destino de `on_fail` da etapa pai, para a próxima execução dela e para a retomada, mesmo se o processo cair no meio do sub-workflow. Dentro do sub-workflow, só a etapa que deve atendê-lo o recebe, e em `for_each`, só no item em que surgiu. Em qualquer nível, uma falha não atende o parecer que a etapa já devia atender: ela o recebe de novo ao repetir a tentativa ou ao voltar de `on_fail`. Os orçamentos configurados continuam considerando o uso anterior. O plano reaproveita entradas pré-carregadas e saídas das etapas anteriores. Se a retomada recomeça antes de uma etapa cuja saída veio de outra retomada, essa saída é ignorada, e a etapa e a aprovação dela são refeitas. Arquivos válidos no projeto têm preferência sobre a cópia do histórico. Se a sessão caiu enquanto uma etapa regravava um arquivo já aprovado, vale a cópia do conteúdo aprovado indicada em `draftArtifacts`. Uma cópia truncada exige substituição por `--artifact` se o arquivo não estiver disponível. A TUI permite consultar outros projetos e restringe a retomada ao projeto aberto. A CLI usa o diretório original ou `--cwd` para um projeto movido. A listagem e as métricas também estão disponíveis por `devx sessions`.

## 7. Controle do motor, entradas e limites

- **Vereditos:** `[stages.on]` mapeia os valores de `VERDICT:` para uma etapa ou um destino reservado (`next`, `gate`, `block`, `complete`, `fail`). O motor valida os destinos e limita loops com `max_attempts`, orçamento e teto de passos. O destino `block` (bem como o adiamento em `ask_user`/`elicitation`) encerra a execução em status terminal `blocked` (código de saída `2` na CLI, distinto de `0` sucesso e `1` falha/aborto) antes de validar outputs obrigatórios, hooks `after`, gates e publicação de artefatos, preservando diagnósticos fora dos aprovados, mantendo a worktree ativa e permitindo retomar com `devx resume <runId> --feedback "<decisão>"`. Os demais destinos publicam os artefatos conforme o resultado e a decisão do gate.
- **Perguntas:** `ask_user = true` permite coletar entradas humanas. O modo legado oferece pergunta, escolhas e texto livre; `ask_user_mode = "elicitation"` usa formulário tipado com validação de schema e ações `accept`, `decline` ou `cancel`. As respostas entram em `{{user_inputs}}` e no histórico.
- **Composição:** `for_each` executa os itens com checkpoints e limite por item. `kind = "parallel"` exige pelo menos duas branches e impõe `readOnlyStrict`: branches não podem escrever nem executar shell, mesmo com aprovação automática. Tanto o contêiner `parallel` quanto cada branch aceitam `isolated = true` (precedência `branch.isolated ?? stage.isolated ?? false`) para omitir também o contexto automático de projeto (`AGENTS.md`/`CLAUDE.md`).
- **Reuso:** o fingerprint de `reuse_session` inclui agente, ferramentas, modelo/effort, anexos, permissões, sandbox e diretório. Feedback humano não invalida esse fingerprint. Uma rejeição com revisão pode entregar feedback na mesma sessão limpa; reversão da etapa, falhas ou detach não confirmado descartam o handle. O histórico registra `sessionMode` e, quando houver falha na retomada, `sessionFallbackReason`.
- **Steering:** `engine.intervene()` entrega orientações como `immediate` quando há um único agente ativo com suporte do runtime. Fora dessa janela, durante gates ou branches paralelas, a orientação fica `queued` para a próxima etapa/tentativa. Na TUI, o campo de mensagem usa esse mecanismo.
- **Orçamento:** `[budget]` e flags da CLI limitam chamadas e AI Credits; os limites são verificados entre unidades de execução e não interrompem uma resposta só porque a métrica final ultrapassou o teto. `max_tool_turns` da etapa prevalece sobre o agente e é enviado como `execution.maxToolTurns`; `[context]` controla compactação. Consulte a [configuração](./mcp-e-configuracao.md).

## 8. Permissões, anexos e isolamento de alterações

A política unificada cobre ferramentas do SDK, scripts, hooks, custom tools e MCP. Por padrão, o `CopilotSdkRuntime` inicializa o runtime via `RuntimeConnection.forSpawnedStdio` com ambiente sanitizado (`buildCopilotRuntimeEnv`), omitindo segredos do processo pai (como `JIRA_*`, `GH_TOKEN`, `GITHUB_TOKEN`, `AWS_*`, `DATABASE_URL`) e variáveis de injeção (`NODE_OPTIONS`, `LD_PRELOAD`), enquanto preserva variáveis básicas de SO/keyring/proxy e encaminha `COPILOT_GITHUB_TOKEN` diretamente via opção `github.token` do SDK. As flags `--permissions ask|rules|approve-all` prevalecem sobre a configuração global; a política local é ignorada. `allow_scripts` e `trusted_workflows` autorizam recursos conhecidos em modo `rules`. O Piloto automático (`Ctrl+Y`, `/piloto`) altera aprovações elegíveis apenas na sessão atual: gates obrigatórios, `ask_user`/`elicitation`, autenticação de shell e finalização de worktree mantêm a interação humana. O componente `ShellAuthPrompt` recebe senhas/passphrases com entrada mascarada, sem armazenar a credencial no histórico.

Anexos usam tipos nativos do SDK: `file`, `selection` com intervalo de linhas e `blob` para imagens. O motor verifica caminhos, tamanho, tipo e integridade; etapas isoladas não recebem esses anexos. O histórico e os cassettes guardam metadados, sem base64 bruto.

Com `--worktree`, `GitWorktreeSandbox` cria uma branch e uma worktree em `~/.devx/worktrees/`. Etapas aprovadas geram checkpoints Git. Rejeitar com reversão restaura o início daquela etapa, preservando as anteriores; ao concluir, é possível aplicar, manter ou descartar. Aborto/falha preserva o estado para `resume`, que valida a identidade e as alterações pendentes antes de continuar na mesma worktree. Scripts, hooks e ferramentas também usam esse diretório de execução. O código do pacote continua sendo resolvido na origem do workflow. Essa sandbox isola alterações Git; o isolamento opcional de processos do SDK é outro recurso.

## 9. Persistência e estabilidade

`SessionStore` mantém índice, etapas, métricas, decisões, entradas e ponto de retomada em `~/.devx/sessions/`. Antes de persistir, o devx mascara formatos claros de tokens GitHub, chaves de API, Bearer tokens, chaves privadas e senhas em URLs de qualquer esquema com `[REDACTED]`; a mesma proteção vale para cassettes. Essa redação é básica e conservadora: não altera hashes Git, nem os campos estruturais do registro (diretório do projeto, branch da worktree, caminhos de arquivos e IDs de sessão, workflow, etapa, item, agente, skill, ferramenta e MCP), e não promete detectar todo segredo arbitrário. A sanitização não reescreve registros antigos nem remove dados do repositório Git, e a conversão para JSON Lines preserva todos os valores. A retomada e o replay usam os valores mascarados. Para saber se um segredo mudou entre execuções de um lote `for_each`, a sessão guarda um HMAC-SHA256 das entradas que o contêm. A chave é aleatória, criada só quando necessária em `~/.devx/history.key` (modo `0600` em POSIX), fora da pasta do histórico: uma sessão compartilhada sem ela não permite testar palpites. Sem a chave, o lote é refeito. Quando várias opções de um formulário contêm credenciais, o cassette pode usar máscaras numeradas para distingui-las.

Uma falha ao encerrar o runtime ou ao gravar o cassette de `--record` gera o aviso `runtime_stop_failed` e não muda o resultado da execução. Se a execução já tinha falhado, o erro original é mantido. O cassette é gravado mesmo quando o encerramento do SDK falha.

O [contrato da v1.0.0](../CHANGELOG.md) estabiliza a CLI e os formatos documentados. `--sandbox`, `--track-changes` e `rewind` são experimentais por dependerem do Copilot SDK/CLI. O histórico de conversas externo e a disponibilidade dos modelos continuam sujeitos ao serviço.
