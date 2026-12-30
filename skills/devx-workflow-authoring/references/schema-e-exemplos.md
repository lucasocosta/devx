# Referência de Schema e Exemplos do `devx`

Esta referência resume o contrato validado por `src/core/schemas.ts`, `src/core/skill-registry.ts` e `src/core/workflow-store.ts` no `devx`.

---

## 1. Manifesto `workflow.toml`

### Campos raiz
| Campo | Tipo | Obrigatório | Observações |
| --- | --- | --- | --- |
| `id` | string (`kebab-case`, 1–64 caracteres, primeiro alfanumérico) | sim | Não pode usar nomes reservados (`__proto__`, `constructor`, `prototype`, nomes reservados Windows) nem IDs built-in em pacotes externos (`architecture`, `feature`, `quick-fix`, `sdd`, `verify-and-test`, `workflow-author`) |
| `name` | string | sim | Nome legível exibido na CLI e na TUI |
| `description` | string | sim | Resumo claro do propósito do workflow |
| `version` | string | não (`"1.0"`) | Versão semântica recomendada (ex.: `"1.0.0"`) |
| `default_model` | string | não | Modelo padrão sugerido para este workflow |
| `default_reasoning_effort` | `"low" \| "medium" \| "high" \| "xhigh"` | não | Esforço de raciocínio padrão |
| `[artifacts]` | tabela `{ dir }` | não | Base em disco se houver `[artifacts]`, saída com caminho ou `mode = "file"` na árvore. Caso contrário, o fluxo pode ficar em memória. Padrão `.devx/specs/{{run_slug}}` |
| `[routing]` | tabela `{ complexities, keywords?, priority? }` | não | **Omitir torna o workflow manual / sub-workflow** (não entra no roteamento `auto`). `complexities`: subconjunto não-vazio de `["simple", "standard", "complex"]`. `keywords`: palavras ou frases inteiras; com cinco letras ou mais, a última também vale como radical |
| `[dependencies]` | mapa `<id> = "<origem>"` | não (`{}`) | Dependências de sub-workflows (`"builtin:verify-and-test"`, `"github:org/repo//sub#v1.0.0"`, `"../outro-workflow"` em origem local). Chave deve coincidir com o `id` externo (aliases permitidos para `builtin:<id>`) |
| `[budget]` | tabela | não | `max_ai_credits` positivo e/ou `max_calls` inteiro positivo para a execução raiz |
| `[[stages]]` | array (mín. 1) | sim | Lista ordenada de etapas |

### Campos de `[[stages]]`
- **Comuns**:
  - `id` (`kebab-case`, único no workflow; não pode usar alvos reservados `next`, `gate`, `block`, `fail`, `complete`), `title`, `description?`, `kind` (`"agent"` padrão | `"script"` | `"workflow"` | `"parallel"`).
  - `gate` (`"none"` padrão | `"approval"`), `gate_message?`, `gate_allow_skip` (`true` padrão; `false` exige `gate = "approval"` ou algum destino `"gate"` em `[stages.on]`, bloqueia `skip`, `-y` e `gates = "skip"` quando o gate abre).
  - `on` (tabela `[stages.on]` mapeando `<veredito> = "next" | "gate" | "block" | "fail" | "complete" | "<stage-id>"`, suportado em `agent`, `script` e `workflow` sem `for_each`), `verdict_field` (padrão `"VERDICT"`, requer `on`), `verdict_from` (apenas em `kind = "workflow"` sem `for_each`, requer `on` e deve corresponder a uma chave obrigatória de `[[stages.outputs]]`). `"block"` encerra imediatamente em status `blocked` antes de validar outputs obrigatórios, hooks `after`, gate e publicação, preservando diagnósticos fora dos artefatos aprovados.
  - `optional` (`false` padrão), `optional_default` (`"run" | "skip"`, padrão `"skip"`, só com `optional = true`), `optional_message` (string não vazia, só com `optional = true`).
  - `max_attempts` (inteiro 1–10, padrão `2`), `on_fail?` (ID de etapa existente), `on_reject?` (ID de etapa existente), `when_complexity?` (`("simple" | "standard" | "complex")[]`).
  - `artifact_key?` (legado para `agent`/`script`, proibido em `workflow`/`parallel`).
  - `[[stages.inputs]]`: `{ key, as?, inject = "inline" | "path", required = true | false, label? }` (`as` só em `kind = "workflow"`; em `parallel`, declare dentro de `[[stages.branches.inputs]]`).
  - `[[stages.outputs]]`: `{ key, from?, path?, mode = "capture" | "file", required = true | false, required_sections = [], description? }` (`from` só em `kind = "workflow"`; no máximo 1 saída `mode = "capture"` em `agent`/`script`; em `parallel`, declare 1 saída `mode = "capture"` por branch com chaves e caminhos disjuntos).
  - `[[stages.before]]` e `[[stages.after]]`: `{ name, command? | script?, args = [], timeout_ms?, env = [] }` (exatamente um entre `command` ou `script`; `name` único por fase).
- **Exclusivos de `kind = "agent"`**:
  - `agent` (obrigatório), `prompt_template` (obrigatório), `subagents = []`, `skills = []`, `optional_skills = []`, `custom_tools = []`, `mcp_servers = []`, `model?`, `reasoning_effort?`, `max_tool_turns?`, `ask_user` (`false` padrão — libera a tool nativa `ask_user` na mesma sessão com persistência e `{{user_inputs}}`), `isolated = true` (omite anexos, respostas anteriores e contexto automático do agente e desativa o reuso de sessão), `ask_user_mode` (`"legacy"` padrão | `"elicitation"` para formulários tipados de até 32 campos e 100 opções por campo, sem modo URL; só aceito quando `ask_user = true`), `reuse_session` (`false` padrão — tenta retomar a sessão anterior do SDK na mesma etapa/item com validação de fingerprint incluindo `ask_user_mode` e fallback seguro).
- **Exclusivos de `kind = "script"`**:
  - `command` (`string[]`) **ou** `script` (caminho relativo à pasta do workflow), `args = []`, `timeout_ms?` (máx. `3600000`), `env = []`.
- **Exclusivos de `kind = "workflow"`**:
  - `workflow` (obrigatório), `gates` (`"inherit"` padrão | `"skip"`), `verdict_from?` (chave obrigatória de `[[stages.outputs]]` que carrega o veredito quando `[stages.on]` está definido e não há `for_each`), `for_each?` (chave de artefato JSON estrito `[{ id, title?, depends_on?, ... }]` ou array de strings; proibido aninhar `for_each` ou combinar com `[stages.on]`), `max_items?` (1–50, padrão `20`), `max_item_steps?` (1–20, padrão `10`).
- **Exclusivos de `kind = "parallel"`**:
  - `branches` (`[[stages.branches]]`, mín. 2; cada branch aceita apenas `id`, `title`, `description?`, `agent`, `skills`, `optional_skills`, `prompt_template`, `inputs`, `outputs` com 1 saída `mode = "capture"`, `model?`, `reasoning_effort?`, `max_tool_turns?`, `isolated?`), `concurrency?` (1–4, padrão `2`), `isolated?` (booleano no contêiner herdado pelas branches; precedência `branch.isolated ?? stage.isolated ?? false`). O agente de cada branch deve ter `tools` explícita contendo apenas ferramentas embutidas de leitura (`view`, `grep`, `glob`, `read_file`, `list_dir`) sem `custom_tools` nem `mcp_servers`.

### Limites e configuração

- `max_tool_turns` aceita inteiros de 1 a 200. O valor da etapa `agent` ou de cada `[[stages.branches]]` substitui o de `agents/<id>.toml`. O contêiner `parallel` e as etapas `script` e `workflow` proíbem o campo.
- O orçamento agregado abrange filhos, branches e novas tentativas. Para cada campo, a CLI usa primeiro `--max-credits` ou `--max-calls`, depois `[budget]` de `config.toml` (projeto sobre global) e por último `[budget]` do `workflow.toml` raiz. A verificação entre chamadas permite que chamadas em curso ultrapassem o saldo de créditos. A API aceita um teto opcional de passos em `maxTotalSteps`.
- Só em `config.toml`, `[context]` controla compactação via `infinite_sessions` (booleano), `compaction_threshold` (0,5 a 0,95) e `buffer_exhaustion_threshold` (0,5 a 0,99). Se definir os dois limiares, o primeiro deve ser menor. Use ponto decimal em TOML.

### Interação, anexos e sessões

- Use `--attach caminho` repetível ou `/attach` na TUI para arquivo (`file`), diretório (`directory`), trecho (`selection`, por exemplo `src/app.ts:10-30`) ou imagem (`blob`). Até 10 anexos e 20 MiB totais, 5 MiB por arquivo e 256 KiB por seleção. Reenvie os necessários com `devx resume <runId> --attach caminho`. Para entradas contratuais use `--artifact chave=caminho`.
- `isolated = true` vale em etapa `agent` e em `kind = "parallel"` (no contêiner ou por branch, com precedência `branch.isolated ?? stage.isolated ?? false`). Use quando o revisor deve julgar o documento ou diff sem a entrevista nem o contexto automático de projeto (`AGENTS.md`/`CLAUDE.md`). Tarefa, entradas explícitas, feedback, intervenções e acesso a disco via ferramentas de leitura continuam disponíveis conforme o prompt e as ferramentas. Hooks ainda podem receber `userInputs`. Branches paralelos sem `isolated = true` já omitem anexos e respostas anteriores, mas compartilham `[project_context]` e disco.
- Prefira `legacy` para entrevista sequencial. Com `ask_user = true` e `ask_user_mode = "elicitation"`, agrupe decisões independentes em formulários tipados de até 32 campos e 100 opções por campo, sem modo URL. Trate recusas e cancelamentos como decisões pendentes. O preenchimento requer interação, indisponível em CI, sem TTY ou com `-y`.
- O steering tenta entregar a orientação durante o turno ativo e recorre à fila quando a entrega imediata está indisponível. Registre decisões duráveis no artefato aprovado.
- No devx 1.1+, `session_group` aceita um nome iniciado por letra ou número, seguido de letras, números, hífens ou sublinhados. Use apenas em etapas sequenciais `agent` com o mesmo agente, sem `isolated = true` e sem declarar `reuse_session`. A conversa fica restrita à execução, invocação e item. O histórico inicia um grupo novo ao retomar. Mudanças de modelo, política ou ferramentas externas podem abrir outra sessão.
- `read_only = true` limita uma etapa de agente a `view`, `grep`, `glob` dentro das ferramentas permitidas, mais perguntas explicitamente habilitadas. O histórico compartilhado continua visível. Preserve independência em revisões.

- O fingerprint de `reuse_session` inclui diretório, etapa/item, agente, modelo, esforço, skills, ferramentas, MCP, turnos, modo de perguntas, metadados de anexos, permissões, sandbox e rastreamento. Mudanças podem exigir sessão nova. A gravação usa cassette v3 para anexos, eventos de resposta ou reuso de sessão. Proteja as gravações que contenham respostas.

### Placeholders em `prompt_template`
- `{{task}}` — tarefa informada pelo usuário
- `{{workflow_name}}` — nome do workflow
- `{{complexity}}` — `simple`, `standard` ou `complex`
- `{{artifacts_dir}}` — diretório relativo de artefatos da execução
- `{{artifacts.<chave>}}` — conteúdo de artefato anterior
- `{{artifact_paths.<chave>}}` — caminho relativo em disco de artefato salvo
- `{{feedback}}` — feedback de rejeição no gate, veredito de retorno, falha de verificação/hook ou orientação do pré-gate opcional
- `{{interventions}}` — orientações enviadas ao vivo durante a execução
- `{{user_inputs}}` — histórico formatado das perguntas e respostas coletadas via `ask_user = true`

### Veredito de um sub-workflow

Em uma chamada sem `for_each`, configure o filho para emitir o marcador na resposta final ou no artefato escolhido. Com `key = "review_final"` e `from = "parecer"`, use `verdict_from = "review_final"` no pai e produza o marcador em `parecer` no filho. O pai só avalia o veredito após o sucesso do filho. Um `complete` interno devolve o controle ao pai.

### Entradas automáticas em sub-workflows chamados por `for_each`
- `item` (JSON/texto do item), `item_id`, `item_title`, `item_index` (`"1"`..`"N"`), `item_total`, `completed_items` (resumo dos itens anteriores concluídos). Saídas da etapa pai com caminho `.json` são agregadas como array JSON `[{ id, title?, value }]`; demais saídas como Markdown estruturado.

O motor injeta as entradas disponíveis sem marcador explícito. Para `path` sem arquivo, injeta o conteúdo. Anexa instruções de saída para arquivos e seções ausentes no prompt, além de feedback e intervenções não interpolados. Não escreva marcadores literalmente para documentá-los em prompts, pois serão substituídos.

### Contratos e execução

- Em TOML, declare os campos raiz antes de abrir tabelas e os campos da etapa antes de `[[stages.inputs]]`, `[[stages.outputs]]` ou hooks. Campos desconhecidos podem ser descartados. Use IDs iguais aos nomes dos arquivos de agentes e tools (sem extensão) e ao diretório da skill. Evite `auto` como ID de workflow por causa do seletor da TUI. Não use espaço, controle ou `=` em IDs de modelos.
- Chaves de artefatos, inclusive `as` e `from`, seguem `[A-Za-z0-9_-]+`, exceto `__proto__`. Entradas e saídas são obrigatórias por padrão. Cada entrada obrigatória precisa de conteúdo não vazio de um produtor anterior, do pai ou de `--artifact chave=caminho`. Se a produção depender de etapa opcional, saída facultativa ou `when_complexity`, use `required = false` ou garanta produção para cada complexidade do consumidor.
- Em uma etapa, não repita chaves de saída nem destinos de entrada do filho. Sem `outputs`, use `artifact_key` para capturar a resposta ou stdout. O agente também captura pelo ID da etapa na falta de `artifact_key`. Com `outputs`, `capture` é o padrão. Para `file` o executor precisa criar o arquivo. Um agente somente leitura deve usar captura. Escreva `required_sections` como linhas completas, incluindo os sinais de título Markdown, fora de blocos de código.
- Caminhos de artefatos são relativos ao projeto, sem `..`, links, nomes Windows reservados ou componentes terminados em ponto ou espaço. Use caminhos distintos. Em disco, a saída sem caminho usa `{{artifacts_dir}}/<chave>.md`. Nos caminhos aceitam-se `{{run_slug}}`, `{{run_id}}`, `{{workflow_id}}` e, nas saídas, `{{stage_id}}` e `{{artifacts_dir}}`. O filho usa uma subpasta isolada em `.calls/`.
- Em pacotes instalados, declare cada filho externo em `[dependencies]` mesmo se já instalado. A chave usada em `workflow` deve apontar para o ID real do externo ou um alias de `builtin:<id>`. Caminhos locais são relativos à origem local do pacote pai e não aceitam `#ref`. Dependências de origem Git não podem usar caminhos locais. Não inclua credenciais. Evite ciclos, respeite até cinco chamadas aninhadas abaixo da raiz e 64 nós externos no grafo de instalação.
- Só entradas declaradas são repassadas ao filho, com destino `as` ou a mesma chave. O filho controla a injeção no próprio prompt. Exporte via `from` ou mesma chave. Só vale artefato produzido pelo filho, não mera entrada repassada. Para saídas condicionais, use exportação opcional salvo garantia em todas as complexidades relevantes. Use `capture` para exportar.
- `optional` decide antes da execução. `gate = "approval"` solicita aprovação depois do sucesso e antes da transição, inclusive para destinos diferentes de `"gate"`. Para abrir só em determinados vereditos, use `gate = "none"` com esses destinos em `"gate"`. `gates = "skip"` ignora gates internos dispensáveis do filho, mantendo o gate do contêiner. Com gates ignorados ou `-y`, vale `optional_default`. As opções repetíveis `--run-optional` e `--skip-optional` valem para etapas da raiz e não se combinam para o mesmo ID.
- Reserve tentativas na etapa que falha ou é rejeitada, no destino e no percurso de volta. `on_fail` requer tentativas restantes na origem e trata erros técnicos/contrato. Para decisões de domínio (ex.: `patch` → `implement`, `bad_plan` → `plan`, `intent_gap` → `gate`, `blocked` → `block`, `fatal` → `fail`), use `[stages.on]`: o motor valida o último `<verdict_field>: <valor>` fora de cercas/citações, publica os achados antes da transição (exceto em `"block"`, que encerra antes de validar outputs obrigatórios, hooks `after`, gate e publicação), ignora `STATUS: FAIL` na etapa e impede saltos que pulem `gate_allow_skip = false` ou produtores obrigatórios. `on_reject` atua na revisão pelo usuário. Se configurado pela API, o teto global conta novas tentativas, contêineres, branches paralelos e etapas filhas. Retornos por veredito invalidam os produtos desde o destino, exceto os resultados da etapa que originou o salto e entradas pré-carregadas.
- Em pacotes, limite o caminho relativo a 240 caracteres com `/`, sem `.` ou `..` como segmentos, caracteres de controle, dois-pontos, nomes reservados do Windows, ponto ou espaço final. Exclua `.git` aninhado e `.gitmodules`. Não distribua segredos ou dependências instaladas.

### Scripts, hooks e ferramentas

- Use `command` com executável e argumentos separados, sem shell implícito, ou `script` relativo à pasta do pacote. `args` acrescenta argumentos. Prefira `.mjs` para portabilidade. Também são aceitos `.js`, `.cjs`, `.ts` com Node.js 22.6+ compatível, `.py` com python no Windows ou python3 no POSIX, `.sh` com bash e `.ps1` com pwsh. Não inclua `args`, `env` ou `timeout_ms` na etapa de agente, apenas em seus hooks.
- `timeout_ms` é inteiro positivo, padrão 60000 e máximo 3600000 para scripts de etapa e hooks, padrão 30000 e máximo 300000 para tools. `env` é uma lista de nomes no formato `[A-Za-z_][A-Za-z0-9_]*`. O processo roda no projeto com permissões do usuário. Limite a saída a 256 KiB por fluxo para evitar truncamento.
- Leia JSON de stdin. Etapas recebem `kind = "stage"`, `runId`, `startedAt`, `elapsedMs`, `usage` (`aiCredits`, `aiCreditsStatus`, `calls`, `inputTokens`, `outputTokens`, `cacheReadTokens`, `reasoningTokens`), `task`, `artifacts`, `artifactPaths`, `outputTargets`, `userInputs`, `feedback` e `interventions` (e `DEVX_RUN_ID` no `env`). Use stdout para captura, stderr para diagnóstico e código zero para sucesso (em etapas `script` com `[stages.on]`, stdout truncado > 256 KiB bloqueia a validação do veredito). Hooks recebem `kind = "hook"`, `phase`, `hookName`, `runId`, `startedAt`, `elapsedMs`, `usage` e `userInputs` (além de `DEVX_RUN_ID`). `before` roda antes da ação. `after` recebe também `output`, as saídas candidatas em `artifacts` e `artifactPaths` e, quando houver roteamento, `verdict` e `verdictTarget` após sucesso, antes da aprovação, e pode repetir após edição. Falha de hook falha a etapa. Faça hooks idempotentes.
- Tools recebem `kind = "tool"` e os parâmetros em `args`. Cada parâmetro precisa de `description`, nome com a mesma sintaxe das variáveis de ambiente, `type` padrão `string` e `required` padrão `false`. Só strings aceitam `enum` de valores não vazios e únicos. Só arrays aceitam `items_type` (`string`, `number`, `boolean`). Limite argumentos JSON a 64 KiB e profundidade 64. Não use `__proto__`, `constructor` ou `prototype` como parâmetro, tool ou servidor MCP. Prefixe tools com o domínio para evitar nomes nativos como `view`, `bash`, `grep`, `glob`, `skill` ou `task`.
- Declare `custom_tools` e `mcp_servers` na etapa ou no agente principal. Não conte com os campos de subagentes para habilitá-los. Eles ampliam até a lista explícita de ferramentas do agente principal. `read_only` de tool sinaliza idempotência ao SDK e não impede escrita.
- O pacote referencia MCP por ID. Configure `[mcp_servers.<id>]` em `~/.devx/config.toml` ou `.devx/config.toml` do projeto. Use `type = "stdio"` ou `"local"` com `command` string, `args` lista, `env` mapa de strings e `working_directory` opcional, ou `"http"`/`"sse"` com `url` HTTP(S) e `headers` mapa de strings. Campos comuns opcionais são `tools` (lista), `timeout` (inteiro de 1 a 3600000) e `defer_tools` (`"auto"` ou `"never"`). Prefira referências `${VAR}` para segredos. Mesmo em mock, validate exige as definições e doctor pode verificar variáveis e executáveis.

---

### Confiança e execução local

Antes de rodar etapas de script, hooks, `custom_tools` ou MCP, o motor verifica autorização. Revise código, argumentos, ambiente, caminhos e servidores. Por padrão, o `CopilotSdkRuntime` inicializa o processo do SDK via `spawned-stdio` com ambiente sanitizado (omitindo segredos comuns como `JIRA_*`, `GH_TOKEN`, `GITHUB_TOKEN`, `AWS_*`, `NODE_OPTIONS`, `DYLD_LIBRARY_PATH` e recusando URLs de proxy com credenciais embutidas salvo `allowEnv` explícito); credenciais para scripts, hooks, tools ou MCP continuam exigindo declaração explícita (`env = [...]` ou configuração MCP) e auditoria. A opção `--permissions ask` é o padrão real. Com `--permissions rules`, configure `[permissions]` em `~/.devx/config.toml` com regras restritas em `allow_scripts` e `allow_mcp`. Use `trusted_workflows` apenas após revisar todos os recursos declarados pelo ID e reavalie a cada atualização. Escrita e shell do agente usam `allow_write` e `allow_shell`. A seção local `[permissions]` em `.devx/config.toml` é ignorada. Sem TTY ou com `-y`, ações sem autorização são negadas. `--permissions approve-all` ou `--allow-all` pressupõe confiança total. Gates obrigatórios continuam independentes. Na CLI (encerramento normal sem sinal), `status = "completed"` sai com `0`, `status = "blocked"` sai com `2` e falha/aborto sai com `1`.

A autenticação de shell usa entrada mascarada separada. Não peça senhas em prompts ou formulários. `--sandbox off|auto|required` controla o sandbox experimental do SDK (padrão `off`). Scripts locais continuam exigindo confiança. Em custom tools o runtime chama `reportProgress` automaticamente quando disponível, mantendo o protocolo JSON de entrada e a saída do script.

### Worktree Git e reversão

Na raiz limpa com HEAD, rode `devx doctor --worktree` e acrescente `--worktree` ao comando de execução. O motor fixa o diretório da worktree, cria checkpoints por etapa raiz e mostra diffs da etapa e acumulado nos gates. Sem alterações, o checkpoint reutiliza o commit. Ao revisar com reversão, restaura a etapa atual ou o bloco `parallel` inteiro. Reverter uma revisão preserva a implementação anterior e pode manter memória da sessão. Confira arquivos e testes ao retomar.

Em falha, preserve a pasta e use `devx resume <runId>`. Consulte `devx worktree list` e `devx worktree diff <runId>`. Ao concluir, escolha `keep`, `apply` ou `discard` com `--worktree-finalize` (padrão sem interação `keep`). Depois de manter, use `devx worktree apply <runId>` ou `devx worktree discard <runId>`. Evite commits manuais e troca de branch. Revise `.gitignore` e o diff nativo, pois `git add -A` inclui arquivos novos não ignorados e a aplicação usa o patch integral, mesmo que o relatório filtre segredos ou `.devx/specs`. Fora de `--worktree`, `--track-changes` é rastreamento experimental do SDK.

---

## 2. Recursos Privados do Pacote

### Agente (`agents/<id>.toml`)
```toml
id = "analista-dominio"
name = "Analista de Domínio"
role = "analyst"
description = "Mapeia requisitos de negócio e lacunas em modo somente leitura."
tools = ["view", "grep", "glob"]     # omita para permitir todas as ferramentas padrão (incl. escrita/shell)
default_skills = []                  # opcional
custom_tools = []                    # opcional: IDs em tools/<id>.toml
mcp_servers = []                     # opcional: IDs configurados em config.toml
# model = "claude-sonnet-4.5"        # opcional
# reasoning_effort = "medium"        # opcional: low | medium | high | xhigh
# max_tool_turns = 20                # 1–200, substituível por etapa ou branch
prompt = """
Você atua em modo somente leitura (use apenas view, grep e glob).
Analise o repositório e produza o artefato solicitado em português do Brasil (PT-BR).
"""
```

### Skill (`skills/<id>/SKILL.md`)
O cabeçalho YAML é opcional. Abra e feche com `---` na coluna zero dentro dos primeiros 64 KiB (65.536 bytes em UTF-8, incluindo os delimitadores). Use um nome de até 64 caracteres em uma linha, sem controles. O nome padrão é o da pasta. Para descrições multilinha, `>` dobra parágrafos e `|` preserva quebras. O sufixo `-` remove quebras finais e `+` as conserva. São aceitos comentários fora de aspas, listas em bloco e listas como `["a,b", view]`. Use `true` ou `false` em `user-invocable` e `disable-model-invocation`. O campo `allowed-tools` (alias `allowed_tools`) é metadado e não impõe permissões no devx.
```markdown
---
name: regras-do-time
description: Checklist enxuto de arquitetura, contratos e testes adotado pelo time.
tags: [padroes, revisao]
allowed-tools: [view, grep, glob]
---

# Regras do Time

- Liste diretrizes objetivas e verificáveis.
```

### Ferramenta de script (`tools/<id>.toml`)

Este exemplo de recurso privado requer implementar `scripts/validar-openapi.mjs` no pacote antes de referenciá-lo via `custom_tools = ["validar_openapi"]`. Os dois workflows completos abaixo são independentes desses recursos privados.
```toml
id = "validar_openapi"
title = "Validar OpenAPI"
description = "Executa validação determinística do contrato OpenAPI no projeto alvo."
script = "scripts/validar-openapi.mjs"
args = []
timeout_ms = 30000                       # máx. 300000
env = []                                 # allowlist de variáveis de ambiente
read_only = true

[parameters.arquivo]
type = "string"                          # string | number | boolean | array | object
description = "Caminho relativo do arquivo OpenAPI."
required = true
```

---

## 3. Exemplos Prontos e Válidos

### Exemplo 1 — Workflow enxuto e manual (sem `[routing]`)
```toml
id = "auditoria-api"
name = "Auditoria de API"
description = "Inspeciona contratos HTTP, valida riscos de segurança e entrega relatório acionável."
version = "1.0.0"

[artifacts]
dir = ".devx/specs/{{run_slug}}"

[[stages]]
id = "mapear"
title = "Mapear Endpoints"
agent = "planner"
skills = ["repo-analysis"]
gate = "none"
prompt_template = """
Mapeie os endpoints e contratos públicos relacionados a:
{{task}}
"""

[[stages.outputs]]
key = "mapa"
path = "{{artifacts_dir}}/mapa-api.md"
mode = "capture"
required = true

[[stages]]
id = "auditar"
title = "Auditoria de Contratos e Segurança"
agent = "reviewer"
skills = ["code-review", "security-audit"]
gate = "approval"
gate_message = "Revise o relatório de auditoria antes de concluir."
on_reject = "auditar"
max_attempts = 2
prompt_template = """
Audite contratos, validações de entrada, autenticação e códigos de erro em modo somente leitura para:
{{task}}

Feedback anterior (se houver):
{{feedback}}
"""

[[stages.inputs]]
key = "mapa"
label = "Mapa de Endpoints"
inject = "inline"

[[stages.outputs]]
key = "relatorio"
path = "{{artifacts_dir}}/auditoria.md"
mode = "capture"
required = true
required_sections = ["## Resumo", "## Achados"]
```

### Exemplo 2 — Workflow completo com etapa opcional e sub-workflow
```toml
id = "entrega-estruturada"
name = "Entrega Estruturada"
description = "Especifica, clarifica opcionalmente, implementa, verifica com verify-and-test e revisa."
version = "1.0.0"

[dependencies]
verify-and-test = "builtin:verify-and-test"

[artifacts]
dir = ".devx/specs/{{run_slug}}"

[routing]
complexities = ["standard", "complex"]
keywords = ["entrega", "especificação", "funcionalidade"]
priority = 4

[[stages]]
id = "spec"
title = "Especificação"
agent = "planner"
skills = ["repo-analysis", "spec-writing"]
gate = "approval"
gate_message = "Aprove a especificação ou solicite ajustes."
on_reject = "spec"
max_attempts = 3
prompt_template = """
Produza a especificação funcional em PT-BR para:
{{task}}

Feedback anterior (se houver):
{{feedback}}
"""

[[stages.outputs]]
key = "spec"
path = "{{artifacts_dir}}/spec.md"
mode = "capture"
required = true
required_sections = ["## Objetivo", "## Requisitos", "## Critérios de Aceite"]

[[stages]]
id = "clarify"
title = "Refinamento de Ambiguidades"
agent = "architect"
skills = ["repo-analysis"]
optional = true
optional_default = "skip"
optional_message = "Deseja rodar uma etapa extra para resolver ambiguidades e riscos antes de implementar?"
gate = "approval"
gate_message = "Aprove as decisões de refinamento ou ajuste."
on_reject = "clarify"
max_attempts = 2
prompt_template = """
Identifique e resolva ambiguidades técnicas da especificação para:
{{task}}

Orientação ou feedback (se houver):
{{feedback}}
"""

[[stages.inputs]]
key = "spec"
label = "Especificação"
inject = "inline"

[[stages.outputs]]
key = "clarifications"
path = "{{artifacts_dir}}/clarifications.md"
mode = "capture"
required = true

[[stages]]
id = "implement"
title = "Implementar"
agent = "developer"
skills = []
optional_skills = ["repo-analysis", "typescript-engineering"]
gate = "none"
max_attempts = 3
prompt_template = """
Implemente a especificação respeitando a stack do repositório:
{{task}}

Feedback de verificação ou revisão (se houver):
{{feedback}}
"""

[[stages.inputs]]
key = "spec"
label = "Especificação"
inject = "inline"

[[stages.inputs]]
key = "clarifications"
label = "Refinamento Opcional"
inject = "inline"
required = false

[[stages.outputs]]
key = "implementation"
path = "{{artifacts_dir}}/implementation.md"
mode = "capture"
required = true

[[stages]]
id = "verify"
kind = "workflow"
title = "Verificar"
workflow = "verify-and-test"
gate = "none"
max_attempts = 3
on_fail = "implement"

[[stages.inputs]]
key = "spec"
inject = "path"

[[stages.inputs]]
key = "clarifications"
as = "plan"
inject = "inline"
required = false

[[stages.inputs]]
key = "implementation"
inject = "inline"

[[stages.outputs]]
key = "test_report"
from = "test_report"
path = "{{artifacts_dir}}/test-report.md"
required = true

[[stages]]
id = "review"
title = "Revisão Final"
agent = "reviewer"
skills = ["code-review"]
optional_skills = ["security-audit"]
gate = "approval"
gate_message = "Aprove a entrega final ou solicite correções."
on_reject = "implement"
max_attempts = 3
prompt_template = """
Revise a entrega em modo somente leitura contra a especificação e o relatório de verificação:
{{task}}
"""

[[stages.inputs]]
key = "spec"
inject = "inline"

[[stages.inputs]]
key = "clarifications"
inject = "inline"
required = false

[[stages.inputs]]
key = "implementation"
inject = "inline"

[[stages.inputs]]
key = "test_report"
inject = "inline"

[[stages.outputs]]
key = "review"
path = "{{artifacts_dir}}/review.md"
mode = "capture"
required = true
```

### Continuidade entre análise e implementação (devx 1.1+)

```toml
id = "continuidade"
name = "Análise e implementação"
description = "Analisa com ferramentas de leitura e retoma a conversa para implementar."

[[stages]]
id = "analisar"
title = "Analisar"
agent = "developer"
session_group = "principal"
read_only = true
prompt_template = "Analise {{task}} e identifique riscos."

[[stages]]
id = "executar"
title = "Executar"
agent = "developer"
session_group = "principal"
prompt_template = "Implemente {{task}} e teste."
```
