# Guia de Workflows, Artefatos e Hooks

Os workflows do `devx` são declarados em arquivos **TOML** em `workflows/<id>.toml` ou `.devx/workflows/<id>.toml`. Você pode criar fluxos específicos para o seu repositório sem modificar o código do `devx`.

---

## 1. Estrutura Básica de um Workflow TOML

O exemplo pressupõe que o projeto tenha a ferramenta `consultar_schema` e o servidor MCP `github`. Remova os dois campos se não usar esses recursos.

```toml
id = "meu-workflow"
name = "Fluxo Customizado"
description = "Planejamento com ferramentas e servidor MCP do projeto."
version = "1.0"
default_model = "claude-sonnet-4.5"        # opcional
default_reasoning_effort = "medium"        # opcional: low | medium | high | xhigh

[routing]
complexities = ["standard"]                # simple | standard | complex
keywords = ["api", "endpoint"]             # palavras-chave que aumentam o score no roteamento adaptativo
priority = 10                              # pontos somados à pontuação da rota

[artifacts]
dir = ".devx/specs/{{run_slug}}"           # diretório base para salvar artefatos em disco

[[stages]]
id = "plan"
kind = "agent"                             # padrão: "agent" (ou "script")
title = "Planejar"
agent = "planner"
skills = ["implementation-planning"]           # pré-carregadas sob demanda nesta etapa
optional_skills = ["code-review"]          # expostas via SkillProvider sob demanda
custom_tools = ["consultar_schema"]        # tools em tools/*.toml ou .devx/tools/*.toml
mcp_servers = ["github"]                   # servidores MCP declarados no config.toml / .devx/mcp/*.toml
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

### Campos comuns (para `kind = "agent"` e `kind = "script"`)
| Campo | Tipo | Padrão | Descrição |
| --- | --- | --- | --- |
| `id` | string (`kebab-case`) | obrigatório | Identificador único da etapa no workflow |
| `kind` | `"agent" \| "script"` | `"agent"` | Define se a etapa executa um agente LLM ou um script determinístico |
| `title` | string | obrigatório | Título exibido no stepper e na TUI |
| `description` | string | — | Descrição curta da etapa |
| `artifact_key` | string | — | Chave legada para armazenar a saída textual da etapa em `{{artifacts.<chave>}}` |
| `inputs` | array (`[[stages.inputs]]`) | `[]` | Artefatos de entrada consumidos pela etapa |
| `outputs` | array (`[[stages.outputs]]`) | `[]` | Artefatos de saída produzidos e validados pela etapa |
| `before` | array (`[[stages.before]]`) | `[]` | Hooks executados **antes** da etapa (pré-requisitos) |
| `after` | array (`[[stages.after]]`) | `[]` | Hooks executados **após** a etapa (validações determinísticas) |
| `gate` | `"none" \| "approval"` | `"none"` | Pausa para aprovação humana (HITL) |
| `gate_message` | string | — | Mensagem exibida no gate de aprovação |
| `max_attempts` | inteiro (1–10) | `2` | Máximo de tentativas da etapa. O salto `on_fail` só ocorre se ainda houver tentativas |
| `on_fail` | string (`stageId`) | — | Etapa de destino caso a etapa falhe (ex.: `test` → `implement`) |
| `on_reject` | string (`stageId`) | — | Etapa de destino caso o humano rejeite no gate |
| `when_complexity` | array | todas | Só executa a etapa nas complexidades listadas |

### Campos exclusivos de `kind = "agent"`
| Campo | Tipo | Descrição |
| --- | --- | --- |
| `agent` | string | ID do agente em `agents/<id>.toml` (obrigatório) |
| `prompt_template` | string | Template do prompt da etapa (obrigatório) |
| `subagents` | string[] | IDs de subagentes opcionais disponíveis na sessão |
| `skills` | string[] | Skills obrigatórias pré-carregadas nesta etapa |
| `optional_skills` | string[] | Skills opcionais expostas sob demanda |
| `custom_tools` | string[] | Tools de script declaradas em `tools/*.toml` / `.devx/tools/*.toml` |
| `mcp_servers` | string[] | IDs de servidores MCP conectados apenas nesta etapa |
| `model` | string | Override de modelo para esta etapa |
| `reasoning_effort` | `"low" \| "medium" \| "high" \| "xhigh"` | Override de raciocínio para esta etapa |

### Campos exclusivos de `kind = "script"`
| Campo | Tipo | Descrição |
| --- | --- | --- |
| `command` | string[] | Comando direto em formato argv (ex.: `["npm", "test"]`). Mutuamente exclusivo com `script` |
| `script` | string | Caminho relativo ao workspace de um script (ex.: `.devx/scripts/check.mjs`). Mutuamente exclusivo com `command` |
| `args` | string[] | Argumentos extras anexados a `script` ou `command` |
| `timeout_ms` | inteiro (ms) | Tempo limite de execução (padrão: `60000`, máx.: `3600000`) |
| `env` | string[] | Allowlist de nomes de variáveis de ambiente herdadas de `process.env` |

> Etapas `kind = "script"` **não aceitam** `agent`, `skills`, `optional_skills`, `custom_tools`, `mcp_servers`, `subagents`, `model` ou `reasoning_effort`.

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
- **`capture` (padrão)**: captura a resposta final do agente (ou o `stdout` de uma etapa `kind = "script"`), valida `required_sections` e grava no caminho indicado por `path`, relativo ao diretório de trabalho. Sem `path`, usa `{{artifacts_dir}}/<chave>.md`. Cada etapa pode ter no máximo 1 saída `mode = "capture"`.
- **`file`**: o agente (ou script) cria/atualiza o arquivo diretamente no disco. O motor verifica que o arquivo foi efetivamente criado/atualizado nesta tentativa, não está vazio, está dentro do workspace (sem symlinks) e cumpre `required_sections`.

### Edição manual durante o Gate de Aprovação
Quando uma etapa com `gate = "approval"` salva artefatos em disco, você pode editar o arquivo no seu editor antes de aprovar. Ao pressionar **Aprovar**, o motor relê o arquivo do disco, revalida `required_sections` e reexecuta os hooks `[[stages.after]]`. Se algo ficou inválido, a aprovação é bloqueada com o diagnóstico claro.

---

## 5. Hooks Determinísticos (`[[stages.before]]` e `[[stages.after]]`)

Qualquer etapa (`agent` ou `script`) pode declarar hooks `before` e `after`:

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
  command = ["node", ".devx/scripts/check-env.mjs"]

  [[stages.after]]
  name = "validar-spec"
  script = ".devx/scripts/validate-spec.mjs"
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
| `feature` | `standard` | `plan` (gate) → `implement` → `test` (`on_fail -> implement`) → `review` (gate) |
| `architecture` | `complex` | `architecture-plan` (aprovação) → `implement` → `verify` → `security-review` (aprovação) |
| `sdd` | `standard`, `complex` | `spec` (gate) → `plan` (gate) → `tasks` (gate) → `implement` → `test` → `review` (gate), persistindo `.devx/specs/<slug>/` |
