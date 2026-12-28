# Guia de Scripts, Validadores e Tools Customizadas

O `devx` oferece um **executor unificado de scripts** (`ScriptExecutor`) que alimenta três recursos complementares:

1. **Etapas puras de script (`kind = "script"`)**: executam passos determinísticos no workflow sem chamar LLM.
2. **Hooks de etapa (`[[stages.before]]` e `[[stages.after]]`)**: validam pré-requisitos e resultados antes/depois de qualquer etapa.
3. **Tools customizadas (`<workflow>/tools/<id>.toml`)**: expõem scripts empacotados no workflow como ferramentas nativas que os agentes podem invocar via Copilot SDK 2.0 (`defineTool`).

---

## 1. Formato Padronizado de Scripts

Todos os três mecanismos aceitam **exatamente um** entre `script` ou `command`:

### Opção A: `script` (recomendado para scripts empacotados no workflow)
Aponta para um arquivo regular dentro da pasta do próprio workflow (ex.: `scripts/check.mjs`), enquanto o processo continua executando com `cwd` no repositório do usuário. Caminhos absolutos, `..` escapando da raiz do workflow e symlinks são recusados:

- **`.mjs` / `.js` / `.cjs`**: executado automaticamente com `process.execPath` (Node.js 22+ atual).
- **`.ts`** exige Node.js 22.6 ou superior e usa a remoção nativa de tipos.
- **`.sh`**: executado via `bash`.
- **`.py`**: executado via `python3` (ou `python` no Windows).
- **`.ps1`** usa `pwsh -NoProfile -File`. Para outras extensões, use `command` com o interpretador desejado.

> **Recomendação**: prefira **`.mjs` (Node.js 22+)** para scripts portáteis (Linux, macOS e Windows) sem dependências extras.

### Opção B: `command` (comandos nativos em formato argv)
Array de strings executado diretamente sem shell intermediário (`shell: false`):

```toml
command = ["npm", "test"]
# ou
# command = ["npx", "tsc", "--noEmit"]
```

### Variáveis de ambiente e execução

Instale workflows de fontes confiáveis e revise o código antes de executar. A instalação copia os arquivos sem executar os scripts. Scripts e comandos rodam com as permissões do usuário local. O filtro de ambiente do executor de scripts não se aplica a servidores MCP.
- **Sem shell**: `shell: false` sempre na criação do processo.
- **Ambiente sanitizado**: apenas variáveis básicas do sistema (`PATH`, `HOME`, `TMPDIR`, etc.) são herdadas por padrão. Variáveis de injeção (`NODE_OPTIONS`, `LD_PRELOAD`, `PYTHONPATH`, etc.) são bloqueadas.
- **Allowlist explícita**: para passar segredos ou variáveis do projeto (ex.: `JIRA_TOKEN`, `DATABASE_URL`), declare seus nomes em `env = ["JIRA_TOKEN"]`.
- **Filtro de segredos**: o devx troca por `[oculto]`, nas saídas, eventos e artefatos capturados, os valores das variáveis declaradas:
  - Se o nome indicar um segredo (`TOKEN`, `SECRET`, `PASSWORD`, `KEY`, `AUTH`, `PAT` e semelhantes), ou se um servidor MCP usar a variável em `${VAR}`, o valor é sempre filtrado, com qualquer tamanho.
  - Nas demais, só valores que pareçam credenciais são filtrados: os que misturam letras e dígitos ou símbolos, palavras com mais de 15 letras, números com 12 dígitos ou mais e URLs com usuário, senha ou parâmetros. Com menos de 8 caracteres, apenas como palavra inteira.
  - Palavras, números menores, versões, caminhos e URLs comuns, como `NODE_ENV=test` e `CI=1`, ficam visíveis. Se uma senha for formada só por palavras, use um nome de variável que indique segredo ou declare a variável em `secret_env`, na seção `[permissions]` de `~/.devx/config.toml`.
  - Identificadores de etapa, ferramenta e sessão nunca são alterados.
- **Timeout e cancelamento**: todo script respeita `timeout_ms` e encerra a árvore de processos em caso de timeout ou cancelamento (`Ctrl+C` / abort).
- **Mock e Replay**:
  - Com `--mock`, o `MockScriptExecutor` simula scripts sem disparar processos reais. Antes de começar, o motor confere se os scripts das etapas e dos hooks existem, inclusive nos sub-workflows, e recusa a simulação indicando a etapa e o caminho. Em um TOML avulso, carregado pela API com `workflowDirs`, o script fica no projeto e só pode faltar se for a saída declarada (`path` em `[[stages.outputs]]`) de uma etapa anterior, inclusive das que chamam o sub-workflow, ou da própria etapa, em um hook `after`. Os scripts das ferramentas customizadas são conferidos por `devx validate` e `devx doctor`.
  - Com `--replay`, o `BlockedScriptExecutor` bloqueia execução real de scripts para garantir reprodução 100% offline.

---

## 2. Contrato de Entrada e Saída (stdin / stdout / stderr / exit code)

Todo script recebe contexto estruturado em **JSON via `stdin`** e variáveis `DEVX_*` no ambiente:

| Canal | Convenção |
| --- | --- |
| **`stdin`** | Objeto JSON com o contexto da execução (veja abaixo) |
| **`stdout`** | Saída principal (vira o artefato em `kind = "script"` ou o retorno para o agente em Custom Tools) |
| **`stderr`** | Mensagens de erro / diagnóstico (usado como feedback em falhas) |
| **Exit code `0`** | Sucesso (em etapas `script` com `[stages.on]`, use exit `0` + marcador `VERDICT: ...` para rotear inclusive para `"block"`, que faz a CLI sair com código `2`) |
| **Exit code != `0`** | Falha técnica (em `after`, dispara retry com feedback; em etapa `script`, segue `on_fail`; em Custom Tool, devolve `resultType: "failure"` ao modelo — exit `2` do script NÃO equivale a `blocked`) |

### Variáveis `DEVX_*` disponíveis

`DEVX_ARTIFACTS_DIR` só é definida quando há um diretório de artefatos.
- Etapas `kind = "script"`: `DEVX_RUN_ID`, `DEVX_WORKFLOW_ID`, `DEVX_STAGE_ID`, `DEVX_ATTEMPT`, `DEVX_ARTIFACTS_DIR`
- Hooks `before` / `after`: `DEVX_RUN_ID`, `DEVX_WORKFLOW_ID`, `DEVX_STAGE_ID`, `DEVX_ATTEMPT`, `DEVX_HOOK_PHASE` (`before` | `after`), `DEVX_HOOK_NAME`, `DEVX_ARTIFACTS_DIR`
- Custom Tools: `DEVX_TOOL_ID`, `DEVX_WORKFLOW_ID`, `DEVX_STAGE_ID`, `DEVX_AGENT_ID`

---

## 3. Exemplo 1 — Etapa Pura de Script (`kind = "script"`)

Trecho de `ci-flow/workflow.toml` com uma etapa anterior de ID `implement`:

```toml
[[stages]]
id = "typecheck-and-test"
kind = "script"
title = "Validar Build e Testes"
command = ["npm", "run", "typecheck"]
timeout_ms = 120000
on_fail = "implement"
```

Ou usando um script `.mjs` que lê artefatos e produz um relatório salvo em disco:

```toml
[[stages]]
id = "gerar-resumo"
kind = "script"
title = "Gerar Resumo de Métricas"
script = "scripts/metrics.mjs"
args = ["--format", "markdown"]
env = ["CI_BUILD_ID"]

  [[stages.inputs]]
  key = "spec"
  inject = "path"

  [[stages.outputs]]
  key = "metrics"
  path = "{{artifacts_dir}}/metrics.md"
  mode = "capture"
```

Payload recebido via `stdin` em etapas `kind = "script"` (e campos equivalentes em hooks):
```json
{
  "kind": "stage",
  "runId": "run-1a2b3c4d",
  "workflowId": "ci-flow",
  "stageId": "gerar-resumo",
  "attempt": 1,
  "startedAt": "2026-04-01T12:00:00.000Z",
  "elapsedMs": 14200,
  "usage": {
    "aiCredits": 0.42,
    "aiCreditsReportedCalls": 2,
    "aiCreditsStatus": "complete",
    "premiumCost": 0,
    "inputTokens": 4200,
    "outputTokens": 1100,
    "cacheReadTokens": 1800,
    "reasoningTokens": 0,
    "calls": 2
  },
  "task": "Adicionar exportação CSV",
  "workingDirectory": "/repo",
  "artifactsDir": ".devx/specs/adicionar-exportacao-csv",
  "artifacts": {},
  "feedback": null,
  "interventions": [],
  "artifactPaths": { "spec": ".devx/specs/adicionar-exportacao-csv/spec.md" },
  "outputTargets": { "metrics": ".devx/specs/adicionar-exportacao-csv/metrics.md" }
}
```

---

## 4. Exemplo 2 — Validador em Hook `[[stages.after]]`

Os hooks recebem `kind = "hook"`, `phase`, `hookName` e o contexto da etapa. Em `after`, também recebem a saída e os artefatos produzidos.

No workflow:

```toml
[[stages]]
id = "spec"
title = "Especificação"
agent = "planner"
max_attempts = 3
prompt_template = "Gere a especificação técnica em Markdown para: {{task}}"

  [[stages.outputs]]
  key = "spec"
  path = "{{artifacts_dir}}/spec.md"
  mode = "capture"

  [[stages.after]]
  name = "validar-criterios"
  script = "scripts/validate-spec.mjs"
```

Script `meu-workflow/scripts/validate-spec.mjs`:

```js
import { readFileSync } from "node:fs";

const payload = JSON.parse(readFileSync(0, "utf8"));
const spec = payload.artifacts?.spec ?? "";

const errors = [];
if (!/##\s+Critérios de Aceite/i.test(spec)) {
  errors.push('Falta a seção "## Critérios de Aceite".');
}
if ((spec.match(/^- \[ \]/gm) ?? []).length < 2) {
  errors.push("Inclua pelo menos 2 critérios de aceite em formato checklist (- [ ] ...).");
}

if (errors.length > 0) {
  console.error(errors.join("\n"));
  process.exit(1);
}

console.log("Spec validada com sucesso.");
```

Se sair com código `1`, o `stderr` vira `{{feedback}}` automaticamente e o `WorkflowEngine` pede ao agente que corrija a spec na tentativa seguinte.

---

## 5. Exemplo 3 — Custom Script Tools (`<workflow>/tools/<id>.toml`)

Você pode transformar qualquer script empacotado no workflow em uma **ferramenta chamável pelo agente**.

### 5.1 Declarar a tool em `meu-workflow/tools/buscar_issue.toml`

> O nome do arquivo (`buscar_issue.toml`) deve coincidir com o campo `id = "buscar_issue"`. IDs que colidem com ferramentas nativas do SDK (`view`, `edit`, `create`, `bash`, `shell`, `grep`, `glob`, `skill`, `task`, etc.) são recusados automaticamente.

```toml
id = "buscar_issue"
title = "Buscar Issue no Tracker"
description = "Consulta título, descrição e status de uma issue interna pelo código."
script = "scripts/buscar-issue.mjs"
timeout_ms = 15000
env = ["TRACKER_TOKEN"]
read_only = true

[parameters.issue_id]
type = "string"               # string | number | boolean | array | object
description = "Código da issue (ex: PROJ-123)"
required = true

[parameters.formato]
type = "string"
description = "Formato do resumo retornado"
enum = ["resumido", "completo"]
```

Para parâmetros do tipo `array`, você pode especificar `items_type = "string" | "number" | "boolean"`.

### 5.2 Implementar o script `meu-workflow/scripts/buscar-issue.mjs`

```js
import { readFileSync } from "node:fs";

const payload = JSON.parse(readFileSync(0, "utf8"));
const { issue_id, formato = "resumido" } = payload.args;

const token = process.env.TRACKER_TOKEN;
if (!token) {
  console.error("TRACKER_TOKEN não configurado.");
  process.exit(1);
}

// Consulte sua API interna / CLI / banco e imprima o resultado em stdout
console.log(JSON.stringify({
  id: issue_id,
  formato,
  status: "open",
  resumo: "Exemplo de retorno estruturado para o agente",
}));
```

Payload recebido via `stdin` em Custom Tools:
```json
{
  "kind": "tool",
  "toolId": "buscar_issue",
  "workflowId": "sdd",
  "stageId": "spec",
  "agentId": "planner",
  "workingDirectory": "/repo",
  "args": {
    "issue_id": "PROJ-123",
    "formato": "resumido"
  }
}
```

### 5.3 Vincular a tool a uma etapa ou agente

No workflow (recomendado — escopo por etapa):
```toml
[[stages]]
id = "spec"
title = "Especificação"
agent = "planner"
custom_tools = ["buscar_issue"]
prompt_template = "Consulte a issue informada e escreva a spec: {{task}}"
```

Ou no agente privado do workflow (`<workflow>/agents/<id>.toml`):
```toml
custom_tools = ["buscar_issue"]
```

### 5.4 Validação e visibilidade
- Os argumentos enviados pelo modelo são validados pelo `devx` antes de invocar o script (tipos, campos obrigatórios, `enum`, `items_type`, chaves desconhecidas e limite de 64 KB).
- Em erro de validação, exit code != 0 ou timeout, o `devx` devolve um `ToolResultObject` (`resultType: "failure"` ou `"timeout"`) para que o agente entenda o erro e consiga se recuperar.
- Use `devx list` para ver as ferramentas base. Use `devx validate` para conferir também as definições privadas referenciadas e os caminhos de scripts, inclusive em sub-workflows.

## 7. Confiança e permissões (desde a v0.11.0)

A instalação de um workflow não autoriza sua execução. Etapas de script, hooks e custom tools passam pela mesma política de permissões usada pelo runtime:

- `--permissions ask`: pede autorização para ações protegidas; em execução sem interação, ações sem autorização são negadas.
- `--permissions rules`: aplica regras globais; ações não cobertas ainda pedem autorização ou são negadas sem interação.
- `--permissions approve-all`: autoriza as ações protegidas elegíveis. Gates humanos obrigatórios continuam ativos.

O modo `ask` permite automaticamente leituras dentro do projeto. Configure regras apenas em `~/.devx/config.toml`; `[permissions]` no projeto é ignorada integralmente. Por exemplo, `allow_scripts = ["scripts/check.mjs"]` autoriza um script conhecido e `trusted_workflows = ["meu-workflow"]` autoriza recursos do workflow confiável. Cada sub-workflow é avaliado pelo próprio ID. Regras de shell e MCP são independentes: veja [MCP e configuração](./mcp-e-configuracao.md#permissões-confiança-e-sandbox-permissions).

O Piloto automático da TUI pode aprovar permissões elegíveis na sessão atual, mas não responde a gates, formulários ou autenticação de shell. Não coloque credenciais em argumentos ou texto de scripts; o ambiente explícito continua necessário para variáveis protegidas.

## 8. Progresso das tools e execução com worktree

O runtime chama automaticamente o `reportProgress` opcional do SDK ao iniciar e concluir custom script tools, incluindo falha, timeout e cancelamento. O script mantém seu contrato JSON de entrada e stdout/stderr; não precisa chamar o SDK. Uma falha no canal de progresso não derruba a execução da ferramenta.

Com `--worktree`, scripts, hooks e custom tools rodam com `cwd` na worktree, assim como o agente. O caminho de `script` continua relativo ao pacote que o declarou; o executor não copia o código do workflow para o repositório. Em etapas e hooks, escreva saídas usando os caminhos do contexto e, quando disponível, `DEVX_ARTIFACTS_DIR`, evitando caminhos fixos do repositório original. Alterações versionáveis entram no diff/checkpoint da etapa e podem ser revertidas no gate ou aplicadas ao final; efeitos fora da worktree e chamadas externas não são revertidos por Git.

Para portabilidade, prefira `.mjs` e APIs de Node (`node:fs`, `node:path`). Scripts `.sh`, `.py` e `.ps1` exigem seus interpretadores no PATH. Valide o pacote com `devx validate` e faça uma execução `--mock` antes de autorizar scripts reais.
