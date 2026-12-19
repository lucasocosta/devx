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

[routing]                                  # opcional: omitir torna o workflow somente manual / sub-workflow
complexities = ["standard"]                # simple | standard | complex
keywords = ["api", "endpoint"]             # palavras-chave que aumentam o score no roteamento adaptativo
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

> Etapas `kind = "script"` e `kind = "workflow"` **não aceitam** `agent`, `skills`, `optional_skills`, `custom_tools`, `mcp_servers`, `subagents`, `model` ou `reasoning_effort`. Detalhes completos de composição em [Distribuição e Sub-workflows](./distribuicao-e-subworkflows.md).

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
- `{{interventions}}`: orientações enviadas ao vivo pelo desenvolvedor durante a execução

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
Quando uma etapa com `gate = "approval"` salva artefatos em disco, você pode editar o arquivo no seu editor antes de aprovar. Ao pressionar **Aprovar**, o motor relê o arquivo do disco, revalida `required_sections` e reexecuta os hooks `[[stages.after]]`. Se algo ficou inválido, a aprovação é bloqueada com o diagnóstico claro.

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

## 7. Workflows Embutidos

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
