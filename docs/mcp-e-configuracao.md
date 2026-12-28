# Configuração Geral e Servidores MCP

O `devx` lê configurações em **dois níveis**:

1. **Global do usuário**: `~/.devx/config.toml` (preferências pessoais: `runtime`, `default_model`, `default_reasoning_effort`, `[agent_models]`, `[agent_efforts]`, `[permissions]`, `[sandbox].worktree_finalize`, além de padrões de `[mcp_servers]`, `[budget]`, `[context]`)
2. **Local do projeto**: `<repositório>/.devx/config.toml` (configurações compartilháveis do projeto: `[project_context]`, `[mcp_servers]`, `[budget]`, `[context]`, `[sandbox].track_file_changes`)

Servidores MCP são declarados na seção `[mcp_servers.<id>]` em `~/.devx/config.toml` (global) ou `<repositório>/.devx/config.toml` (por projeto). O projeto configura os servidores apenas pelo `config.toml`. Workflows instalados fazem referência a eles por ID. Preferências de modelo e esforço são exclusivas de `~/.devx/config.toml` (chaves locais legadas em `.devx/config.toml` são ignoradas com aviso no `devx doctor`) e também valem para agentes privados homônimos.

---

## 1. Modelos e Nível de Raciocínio (`~/.devx/config.toml`)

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

Os ramos de `parallel` seguem a mesma ordem, com `model` e `reasoning_effort` do ramo no lugar dos campos da etapa.

### Comandos rápidos da CLI
```bash
devx models                          # lista modelos disponíveis na conta Copilot + config global
devx models set claude-sonnet-4.5    # salva default_model em ~/.devx/config.toml
devx models set planner=gpt-5.4      # define modelo global específico para um agente
devx models reset [agente]           # remove modelo global configurado
devx models effort high              # salva default_reasoning_effort em ~/.devx/config.toml
devx models effort planner=xhigh     # define esforço global para um agente
devx models effort reset [agente]    # remove esforço global configurado
```

> Na TUI, pressione **`Ctrl+P`** para escolher modelo e esforço. Pressione **Enter** para salvar ou **Espaço** para aplicar só na próxima execução. Salvar modelo ou esforço em `~/.devx/config.toml` **preserva integralmente** `[sandbox]`, `[permissions]`, `[budget]`, `[context]`, `[mcp_servers.*]` e placeholders `${VAR}`.

### Variáveis de ambiente da CLI
- `DEVX_STAGE_TIMEOUT_MS`: tempo limite (em milissegundos) de cada tentativa de etapa no Copilot SDK, da abertura da sessão até a resposta, sem contar a espera por você (padrão: `600000` = 10 minutos). A conexão com o Copilot e a consulta de modelos têm um limite próprio de 60 segundos cada.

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
- A retomada com `devx resume` inclui no orçamento o consumo das sessões anteriores da cadeia que ainda estão no histórico, mesmo que elas não tivessem teto. Cada limite segue a precedência acima e, se ausente nas três fontes, mantém o valor salvo. Para continuar após esgotar o orçamento, informe um teto maior. As estatísticas do histórico contam o consumo de cada sessão uma vez.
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

### Login MCP pelo navegador

Para usar o [Atlassian Rovo MCP](https://support.atlassian.com/atlassian-ai-gateway/docs/configure-oauth-2-1/), configure o servidor em `~/.devx/config.toml` ou em `.devx/config.toml` no projeto. No Windows, o arquivo global fica em `$HOME\.devx\config.toml` no PowerShell.

```toml
[mcp_servers.atlassian]
type = "http"
url = "https://mcp.atlassian.com/v2/mcp"
```

Se você usava token manual, remova a seção `[mcp_servers.atlassian.headers]` para usar OAuth. Mantenha `mcp_servers = ["atlassian"]` na etapa ou no agente que precisa dele.

```sh
devx mcp list
devx mcp login atlassian
```

A lista mostra os servidores configurados sem testar a conexão. O login inicia uma sessão MCP de teste. Se o servidor exigir autenticação, confira o domínio e autorize no navegador do computador que executa o devx. O retorno usa uma porta temporária em `127.0.0.1`, e cada novo login registra o cliente com o endereço dessa porta. O devx confirma a inicialização MCP após o login. As permissões para operações específicas continuam dependendo do servidor e da sua conta.

- **TUI**. Quando a etapa precisar de login, pressione Enter para abrir o navegador. A etapa continua após a autorização, mesmo com o piloto automático ligado. Esc cancela a execução. Outro pedido que surgir durante a espera pelo navegador aparece na tela e pode ser respondido. O tempo limite do login é de três minutos.
- **Execução sem interface**. Faça login antes no mesmo ambiente e usuário. O devx reutiliza a credencial e tenta renová-la se o servidor devolver 401 e houver token de renovação. Execuções simultâneas renovam uma de cada vez, com uma trava em `~/.devx/locks/`. Se o sistema não permitir criar arquivos nessa pasta, como em um diretório pessoal somente leitura, a renovação segue sem a trava. Em outras falhas, como disco cheio ou um caminho inválido, o devx não usa o token de renovação e mostra o erro. Um cancelamento durante a renovação aguarda até dois segundos para gravar a nova credencial.
- **Credenciais**. O devx usa o cofre do sistema por ID e URL efetiva. É preciso ter um cofre acessível. O acesso ocorre em um processo auxiliar, com limite de 60 segundos para desbloquear o cofre, e pode ser cancelado. No Windows, uma credencial grande ocupa várias entradas do cofre. A sessão do VS Code é independente. Para apagar a credencial local, execute `devx mcp logout atlassian` antes de mudar a URL ou remover o servidor. Para revogar o acesso remoto, use as configurações do provedor.
- **Compatibilidade**. O login requer MCP HTTP via HTTPS, OAuth com PKCE e registro dinâmico de clientes. HTTP sem TLS só é aceito para testes em loopback. Servidores com headers configurados, SSE e stdio seguem sua configuração manual.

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

## Permissões, confiança e sandbox (`[permissions]`)

A seção `[permissions]` em `~/.devx/config.toml` unifica a política de permissões do Copilot SDK (`permissions.onRequest`), a confiança em recursos locais executados fora do SDK (`kind = "script"`, hooks `before`/`after`, `custom_tools` e `mcp_servers`) e o sandbox nativo opcional.

```toml
[permissions]
mode = "ask"                  # "ask" | "rules" | "approve-all"
allow_read = ["**"]
allow_write = ["src/**", "tests/**"]
allow_shell = ["npm test", "npm test **", "git status"]
allow_url = ["https://api.github.com/**"]
allow_mcp = ["github"]
allow_scripts = ["lint", "scripts/check.sh"]
trusted_workflows = ["feature"]
secret_env = ["DB_LOGIN"]     # variáveis sempre tratadas como segredo
sandbox = "off"               # "off" | "auto" | "required" (experimental)
sandbox_mcp_servers = true
```

### Curingas nas regras (`*` e `**`)

Os curingas funcionam do mesmo modo em todas as listas, inclusive em comandos e URLs:

- `*` corresponde a qualquer sequência de caracteres, **exceto `/`**. `npm test*` aprova `npm test -- --run`, mas não `npm test -- tests/a.test.ts`; `https://api.github.com/*` aprova `/user`, mas não `/repos/org/projeto`.
- `**` corresponde a qualquer sequência, inclusive `/`. Use `npm test **` para aceitar argumentos com caminhos e `https://api.github.com/**` para a API inteira. O espaço em `npm test **` evita aprovar `npm testar`; por isso o exemplo também lista `npm test`, sem argumentos.
- Uma regra com apenas `*` ou `**` aprova tudo naquela categoria.
- Comandos com `;`, `&`, `|`, `<`, `>`, `$`, crase, barra invertida ou quebra de linha nunca são aprovados por `allow_shell`. Mesmo assim, `**` aceita qualquer argumento: prefira comandos cujos argumentos não executem outros programas.
- Em `allow_url`, escreva o host completo e termine-o com `/`. `https://api.github.com**` também aprovaria `https://api.github.com.exemplo.net`, e `https://*.github.com/**` aprovaria `https://exemplo.net?x=.github.com/`. Uma regra só com o host, como `api.github.com`, vale para qualquer caminho e protocolo desse host.
- Uma escrita que altera vários arquivos só é aprovada por `allow_write` se todos os caminhos forem cobertos e estiverem dentro do projeto. O mesmo vale para `[s]`, que memoriza a pasta de cada arquivo listado no pedido.

### Modos de permissão (`--permissions` / `--allow-all`)

- **`ask` (padrão seguro na CLI/TUI real):** aprova automaticamente leitura dentro do diretório do projeto e pede confirmação interativa (`[a]` uma vez, `[s]` sempre nesta sessão, `[n]` negar, `[q]` abortar) para escrita, shell, rede/URL, MCP, scripts, hooks e ferramentas customizadas.
- **`rules`:** aprova automaticamente o que casar com as allowlists (`allow_read`, `allow_write`, `allow_shell`, `allow_url`, `allow_mcp`, `allow_scripts`, `trusted_workflows`) e pergunta (ou nega se não interativo) no restante.
- **`approve-all` (ou atalho `--allow-all`):** modo permissivo explícito para CI ou ambientes confiáveis.

### Piloto automático na TUI (`Ctrl+Y`, `/piloto` e `[p]`)

Durante uma sessão interativa da TUI, você pode ligar ou desligar o **Piloto automático** a qualquer momento — sem gravar nem modificar `~/.devx/config.toml`:
- **`Ctrl+Y`** alterna o piloto na tela inicial, durante a execução, nas abas de atividade e artefatos, no histórico e nos diálogos. Durante a autenticação de shell, o atalho é ignorado para proteger a entrada mascarada.
- **`/piloto`**, **`/piloto on`**, **`/piloto off`** (e aliases **`/autopilot`**, **`/autopilot on`**, **`/autopilot off`**): funciona no composer inicial e no composer durante a execução (sem enviar como orientação ao agente).
- **`[p]` no prompt de permissão**: ativa o Piloto automático e aprova os pedidos elegíveis. Os pedidos que exigem confirmação humana não oferecem essa opção e continuam na fila na ordem original.
- Para examinar comandos ou detalhes longos antes de aprovar, use **PgUp** e **PgDn**. O rodapé indica a página atual e o total.

**Limites garantidos pelo Piloto automático:**
- Libera **somente permissões** (ferramentas do agente e confiança local de `scripts`, `hooks`, `custom_tools` e `MCP`), registrando `"piloto automático"` na auditoria da sessão (ações com `managedApprovalRequired` continuam exigindo confirmação explícita).
- **Nunca pula ou viola:** gates de aprovação (`gate = "approval"` e `gate_allow_skip = false`), blocos `parallel` (`readOnlyStrict`), perguntas humanas (`ask_user` / `elicitation`), autenticação de shell (`ShellAuthPrompt`) nem a finalização de `--worktree`.
- Ao desligar o Piloto automático durante a execução (mesmo se a sessão iniciou com `--allow-all`), o motor retoma o modo original `ask` ou `rules`. Se a sessão começou em `approve-all`, usa `rules` quando houver regras (inclusive `allow_read = []`) e `ask` nos demais casos.

**Precedência e regras de segurança:**
- As flags da CLI prevalecem sobre `~/.devx/config.toml`. O padrão é `ask` em execuções reais. A seção `[permissions]` local é ignorada integralmente para impedir que o repositório se autorize ou desative o sandbox.
- As regras globais por nome valem em **todos os projetos**, inclusive se um projeto redefinir um servidor, script ou workflow com o mesmo ID. Evite curingas e IDs genéricos. A confiança no workflow pai não se estende ao filho.
- Se o projeto for aberto por um link simbólico, a raiz real é usada na comparação. Links dentro do projeto continuam exigindo aprovação.
- Em `ask` e `rules`, leituras externas, com `..` ou links simbólicos exigem aprovação individual mesmo com `allow_read = ["**"]`. A verificação de caminho ocorre na solicitação e não impede trocas posteriores do arquivo. O sandbox do SDK não isola scripts, hooks ou ferramentas locais do Devx.
- **Interação com `-y` (`--auto-approve`):** `-y` aprova gates de workflow automaticamente, mas **nunca** aprova permissões sensíveis silenciosamente fora de `approve-all`. Em modo `ask` ou `rules` sem terminal interativo (ou com `-y`), ações não cobertas por regras são **negadas explicitamente**. Para CI totalmente não interativo, combine `-y` com `--allow-all` (ou configure `mode = "rules"` com as allowlists necessárias).
- **Branches paralelos (`kind = "parallel"`):** o modo `readOnlyStrict` é **sempre soberano** — mutações, shell, MCP e ferramentas customizadas são sempre negados em branches paralelos, mesmo sob `--allow-all`.
- **O que o pedido mostra:** o devx oculta com `[oculto]` credenciais literais, como em `--token=...`, mas nunca o que o shell possa executar ou expandir (`$(...)`, crases, `${...}`, `;`, `|`, `&`, `<`, `>`). Quebras de linha aparecem como `⏎`, e caracteres de controle, como `\x1b`. Se um valor simples, como em `token=programa; $token`, puder ser usado como comando, ele também aparece. Por isso, uma senha simples (só letras, ou letras com um grupo de dígitos) fica visível quando o comando também executa variáveis, `eval`, `sh -c` ou similares. Evite escrever credenciais em comandos.
- **Alcance do pedido:** se o arquivo real for outro, por causa de um link simbólico, o pedido mostra também esse caminho. Informa ainda outros arquivos alterados ou apagados, a pasta do comando quando não é a do projeto e os links citados nele que levam para fora do projeto. O conteúdo da alteração não aparece. A aprovação de um comando pela sessão vale para a mesma pasta e os mesmos links.
- **Pedidos ligados ao sandbox:** o texto diferencia a saída do sandbox de uma nova tentativa dentro dele sem bloquear arquivos nem processos, e mostra o caminho que foi bloqueado. Aprovar vale para a ação inteira: o devx não libera só esse caminho. Esses pedidos sempre exigem confirmação humana.
- **Chamadas de ferramentas:** pedidos de MCP, ferramentas customizadas e hooks do SDK mostram todos os argumentos; valores de campos com nome de segredo, como `password`, `githubToken` e `senha`, aparecem como `[oculto]`, salvo se contiverem algo que um shell possa executar. Se outro argumento lê variáveis, como em `sh -c $TOKEN`, ou o ambiente inteiro, como em `env | sh`, ou se o campo guarda um programa, como `credential.helper`, só valores com forma de credencial são ocultos. Um nome com forma de token, como em `/tmp/ghp_...`, aparece quando é um arquivo ou o programa, mas não em URLs, cabeçalhos ou valores de opções. Pedidos de URL informam o endereço que originou o redirecionamento.
- **Variáveis declaradas como segredo (`secret_env`):** o devx troca por `[oculto]` o valor destas variáveis em pedidos, saídas, eventos, artefatos capturados e gravações, com qualquer nome, formato ou tamanho. O histórico recebe esses textos já filtrados. O filtro não cobre o conteúdo de arquivos, como artefatos `mode = "file"` ou de `--artifact`, e diffs, nem o que você digita (tarefa, ajustes e respostas): se o valor estiver ali, ele aparece na aprovação e pode ser salvo no histórico. Use quando a senha for formada por palavras e o nome da variável não indicar segredo. Um valor curto ou comum também é trocado onde aparecer por coincidência. Versões até a 1.2.1 recusam esta chave.
- **Histórico sem segredos:** decisões de permissão são registradas em `devx history show <runId>` com alvo e resultado sanitizados (sem expandir variáveis de ambiente ou tokens).

### Autenticação de shell (`sudo`, `ssh`, `git`)

Quando um comando executado pelo agente solicita senha, passphrase ou confirmação (`interaction.onShellAuthenticationRequest` do Copilot SDK):
- Na TUI, o `devx` exibe um prompt dedicado com entrada **100% mascarada (`••••••`)** para segredos (`Enter` envia, `Esc`/`Ctrl+C` cancela).
- No modo `--headless`, a entrada oculta só é lida quando há TTY interativo; sem TTY ou com `-y`, a solicitação é **cancelada explicitamente**.
- **Nunca gravada:** a resposta é enviada exclusivamente ao processo que a solicitou e **nunca** é salva em `SessionRecord`, eventos `HarnessEvent`, cassettes (`--record`/`--replay`) ou logs.

### Sandbox nativo opcional (`--sandbox`, experimental)

O suporte a `permissions.sandbox` do Copilot SDK é **experimental** e **opt-in** (`sandbox = "off"` por padrão), pois o isolamento de processo/arquivos varia entre Linux (bubblewrap), macOS (seatbelt) e Windows (AppContainer), mantendo diretórios temporários e caches de ferramentas graváveis por padrão no SDK:
- `off` (padrão): não envia configuração de sandbox ao SDK.
- `auto`: tenta ativar o sandbox (`addCurrentWorkingDirectory: true` e `sandboxMcpServers` conforme `sandbox_mcp_servers`). Se o runtime/plataforma não suportar sandbox, faz fallback controlado sem sandbox registrando um aviso claro.
- `required`: exige sandbox ativo em `createSession` e `resumeSession`. Se a plataforma ou política rejeitar o sandbox, a execução **falha explicitamente** em vez de prosseguir sem isolamento.
- Alterar `--sandbox` ou o modo de permissão invalida o fingerprint de `reuse_session`, garantindo que sessões criadas sem sandbox não sejam reaproveitadas sob `--sandbox required` (e vice-versa).

### Anexos nativos (`--attach`) e formulários `elicitation`

- **Anexos nativos (`--attach`):** disponíveis em `run`, `tui` e `resume` (e via `/attach` no composer inicial da TUI) para até 10 anexos internos ao projeto (20 MiB no total, 5 MiB por arquivo, 256 KiB por trecho), incluindo arquivos, diretórios, trechos `caminho:inicio-fim` e imagens (`png`, `jpeg`, `webp`, `gif` conferidos por magic bytes). Arquivos sensíveis (`.env`, `.pem`, `.key`, chaves privadas), arquivos vazios, symlinks inválidos e dispositivos especiais são bloqueados; o histórico registra somente metadados enxutos sem base64.
- **Formulários `elicitation` (`ask_user_mode = "elicitation"`):** validam todos os campos tipados contra o `requestedSchema` antes de devolver ao SDK, pausam o relógio ativo durante espera humana, recusam o modo URL, falham explicitamente em `-y`, `--non-interactive`, CI ou sem terminal interativo e persistem respostas com `flush` imediato em `SessionRecord`.

### Worktree Git isolada (`--worktree`, `--worktree-finalize` e `[sandbox]`)

A flag `--worktree` isola a execução em uma worktree gerenciada sob `~/.devx/worktrees/<hash-projeto>/<execução>` (respeitando `DEVX_HOME`/`HOME`), exigindo execução na raiz de um repositório Git com `HEAD` e árvore limpa, inclusive sem arquivos novos não ignorados. Se `DEVX_HOME` estiver definido, as worktrees ficam em `$DEVX_HOME/worktrees`. A configuração global e as sessões continuam em `~/.devx`.

```toml
# Em ~/.devx/config.toml (apenas o arquivo do usuário pode definir worktree_finalize)
[sandbox]
worktree_finalize = "keep"     # "keep" (padrão seguro) | "apply" | "discard"
track_file_changes = false     # ativa --track-changes por padrão fora de --worktree
```

- **Segurança de configuração:** `.devx/config.toml` dentro de um repositório **não pode** definir `worktree_finalize`, impedindo que um projeto force `apply` ou `discard` silenciosamente.
- **Comandos de gerenciamento:**
  - `devx worktree list [--all] [--json]`: lista worktrees vinculadas às sessões do histórico.
  - `devx worktree diff <runId> [--json]`: exibe o diff acumulado de uma worktree preservada.
  - `devx worktree apply <runId> [--include-nested]`: valida árvore limpa e faz um checkpoint das alterações pendentes e verifica o patch binário com `git apply --check`. Em conflito, ou se houver um repositório Git aninhado ou submódulo alterado, preserva a worktree e os arquivos originais e informa o motivo. Com `--include-nested`, os arquivos de repositórios aninhados são aplicados como comuns e o `.git` de cada um fica guardado fora do projeto. A aplicação também é recusada se um arquivo da worktree substituir uma pasta do projeto que tem conteúdo ignorado pelo Git. Em caso de sucesso, deixa as alterações sem commit no projeto e remove a worktree e a branch. Se a gravação ou a limpeza falhar, desfaz o patch e mantém a worktree. Um arquivo que outro programa alterou durante a aplicação fica como está. Se algum arquivo não puder ser desfeito, a mensagem indica a pasta com as versões anteriores, que não é apagada: copie de lá o que faltar antes de repetir o comando. Se a pasta da worktree não existir mais, mas a branch estiver intacta, `apply` e `discard` a recriam a partir da branch.
  - `devx worktree discard <runId> [--yes]`: remove a worktree e a branch isolada mediante confirmação explícita. Sem terminal interativo, exige `--yes` ou `-y`. Copie antes os arquivos ignorados que deseja guardar, pois a remoção da worktree também exclui esses arquivos.
  - Depois de uma retomada, a sessão antiga e a nova usam a mesma worktree. `apply` e `discard` só aceitam a mais recente e, se receberem a antiga, informam o ID correto. Se uma delas já aplicou ou descartou a worktree, os comandos nas demais informam qual foi.
  - `devx history delete` recusa, e `devx history prune` mantém e informa, sessões cuja worktree ainda existe ou cujas alterações, sem a pasta, continuam só na branch. Aplique ou descarte a worktree antes de excluir a sessão.
- **Diagnóstico (`devx doctor --worktree`):** verifica a instalação do `git`, validade do repositório, existência de `HEAD` e se a árvore está limpa para executar com `--worktree`.
