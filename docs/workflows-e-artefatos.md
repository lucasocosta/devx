# Guia de Workflows, Artefatos e Hooks

Os workflows do `devx` são pacotes de pasta com um manifesto **TOML** em `<id>/workflow.toml`, instalados globalmente via `devx workflow add` em `~/.devx/store/` ou embutidos no pacote em `workflows/<id>/workflow.toml`. O diretório do projeto (`.devx/`) guarda apenas `config.toml` e artefatos gerados (`.devx/specs/`), sem sobrescrever workflows globais.

> Para empacotar, publicar via Git, declarar `[dependencies]` e compor sub-workflows (`kind = "workflow"`), consulte também [Distribuição e Sub-workflows](./distribuicao-e-subworkflows.md).

---

## 1. Estrutura Básica de um Workflow TOML

O exemplo pressupõe que o pacote do workflow tenha a ferramenta privada `tools/consultar_schema.toml` e que o servidor MCP `github` esteja configurado em `~/.devx/config.toml` ou `.devx/config.toml`. Remova os dois campos se não usar esses recursos.

```toml
id = "meu-workflow"
name = "Fluxo Customizado"
description = "Planejamento com ferramentas privadas do workflow e servidor MCP."
version = "1.0"
default_model = "claude-sonnet-4.5"        # opcional
default_reasoning_effort = "medium"        # opcional: low | medium | high | xhigh

[budget]                                   # opcional: teto agregado de execução
# max_ai_credits = 2.5                     # interrompe novas etapas agent ao atingir o limite
# max_calls = 12                           # interrompe novas etapas agent ao atingir o limite

[routing]                                  # opcional: omitir torna o workflow somente manual / sub-workflow
complexities = ["standard"]                # simple | standard | complex
keywords = ["api", "endpoint"]             # palavras ou frases que aumentam o score no roteamento adaptativo
priority = 10                              # pontos somados à pontuação da rota

[dependencies]                             # opcional: sub-workflows usados por etapas kind = "workflow"
# verify-and-test = "builtin:verify-and-test"

[artifacts]
dir = ".devx/specs/{{run_slug}}"           # diretório base para salvar artefatos em disco

[[stages]]
id = "plan"
kind = "agent"                             # padrão: "agent" (ou "script" | "workflow")
title = "Planejar"
agent = "planner"
skills = ["implementation-planning"]       # pré-carregadas sob demanda nesta etapa
optional_skills = ["code-review"]          # expostas via SkillProvider sob demanda
custom_tools = ["consultar_schema"]        # tools privadas em <workflow>/tools/*.toml (ou embutidas)
mcp_servers = ["github"]                   # servidores MCP declarados em config.toml
gate = "approval"                          # "none" (padrão) | "approval"
gate_message = "Revise o plano antes da implementação."
max_attempts = 2
prompt_template = """
Analise a tarefa e produza o plano em PT-BR:
{{task}}
"""
```

As palavras-chave de `[routing]` casam com palavras ou frases inteiras da tarefa, sem diferenciar maiúsculas: `api` vale para `api` e `apis`, mas não para `rapid`. Se a última palavra tiver cinco letras ou mais, ela também vale como radical: `implement` casa com `implementing`.

---

## 2. Campos de `[[stages]]`

### Campos comuns (para `kind = "agent"`, `kind = "script"` e `kind = "workflow"`)
| Campo | Tipo | Padrão | Descrição |
| --- | --- | --- | --- |
| `id` | string (`kebab-case`) | obrigatório | Identificador único da etapa no workflow |
| `kind` | `"agent" \| "script" \| "workflow"` | `"agent"` | Define se a etapa executa um agente LLM, um script determinístico ou um sub-workflow |
| `title` | string | obrigatório | Título exibido no stepper e na TUI |
| `description` | string | — | Descrição curta da etapa |
| `artifact_key` | string | — | Chave legada de agente ou script para armazenar a saída textual da etapa em `{{artifacts.<chave>}}` |
| `inputs` | array (`[[stages.inputs]]`) | `[]` | Artefatos de entrada consumidos pela etapa (em `kind = "workflow"`, suporta `as` para renomear a chave recebida pelo filho) |
| `outputs` | array (`[[stages.outputs]]`) | `[]` | Artefatos de saída produzidos e validados pela etapa (em `kind = "workflow"`, suporta `from` para mapear uma chave exportada pelo filho) |
| `before` | array (`[[stages.before]]`) | `[]` | Hooks executados **antes** da etapa (pré-requisitos) |
| `after` | array (`[[stages.after]]`) | `[]` | Hooks executados **após** a etapa (validações determinísticas) |
| `gate` | `"none" \| "approval"` | `"none"` | Pausa para aprovação humana (HITL) após a etapa |
| `gate_message` | string | — | Mensagem exibida no gate de aprovação |
| `gate_allow_skip` | boolean | `true` | Quando `false`, bloqueia a opção de pular (`skip`) no gate (exige `gate = "approval"` ou um veredito apontando para `"gate"`) |
| `verdict_field` | string | `"VERDICT"` | Nome do campo de veredito lido na última linha isolada fora de cercas/citações (requer `[stages.on]`) |
| `verdict_from` | string | — | Em `kind = "workflow"` com `[stages.on]` (sem `for_each`), chave de `[[stages.outputs]]` obrigatória da qual ler o veredito em vez da saída da última etapa do filho |
| `on` | tabela (`[stages.on]`) | — | Roteamento condicional por veredito de domínio (`<valor> = "next" \| "gate" \| "block" \| "fail" \| "complete" \| "<stage-id>"`), suportado em `agent`, `script` e `workflow` (sem `for_each`) |
| `optional` | boolean | `false` | Abre um pré-gate antes da etapa perguntando se deve executar (com orientação opcional), pular (custo zero) ou abortar |
| `optional_default` | `"run" \| "skip"` | `"skip"` | Decisão automática quando `optional = true` em `-y`/`--auto-approve` ou sub-workflow com `gates = "skip"` |
| `optional_message` | string | — | Pergunta exibida no pré-gate da etapa opcional (requer `optional = true`) |
| `max_attempts` | inteiro (1–10) | `2` | Máximo de tentativas da etapa. O salto `on_fail` só ocorre se ainda houver tentativas |
| `on_fail` | string (`stageId`) | — | Etapa de destino caso a etapa falhe (ex.: `test` → `implement`) |
| `on_reject` | string (`stageId`) | — | Etapa de destino caso o humano rejeite no gate |
| `when_complexity` | array | todas | Só executa a etapa nas complexidades listadas |

### Etapas opcionais

```toml
[[stages]]
id = "auditoria"
title = "Auditoria"
agent = "reviewer"
optional = true
optional_default = "skip"
optional_message = "Quer revisar a alteração agora?"
prompt_template = "Revise {{task}}. Orientação: {{feedback}}"
artifact_key = "relatorio"
gate = "approval"
```

O pré-gate vale para agentes, scripts e sub-workflows. A TUI aceita **E** ou **Enter** para executar, **N** para orientar, **S** para pular e **Q** para abortar. Em `--headless`, envie uma resposta por linha. Para orientar, envie `n` e o texto na linha seguinte. EOF, resposta inválida, linha vazia ou orientação em branco abortam a execução. A aprovação da saída ocorre separadamente.

- `when_complexity` continua valendo mesmo com execução explícita. O motor também pula etapas satisfeitas pela pré-carga quando aplicável. `--run-optional` e `--from-stage` ignoram a pré-carga para a etapa indicada.
- `devx run`, `devx tui` e `devx resume` aceitam `--run-optional <id>` e `--skip-optional <id>` repetidas para etapas da raiz. O mesmo ID não pode ser executado e pulado. Na TUI interativa as flags valem para a primeira tarefa.
- Após abortar no pré-gate, a retomada automática volta à decisão pendente. Um `--from-stage` explícito executa a etapa indicada sem pré-gate.
- `-y` e `gates = "skip"` nos filhos usam `optional_default` (padrão `"skip"`). Com `gates = "inherit"`, os filhos seguem a política da execução. Na API, um pré-gate interativo exige `approvalHandler`.
- Um salto por `on_fail` ou `on_reject` mantém o pré-gate se a etapa ainda não executou. A orientação se soma ao feedback do salto. O agente recebe o texto em `{{feedback}}` ou ao final do prompt, o script no campo `feedback` do JSON de entrada e o sub-workflow o repassa às etapas internas. Tentativas posteriores da mesma etapa dispensam o pré-gate.
- Use `required = false` para consumir ou exportar um artefato que depende de uma etapa opcional. Uma saída obrigatória de sub-workflow precisa de produção garantida em cada complexidade da chamada, inclusive quando usa `from` para renomear a chave.

### Campos exclusivos de `kind = "agent"`
| Campo | Tipo | Descrição |
| --- | --- | --- |
| `agent` | string | ID do agente em `<workflow>/agents/<id>.toml` ou nos embutidos do `devx` (obrigatório) |
| `prompt_template` | string | Template do prompt da etapa (obrigatório) |
| `subagents` | string[] | IDs de subagentes opcionais disponíveis na sessão |
| `skills` | string[] | Skills obrigatórias pré-carregadas nesta etapa |
| `optional_skills` | string[] | Skills opcionais expostas sob demanda |
| `custom_tools` | string[] | Tools de script declaradas em `<workflow>/tools/<id>.toml` (ou embutidas) |
| `mcp_servers` | string[] | IDs de servidores MCP conectados apenas nesta etapa |
| `model` | string | Override de modelo para esta etapa |
| `reasoning_effort` | `"low" \| "medium" \| "high" \| "xhigh"` | Override de raciocínio para esta etapa |
| `max_tool_turns` | inteiro (1–200) | Limite de turnos de ferramentas do agente principal. O intervalo de 1 a 200 vale para agente, etapa e ramo paralelo (`execution.maxToolTurns` no Copilot SDK). Precedência: `stage.max_tool_turns` > `agent.max_tool_turns` |
| `ask_user` | boolean | Padrão `false`. Quando `true`, libera a ferramenta nativa `ask_user` do Copilot SDK para perguntas interativas na mesma sessão, com pausa do relógio ativo, persistência no histórico e exposição em `{{user_inputs}}` e hooks |
| `isolated` | booleano | Em etapas `agent`, omite anexos, contexto automático (`[project_context]`) e respostas anteriores do prompt e inicia uma sessão nova. Em etapas `parallel` (no contêiner ou por branch em `[[stages.branches]]`, com precedência `branch.isolated ?? stage.isolated ?? false`), omite também o contexto automático do projeto (`AGENTS.md`/`CLAUDE.md`) além de anexos e histórico já isolados. Não restringe ferramentas, entradas explícitas ou acesso ao disco. |
| `ask_user_mode` | `"legacy" \| "elicitation"` | Padrão `"legacy"`. Só aceito quando `ask_user = true` em etapas `kind = "agent"`. Em `"elicitation"`, ativa formulários estruturados tipados (`interaction.askUserVariant = "elicitation"` + `onElicitationRequest`) com campos `string`, `enum`, `boolean`, `number`/`integer` |
| `reuse_session` | boolean | Padrão `false`. Quando `true`, tenta retomar a sessão anterior do Copilot SDK na mesma etapa (e mesmo item em `for_each`) em loops de correção, validando fingerprint (projeto, agente, modelo, esforço, skills, tools, MCP, `ask_user_mode`) e caindo para sessão nova caso o `resumeSession` falhe antes do envio |
| `session_group` | string | Compartilha a conversa entre etapas sequenciais do mesmo agente. Incompatível com `isolated = true` e com qualquer declaração de `reuse_session`. |
| `read_only` | boolean | Limita o agente às ferramentas de leitura permitidas e a perguntas se `ask_user = true`. O motor continua gravando saídas capturadas. |

### Roteamento por veredito (`[stages.on]`) e gate obrigatório (`gate_allow_skip = false`)

Quando uma etapa `agent`, `script` ou `workflow` (sem `for_each`) precisa decidir o próximo passo por causa de domínio (em vez de tratar toda revisão como erro técnico `on_fail`), declare `[stages.on]` na etapa:

```toml
[[stages]]
id = "review"
title = "Revisar"
agent = "reviewer"
gate_allow_skip = false
max_attempts = 4
prompt_template = "Revise {{task}}."

[stages.on]
pass = "next"          # avança para a próxima etapa
patch = "implement"    # volta para corrigir código (preservando os achados publicados)
bad_plan = "plan"      # volta para replanejar
intent_gap = "gate"    # abre o gate humano obrigatório
blocker = "fail"       # encerra com falha terminal (publicando o relatório)
```

- **Formato do marcador**: o motor lê o último `<verdict_field>: <valor>` (padrão `VERDICT`) em linha própria, ignorando blocos de código cercados (` ``` ` / `~~~`) e citações (`>`). Um bloco sem fechamento dentro de um item de lista termina com o item, como em CommonMark. Vale também o veredito que vem depois de um bloco do item fechado sem o recuo dele. Deixe uma linha em branco antes do veredito: logo abaixo de uma citação, uma linha sem `>` ainda faz parte dela, então um veredito ali não vale sozinho. Se o texto admite outra leitura com um veredito diferente, nenhum é aceito e a etapa recebe o erro de veredito ausente. Em etapas `agent` com `[stages.on]`, o motor acrescenta uma instrução com os valores permitidos e ignora o legado `STATUS: FAIL`. Quando só o pai declara o roteamento, configure o produtor no filho para emitir o marcador. O filho mantém suas regras de sucesso e falha. Veja o [exemplo com uma saída renomeada](distribuicao-e-subworkflows.md#roteamento-pelo-resultado-do-filho).
- **Bloqueio antecipado**. O destino `block` encerra a etapa com status `blocked` antes de validar as demais saídas, executar hooks `after`, abrir o gate ou publicar. Inclua `MOTIVO:` e `ACAO:` no mesmo texto do veredito. Alterar o veredito para `block` no gate também impede a publicação.
- **Ordem determinística**: contrato de saída → validação do veredito (ausente, desconhecido ou `stdout` truncado em script bloqueia sem publicar) → hooks `after` (recebem `verdict` e `verdictTarget`) → gate unificado (se `gate = "approval"` ou destino `"gate"`) → reavaliação de veredito e `after` se o artefato for editado no gate → publicação dos artefatos → transição (`next`, `complete`, `fail` ou salto para `<stage-id>` com feedback).
- **Segurança estrutural**: saltos para frente não podem pular etapas com `gate_allow_skip = false`, inclusive dentro de sub-workflows em qualquer nível, nem únicos produtores de entradas obrigatórias das etapas seguintes; saltos para trás reabrem etapas intermediárias e respeitam `max_attempts` e o limite global de passos.
- **Gate obrigatório**: `gate_allow_skip = false` oculta e bloqueia `skip` na TUI, na CLI `--headless` e no motor. Quando esse gate abre, `-y` falha e `gates = "skip"` ainda exige aprovação humana. Artefatos pré-carregados não substituem essa decisão. Na retomada e com `--from-stage`, uma aprovação pendente impede começar depois dela, mesmo quando pertence a um sub-workflow. Uma aprovação já concedida na sessão retomada continua valendo. A sessão registra cada aprovação obrigatória, inclusive as de sub-workflows em qualquer nível. Se uma delas for acrescentada, movida ou alterada antes da retomada, comece pela etapa indicada na mensagem (`--from-stage`) para que ela seja pedida. Conta como alteração mudar, na etapa aprovada do sub-workflow, o executor (com argumentos e hooks), o texto do prompt, as entradas, as saídas, a pergunta ou a condição do gate, incluindo `verdict_field` e `verdict_from`. Título, modelo e limites não contam. Uma aprovação que o fluxo dispensou, em uma etapa opcional pulada ou por um veredito `complete` anterior, também é pedida se o fluxo mudar e já não puder dispensá-la desse modo. Sessões gravadas por versões anteriores não têm esse registro: vale a decisão gravada para aquela mesma aprovação, em todos os itens se ela fica em um `for_each`. Sem essa decisão, por exemplo porque o veredito não abriu o gate ou a etapa opcional foi pulada, a aprovação é pedida de novo.
- `complete` encerra o workflow atual e devolve o controle ao pai. `fail` publica os achados e encerra a execução da etapa sem seguir `on_fail`. Falhas de contrato ou de validação continuam sujeitas a `on_fail` e aos limites de tentativas.

### Entrevistas interativas na mesma sessão (`ask_user = true`)

As respostas ficam em texto aberto no histórico e nas gravações e podem chegar a agentes, scripts e hooks. Evite fornecer credenciais ou segredos. A retomada reinicia a etapa interrompida com as respostas anteriores disponíveis em `{{user_inputs}}`. Esc cancela a pergunta ou volta à lista quando você está digitando uma opção livre. Em `--headless`, EOF cancela a execução. O tempo de espera humana acumulado por etapa tem limite padrão de 30 minutos.

Etapas `kind = "agent"` podem habilitar `ask_user = true` para permitir que o agente faça perguntas estruturadas (escolha única ou texto livre) diretamente ao desenvolvedor durante a própria etapa, sem perder o contexto da sessão:

```toml
[[stages]]
id = "clarify"
title = "Esclarecer"
agent = "architect"
ask_user = true
ask_user_mode = "elicitation" # opcional: "legacy" (padrão) ou "elicitation" (formulário estruturado)
prompt_template = "Esclareça ambiguidades antes do plano: {{task}}"
```

- **Modo `legacy` (padrão) vs. `elicitation`**: omitir `ask_user_mode` (ou usar `"legacy"`) mantém 100% do comportamento de pergunta única/opções; definir `ask_user_mode = "elicitation"` habilita formulários estruturados (`string`, `enum`/`oneOf`, `boolean`, `number`/`integer`, `array`, campos `required`) na TUI (`ElicitationPrompt`, compatível com 80×24) e na CLI `--headless` com terminal interativo. Digite `cancelar` ou `recusar` para responder ao agente. EOF interrompe a etapa.
- **Campos sem resposta**: na TUI e na CLI, um campo opcional que você não preencheu é omitido, inclusive uma lista com `minItems`. Um campo obrigatório de escolha ou sim/não exige resposta explícita. Só o `default` declarado no schema conta como resposta prévia. Na TUI, o campo mostra `(sem resposta)`; `Espaço` escolhe a opção à mostra e `Backspace` limpa a escolha.
- O formulário aceita até 32 campos e 100 opções por campo, listas de opções com `enum` ou `anyOf`, limites numéricos e de comprimento e formatos `email`, `uri`, `date` e `date-time`. Pedidos de redirecionamento por URL são recusados.
- O devx desativa a coleta de formulários em CI, com `--non-interactive`, com `-y` ou sem terminal interativo. Não solicite credenciais nos formulários. As respostas ficam no histórico e nas gravações.
- **Permissões mínimas**: em agentes somente leitura (ex.: `tools = ["view", "grep", "glob"]`), apenas `ask_user` é acrescentada ao agente principal — sem abrir shell/escrita nem alterar subagentes.
- **Tempo ativo pausável**: o relógio de timeout da etapa pausa enquanto aguarda a resposta humana na TUI ou na CLI `--headless`. O SDK tem um orçamento de espera humana de 30 minutos por etapa por padrão.
- **Sem resposta inventada**: em `-y`/`--auto-approve` ou execução não interativa sem handler, uma chamada a `ask_user` (tanto `legacy` quanto `elicitation`) falha explicitamente em vez de aprovar por omissão.
- **Persistência e reuso**: cada pergunta ou formulário respondido (incluindo ação `accept`/`decline`/`cancel` e campos validados) é gravado no histórico da sessão antes de retornar ao agente, fica disponível às etapas seguintes via `{{user_inputs}}` e no JSON de entrada de scripts/hooks (`userInputs`), e é reproduzido sem reabrir prompts em cassettes `--record`/`--replay` (versão 3). Alterar `ask_user_mode` invalida automaticamente o fingerprint de `reuse_session`.

### Anexos nativos (`--attach` e `/attach`)

Você pode enviar arquivos, diretórios, trechos específicos de linhas e imagens diretamente às etapas `kind = "agent"` usando anexos nativos (`MessageOptions.attachments` do Copilot SDK):

```bash
devx run "Corrigir layout do modal" --attach ./print.png --attach src/tui/App.tsx:10-42
devx tui --attach ./docs
devx resume run-abc123 --attach ./log-erro.txt
```

- **Tipos suportados**: arquivo (`file`), diretório (`directory`), seleção de intervalo de linhas (`caminho:inicio-fim`, validando `inicio >= 1`, `fim >= inicio` e limites reais do arquivo) e imagens (`image/png`, `image/jpeg`, `image/webp`, `image/gif`) validadas por extensão **e** magic bytes.
- As linhas da CLI começam em 1 e incluem os dois extremos. O devx converte as posições para a base zero do SDK.
- Cada execução aceita até 10 anexos e 20 MiB no total. Cada arquivo pode ter até 5 MiB. Cada trecho precisa ser texto UTF-8 com até 256 KiB.
- Escolha caminhos dentro do projeto. A raiz, caminhos externos, arquivos especiais, arquivos avulsos vazios, links físicos e nomes sensíveis como `.env`, `.pem` e chaves SSH são bloqueados. O devx inspeciona até 2.000 entradas por diretório, com profundidade máxima de 32 níveis, e rejeita links internos. Confira o conteúdo antes de anexar. A verificação de nomes não detecta todos os segredos.
- Na retomada, o devx restaura as respostas e não relê nem reenvia anexos anteriores. Use `--attach` para escolher os arquivos atuais, mesmo se tiverem mudado. A mudança dos metadados dos anexos invalida `reuse_session`. O replay dispensa os originais.
- **Na TUI**: o cabeçalho exibe o contador de anexos ativos (`📎 N anexos`) e o composer inicial aceita `/attach <caminho[:inicio-fim]>` e `/detach` (ou `/detach all`).
- **Isolamento e histórico**: anexos de tarefa são entregues às etapas `kind = "agent"`, mas **não** são repassados implicitamente a branches de `kind = "parallel"` ou a agentes com `isolated = true`. No histórico de sessões (`SessionRecord`), eventos e cassettes, são salvos apenas metadados enxutos (`kind`, `displayName`, `relativePath`/`mimeType`, `bytes`, `lineRange`, `sha256` do conteúdo enviado ou do manifesto de metadados do diretório) — nunca blobs base64 brutos.

### Campos exclusivos de `kind = "script"`
| Campo | Tipo | Descrição |
| --- | --- | --- |
| `command` | string[] | Comando direto em formato argv (ex.: `["npm", "test"]`). Mutuamente exclusivo com `script` |
| `script` | string | Caminho relativo à pasta do workflow (ex.: `scripts/check.mjs`) — resolvido a partir da raiz do pacote do workflow, com `cwd` no repositório do usuário. Mutuamente exclusivo com `command` |
| `args` | string[] | Argumentos extras anexados a `script` ou `command` |
| `timeout_ms` | inteiro (ms) | Tempo limite de execução (padrão: `60000`, máx.: `3600000`) |
| `env` | string[] | Allowlist de nomes de variáveis de ambiente herdadas de `process.env` |

### Campos exclusivos de `kind = "workflow"`
| Campo | Tipo | Padrão | Descrição |
| --- | --- | --- | --- |
| `workflow` | string | obrigatório | ID (ou alias de um embutido em `[dependencies]`) do sub-workflow invocado |
| `gates` | `"inherit" \| "skip"` | `"inherit"` | Controla se os gates HITL internos do sub-workflow são preservados (`"inherit"`) ou ignorados (`"skip"`) |
| `for_each` | string (`artifactKey`) | — | Executa o sub-workflow sequencialmente para cada item de um artefato JSON estrito (`[{ id, title?, depends_on?, ... }]` ou array de strings), respeitando ordenação topológica estável, checkpoint por item na retomada e agregação das saídas |
| `max_items` | inteiro (1–50) | `20` | Limite máximo de itens processados em `for_each` (requer `for_each`) |
| `max_item_steps` | inteiro (1–20) | `10` | Orçamento local de etapas por item em `for_each` (requer `for_each`) |

> **Iteração por item (`for_each`)**: cada item recebe as entradas declaradas da etapa pai mais `item`, `item_id`, `item_title`, `item_index`, `item_total` e `completed_items`. Se falhar ou abortar no meio do lote, `devx resume` reaproveita automaticamente os itens já concluídos (desde que lista, entradas, tarefa, complexidade, diretório de trabalho e definições do fluxo chamado coincidam e os exports estejam íntegros) e retoma do próximo item pendente. Se a lista, as entradas ou a tarefa contêm segredos reconhecidos, uma mudança só no segredo também refaz o lote. Um texto que já chega mascarado (`[REDACTED]`), como o carregado do histórico, não permite essa conferência e é tratado como inalterado. Essas regras valem também para uma nova tentativa da etapa ou, em lotes dentro de um sub-workflow, da etapa que o chamou. Se todos os itens terminarem, mas um hook `after` ou o contrato de saída reprovar o resultado, a próxima tentativa refaz todos os itens com o parecer em `{{feedback}}`, e `devx resume` também recomeça o lote. O mesmo vale para um lote rejeitado no gate. Quando a permissão para executar o hook é negada, os itens concluídos são mantidos. Se um item falhar enquanto o lote é refeito por causa de um parecer (hook, revisão no gate, veredito ou `on_fail`), os itens restantes ainda recebem esse parecer nas novas tentativas da execução. Aceita JSON puro ou um único bloco cercado `json` sem texto externo. O limite por item inclui chamadas descendentes e branches. `for_each` aninhado não é suportado. Saídas com caminho `.json` são agregadas como array JSON `[{ id, title?, value }]`; demais saídas como Markdown estruturado.

### Campos exclusivos de `kind = "parallel"` (lentes paralelas somente leitura)
| Campo | Tipo | Padrão | Descrição |
| --- | --- | --- | --- |
| `branches` | array (`[[stages.branches]]`) | obrigatório (≥ 2) | Mini-etapas `agent` somente leitura executadas em paralelo (`id`, `title`, `agent`, `skills`, `optional_skills`, `inputs`, `outputs`, `prompt_template`, `model`, `reasoning_effort`, `max_tool_turns`) |
| `concurrency` | inteiro (1–4) | `2` | Quantidade máxima de branches executados simultaneamente |

- **Ferramentas de leitura**: a etapa paralela não aceita hooks de shell. `validate`, `doctor` e o runtime exigem que o agente de cada branch tenha `tools` explícita contendo apenas ferramentas embutidas de leitura (`view`, `grep`, `glob`, `read_file`, `list_dir`), sem `custom_tools`, `mcp_servers`, `subagents` ou `ask_user`, com permissões negando mutações por padrão e saídas `mode = "capture"` de chaves e caminhos disjuntos.
- **Isolamento de contexto ("revisor cego")**: o prompt de cada branch recebe apenas os artefatos de seu próprio `[[stages.branches.inputs]]`. As ferramentas de leitura ainda têm acesso aos arquivos do projeto. O histórico registra `deliveredInputs` por branch. Se qualquer branch falhar, os irmãos pendentes são cancelados via `AbortController`, aguardam `Promise.allSettled`, nada parcial é publicado e o `on_fail` da etapa é acionado uma única vez.

> Etapas `kind = "script"`, `kind = "workflow"` e `kind = "parallel"` **não aceitam** campos diretos de agente (`agent`, `skills`, `optional_skills`, `custom_tools`, `mcp_servers`, `subagents`, `model`, `reasoning_effort` — em `parallel`, use apenas os campos de branch listados na tabela). Detalhes completos de composição em [Distribuição e Sub-workflows](./distribuicao-e-subworkflows.md).

---

## 3. Placeholders de `prompt_template`

Dentro de `prompt_template`, você pode usar:

- `{{task}}`: tarefa original (enriquecida com issue, se houver)
- `{{workflow_name}}`: nome do workflow
- `{{complexity}}`: complexidade classificada (`simple`, `standard`, `complex`)
- `{{artifacts_dir}}`: diretório relativo de artefatos da execução (ex.: `.devx/specs/exportar-csv`)
- `{{artifacts.<chave>}}`: conteúdo completo de um artefato anterior
- `{{artifact_paths.<chave>}}`: caminho relativo em disco de um artefato salvo
- `{{feedback}}`: feedback de revisão (de um humano no gate ou da falha de um hook `after` / contrato de saída)
- `{{interventions}}`: orientações enviadas pelo desenvolvedor que foram enfileiradas para a próxima etapa/tentativa (com uma única etapa `agent` ativa fora de `parallel`, o motor tenta entregar as orientações em ordem no turno em curso. Apenas envios sem confirmação até o fim do turno entram na fila)
- `{{user_inputs}}`: resumo estruturado das perguntas e respostas coletadas via `ask_user = true` em etapas anteriores

Se você declarar `[[stages.inputs]]` ou `[[stages.outputs]]` e não referenciar explicitamente os placeholders no template, o `WorkflowEngine` injeta automaticamente as seções `## Artefatos de Entrada` e `## Artefatos Esperados` ao final do prompt.

---

## 4. Artefatos Declarativos (`[artifacts]`, `inputs` e `outputs`)

```toml
[artifacts]
dir = ".devx/specs/{{run_slug}}"

[[stages]]
id = "spec"
title = "Especificação"
agent = "planner"
gate = "approval"
prompt_template = "Escreva a especificação para: {{task}}"

  [[stages.outputs]]
  key = "spec"
  path = "{{artifacts_dir}}/spec.md"
  mode = "capture"                         # "capture" (padrão) ou "file"
  required = true
  required_sections = [
    "## Objetivo",
    "## Requisitos",
    "## Critérios de Aceite",
  ]

[[stages]]
id = "implement"
title = "Implementar"
agent = "developer"
prompt_template = "Implemente seguindo a spec."

  [[stages.inputs]]
  key = "spec"
  inject = "path"                          # "inline" (padrão) ou "path"
  required = true
  label = "Especificação aprovada"
```

### Modos de saída (`mode`)
- **`capture` (padrão)**: captura a resposta final do agente (ou o `stdout` de uma etapa `kind = "script"`), valida `required_sections` e grava no caminho indicado por `path`, relativo ao diretório de trabalho. Sem `path`, usa `{{artifacts_dir}}/<chave>.md`. Etapas de agente ou script aceitam no máximo uma saída `capture`. Uma etapa de workflow pode exportar várias saídas por `from`.
- **`file`**: o agente (ou script) cria/atualiza o arquivo diretamente no disco. O motor verifica que o arquivo foi efetivamente criado/atualizado nesta tentativa, não está vazio, está dentro do workspace (sem symlinks) e cumpre `required_sections`.

### Edição manual durante o Gate de Aprovação
Quando uma etapa com `gate = "approval"` ou veredito que abre um gate salva artefatos em disco, você pode editar o arquivo no seu editor antes de aprovar. Ao pressionar **Aprovar**, o motor relê o arquivo do disco, revalida `required_sections` e reexecuta os hooks `[[stages.after]]`. Se algo ficou inválido, a aprovação é bloqueada com o diagnóstico claro. Em uma saída `mode = "file"`, o veredito da resposta do agente continua valendo, a menos que você altere ou acrescente a linha do marcador no arquivo. Se o novo valor ficar em um trecho ambíguo, como logo abaixo de uma citação, a aprovação é recusada em vez de manter o veredito anterior.

Se a etapa roda de novo depois de já ter publicado o arquivo, a nova versão é um rascunho até ser aceita. Ao pular, abortar, falhar ou voltar a outra etapa, o motor devolve ao disco o conteúdo que estava lá antes da etapa e guarda o rascunho em `.calls/<execução>/rascunhos/`, no diretório de artefatos. Depois de uma queda, `devx resume` faz essa restauração a partir de uma cópia do conteúdo aprovado.

---

## 5. Hooks Determinísticos (`[[stages.before]]` e `[[stages.after]]`)

Qualquer etapa (`agent`, `script` ou `workflow`) pode declarar hooks `before` e `after`:

```toml
[[stages]]
id = "spec"
title = "Especificação"
agent = "planner"
max_attempts = 2
prompt_template = "Crie a spec para: {{task}}"

  [[stages.outputs]]
  key = "spec"
  path = "{{artifacts_dir}}/spec.md"
  mode = "capture"

  [[stages.before]]
  name = "checar-repo-limpo"
  command = ["git", "status", "--porcelain"]

  [[stages.after]]
  name = "validar-spec"
  script = "scripts/validate-spec.mjs"
```

### Como os hooks funcionam
- **`before`**: roda **antes** da etapa. Se um hook `before` falhar:
  - A etapa falha imediatamente sem iniciar o agente nem gastar créditos de LLM.
  - Em etapas `agent`, o SDK do Copilot sequer é inicializado se ainda não tiver sido iniciado.
- **`after`**: roda **após** a etapa passar e cumprir os artefatos obrigatórios (mas **antes** do gate humano e da publicação final):
  - Pode **complementar ou substituir** `required_sections` com validações arbitrárias (ex.: validar schema JSON, checar OpenAPI, rodar linter, conferir referências no código).
  - Se um hook `after` falhar, a saída (`stderr`/`stdout`) vira automaticamente `{{feedback}}` para a próxima tentativa (até `max_attempts`) ou para o salto `on_fail`!
  - Se o humano editar arquivos durante `gate = "approval"`, os hooks `after` são reexecutados ao aprovar para garantir que a versão final continua válida.
- Nomes de hooks (`name`) devem ser únicos dentro da mesma fase (`before` ou `after`) de uma etapa.

Consulte [Scripts e Tools Customizadas](./scripts-e-tools.md) para detalhes do payload JSON recebido pelos hooks.

---

## 6. Retomada de Fluxo (`--artifact` e `--from-stage`)

Você pode injetar artefatos pré-existentes e retomar um workflow de onde parou:

```bash
# Pré-carrega spec.md -> a etapa "spec" é pulada automaticamente na primeira passagem
devx run "Exportar relatórios em CSV" -w sdd -a spec=.devx/specs/csv/spec.md

# Pula diretamente para "implement" fornecendo os artefatos necessários
devx run "Exportar relatórios em CSV" -w sdd \
  --from-stage implement \
  -a spec=.devx/specs/csv/spec.md \
  -a plan=.devx/specs/csv/plan.md \
  -a tasks=.devx/specs/csv/tasks.md
```

Regras importantes:
- Todos os arquivos passados em `-a <chave>=<caminho>` devem existir dentro do workspace, sem symlinks, e atender às seções obrigatórias declaradas para aquela chave.
- Etapas de script e etapas que possuam hooks `before` ou `after` **não** são puladas automaticamente via artefato pré-carregado (para garantir que as verificações determinísticas rodem), a menos que fiquem antes de `--from-stage`.
- A etapa informada em `--from-stage` sempre executa, mesmo que suas saídas já tenham sido pré-carregadas.

---

## 7. Worktree Isolada, Checkpoints por Etapa e Reversão (`--worktree`)

Quando executado com `--worktree`, o motor usa `GitWorktreeSandbox` para criar uma worktree isolada e uma branch dedicada (`devx/<slug>-<id>`) a partir do `HEAD` limpo do repositório original. Inicie o comando na raiz do projeto.

- **Checkpoints leves por etapa:** ao aprovar, pular no gate ou concluir sem gate uma etapa raiz, e antes de `on_fail` ou `on_reject` levar a outra etapa, o motor registra as estatísticas da etapa e cria um commit se houver alterações. O Git usa identidade local do devx, sem assinatura GPG nem hooks. A prévia usa um índice temporário e inclui novos arquivos que o Git não ignora.
- **Sparse-checkout:** a worktree respeita o recorte do repositório (requer Git 2.34 ou mais recente). Arquivos ausentes por estarem fora dele não contam como excluídos; arquivos criados fora dele entram no diff e nos checkpoints. Para aplicar uma alteração em arquivo existente fora do recorte, inclua antes a pasta no projeto original com `git sparse-checkout add`.
- **Repositórios Git internos:** um repositório criado ou clonado dentro da worktree aparece no diff apenas como um caminho, com um aviso. Aplicar, ou manter a branch removendo a pasta, é recusado enquanto ele existir, pois o conteúdo se perderia. Para trazer os arquivos, há três opções: executar `devx worktree apply <runId> --include-nested`, remover a pasta `.git` interna ou mover o repositório para fora e aplicar o restante com `devx worktree apply <runId>`. `--include-nested` aplica os arquivos como comuns e guarda cada `.git` interno em `~/.devx/worktrees/`, no caminho que o comando informa; para continuar com o histórico, mova essa pasta para o mesmo lugar no projeto. Se for interrompido, repita-o: o `.git` já guardado volta à worktree e as verificações recomeçam. O comando não sobrescreve arquivos do projeto e recusa a aplicação, devolvendo o `.git` à worktree, se algum arquivo ficasse de fora por causa do `.gitignore` do projeto, se um arquivo ignorado só pelo repositório interno fosse incluído ou se houver um repositório dentro do outro. A recusa também vale para submódulos alterados, mesmo com essa opção: eles devem voltar ao commit original ou ser integrados manualmente. Submódulos inalterados e repositórios em pastas ignoradas (como `node_modules/`) não bloqueiam a aplicação.
- **Diff nos gates de aprovação:** antes de abrir um gate (`gate = "approval"`), o motor calcula o diff da etapa atual e o diff acumulado desde o commit base, exibindo os resumos na TUI (tecla **d**) e no modo `--headless` interativo. A TUI também inclui uma prévia limitada do patch da etapa.
- **Reversão parcial de etapa:** ao rejeitar uma etapa no gate com a opção **Rejeitar e reverter** (tecla **x**), o motor restaura a worktree ao checkpoint anterior (`git clean -ffd` seguido de `git reset --hard`, ambos restritos à worktree gerenciada), descartando apenas o trabalho da etapa rejeitada sem perder o das etapas anteriores, inclusive as puladas no gate. Repositórios Git criados na etapa também são removidos; arquivos ignorados permanecem, exceto os artefatos já aprovados que a etapa regravou, que voltam à versão aprovada. Essa versão continua valendo para as próximas etapas e para a retomada. Mudanças feitas dentro de um repositório interno ou submódulo que já existia não são revertidas. A tecla **r** mantém as edições para revisão incremental.
- **Bloco `kind = "parallel"` como unidade única de reversão:** em caso de falha técnica ou rejeição com reversão de um bloco paralelo, o motor aguarda todos os ramos encerrarem (`Promise.allSettled`) antes de restaurar o checkpoint anterior da worktree compartilhada.
- **Retomada (`devx resume`):** falhas, abortos e suspensões preservam a worktree no disco (`status = "active"`). Ao executar `devx resume <runId>`, o motor valida a integridade da worktree (caminho real, vínculo Git, branch, `HEAD` e conteúdo pendente registrado na interrupção) **antes** de ler artefatos do disco e reanexa a mesma worktree. Isso também vale para **r** no histórico da TUI. Apenas sessões com worktree ativa podem ser retomadas. Alterações externas impedem a retomada até a restauração do estado salvo.
- **Pasta ausente ou alterada:** sem a pasta, `devx worktree diff`, `apply` e `discard` usam a branch da sessão. Se a pasta existir, mas não for mais a worktree registrada (sem o `.git`, com o vínculo removido ou em outra branch), o devx não a altera: mova-a para outro lugar e repita `apply` ou `discard`, que usarão o último checkpoint. Quando nem a pasta nem a branch existem, `discard` apenas encerra a sessão.
- **Modo complementar (`--track-changes`):** fora de `--worktree`, `--track-changes` habilita `filesystem.trackFileChanges` no Copilot SDK 2.0.14 para pré-visualizar alterações via `session.rpc.workspaces.diff` antes de `disconnect()`, com fallback sinalizado para `git diff` unstaged. O `rewind` experimental do SDK permanece desabilitado em `-y`/não-interativo e exige `confirmed: true` e confirmação pela função `confirmRewind` após a prévia. A operação pode restaurar arquivos e truncar a conversa em etapas distintas.

---

## 8. Workflows Embutidos

| ID | Complexidade | Fluxo |
| --- | --- | --- |
| `quick-fix` | `simple` | `implement` (`developer`) → `test` (`tester`, `on_fail` para `implement`) → `review` (aprovação) |
| `feature` | `standard` | `plan` (gate) → `implement` → `test` (sub-workflow `verify-and-test`, `on_fail -> implement`) → `review` (gate) |
| `architecture` | `complex` | `architecture-plan` (aprovação) → `implement` → `verify` → `security-review` (aprovação) |
| `sdd` | `standard`, `complex` | `spec` (gate) → `plan` (gate) → `tasks` (gate) → `implement` → `test` (sub-workflow `verify-and-test`, `on_fail -> implement`) → `review` (gate), persistindo `.devx/specs/<slug>/` |
| `verify-and-test` | *(manual / sub-workflow)* | `test` (`tester`) — executável sozinho via `-w verify-and-test` ou reutilizado como sub-workflow |
| `workflow-author` | *(manual)* | `design` (gate) → `author` → `validate` (`on_fail -> author`) → `review` (gate) — cria, converte qualquer fluxo/harness externo ou ajusta workflows do `devx` usando a skill `devx-workflow-authoring` |

Nos quatro fluxos de implementação, a skill `typescript-engineering` é opcional e só deve ser invocada para projetos TypeScript com Node.js. Em um repositório vazio, o plano técnico deve justificar a escolha de tecnologia se ela ainda estiver em aberto.

O `tester` deve ler as asserções, cobrir lacunas e registrar evidências por critério, incluindo build e teste prático do entregável quando aplicáveis. Uma verificação inaplicável exige justificativa. Uma verificação essencial bloqueada, uma falha ou uma lacuna relevante exige `STATUS: FAIL`. O agente só deve emitir `STATUS: PASS` após comprovar os critérios. O `reviewer` confere o código, os testes e o relatório em modo somente leitura com `view`, `grep` e `glob`.

## Reuso entre etapas

```toml
[[stages]]
id = "analisar"
title = "Analisar o pedido"
agent = "developer"
session_group = "principal"
read_only = true
prompt_template = "Analise {{task}}. Identifique os arquivos relevantes."

[[stages]]
id = "executar"
title = "Implementar a mudança"
agent = "developer"
session_group = "principal"
prompt_template = "Implemente {{task}} e valide o resultado."
```

Use um identificador alfanumérico que pode conter hífen ou sublinhado após o primeiro caractere. Cada grupo pertence a uma execução, invocação do workflow e item. Etapas intermediárias fora do grupo mantêm conversas próprias. Em uma nova execução por `devx resume`, os grupos começam sem conversa anterior. Declare entradas e saídas para que os artefatos continuem acessíveis mesmo se o SDK abrir uma sessão nova.

O grupo permite trocar skills, perguntas e o modo de leitura. O devx envia as instruções das skills obrigatórias em cada etapa do grupo. A mudança de modelo, esforço, agente configurado, ferramentas externas, diretório, política de permissões ou sandbox pode exigir uma conversa nova. Confira `sessionMode` no histórico. Uma falha de retomada recuperável antes do envio aparece como `resumed_fallback`.

`read_only` restringe as ferramentas do agente a `view`, `grep` e `glob` dentro do conjunto permitido, mais perguntas declaradas. Desabilita shell, edição, MCP, delegação e ferramentas personalizadas do agente. Scripts e hooks do workflow continuam sujeitos à política própria. A conversa pode conter informações de etapas anteriores. Para julgamentos independentes, deixe o revisor fora do grupo e use `isolated = true` quando precisar restringir as entradas.

## Confiança de scripts, hooks, tools e `reuse_session`

- Antes de executar etapas `kind = "script"`, hooks `before`/`after`, ferramentas customizadas (`custom_tools`) ou conectar servidores MCP reais (`mcp_servers`), o motor valida a ação contra a política `[permissions]` (`ask`, `rules` ou `approve-all`).
- Em `mode = "rules"`, configure em `~/.devx/config.toml` `allow_scripts`, `allow_mcp` ou `trusted_workflows = ["<workflowId>"]` para autorizar execuções determinísticas sem prompt interativo. O motor verifica cada workflow filho pelo próprio ID e valida a chamada de ferramentas customizadas antes de executar o comando. Em `--mock` e `--replay`, scripts simulados não exigem confirmação interativa salvo quando `--permissions` for passado explicitamente.
- Em etapas `kind = "parallel"`, a restrição `readOnlyStrict` prevalece sobre qualquer modo de permissão (incluindo `--allow-all` e o **Piloto automático** da TUI).
- Na TUI interativa, o **Piloto automático** (`Ctrl+Y`, `/piloto` ou `[p]` em pedidos elegíveis) mantém as confirmações humanas obrigatórias, aprova apenas permissões na sessão atual e nunca pula gates (`gate = "approval"` / `gate_allow_skip = false`), `ask_user`/`elicitation`, `ShellAuthPrompt` ou a finalização de `--worktree`.
- Em etapas com `reuse_session = true`, o modo de permissão e a configuração de `--sandbox` fazem parte do fingerprint de reutilização de sessão; mudar esses parâmetros abre uma nova sessão limpa em vez de retomar uma sessão com outra política de segurança.

### Verificação manual com o tester

O `verify-and-test` compartilhado e as etapas de teste de `quick-fix`, `architecture` e `workflow-author` habilitam `ask_user`. Quando um critério só pode ser confirmado em uma interface externa, o tester deve explicar a ação esperada e pedir confirmação. Por exemplo, para validar um perfil no Copilot, abra o seletor e tente selecionar o perfil indicado antes de responder.

- **Sim, validei e funciona** registra a resposta humana. As demais verificações continuam obrigatórias.
- **Não, encontrei um problema** reprova o critério. Descreva o erro quando solicitado. O fluxo pode voltar à implementação conforme `on_fail`.
- **Não consigo validar agora** interrompe a execução na verificação. Use `Ctrl+R` na tela final da TUI interativa ou `devx resume <runId>` para retomar com novas tentativas. A resposta fica registrada no histórico.

O piloto automático não confirma critérios. Sem entrada humana, inclusive com `-y`, uma solicitação de resposta interrompe o fluxo. O teste usa o marcador `MOTIVO:` antes de `STATUS: FAIL` para explicar a falha. A decisão de pedir uma confirmação cabe ao agente.

O motor recusa pedidos de escrita do SDK nos arquivos de tarefas e relatórios protegidos de outra etapa. Também verifica mudanças nos arquivos monitorados após a atuação do agente. Uma alteração externa interrompe a execução e exige conferir o arquivo em disco. Esse controle não isola processos de shell nem desfaz alterações automaticamente.
