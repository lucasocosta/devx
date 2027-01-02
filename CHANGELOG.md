# Histórico de alterações

Este arquivo segue o formato [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/).
As versões publicadas seguem [Versionamento Semântico](https://semver.org/lang/pt-BR/).

## [2.9.2] - 2027-01-02

### Adicionado

- **Piloto automático na Torre de Controle (`src/core/live-state.ts`, `src/core/live-inbox.ts`, `src/core/workflow-engine.ts`, `src/ui/worker.ts`, `src/ui/supervisor.ts`, `src/ui/server.ts`, `src/ui/daemon.ts`, `src/ui/page.ts`, `src/cli.ts`, `src/tui/App.tsx`):**
  - Checkbox opt-in explícito (desmarcado por padrão) no modal **`+ Nova execução`** e na caixa **`▶ Retomar pela Web`**.
  - Toggle ao vivo **`⚡ Piloto: ON / OFF`** no cabeçalho da gaveta para execuções supervisionadas pela Web via `POST /api/runs/:runId/autopilot` + canal IPC privado (liberando imediatamente permissões elegíveis pendentes na fila/inbox) e badge `⚡ Piloto` nos cards ativos (inclusive espelhando o estado do piloto da TUI).
  - Botão **`⚡ Aprovar + Piloto`** nos cards de permissão da Central de Ação (apenas para execuções supervisionadas quando permitido pela governança e fora de `managedApprovalRequired`).
  - Propagação ponta a ponta de `governance` (`blockedPermissionModes: ["approve-all"]`) entre CLI, daemon (`ensureDevxUiRunning` / `DEVX_UI_BLOCK_AUTOPILOT` / `/api/health`), servidor HTTP (`/api/runs`, `/resume`, `/autopilot`, `/api/inbox`) e worker filho (`__ui-worker`).

### Corrigido

- **Modelo padrão e configurações globais no worker Web (`src/ui/worker.ts`):** repassados `defaultModel`, `agentModelOverrides`, `defaultReasoningEffort`, `agentEffortOverrides`, orçamento (`maxAiCredits`/`maxCalls`), `infiniteSessions` e `sandboxConfig` de `config.toml` ao iniciar/retomar workflows pela Torre de Controle (evitando cair no modelo padrão do workflow em vez de `default_model`).
- **Gates com prévia longa sem bloqueio na Web (`src/core/live-inbox.ts`, `src/ui/page.ts`):** ampliado `MAX_OUTPUT_PREVIEW_CHARS` de `6.000` para `16.000` caracteres e separado `previewTruncated` (`outputPreview`/`diffStat`) de `essentialTruncated` (`summary`), exibindo aviso com atalho para a aba **Artefatos** sem abortar o gate nem exigir retomada pelo terminal.

## [2.9.1] - 2027-01-01

### Corrigido

- **Compatibilidade com Windows (`core.autocrlf=true`) e timeouts Git na Torre de Controle (`src/ui/worktree-actions.ts`, `src/ui/catalog.ts`, `src/ui/diff.ts`):**
  - Removido o bloqueio de `GIT_CONFIG_NOSYSTEM`/`GIT_CONFIG_GLOBAL` nas consultas de `git status` da UI (alinhando com `GitWorktreeSandbox.buildCleanGitEnv()`), preservando `core.autocrlf` e `safe.directory` do sistema/usuário e eliminando falsos erros `409 worktree_dirty` em repositórios/worktrees limpos no Windows, mantendo `core.hooksPath=/dev/null`, `core.fsmonitor=false`, `core.attributesfile=`, `diff.external=`, `GIT_ATTR_NOSYSTEM=1`, `GIT_OPTIONAL_LOCKS=0` e `GIT_NO_REPLACE_OBJECTS=1` bloqueados.
  - Ampliados os timeouts de comandos Git auxiliares sob carga concorrente no Windows (`10 s` em `worktree-actions.ts`, `8 s` em `catalog.ts` e `diff.ts`).

## [2.9.0] - 2027-01-01

### Adicionado

- **Modo interativo exclusivo pela Web (`webOnlyInteractive`) sem TTY (`src/core/live-inbox.ts`, `src/core/workflow-engine.ts`, `src/core/live-state.ts`):**
  - Novo árbitro `waitForInboxOnly` que aguarda exclusivamente respostas assinadas da Web Inbox sem ler `stdin` e sem nunca auto-aprovar; pedidos bloqueados para Web (`managedApprovalRequired`, `webReplyBlocked`, `shell_auth`, login OAuth MCP, timeout ou falha de publicação) bloqueiam/abortam de forma retomável com aviso explícito de `devx resume <runId>`.
  - Suporte completo a gates obrigatórios (`gate_allow_skip = false`) e gravação precisa de `autoApproved: false`, sempre preservando a worktree (`worktreeFinalize: "keep"`) e sinalizando `supervised: true` no snapshot live.
- **Iniciar, retomar e parar workflows direto da Torre de Controle (`src/ui/catalog.ts`, `src/ui/worker.ts`, `src/ui/supervisor.ts`, `src/ui/server.ts`, `src/ui/daemon.ts`, `src/ui/page.ts`, `src/cli.ts`):**
  - **Catálogo zero-cadastro:** `GET /api/catalog` sugere projetos recentes do histórico e `POST /api/catalog/resolve` (protegido por `hasInteractiveWebWriteAccess`) valida qualquer pasta local (rejeitando symlinks externos e filtros Git locais diretos/indiretos via `[include]`/`[includeIf]`/`config.worktree`/`.gitattributes`) com descoberta estática de workflows (sem executar hooks/plugins) vinculada a uma revisão SHA-256 calculada sobre os mesmos bytes lidos no parse (`parseTomlFileWithBytes` em `src/core/toml.ts` e `src/core/workflow-registry.ts`).
  - **Supervisor de filhos via IPC (`devx __ui-worker`):** `POST /api/runs`, `POST /api/runs/:id/resume`, `POST /api/runs/:id/abort` e `GET /api/jobs/:jobId` com limites de concorrência (global, por projeto e sem worktree), idempotência por `clientRequestId` com fingerprint completo, env limpo sem `NODE_OPTIONS`, watchdog de desconexão IPC, escalada de interrupção (`IPC abort` → `SIGTERM` → `SIGKILL`), recusa (`409 not_supervised`) para runs do terminal e proteção de shutdown/auto-upgrade (`409 jobs_active` / `503 server_shutting_down`).
  - Modal **`+ Nova execução`** no cabeçalho, banner de jobs iniciando, botão **`⏹ Parar`** exclusivo para execuções supervisionadas e caixa **`▶ Retomar pela Web`** para sessões `blocked`/`failed`/`aborted`.
- **Finalização segura de worktree pela Web UI (`src/ui/worktree-actions.ts`, `src/sandbox/git-worktree-sandbox.ts`, `src/ui/diff.ts`, `src/ui/server.ts`, `src/ui/page.ts`):**
  - Novo endpoint `POST /api/runs/:id/worktree` (`apply` / `discard`) sob `GitWorktreeSandbox.withRunLock` + `.apply.lock`, exigindo `expectedHeadCommit` (e `expectedOriginalHead` obrigatório no `apply`), conferindo o `HEAD` real e ausência de alterações locais não commitadas dentro da worktree, recusando retomadas mais recentes (`409 superseded_by_resume`), usando `GIT_NO_REPLACE_OBJECTS=1` e `git update-ref -d <ref> <expectedHeadCommit>` (CAS atômico) na remoção da branch, e exigindo digitação exata do nome da branch no descarte.
  - Painel **Finalizar worktree** integrado na aba **Alterações** após o término da execução.

## [2.8.0] - 2027-01-01

### Adicionado

- **Mini-feed de atividade ao vivo por etapa (`src/core/live-state.ts`, `src/ui/server.ts` e `src/ui/page.ts`):**
  - Ring buffer enxuto `activity` no `LiveRunPublisher` (máximo de **48 eventos globais**, **8 por etapa** e **12 KiB UTF-8**, descartado primeiro em `fitSnapshotByteBudget` preservando `activitySeq`) cobrindo `stage`, `tool`, `subagent`, `gate` e `intervention`, com classificação segura de ferramentas, redação antes do corte, filtragem de caminhos sensíveis (inclusive nomes com espaço como `client cert.key`) e comandos shell sem atribuições ou argumentos arbitrários — também aplicado a `stage.currentAction`.
  - `GET /api/overview` trafega apenas `activitySeq` (mantendo o polling de 1 s enxuto), enquanto `GET /api/runs/:id` entrega o feed completo, exibido em uma seção recolhível **Atividade ao vivo** dentro da aba **Etapas** do painel lateral (mantendo o **Fluxo agêntico** limpo).
- **Aba `Alterações` com diff colorido sob demanda (`src/ui/diff.ts`, `src/ui/server.ts` e `src/ui/page.ts`):**
  - Novo endpoint somente leitura `GET /api/runs/:id/diff?scope=total|checkpoint&checkpointId=cp-N` que lê exclusivamente commits imutáveis de checkpoints da worktree (`baseCommit..lastCheckpoint` ou `beforeCommit..afterCommit`), nunca escreve objetos no Git (`GIT_ALLOW_PROTOCOL=""`, `--no-replace-objects`, env limpo, limite de 128 KiB / 100 arquivos / 3 s).
  - Defesa em profundidade contra exposição de segredos: listagem exata via `git diff --name-only -z` com rejeição fail-closed de nomes UTF-8 inválidos, varredura de blobs PEM completos via `git grep -l -z --literal-pathspecs`, remoção do contexto de função nos cabeçalhos `@@`, mascaramento multilinha de blocos PEM, omissão de arquivos sensíveis e binários sob rótulos genéricos (`Arquivo sensível #N (omitido)`) e renderização colorida 100% via `textContent` (zero `innerHTML`) em tema Escuro e Claro.
- **Orientação ao vivo (`Steering`) pela Web UI (`src/core/live-steer.ts`, `src/core/workflow-engine.ts`, `src/ui/server.ts` e `src/ui/page.ts`):**
  - Novos endpoints `POST /api/runs/:id/steer` (protegido por `hasInteractiveWebWriteAccess`: `Origin` exato, `Sec-Fetch-Site: same-origin`, `Content-Type: application/json`, Cookie `HttpOnly` + `X-Devx-Ui-Proof`, limite de 2 KiB e validação de `instanceId`/opt-in/HITL) → `202` e `GET /api/commands/:commandId` para confirmação assinada.
  - Canal privado em `~/.devx/live/steer/` (`0700` / `0600` atômico, `O_NOFOLLOW`, `nlink === 1`, trava por `commandId` UUID v4, HMAC-SHA256 com domínios distintos para comando e ACK + `messageHash`, idempotência com detecção de conflito `409`, retenção alinhada, recuperação de falha de gravação de ACK sem reexecução e preservação de ACK válido em disco), integrado à fila unificada de `WorkflowEngine.intervene` com revalidação de HITL ativo pós-fila.
  - Caixa **Orientação ao vivo (Steering)** fixa no rodapé do painel lateral com atalho `Ctrl+Enter`, preservação de rascunho e foco durante o polling de 1 s, controle de geração (`authGeneration` e token por envio) e toast de recibo (`Entregue ao vivo` / `Enfileirada` / `Recusada`).

## [2.7.3] - 2027-01-01

### Adicionado

- **Visualização `Fluxo agêntico` na Torre de Controle Web (`src/ui/page.ts`):**
  - Novo modo de visualização persistente (`Fluxo agêntico`) que renderiza cada execução como um mapa conectado de etapas com trilho animado (`.wire.moving`), pill explícito de posição (`Etapa N/M · Executando: ...` / `Pausado em: ... · Aguardando você` / `Bloqueado em: ...`), tipo da etapa (**Agente / Script / Sub-workflow / Paralelo**), destaque do nó atual (**Aqui · em execução**, **Aguardando você**, **Bloqueado aqui**, **Falhou aqui**), `agentId · model`, ação atual, medidor `% ctx`, `Tentativa ×N`, duração e badges de veredito diferenciando avanço (`→`) e retorno (`↶`).
  - Sub-etapas aninhadas (`isNested`, como sub-workflows e `for_each`) renderizadas como ramos visuais abaixo da etapa pai, link direto de decisão humana conectado ao nó pausado, carregamento sob demanda do fluxo completo para execuções históricas e navegação direta de qualquer nó para o painel lateral com mini-mapa **Onde estamos** no topo da aba **Etapas**.
- **Redesign completo da Torre de Controle Web (`src/ui/page.ts`):**
  - Visual de Mission Control 100% autocontido (zero dependências externas, zero `innerHTML`, CSP estrita preservada) com **tema Escuro/Claro** persistido em `localStorage` e respeito a `prefers-reduced-motion`.
  - **4 KPIs clicáveis** para filtrar diretamente (**Ativos**, **Aguardando você**, **Bloqueados**, **Créditos totais**), **seletor de visualização persistente** (**Por repositório**, **Fluxo agêntico**, **Quadro Kanban** em 3 colunas e **Lista compacta**) e separação entre **Execuções Ativas** e **Histórico recente** recolhível (`<details>`).
  - Central de Ação (Inbox HITL) com toast de confirmação (`202` / `409` / `410`), painel lateral com linha do tempo vertical, visualizador de artefatos com **`Copiar conteúdo`** e alternância de quebra de linha (preservando scroll horizontal/vertical e seleção), e atalhos de teclado (`/` buscar, `j`/`k` navegar, `r` atualizar, `Esc` fechar drawer).

## [2.7.2] - 2027-01-01

### Corrigido

- **Pisca real na barra de tarefas do Windows e na aba do terminal (`src/tui/attention.ts`, `src/tui/App.tsx`, `src/tui/run-tui.tsx` e `src/cli.ts`):**
  - Emite **`OSC 9;4`** (`\x1b]9;4;2;100\x07` ↔ `\x1b]9;4;0;0\x07`) em sincronia com o título `OSC 0`, fazendo o ícone do Windows Terminal (tanto no Windows nativo quanto no WSL) piscar visivelmente na barra de tarefas do Windows, com limpeza garantida ao zerar, desmontar ou encerrar por sinal/saída (`exit`, `SIGINT`, `SIGTERM`, `SIGHUP`).
  - No Windows nativo (`win32`), aciona também a API **`FlashWindowEx`** (`FLASHW_ALL | FLASHW_TIMERNOFG`) via caminho absoluto confiável (`%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`, sem busca em CWD/PATH e com coalescing single-flight) na janela pai visível (Windows Terminal, VS Code, PowerShell, cmd ou Orca) para piscar laranja na barra de tarefas até o usuário focar a janela, e envia `FLASHW_STOP` ao resolver pela Web UI.
  - Ativa o mesmo alerta (`BEL` + `OSC 0` + `OSC 9;4` + `FlashWindowEx`) nos prompts interativos da CLI fora da TUI (`devx run --no-tui`, `ask`, `askWorktreeFinalize`, `askUser`, `askElicitation`, `askPermission` e `askShellAuth`).
- **Pisca confiável na aba do navegador Chrome/Edge no Windows (`src/ui/page.ts` e `src/ui/server.ts`):**
  - Gera favicons PNG dinâmicos via `<canvas>` (com fallback SVG) e **recria `<link rel="icon">` no `<head>`** a cada alternância, evitando o cache de SVG in-place do Chrome/Edge que impedia o ícone da aba de piscar.
  - Usa **Web Worker `blob:`** (`worker-src blob:` na CSP) com fallback automático e cancelável para `setInterval` caso `worker.onerror` ocorra, evitando que o throttling de abas em segundo plano do Chrome/Edge congele o polling ou o pisca da aba.
  - Mantém notificações nativas do Windows visíveis (`requireInteraction: true`) e exibe botão direto **`🔔 Ativar alertas na bandeja do Windows`** na caixa **Aguardando você** quando a permissão ainda não foi concedida.

## [2.7.1] - 2027-01-01

### Adicionado

- **Notificações piscantes de atenção na Web UI (`src/ui/page.ts`):**
  - Quando qualquer processo aguarda decisão humana (`gate`, `ask_user`, `elicitation`, `permission`, `shell_auth` ou sessão `blocked`), a aba do navegador alterna o título (`🔴 (N) Aguardando você — devx` ↔ `⏸ (N) devx · Torre de Controle`) e o favicon SVG dinâmico (vermelho ↔ âmbar), além de pulsar o indicador de status, os KPIs de espera/bloqueio e a caixa **Aguardando você** (respeitando `prefers-reduced-motion`).
  - Polling reduzido em segundo plano (`3 s` quando `document.hidden === true`) para detectar novas pendências mesmo quando o usuário está em outra aba/janela, com reset imediato ao resolver ou em `401`.
  - Botão opcional **`🔔 Alertas`** (Web `Notification` API) com persistência em `localStorage`, deduplicação por pedido (sem duplicar na transição `pendingHuman` → `inbox`) e corpo genérico sem expor texto livre de perguntas ou bloqueios em tela bloqueada; clicar na notificação traz a aba para frente e abre o run.
- **Notificações piscantes e de terminal na TUI (`src/tui/attention.ts`, `src/tui/App.tsx`, `src/tui/components/Header.tsx`, `src/tui/components/ComposeView.tsx`, `src/tui/components/InteractiveComposer.tsx` e `src/cli.ts`):**
  - Dispara um único `BEL` (`\x07`) por nova pendência local ou externa (com opt-out em `DEVX_NO_BELL=1` e desabilitado automaticamente em `CI` ou `stdout` não-TTY) e alterna o título da aba/janela do terminal via OSC 0 sanitizado (`🔴`/`⏸` + contagem + `Aguardando você · devx · <repo>`), restaurando o título original ao zerar ou desmontar.
  - Badge piscante (`inverse`) no `Header`, marcador `🔔` piscante nos prompts ativos (`gate`, `permission`, `ask_user`, `elicitation`, `shell_auth`, `worktreeFinalize` e `login`) e indicador piscante de pendências de outros processos no rodapé da Web UI (`🔔 N aguardando · Web :47321 [Ctrl+U]` / `🔔N [Ctrl+U]`) com medição exata de largura (`80x24`, `100` e `132+`) e limpeza automática da URL caso o daemon pare (`devx ui stop`).

### Corrigido

- **Sessão e arbitragem de retry em `401` na Web UI (`src/ui/page.ts`):** `showAuthGate` invalida a geração de autenticação, limpa `overview`/KPIs e interrompe o pisca imediatamente, impedindo que um `GET` ou `POST` tardio da sessão anterior reabilite polling ou reenvie uma decisão na nova sessão após novo login.
- **Consistência de estado e alertas na TUI (`src/tui/App.tsx` e `src/cli.ts`):** atualiza `uiPending` atomicamente (evitando disparo duplo de `BEL` no reconciliador síncrono do Ink), ignora sessões históricas bloqueadas ao navegar no histórico (`Ctrl+L`), respeita `pidSpace` ao filtrar processos externos e acompanha troca de pendências com mesma contagem via `pendingSignature`.

## [2.7.0] - 2027-01-01

### Adicionado

- **Torre de Controle Web local (`devx ui`, `src/ui/server.ts`, `src/ui/daemon.ts`, `src/ui/page.ts` e `src/core/live-state.ts`):**
  - Visualização em tempo real (polling 1 s, zero dependências novas e zero manifesto de workspace) de **todos os processos `devx` em execução simultânea** em múltiplos repositórios/pastas, com status por etapa (incluindo sub-workflows e `for_each`), alertas de espera humana, custos e inspeção de artefatos com `stale-while-revalidate` e preservação de scroll/seleção.
  - **Auto-start silencioso em segundo plano** ao rodar `devx`, `devx run` ou `devx resume` interativamente (porta padrão `http://127.0.0.1:47321` com fallback efêmero, sem desligamento por ociosidade, upgrade automático por versão e opt-out via `DEVX_NO_UI=1`), além dos subcomandos `devx ui [status|stop|--foreground|--no-open|--port <n>]`.
  - **Segurança local endurecida:** login por código descartável de uso único (`60 s` em `#code=...`, sem nunca expor o Bearer permanente em `argv`, stdout ou cookie), sessão vinculada à origem (`Cookie HttpOnly; SameSite=Strict` + `X-Devx-Ui-Proof` assinados por chave efêmera por instância `instanceSessionKey`), desafio HMAC em `/api/health?nonce=...`, comandos administrativos sobre o mesmo socket TCP autenticado sem reconexão nem Bearer na rede, token `0600` atômico e recuperação segura pós-reboot Linux/WSL via `machineId` + `bootId`.
- **Inbox HITL interativa na Web UI (`src/core/live-inbox.ts` e `POST /api/inbox/:requestId`):**
  - Permite aprovar/revisar/pular/abortar `gate` (`approval` e `optional_stage`), responder `ask_user` (opções opacas, texto livre ou adiar), preencher formulários `elicitation` e decidir `permission` direto no navegador, em corrida limpa (*first valid response wins*) com o terminal (TUI e CLI) e preservação de rascunhos entre atualizações.
  - Canal privado `0600` em `~/.devx/live/inbox/` com opt-in explícito (`enableWebInbox`), fail-closed com assinatura HMAC-SHA256 em `.req.json` e `.res.json`, revalidação contra o pedido original em memória, exclusão de `shell_auth`, login MCP, `worktreeFinalize`, permissões `managedApprovalRequired`, esquemas sensíveis, conteúdo essencial truncado, `approve_autopilot` e `revertChanges` pela Web, além de proteção em `permissions.ts` bloqueando acesso de ferramentas do agente a `~/.devx/live`, `ui.token` e `ui.json`.
- **Indicador clicável da Web UI na TUI (`ComposeView`, `InteractiveComposer` e `App.tsx`):** exibe a porta autenticada real do servidor (`Web UI: servindo em ... [Ctrl+U]` / `Web :47321 [Ctrl+U]`) clicável com o mouse (SGR/Yoga) ou acionável via **`Ctrl+U`**.
- **Skill reutilizável de escalonamento humano (`skills/pedir-decisao-humana/SKILL.md`) e `ask_user = true` na `software-factory`:** define fronteira objetiva entre decidir sozinho vs. consultar o humano (contexto curto + 2–3 opções + recomendação; proíbe pedir segredos; bloqueia sem interação) e ativa `ask_user` na etapa `construir` de `examples/software-factory/workflow.toml` preservando integralmente os bloqueios absolutos.

### Corrigido

- **Cancelamento limpo de prompts no terminal (`src/cli.ts`, `src/tui/App.tsx` e `src/core/workflow-engine.ts`):** `HumanApprovalHandler` recebe `AbortSignal`, `createApprovalPrompt` usa fila de linhas com buffer (preservando pipes em lote, EOF e cancelamento por pedido sem fechar `rl`), `App.tsx` protege resolvers contra closures obsoletas e só ativa Piloto automático após o terminal vencer a arbitragem contra a Web Inbox e passar pela governança, e `LiveRunPublisher` correlaciona múltiplas pendências humanas por ID/`callPath`.

## [2.6.0] - 2026-12-30

### Adicionado

- **Roteamento condicional por veredito em sub-workflows (`kind = "workflow"` sem `for_each`):** suporte completo a `[stages.on]`, `verdict_field` e `verdict_from` (lendo o veredito da saída final do filho ou de um artefato obrigatório declarado em `[[stages.outputs]]`), com proteção de rascunhos em disco e worktree, propagação de `stdout` truncado, edição no gate, hooks `after`, identidade de aprovação (`approvalIdentity`), mocks padrão e documentação/skill `devx-workflow-authoring` atualizadas.
- **Entrypoint extensível da CLI (`runCli(argv, extensions?)` e `DevxCliExtensions` em `src/index.ts`):** permite que wrappers npm downstream empacotem o `devx` como biblioteca sem forkar `src/`, configurando `cliName`, `version`, `extraWorkflowDirs`, `extraAgentDirs`, `extraSkillDirs`, `extraToolDirs` (com precedência `privado do workflow > extras > built-in`), `observers`, `governance` e `integrations`, com carga sob demanda da TUI sem efeitos colaterais ao importar a biblioteca.
- **Hook de telemetria e observabilidade (`RunObserver` em `src/core/observer.ts`):** emite eventos estruturados e já redigidos (`run.start`, `stage.start`, `stage.complete`, `stage.verdict`, `gate.decision`, `usage.recorded`, `run.blocked`, `run.complete`, `run.failed`), isola falhas e mutações entre observers e garante `flush()` com timeout protetor no encerramento (sucesso, bloqueio, falha ou aborto).
- **Política de governança plugável (`GovernancePolicy` em `src/core/governance.ts`):**
  - `allowedModels` (lista ou predicado) validado na CLI (`--model`, `models set`, `models`), config, workflow, etapas, branches paralelos, subagentes e TUI (`Ctrl+P`), recusando chamadas sem modelo efetivo sob restrição;
  - `allowedWorkflowSources` validado no `WorkflowStore` em `workflow add`, `workflow update`, dependências transitivas locais/Git e proteção contra redirecionamentos HTTP sob restrição;
  - `blockedPermissionModes` (ex.: `["approve-all"]`) aplicado no motor, na CLI (`--allow-all`, `--permissions`) e na TUI (bloqueando o Piloto Automático `Ctrl+Y` / `/piloto on`);
  - `defaultBudget` + `enforceMaxBudget` como teto corporativo padrão ou intransponível (considerando orçamento do workflow e consumo acumulado em retomadas);
  - `extraRedactPatterns` isolado por execução (sem estado global) para histórico JSONL, índice, logs/avisos, streams, `SecretFilter`, eventos de `RunObserver` e cassettes (`--record`).

## [2.5.1] - 2026-12-29

### Adicionado

- **Retomada in-place na mesma execução (`WorkflowEngine`, `SessionStore`, `CLI` e `TUI`):** ao retomar uma sessão `blocked`, `failed` ou `aborted` (`devx resume` ou `[Ctrl+R]` na TUI), o motor continua na mesma `runId` e no mesmo `artifactsDir` — preservando histórico, etapas anteriores concluídas (`✓`), uso/duração acumulados e decisões humanas válidas das etapas anteriores (com contador `resumeCount`, chaves únicas `@rN` e marcadores de retomada na linha do tempo da TUI e de `devx history show`). Retomar sessões já `completed`, trocar de workflow ou passar `--new-run` continua criando um fork isolado (`resumedFromRunId`) sem herdar aprovações.
- **Modal completo de erro/bloqueio clicável na TUI (`ErrorDetailModal`):** clicar no banner `Bloqueado:`/`Erro:` (via área medida pelo Ink) ou pressionar **`[Ctrl+E]`** abre um modal rolável com o motivo completo (sem truncamento em 500 caracteres), a `Ação recomendada` e os `Diagnósticos / artefatos`.

### Corrigido

- **Exclusão automática de `.devx/` no greenfield da `software-factory` (`v1.2.1`, `baseline-e-diff.mjs`):** ao criar o repositório Git no modo greenfield, `.devx/` é adicionado com segurança ao `info/exclude` (via diretório comum do Git, preservando CRLF e validando contra symlinks/hardlinks), evitando que `git add -A && git commit` antes de uma rodada brownfield inclua artefatos do `devx` no commit base.
- **Validações e orçamento na retomada:** verificação estrita de caminhos/symlinks antes de criar diretórios, invalidação de aprovações afetadas por `--artifact`/edições/autoApprove, restauração segura de rascunhos recusados, contagem de orçamento incluindo ancestrais em forks e separação entre IDs de uso locais e do provedor.

## [2.5.0] - 2026-12-28

### Adicionado

- **33 agentes privados dedicados nos 5 pacotes de exemplo (`examples/*/agents/*.toml`) e 18 skills locais:** eliminação completa do uso de agentes genéricos embutidos nos workflows distribuídos, com papéis, personas, guardrails e skills validados contra os frameworks oficiais de origem:
  - `software-factory` (`v1.2.0`): 4 agentes (`especificador-fabrica`, `construtor-fabrica`, `revisor-fabrica`, `curador-fabrica`).
  - `superpowers-devx` (`v2.1.0`): 5 agentes (`sp-estrategista`, `sp-revisor-desenho`, `sp-planejador`, `sp-executor`, `sp-revisor-codigo`).
  - `entrega-adaptativa` / BMAD v7 (`v2.1.0`): 8 agentes (`bmad-analista`, `bmad-designer-ux`, `bmad-arquiteto`, `bmad-po` Sofia, `bmad-dev`, `bmad-revisor-cego`, `bmad-revisor-cobertura`, `bmad-triador`).
  - `spec-kit-devx` (`v2.1.0`): 7 agentes (`sdd-governanca`, `sdd-especificador`, `sdd-arquiteto`, `sdd-planejador-tarefas`, `sdd-implementador`, `sdd-auditor-spec`, `sdd-auditor-convergencia`) e nova skill local `sdd-implement`.
  - `egm-design-review`: 9 agentes (`egm-elephant` + 8 Goldfish) com contratos revisados.
- **Novo eval de ciclo completo Greenfield → Brownfield (`evals/lifecycle.mjs` / `npm run eval:lifecycle`):** encadeia duas rodadas reais no **mesmo repositório** para os quatro fluxos de código (`software-factory`, `superpowers`, `bmad` e `spec-kit`) — Rodada 1 **greenfield** (pasta vazia sem `.git` → criar API HTTP Node 22 com `POST /sum` validada via requisições HTTP reais em subprocesso isolado + `node --test`) seguida de commit base e Rodada 2 **brownfield** (adicionar `POST /multiply` preservando `POST /sum`, com prova vermelho-antes/verde-depois na `software-factory` e checagem HTTP real das duas rotas). Incluído na CI (`.github/workflows/ci.yml`) com Node 22 e Python 3.13 em `ubuntu-latest` e `windows-latest`.
- **Matriz independente de regressão de agentes e atribuições (`tests/integration/workflow-authoring.test.ts`):** valida os 33 agentes privados e as 49 atribuições de etapas/branches dos cinco pacotes contra desvios de papel, ferramentas, isolamento e skills.

### Corrigido

- **Autorização humana obrigatória para comandos customizados na `software-factory` (`provar.mjs`):** execução de `TEST_CMD`/`SUITE_CMD` definidos em `order.md` agora exige decisão autoritativa de aprovação humana interativa na etapa `pedido` (`autoApproved === false`), bloqueando `-y`, `skip`, `--from-stage` e retomadas não confirmadas; prompts de `especificador-fabrica` e `construtor-fabrica` esclarecem o uso de `TEST_CMD`/`SUITE_CMD` e a distinção brownfield vs. greenfield.
- **Detecção de falsas provas em `python-unittest` (`provar.mjs`):** rejeita falhas na base causadas por `FileNotFoundError`, `IsADirectoryError`, `PermissionError`, `setUp`/`tearDown`/`asyncSetUp`/`asyncTearDown`/`addCleanup`, erros sem falha de asserção (`FAILED (errors=...)`) e saída sem frame do corpo de teste, preservando testes funcionais com `subTest` e casos parcialmente pulados (`eval:software-factory` ampliado para 23 cenários).
- **Ciclo `intent_gap` e `defer` no BMAD (`checar-contrato.mjs`):** `revisar` roteia `intent_gap` para `planejar` e `defer` para `gate`; pendência persistida em `intent-gap.json` bloqueia `pre-review`, ignora respostas adiadas/canceladas e exige decisão humana explícita, aprovação interativa e preservação de itens `KEEP:` antes de prosseguir.
- **Reconciliação de exclusões no Superpowers (`conferir-contrato.mjs`):** etapa `entregar` (`read_only = true`) exige decisão e custo/risco não vazios 1-para-1 para cada item `FJ-N` de `## Fora do julgamento`.
- **Parser estrito de achados no EGM (`_markdown.mjs` / `consolidar-revisao.mjs`):** recusa `## Achados` ausente, vazio ou duplicado (incluindo recuos CommonMark de 0–3 espaços) e qualquer linha de achado malformada, devolvendo à lente infratora (`eval:egm` ampliado para 10 cenários).
- **Verificação de texto/documentação no `tester` e `verify-and-test`:** orienta a preferir ferramentas de leitura (`view`/`grep`/`glob`) em alterações puramente textuais em vez de scripts `python`/`node` via shell, e a citar explicitamente no `MOTIVO:` o arquivo, campo ou critério que falhou.
- **Endurecimento de `evals/workflows.mjs`:** parser YAML real para frontmatter, validação estrita da causa de ausência de `description`, evidência de confirmação humana no `test_report` atual e sentinela `AGENTS.md` rastreada no commit base do BMAD.

## [2.4.1] - 2026-12-28

### Adicionado

- **Decisões de gate autoritativas em scripts (`WorkflowEngine`):** etapas `kind = "script"` passam a receber `stageDecisions` (`status`, `attempt`, `gateAction`, `autoApproved`) por etapa no payload `stdin`, permitindo verificar aprovação humana interativa real (imune a `-y`, `skip`, `--from-stage` e artefatos pré-carregados).
- **Modo greenfield autorizado na `software-factory` (v1.1.0):** ao rodar em pasta vazia sem Git ou repositório `UNBORN` vazio, o workflow pausa já na etapa 0 (`capturar-baseline`) pedindo autorização explícita; se aprovado interativamente, cria um commit base explicitamente vazio via Git plumbing (`commit-tree` + `update-ref`) e valida provas reais de testes em greenfield, mantendo bloqueio imediato em pastas não vazias, índice sujo, subpastas ou recusa.
- **Cobertura de cenários sem Git / greenfield em todos os evals:** +7 cenários em `eval:software-factory` (21 no total) e cenários `sem-git` / `greenfield-sem-git` em `eval:superpowers`, `eval:bmad`, `eval:spec-kit` e `eval:egm`.

### Corrigido

- **Coleta de diff sem Git (`NO_VCS`) e `UNBORN` em `superpowers`, `bmad` e `spec-kit`:** manifesto `MANIFEST_VERSION: 2` com SHA-256 em streaming até 16 MiB, validação estrita de `UNBORN_COMPLETE` com classificação decodificada sem duplicatas, proteção contra hardlinks/symlinks/segredos (ocultando nomes de arquivos sigilosos) e cercas dinâmicas de Markdown.
- **Endurecimento da prova e guarda de limites na `software-factory`:** proteção contra hardlinks rastreados/no índice/não rastreados, preservação de exclusões em diretórios aninhados, validação estrita do manifesto de baseline greenfield, detecção de alterações em `package.json` `scripts` (incluindo scripts auxiliares) e rejeição de falsas provas com arquivo vazio (TAP `node --test`) ou testes ignorados/`expectedFailure` (`unittest`).

## [2.4.0] - 2026-12-28

### Adicionado

- **Isolamento completo do `@microsoft/copilot-sdk` em `src/runtime/copilot-runtime.ts`:** todos os contratos de skills (`RuntimeSkillDescriptor`, `RuntimeSkillProvider`, `createScopedSkillProvider`), permissões (`RuntimePermissionRequest`, `RuntimePermissionInvocation`, `RuntimePermissionResult`, `RuntimePermissionHandler`, `createPermissionHandler`, `describePermissionRequest`), anexos (`RuntimeMessageAttachment`, `toRuntimeAttachments`), MCP (`ResolvedMcpServerConfig`, `resolveMcpServerConfig`) e modelos fallback (`DEFAULT_FALLBACK_MODELS`, `AgentRuntime.fallbackModels`, `resolveFallbackModels`) agora pertencem ao núcleo neutro do `devx` (mantendo aliases legados para compatibilidade).
- **`RuntimeRegistry` plugável (`src/runtime/runtime-registry.ts`):** registra `copilot` e `mock` por padrão, permite registrar runtimes alternativos via `RuntimeRegistry.register()` e injetá-los em `createHarness({ runtimeId, runtimeRegistry })`.
- **Seleção de runtime na CLI e na configuração global:** nova flag `--runtime <id>` em `run`, `tui`, `resume`, `models` e `doctor`, além da chave `runtime` em `~/.devx/config.toml` (ignorada em `<cwd>/.devx/config.toml` por segurança).
- **Guarda arquitetural em testes (`tests/unit/runtime-isolation.test.ts`):** verifica automaticamente que apenas `src/runtime/copilot-runtime.ts` importa `@microsoft/copilot-sdk`.
- **Publicação automática de `devx.tgz` nas GitHub Releases (`.github/workflows/release.yml`):** tags `v*` passam a validar versão, empacotar `devx.tgz` com SHA-256 e publicar/atualizar a release automaticamente.

## [2.3.0] - 2026-12-28

### Adicionado

- **Sanitização de ambiente no `CopilotSdkRuntime`:** o runtime inicia o SDK por padrão via `RuntimeConnection.forSpawnedStdio` com ambiente sanitizado (`buildCopilotRuntimeEnv` e `buildCopilotClientOptions`), omitindo segredos comuns do processo pai (`JIRA_*`, `GH_TOKEN`, `GITHUB_TOKEN`, `AWS_*`, `DATABASE_URL`) e variáveis de injeção (`NODE_OPTIONS`, `LD_PRELOAD`, `DYLD_LIBRARY_PATH`), encaminhando `COPILOT_GITHUB_TOKEN` pela API tipada `github.token` (exceto em TCP anexado) e recusando fail-closed URLs de proxy com credenciais embutidas salvo `allowEnv` explícito.
- **Isolamento de contexto em `kind = "parallel"`:** suporte a `isolated = true|false` no contêiner `parallel` e em `[[stages.branches]]` (precedência `branch.isolated ?? stage.isolated ?? false`), omitindo `[project_context]` (`AGENTS.md`/`CLAUDE.md`) além de anexos e histórico.
- **Telemetria de execução em scripts e hooks:** etapas `kind = "script"` e hooks `before`/`after` passam a receber `runId`, `startedAt`, `elapsedMs` (calculado pós-autorização) e `usage` (`aiCredits`, `aiCreditsStatus`, tokens e chamadas do run atual) no JSON de `stdin`, além de `DEVX_RUN_ID` no ambiente.
- **Novos exemplos instaláveis e evals:**
  - `examples/software-factory/` (`software-factory` v1.0.0) + `npm run eval:software-factory` (14 cenários offline + 2 `--live` com `gpt-6-luna`): fábrica determinística com prova vermelho-antes/verde-depois no `BASE_HEAD`, guarda de limites/testes/symlinks, classificador de risco lendo política da base (`git show BASE_HEAD:...`), freio de erro repetido 2× em prova e revisão, cartão de entrega e placar `log.csv` pós-aprovação com `runId` e `cost` reais.
  - `examples/egm/` (`egm-design-review` v1.0.0) + `npm run eval:egm` (8 cenários offline + 1 `--live` com `gpt-6-luna`): adaptação do Elephant-Goldfish Model (Apache 2.0 + `NOTICE`) com 9 personas `read_only`, 3 padrões em `skills/`, 7 lentes opcionais de brainstorm, 5 estágios Goldfish todos com `isolated = true`, consolidação determinística com IDs `F-NNN`, `resolver` com gate obrigatório e reconciliação estrita em `julgar-resolucao`.
  - Atualização do exemplo `examples/bmad/` (`entrega-adaptativa` v2.0.2) ativando `isolated = true` em `lente-cega`, e inclusão de `eval:software-factory` e `eval:egm` no CI.
- **Documentação e skill `devx-workflow-authoring`:** atualizadas com `isolated` em `parallel`, `runId`/`usage` em scripts/hooks, sanitização de ambiente no SDK e código de saída `2` para `blocked`.

### Alterado

- **Código de saída dedicado `2` para `status = "blocked"` na CLI:** `CLI_EXIT_CODES.BLOCKED = 2` (`exitCodeForWorkflowStatus`) unificado para `--headless`, `devx run` na TUI e `devx tui` interativa (0 = concluído, 2 = bloqueado aguardando decisão/retomada, 1 = falha/aborto, 129/130/141/143 = sinais/pipe).

## [2.2.0] - 2026-12-25

### Adicionado

- **Versão do `devx` no cabeçalho da TUI:** exibe `◆ devx vX.Y.Z` continuamente no `Header` da TUI a partir de `package.json` (`getDevxVersion()`).
- **Gerenciador interativo de MCPs na TUI (`[Ctrl+K]` ou `/mcp`):** exibe a contagem de servidores MCP no catálogo da tela inicial e abre a modal `McpManagerModal` com status de cada servidor (global, projeto ou arquivo; OAuth autenticado/pendente, headers, `stdio` pronto ou erros de env/HTTPS), além de ações diretas para testar conexão (`[t]`), autenticar/sair via OAuth (`[l]`/`[x]`), adicionar (`[a]`), remover (`[d]`) e recarregar (`[r]`), com confirmação explícita antes de enviar headers/variáveis de MCPs de projeto/arquivo.

## [2.1.0] - 2026-12-23

### Adicionado

- **Estado terminal `blocked` para bloqueios assíncronos/externos:** adiciona o status `blocked` em `WorkflowRunState`, `StageStatus`, `SessionRecord`, `SessionSummary` e `PublishResultInput` (além de metadados `blocker` com `stageId`, `callPath`, `itemId`, `source`, `verdict`, `reason`, `actionRequired` e `diagnosticPaths`).
- **Destino reservado `"block"` em `[stages.on]`:** encerra a execução imediatamente em `blocked` **antes** de validar outputs obrigatórios, hooks `after`, gates HITL e publicação de artefatos, restaurando arquivos previamente aprovados via `PublishedFiles` e preservando diagnósticos fora dos aprovados. Rejeita IDs de etapa que colidam com alvos reservados (`next`, `gate`, `block`, `fail`, `complete`).
- **Adiamento tipado em `ask_user` e `elicitation`:** permite adiar perguntas/formulários (`[b]` / `Ctrl+B` / `[Adiar]` na TUI e `"adiar"`/`"defer"` na CLI) e o `DEFER_VALIDATION` do `tester` para encerrar em `blocked` (distinto de cancelamento `aborted`), com suporte completo em `RecordReplayRuntime` (cassette v3).
- **`devx resume <runId> --feedback "<decisão>"`:** entrega resposta/contexto de desbloqueio diretamente na etapa retomada, preserva `pendingJump`, `pendingReviews` e checkpoints de `for_each`, impede que etapas opcionais bloqueadas sejam puladas na retomada automática e mantém a worktree ativa.
- **Histórico, métricas e retenção:** `devx history list --status blocked`, exibição dedicada de bloqueio em `devx history show` e TUI, contabilização separada em `devx history stats` (sem penalizar a taxa de sucesso) e proteção automática de sessões `blocked` em `devx history prune` (removíveis via `--include-blocked` ou `devx history delete <id>`).

## [2.0.2] - 2026-12-23

### Corrigido

- **Parser YAML seguro para frontmatter de skills:** `SKILL.md` passa a usar `yaml` (`schema: "failsafe"`, aliases desativados), exigindo delimitadores `---` na coluna zero, suportando comentários inline, blocos `>`/`|` (inclusive com `---` indentado) e listas com vírgulas entre aspas ou vazias (`allowed-tools: []`), validando booleanos explicitamente e tratando corretamente limites de chunk/64 KiB em UTF-8.
- **Unicidade e consistência do `SkillProvider`:** unifica a resolução de nomes anunciados entre catálogo, leitura e prompts (inclusive skills opcionais, `read_only`, `session_group` e branches paralelas), rejeita pastas ambíguas ignorando caixa (`Foo` vs `foo`), fixa descritores por sessão e bloqueia caracteres de controle em `SkillMetadataSchema.name`.
- **Isolamento de erro no cofre MCP:** substitui heurística sobre `error.message` por mapeamento estrito de classes internas e allowlist de códigos de erro conhecidos, separando falhas de leitura e gravação e impedindo qualquer vazamento de conteúdo sensível.

## [2.0.1] - 2026-12-23

### Corrigido

- **Compatibilidade de skills com o Copilot SDK 2.0.14:** o `SkillProvider` agora propaga `argument-hint`, `user-invocable` e `disable-model-invocation` no catálogo (`listSkills()`), suporta frontmatter maior que 2 KB e descrições YAML multiline (`>`/`|`), garante unicidade de nomes ignorando caixa e alinha skills de agentes e subagentes quando o nome da pasta difere do `name` no frontmatter.
- **Proteção genérica contra divergência de frontmatter:** `readSkill()` passa a emitir um frontmatter canônico derivado exatamente do descritor anunciado em `listSkills()` (preservando `allowed-tools`), evitando rejeições por contradição mesmo quando uma skill declara campos extras ou futuros não mapeados pelo SDK.
- **Diagnóstico de erro ao salvar credencial MCP:** falhas ao gravar no cofre do sistema agora incluem o código ou categoria segura do erro (sem expor segredos) em vez de ocultar o motivo.

## [2.0.0] - 2026-12-23

### Alterado

- Sessões, índice do histórico e cassettes de `--record` usam JSON Lines (`.jsonl`), com um registro por linha e um marcador final que permite recusar arquivos truncados.
- Sessões em JSON são convertidas em lotes no próximo uso do histórico. Cada original só é removido depois que a cópia é relida e comparada com ele. Registros inválidos são mantidos. Se o `.json` e o `.jsonl` da mesma sessão se contradisserem, a cópia que não vale é preservada com o final `.conflict`. Versões anteriores do devx não leem sessões convertidas.
- `--replay` continua aceitando cassettes em JSON. A saída de `--json` não mudou.

### Adicionado

- `devx history migrate [cassette.json...] [--dry-run] [--json]` converte sessões ou cassettes. A saída `--json` lista cópias divergentes em `conflicts`. O `devx doctor` informa conversões pendentes e essas cópias.
- `devx worktree apply <runId> --include-nested` aplica como comuns os arquivos de repositórios Git criados dentro da worktree e guarda cada `.git` fora do projeto.
- `secret_env`, em `[permissions]`, declara variáveis cujo valor é sempre tratado como segredo. Versões até a 1.2.1 recusam uma configuração com esta chave.

### Mudanças de comportamento

- Workflows com salto para a frente (`on`, `on_reject` ou `on_fail`) sobre um sub-workflow com aprovação obrigatória são recusados na validação e na execução.
- `--worktree` não aplica alterações quando há repositório Git aninhado ou submódulo alterado. A mensagem indica os caminhos e o que fazer.
- `devx history delete` recusa, e `prune` preserva, sessões com worktree ou alterações recuperáveis. `prune --json` inclui `keptWorktrees`.
- Em `--headless`, a execução interrompida termina com código 130 (Ctrl+C), 143 (SIGTERM) ou 141 (saída fechada pelo leitor), e o comando de retomada sai em stderr.
- Na TUI, Ctrl+C durante a execução termina com código 130 em `devx run`, `devx resume` e `devx`. Antes, era 1.
- `--mock` recusa um workflow cujo script de etapa ou hook não existe, em vez de concluir com sucesso.
- Formulários na TUI exigem resposta explícita em escolhas obrigatórias e omitem campos opcionais sem resposta.
- Ramos de `parallel` usam `default_model` do workflow antes de `[agent_models]`, como as etapas `agent`.
- A seleção automática de workflow compara palavras inteiras.
- Um veredito escrito logo abaixo de uma citação (`>`), sem linha em branco, faz parte dela e não vale sozinho. A etapa recebe o erro de veredito ausente.
- A retomada recusa começar depois de uma aprovação obrigatória acrescentada, movida ou alterada desde a execução anterior e indica a etapa de reinício. Algumas sessões antigas, sem a decisão registrada, pedem a aprovação de novo.
- Uma etapa que regravaria um artefato já aprovado não começa se o histórico não puder ser gravado.
- "Sempre nesta sessão" vale para o comando na mesma pasta e com os mesmos links para fora do projeto.
- Caminhos e identificadores não são ocultados no histórico. O texto livre continua protegido.

### Corrigido

#### Perda de trabalho

- `--worktree` recusa aplicar repositórios aninhados, cujo conteúdo antes se perdia com aviso de sucesso. Eles também não interrompem mais checkpoints e retomadas, e são removidos na reversão da etapa.
- Reverter uma etapa em `--worktree` não apaga o trabalho de etapas anteriores puladas, rejeitadas ou com falha.
- `devx worktree apply` e `discard` recusam uma sessão antiga cuja worktree já foi retomada e indicam a sessão mais recente.
- `devx worktree apply` aceita alterações que trocam uma pasta por arquivo de mesmo nome, e o contrário. Quando a aplicação é desfeita, as pastas recuperam as permissões originais, e arquivos editados por fora nesse intervalo são mantidos. Se não for possível desfazer tudo, as cópias dos originais são preservadas e a mensagem indica a pasta.
- Aplicar, manter ou descartar uma worktree pode ser repetido depois de uma queda ou de uma trava do Git.
- Uma nova versão de artefato que não foi aprovada não substitui o arquivo aprovado. O rascunho fica em `.calls/`.
- `--record` grava o cassette mesmo quando o encerramento do SDK falha, e essa falha vira aviso em vez de reprovar a execução.
- A trava de um processo encerrado é recuperada na hora, não é tomada de outro contêiner, máquina virtual ou WSL com o mesmo nome, e o histórico da execução seguinte deixa de se perder.
- Quem espera a trava do histórico é atendido por ordem de chegada, e um processo que grava sem pausa não impede mais os outros.
- Um processo que ficou suspenso e perdeu a trava para, em vez de sobrescrever o histórico, o store de workflows ou a worktree do novo dono.

#### Aprovações e segurança

- Aprovações obrigatórias de sub-workflows valem também em `--from-stage`, na retomada e em saltos.
- A partir da segunda retomada, uma etapa posterior ao ponto de reinício não é mais pulada, com a aprovação dela, por reaproveitar uma versão antiga da saída.
- A retomada não pula mais a etapa que rejeitou o trabalho nem a aprovação dela.
- Texto em digitação na TUI não responde a aprovações, permissões, perguntas ou senhas que abrem no meio da frase.
- O pedido de permissão mostra os trechos que o shell pode executar, os argumentos de ferramentas e MCP, a origem de URLs redirecionadas, o arquivo real por trás de um link, os arquivos apagados, a pasta do comando e pedidos de exceção ao sandbox.
- `STATUS` e `VERDICT` são reconhecidos depois de código inline com três crases e de blocos dentro de listas. Antes, um teste reprovado podia passar.
- Uma cerca de código esquecida aberta dentro de um item de lista não esconde mais o `STATUS` ou o `VERDICT` que vem depois. Se a formatação admitir vereditos diferentes, nenhum é aceito.
- Comandos com tabulações aparecem inteiros nos pedidos de permissão e de senha.
- O pedido de permissão mostra arquivos cujo nome tem forma de token e o conteúdo de campos com nome de segredo quando outro argumento lê o ambiente inteiro.
- Senhas em URLs de qualquer esquema são ocultadas no histórico e nos cassettes.
- Variáveis com `SEGREDO` ou `CREDENCIAL` no nome têm o valor filtrado por inteiro.
- Comandos muito longos não travam mais o devx ao pedir permissão.
- Sequências de controle do terminal são removidas de todo texto exibido.

#### Lotes, retomada e orçamento

- Um lote `for_each` reprovado por hook ou contrato é refeito com o parecer. A retomada reaproveita os itens concluídos em sub-workflows, com saída vazia, com texto ocultado e em projetos abertos por link simbólico.
- `for_each` aceita blocos `json` cujas strings contêm três crases.
- Um lote é refeito quando a mudança está só em um segredo que o histórico oculta. A comparação usa uma chave local em `~/.devx/history.key`.
- Pareceres de rejeição e orientações do desenvolvedor chegam ao agente mesmo após falhas, limites e retomadas.
- Um parecer interno de sub-workflow é gravado na sessão assim que surge e sobrevive a uma queda antes do fim da etapa pai. Ele vai só para a etapa e o item que devem atendê-lo.
- Uma queda no início da execução não deixa mais a sessão sem os artefatos recebidos nem o ponto de retomada.
- O orçamento da retomada soma toda a cadeia de sessões, e a TUI o compara com o consumo da execução atual.
- Editar no gate um relatório `mode = "file"` não faz a etapa perder o veredito.

#### Copilot e permissões

- Ctrl+C e o limite de tempo funcionam enquanto a sessão do Copilot é aberta. A conexão tem limite de 60 segundos.
- `allow_write` e "sempre nesta sessão" valem para edições com prévia. Projetos abertos por link simbólico não têm leituras tratadas como externas.
- Variáveis comuns de `env`, como `NODE_ENV=test`, não corrompem mais artefatos, saídas e identificadores.
- Skills cujo `name` difere do nome da pasta podem ser lidas.
- A documentação de `[permissions]` explica `*` e `**` e corrige os exemplos.

#### CLI, TUI e instalação

- Um Ctrl+C ou SIGTERM em `--headless` aborta a execução e grava a sessão. Um segundo encerra tudo na hora, inclusive scripts.
- `devx run ... --headless | head` não termina mais com erro `EPIPE`.
- Ctrl+C durante um formulário encerra a TUI, e a etapa ativa não some do feed em execuções longas.
- `--worktree` funciona com sparse-checkout, e nomes de arquivo com acento aparecem corretamente no diff.
- Workflows instalados com ID que virou embutido não bloqueiam os demais. O `devx doctor` indica comandos que recuperam instalações alteradas.
- Um registro de sessão ilegível não invalida o índice e pode ser removido com `devx history delete <id>`.
- Expressões como "Bearer token" não são alteradas na tarefa salva.
- Fechar o terminal encerra a execução e o script da etapa e grava a sessão, com código 129. Sob `nohup`, a execução continua.
- Vários Ctrl+C lidos de uma só vez, comuns com a máquina ocupada, não são mais ignorados pela TUI.
- Ctrl+C na confirmação de `devx worktree discard` cancela com código 130.
- `devx worktree apply` e `discard` em uma sessão antiga indicam qual sessão já encerrou a worktree.
- Acentos decompostos e tabulações não deslocam mais as bordas da TUI.
- Arquivos temporários de gravações interrompidas do histórico são removidos na próxima gravação.

#### Login MCP

- A credencial obtida no login fica oculta em pedidos de permissão, eventos, sessões e cassettes, também nas etapas seguintes.
- Cancelar funciona mesmo quando o cofre de credenciais do sistema não responde, e a sessão é salva.
- Uma mensagem em digitação na TUI não abre o navegador. Pedidos de login entram na mesma fila dos demais.
- Esc mostra a execução como abortada, em vez de deixar a TUI em "EXECUTANDO". Ctrl+C encerra a TUI.
- Um novo login depois de perder a renovação funciona também em servidores que exigem o endereço de retorno exato.
- Execuções simultâneas renovam a mesma credencial uma de cada vez, sem invalidar uma à outra nem regravar uma credencial removida por `logout`. Se a trava não puder ser usada por disco cheio ou caminho inválido, o erro aparece na hora. Um cancelamento durante a renovação espera até 2 segundos para gravá-la, mesmo que o Ctrl+C chegue quando a gravação começa.
- Um cofre ou D-Bus que não responde não bloqueia mais o devx: o acesso roda em um processo auxiliar, com limite de tempo. No Windows, isso inclui as credenciais divididas em várias entradas.
- Outros pedidos aparecem e podem ser respondidos enquanto a TUI espera o navegador.
- No Windows, um `devx mcp logout` interrompido não impede mais um novo login, e uma falha ao limpar partes antigas da credencial não informa mais que a nova não foi salva.

### Dependências

- `vitest` 5 elimina os avisos do `npm audit` em dependências de desenvolvimento.

## [1.2.1] - 2026-12-22

- No Windows, o devx divide credenciais OAuth grandes entre entradas do cofre do sistema. Credenciais salvas pela v1.2.0 continuam legíveis.
- O login MCP agora informa quando o servidor aceitou a autenticação, mas a gravação da credencial falhou.

## [1.2.0] - 2026-12-22

- Os comandos `devx mcp list`, `devx mcp login <id>` e `devx mcp logout <id>` permitem listar servidores e gerenciar o login OAuth pelo navegador para MCP HTTP sem headers estáticos.
- A TUI pede confirmação antes de abrir o navegador e continua a etapa após o login. Esc cancela a execução.
- O devx guarda as credenciais por servidor e URL no cofre do sistema. Quando o servidor responde com 401, tenta renovar a credencial se houver token de renovação.

## [1.1.0] - 2026-12-21

- `session_group` permite retomar uma conversa entre etapas sequenciais do mesmo agente. O comportamento de `reuse_session` continua restrito à mesma etapa.
- `read_only` limita as ferramentas do agente à leitura e às perguntas declaradas. A integração reconhece buscas `rg` quando `grep` está autorizado e envia recusas no formato aceito pelo SDK nativo.
- A skill de autoria e a documentação incluem exemplos, restrições e medições. O generalista é experimental. Os fluxos distribuídos do Superpowers, BMAD e Spec Kit permanecem inalterados.
- O repositório inclui evals de continuidade com cenários de documentação e código. As execuções reais são opcionais e consomem créditos.

## [1.0.4] - 2026-12-21

- O motor lista todas as seções obrigatórias de saída mesmo quando os títulos aparecem em documentos de entrada.
- Quando falta uma seção obrigatória ou o hook de testes rejeita o formato do status, o agente pode corrigir a resposta uma vez dentro do limite da etapa. Se o formato continuar inválido, a execução para.
- Superpowers 2.0.2, BMAD 2.0.1 e Spec Kit 2.0.1 distinguem pendências históricas resolvidas de lacunas atuais. O veredito `reverificar` devolve uma lacuna de evidência ao tester. Atualize os workflows instalados separadamente.
- As avaliações offline dos três fluxos integram a CI. As rodadas com GPT-6 Luna são opcionais.

## [1.0.3] - 2026-12-21

### Corrigido

- O tester pode pedir confirmação humana de critérios que exigem interação externa. Adiar interrompe a execução na verificação, sem repetir a implementação.
- O diagnóstico apresenta a causa registrada pelo tester e as orientações priorizam ferramentas equivalentes disponíveis no ambiente.
- O motor protege os arquivos de tarefas e relatórios independentes contra pedidos de edição do implementador e detecta alterações durante a etapa.
- Superpowers, BMAD e Spec Kit recebem a correção pelo `verify-and-test` embutido. Não é necessário reinstalar esses workflows quando utilizam essa dependência.

## [1.0.2] - 2026-12-20

### Alterado

- O motor usa os limites de tentativas de cada etapa e os orçamentos configurados. A API mantém `maxTotalSteps` opcional e remove o teto padrão de 20 passos.
- A CLI e a TUI informam o motivo da parada. Após uma interrupção, `Ctrl+R` retoma com novas tentativas e `Ctrl+A` permite escolher a etapa e incluir uma orientação.
- Se um limite bloquear o retorno solicitado pelo revisor, a retomada recupera o destino e o parecer, inclusive em sessões da v1.0.0 e v1.0.1.
- O Superpowers 2.0.1 dispensa o diff em projetos sem Git e revisa diretamente o código e os testes. Atualize a instalação do workflow com `devx workflow update superpowers-devx`.

## [1.0.1] - 2026-12-20

### Alterado

- A TUI agrupa aprovações automáticas por etapa e tentativa. `Ctrl+D` exibe cada decisão com caminhos relativos ao projeto. Recusas e aprovações manuais continuam visíveis.
- A etapa em execução abre automaticamente e se recolhe ao terminar, respeitando a escolha manual.
- Rolar para cima pausa o acompanhamento. Voltar ao final com o mouse, `PgDn` ou `End` retoma a rolagem automática.

## [1.0.0] - 2026-12-20

### Adicionado

- Base de publicação da v1.0.0: CI em Linux e Windows com Node.js 22, licença MIT e guias atualizados.
- Redação de formatos claros de credenciais no histórico e nos cassettes, preservando hashes Git, UUIDs e caminhos comuns.

### Corrigido

- `reuse_session = true` preserva o handle da sessão limpa após uma revisão humana sem reversão no gate, permitindo entregar o feedback na sessão retomada.
- No Windows, a retomada de sessões reconhece caminhos equivalentes e a instalação de workflows via Git usa uma configuração global isolada.
- Fixtures de testes com permissões POSIX, links simbólicos e URLs Git ajustados para execução multiplataforma.

### Contrato de estabilidade da v1.0.0

- São estáveis os comandos documentados da CLI, os manifestos TOML de workflows/agentes/tools, os contratos de artefatos, scripts e hooks, os gates, o roteamento por vereditos e as políticas documentadas de configuração e permissões. Mudanças incompatíveis nesses contratos exigem uma versão principal.
- A estrutura persistida de sessões/cassettes é versionada; a retomada respeita validação de compatibilidade, recursos disponíveis e integridade da worktree. Não há garantia de disponibilidade indefinida de handles externos do SDK.
- `--sandbox`, `--track-changes` e `rewind` permanecem **experimentais**, dependentes das capacidades e políticas do Copilot SDK/CLI. Podem mudar em versões secundárias; `--sandbox required` falha quando a proteção exigida não pode ser aplicada. O rewind exige confirmação humana.
- A sandbox Git de `--worktree` oferece isolamento de alterações e checkpoints; processos continuam com os acessos do usuário. Respostas de modelos, catálogo, preços e disponibilidade dos serviços externos não integram a garantia de estabilidade do devx.

## [0.14.0]

### Adicionado

- Piloto automático alternável na TUI, configuração global de modelo e atualização do fluxo de autoria e dos exemplos.

## [0.13.1]

### Corrigido

- Exibição e rolagem de todas as etapas de workflows longos na TUI.

## [0.13.0]

### Adicionado

- Sandbox Git por worktree, checkpoints de etapas, prévia de diff, reversão parcial, retomada e aplicação das alterações.

## [0.12.0]

### Adicionado

- Anexos nativos de arquivos, seleções e imagens; formulários de elicitation.

## [0.11.0]

### Adicionado

- Política unificada de permissões, autenticação de shell com entrada mascarada e sandbox opcional do SDK.

## [0.10.0]

### Adicionado

- Steering durante execução, `max_tool_turns`, orçamento `[budget]` e compactação configurável.

## [0.9.0]

### Adicionado

- Vereditos `[stages.on]`, `ask_user`, `for_each`, branches `parallel` e reuso de sessões; exemplos de workflows v2.0.0.

## [0.8.1]

### Adicionado

- Pacotes instaláveis de exemplo: Superpowers, BMAD e Spec Kit.

## [0.8.0]

### Adicionado

- Workflow `workflow-author`, skill portátil de autoria, verificação independente e recursos sem dependência de uma stack específica.

## [0.7.0]

### Adicionado

- Contexto automático do projeto e diagnóstico preflight `devx doctor`.

## [0.6.0]

### Adicionado

- Etapas opcionais com decisão antes da execução, custo zero ao pular e opções correspondentes na CLI.

## [0.5.1]

### Corrigido

- Resumo atual no accordion recolhido após recuperação de erros.

## [0.5.0]

### Adicionado

- Histórico de sessões, métricas de gastos, retomada e visualizador na TUI.

## [0.4.0]

### Adicionado

- Workflows autocontidos, composição com sub-workflows e distribuição por Git.

## [0.3.1]

### Corrigido

- Ordem fixa da lista de workflows ao mover o seletor na TUI.

## [0.3.0]

### Adicionado

- Etapas de script, hooks `before`/`after`, tools customizadas, servidores MCP e guias de uso.

## [0.2.7]

### Adicionado

- Artefatos TOML declarativos, entrega inline/por caminho, retomada com artefatos pré-carregados e workflow SDD.

## [0.2.6]

### Adicionado

- Feed agrupado por agente, inspetor com janela de contexto e cliques do mouse.

## [0.2.5]

### Corrigido

- Limpeza da tela cheia, dimensionamento ConPTY e contagem de AI Credits por sessão.

## [0.2.4]

### Adicionado

- TUI em tela cheia e uso de AI Credits por sessão; ajustes de largura no Windows.

## [0.2.3]

### Adicionado

- Seleção de esforço de raciocínio e correções de bloqueios no fluxo da TUI.

## [0.2.2]

### Corrigido

- Distribuição de `dist/` pré-compilado e remoção de `prepare` para instalação global pelo GitHub.

## [0.2.1]

### Adicionado

- Execução via npx/GitHub e instalação global no PATH.

## [0.2.0]

### Adicionado

- TUI em PT-BR com streaming, seletor de modelo, configuração persistente e robustez de execução.

## [0.1.0]

### Adicionado

- Harness inicial CLI/TUI com workflows TOML, agentes e skills sob demanda e integração com Copilot SDK 2.0.
