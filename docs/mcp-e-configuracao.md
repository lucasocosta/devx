# Configuração Geral e Servidores MCP

O `devx` lê configurações em **dois níveis** (mesclados automaticamente, com prioridade para o projeto):

1. **Global do usuário**: `~/.devx/config.toml`
2. **Local do projeto**: `<repositório>/.devx/config.toml`

Servidores MCP são declarados na seção `[mcp_servers.<id>]` em `~/.devx/config.toml` (global) ou `<repositório>/.devx/config.toml` (por projeto). O projeto configura os servidores apenas pelo `config.toml`. Workflows instalados fazem referência a eles por ID. Preferências de modelo e esforço por ID também valem para agentes privados homônimos.

---

## 1. Modelos e Nível de Raciocínio (`config.toml`)

```toml
default_model = "claude-sonnet-4.5"
default_reasoning_effort = "medium"

[agent_models]
planner = "claude-opus-4.5"
developer = "gpt-5.4"

[agent_efforts]
planner = "high"
tester = "low"
```

### Ordem de precedência para o agente principal
- **Modelo**: `--model` da CLI → `stage.model` → `workflow.default_model` → `[agent_models].<agente>` → `agent.model` → `default_model` do config.
- **Nível de raciocínio**: `--effort` da CLI → `stage.reasoning_effort` → `workflow.default_reasoning_effort` → `[agent_efforts].<agente>` → `agent.reasoning_effort` → `default_reasoning_effort` do config.

### Comandos rápidos da CLI
```bash
devx models                          # lista modelos disponíveis na conta Copilot + config atual
devx models set claude-sonnet-4.5    # salva default_model em .devx/config.toml
devx models set planner=gpt-5.4      # define modelo específico para um agente
devx models reset [agente]           # remove override local e herda ~/.devx/config.toml
devx models effort high              # salva default_reasoning_effort
devx models effort planner=xhigh     # define effort para um agente
devx models effort reset [agente]    # remove override local de effort
```

> Na TUI, pressione **`Ctrl+P`** para escolher modelo e effort interativamente. Salvar modelo ou effort em `.devx/config.toml` **preserva os valores** de todos os seus `[mcp_servers.*]` e placeholders `${VAR}`.

### Variáveis de ambiente da CLI
- `DEVX_STAGE_TIMEOUT_MS`: tempo limite (em milissegundos) de espera por etapa no Copilot SDK (padrão: `600000` = 10 minutos).

### Contexto Automático do Projeto (`[project_context]`)
Por padrão, o `devx` descobre **uma única vez por execução** (em workflows com agentes LLM) os arquivos `AGENTS.md`, `CLAUDE.md`, `.github/copilot-instructions.md` e `.devx/instructions.md`, nessa ordem de precedência crescente, com teto seguro de `16000` caracteres (preservando os arquivos mais específicos primeiro e bloqueando symlinks/caminhos externos). Você pode ajustar ou desativar em `config.toml`:

```toml
[project_context]
enabled = true
max_chars = 16000
files = ["docs/convencoes.md"]   # arquivos extras relativos ao repositório (maior precedência)
```

A configuração local substitui apenas os campos presentes. A lista `files` local substitui a global e aceita até 20 caminhos relativos. Use `files = []` para limpar os extras. O último arquivo tem prioridade, inclusive se repetir um caminho padrão. O limite `max_chars` aceita de 500 a 200000 unidades UTF-16 e inclui títulos, separadores e avisos de truncamento. Os arquivos precisam ser texto UTF-8 de até 512 KiB cada. Links simbólicos, hardlinks, nomes reservados e caminhos com `..` são bloqueados. A leitura de `config.toml` também rejeita links e limita o arquivo a 1 MiB.

Revise as instruções antes de executar agentes em um projeto desconhecido. Para desativar a inclusão em `run`, `tui` ou `resume`, use `--no-project-context`.

### Orçamento de Execução (`[budget]`)
Você pode definir um teto agregado de AI credits ou chamadas LLM em `config.toml` (global ou do projeto), em `workflow.toml` ou diretamente na CLI (`--max-credits <num>` e `--max-calls <int>` em `run`, `tui` e `resume`):

```toml
[budget]
max_ai_credits = 2.5
max_calls = 12
```

- **Ordem de precedência:** flag da CLI (`--max-credits` / `--max-calls`) > `config.toml` (projeto > global) > `[budget]` no `workflow.toml`.
- Antes de iniciar qualquer nova etapa `agent` (incluindo retries, saltos, itens de `for_each`, sub-workflows filhos e branches de `parallel`), o motor verifica o consumo acumulado deduplicado da execução. Ao atingir ou ultrapassar o limite, a execução encerra de forma limpa e terminal (`failed`, sem disparar retry nem `on_fail`).
- A retomada com `devx resume` inclui o consumo das sessões anteriores no orçamento. Cada limite segue a precedência acima e, se ausente nas três fontes, mantém o valor salvo. Para continuar após esgotar o orçamento, informe um teto maior. As estatísticas do histórico contam o consumo de cada sessão uma vez.
- Em `parallel`, cada ramo em preparação reserva uma chamada até terminar.
- **Nota sobre contabilização:** os créditos e chamadas são reportados ao fim de cada turno/chamada do provedor; portanto, em execução paralela ou durante um turno já em andamento pode haver um pequeno excedente antes de bloquear a próxima etapa.

### Compactação e Sessões Infinitas (`[context]`)
Por padrão, o Copilot SDK mantém sessões infinitas com compactação automática ativa. Só configure `[context]` em `config.toml` quando quiser ajustar esse comportamento (quando omitido, o `devx` preserva o padrão do SDK):

```toml
[context]
infinite_sessions = true
compaction_threshold = 0.80           # 0.50 a 0.95 (compactação em segundo plano)
buffer_exhaustion_threshold = 0.95    # 0.50 a 0.99 (bloqueio até concluir compactação)
```

Quando definidos, `compaction_threshold` e `buffer_exhaustion_threshold` devem estar em ordem estritamente crescente, inclusive após combinar as configurações global e do projeto.

### Diagnóstico

Execute `devx doctor [--workflow <id>] [--mock] [--check-network] [--json]`. Sem filtro, o diagnóstico inclui todos os servidores configurados. Com filtro, considera os servidores usados pelo workflow e suas dependências. O código de saída é 1 se houver erros e 0 se houver apenas avisos ou todas as verificações passarem.

A opção `--mock` pula a consulta ao Copilot. Somente `--check-network` envia uma requisição `HEAD` à URL MCP expandida, inclusive aos parâmetros da URL. Use essa opção apenas em projetos confiáveis. O teste omite os cabeçalhos configurados e não segue redirecionamentos. Respostas 3xx, 4xx e 5xx geram avisos de servidor alcançável, inclusive 401 e 405. Falhas de conexão e tempo esgotado geram erros. A sondagem não confirma autenticação nem funcionamento do protocolo MCP.

---

## 2. Configurando Servidores MCP

Para um mesmo ID, `<cwd>/.devx/config.toml` substitui integralmente a definição de `~/.devx/config.toml`. O ID começa com letra minúscula ou número e pode conter `-` e `_`. Os nomes `constructor` e `prototype` são reservados.

Use apenas definições de confiança. Servidores locais executam comandos no seu computador. O campo `timeout` aceita de 1 a 3.600.000 milissegundos.

O `devx` suporta servidores MCP **locais (`stdio` / `local`)** e **remotos (`http` / `sse`)**, integrados diretamente ao Copilot SDK 2.0 no escopo da etapa/agente.

### Declaração em `~/.devx/config.toml` ou `<repositório>/.devx/config.toml`

```toml
# Servidor local (stdio)
[mcp_servers.postgres]
type = "stdio"                       # "stdio" (padrão) ou "local"
command = "node"
args = ["scripts/postgres-mcp.mjs"]  # servidor fornecido pelo projeto
working_directory = "."              # opcional (relativo ao workspace)
tools = ["query", "list_tables"]     # opcional: lista explícita de tools (omitir ou ["*"] libera todas; [] libera nenhuma)
timeout = 15000                      # opcional: timeout por chamada em ms
defer_tools = "never"                # opcional: "auto" | "never"

[mcp_servers.postgres.env]
DATABASE_URL = "${DATABASE_URL}"
PGSSLMODE = "require"

# Servidor remoto (http ou sse)
[mcp_servers.github]
type = "http"                        # "http" ou "sse"
url = "https://api.githubcopilot.com/mcp"
tools = ["get_issue", "search_code"]
timeout = 20000

[mcp_servers.github.headers]
Authorization = "Bearer ${GITHUB_MCP_TOKEN}"
```

---

## 3. Segurança de Segredos (`${VAR}`) e Override por Projeto

- **Nunca escreva tokens em texto puro** no repositório: use placeholders `${NOME_DA_VARIAVEL}` nos valores de `env` e `headers`, em `command`, `args`, `url` ou `working_directory`. Prefira variáveis de ambiente a argumentos de processo para segredos. Uma URL como `https://${MCP_HOST}/${TENANT}/mcp` é validada novamente após a expansão.
- **Expansão tardia**: o `devx` **não** expande `${VAR}` ao salvar o `config.toml`, nem em execuções `--mock`/`--replay`, nem em eventos/logs. Os placeholders só são resolvidos em memória no momento exato de abrir a sessão real no Copilot SDK.
- **Erro claro sem vazamento**: se uma variável referenciada não estiver definida no ambiente, o `devx` falha antes de abrir a sessão informando o servidor, o campo e o nome da variável ausente.
- **Override isolado por ID**: se `~/.devx/config.toml` e `<cwd>/.devx/config.toml` definirem o mesmo ID de servidor MCP (ex.: `github`), a definição do projeto **substitui integralmente** a global, evitando que headers/tokens globais vazem para uma URL local diferente.

---

## 4. Conectando Servidores MCP às Etapas e Agentes

Para evitar excesso de ferramentas no contexto do modelo, servidores MCP só ficam ativos nas etapas ou agentes que os declaram explicitamente:

O agente principal recebe a união dos IDs da etapa e do próprio agente, sem duplicatas. Se o agente restringir `tools`, o devx acrescenta as ferramentas MCP no [formato do Copilot](https://docs.github.com/en/copilot/reference/custom-agents-configuration), por exemplo `github/get_issue`. Se o servidor omitir `tools`, o devx acrescenta `github/*`. Com `tools = []` no servidor, nenhuma ferramenta dele é acrescentada. A configuração MCP não é copiada para os subagentes.

### Por etapa (recomendado — em `<workflow>/workflow.toml`)
```toml
[[stages]]
id = "spec"
title = "Especificação"
agent = "planner"
mcp_servers = ["github", "postgres"]
prompt_template = "Consulte a issue no GitHub e o contexto no PostgreSQL para criar a spec: {{task}}"
```

### Por agente (em `<workflow>/agents/<id>.toml`)
```toml
id = "planner"
name = "Planejador"
role = "planner"
description = "Analisa requisitos e planeja a solução."
mcp_servers = ["github"]
tools = ["view", "grep", "glob"]
prompt = "..."
```

### Validação e Diagnóstico
```bash
# Mostra todos os servidores MCP declarados em ~/.devx/config.toml e .devx/config.toml
devx list

# Valida referências das etapas e dos agentes principais sem conectar aos servidores
devx validate
```

Na TUI, abra a **Modal do Agente (`Ctrl+O`)** para confirmar quais `Servidores MCP` e `Tools customizadas` foram declarados para aquela etapa. A lista não confirma a conexão.
