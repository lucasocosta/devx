# Distribuição de Workflows e Sub-workflows (`v0.4.0`)

No `devx`, **a unidade de distribuição é o próprio workflow** — uma pasta auto-contida e versionável que pode ser instalada globalmente em `~/.devx/` a partir de qualquer repositório Git (público ou privado) ou pasta local, e pode chamar outros workflows como etapas (`kind = "workflow"`).

---

## 1. Estrutura de um Workflow Auto-contido

Um workflow distribuível é um diretório contendo `workflow.toml` na raiz e, opcionalmente, recursos exclusivos daquele workflow:

```text
meu-workflow/
├── workflow.toml              # definição do workflow + [dependencies]
├── agents/                    # agentes privados deste workflow (opcional)
│   └── meu-especialista.toml
├── skills/                    # skills privadas deste workflow (opcional)
│   └── minha-skill/SKILL.md
├── tools/                     # custom script tools privadas (opcional)
│   └── checar_contrato.toml
└── scripts/                   # scripts usados por stages/hooks/tools (opcional)
    └── validar.mjs
```

### Isolamento de recursos (sem conflito entre workflows)
- Quando `meu-workflow/workflow.toml` referencia um agente, skill ou tool, o `devx` busca **primeiro dentro da pasta do próprio workflow** e só faz fallback para os **recursos built-in do `devx`** (`planner`, `developer`, `tester`, `reviewer`, `architect` e skills padrão).
- Os recursos privados de `meu-workflow` **nunca vazam** nem sobrescrevem recursos de outro workflow.
- **Sem sobrescrita local no projeto**: diretórios de recursos no projeto **não** alteram o catálogo global. O `<repo>/.devx/` fica dedicado exclusivamente a `config.toml` (modelo, effort e servidores MCP do projeto) e artefatos gerados (`.devx/specs/...`).
- **Scripts vs `cwd`**: `script = "scripts/validar.mjs"` resolve o arquivo dentro da pasta do workflow no store, mas executa o processo com `cwd` no diretório do projeto alvo (`workingDirectory`). Comandos nativos (`command = ["npm", "test"]`) rodam diretamente no projeto alvo.

---

## 2. Store Versionado Global (`~/.devx/`)

Workflows instalados são armazenados de forma imutável e sem symlinks:

```text
~/.devx/
├── config.toml                       # modelo, effort e MCP globais
├── workflows.lock.toml               # raízes ativas, nós resolvidos e grafo de dependências
└── store/
    ├── meu-workflow@a1b2c3d4e5f6/    # snapshot verificado por SHA-256
    └── leaf-check@9f8e7d6c5b4a/      # dependência transitiva
```

### Por que o store resolve conflitos de versão (diamante)
Se o workflow `A` depende de `leaf-check#v1.0.0` e o workflow `B` depende de `leaf-check#v2.0.0`, o `devx` mantém ambas as versões lado a lado em `~/.devx/store/` e registra as arestas exatas em `~/.devx/workflows.lock.toml`. Atualizar `A` preserva a resolução de `B`. Mesmo que os dois usem arquivos idênticos de um intermediário `C`, o lockfile mantém nós distintos quando as origens, commits ou dependências de `C` diferem. Os arquivos iguais compartilham o diretório físico. Uma execução em andamento mantém os diretórios necessários até terminar.

O catálogo verifica o SHA-256 dos arquivos instalados e rejeita alterações. Se faltar uma pasta, use `devx workflow update <raiz>`. Se houver conteúdo adulterado, remova as raízes afetadas e reinstale de uma origem confiável. Não edite o lockfile manualmente.

---

## 3. Comandos da CLI (`devx workflow`)

```bash
# Instalar de um repositório GitHub (raiz ou subpasta //caminho, com #tag/#branch/#commit)
devx workflow add github:usuario/meu-workflow#v1.0.0
devx workflow add github:empresa/devx-workflows//sdd-backend#v1.2.0

# Instalar de GitLab / Git corporativo privado via SSH ou HTTPS
devx workflow add git@gitlab.empresa.com:time/workflows.git//qa-suite#main
devx workflow add ssh://git@git.empresa.com:2222/time/workflows.git//qa-suite#main
devx workflow add https://git.empresa.com/time/workflows.git//qa-suite#v2.0.0

# Instalar a partir de uma pasta local (útil para testar antes de publicar no Git)
devx workflow add ./meu-workflow

# Sobrescrever origem de um ID já instalado
devx workflow add github:outro/repo//meu-workflow --force

# Listar workflows instalados e dependências transitivas (sem acesso à rede)
devx workflow list

# Atualizar um workflow específico (ou todos) e suas dependências
devx workflow update meu-workflow
devx workflow update

# Remover dos workflows ativos e limpar órfãos do store
devx workflow remove meu-workflow
```

Use uma branch, tag ou SHA completo de 40 dígitos hexadecimais após `#`. Se branch e tag tiverem o mesmo nome, informe `#refs/heads/nome` ou `#refs/tags/nome`. Sem referência, o Git usa `HEAD`. Para repositórios privados, prefira SSH com a chave disponível no agente e o host já verificado. O instalador ignora a configuração global do Git e rejeita URLs com credenciais embutidas.

`devx workflow add` copia os arquivos sem executar scripts. Revise a origem antes de instalar, pois workflows com roteamento podem ser escolhidos automaticamente e executar comandos com suas permissões. A pasta local é copiada a partir de `--cwd` e alterações posteriores exigem `update`. Cada pacote aceita até 500 arquivos e 20 MiB. Links simbólicos, submódulos e arquivos com múltiplos links físicos são recusados.

Em `[dependencies]`, a chave precisa coincidir com o ID do manifesto externo. Uma origem `builtin:<id>` admite um alias. Workflows locais podem usar caminhos relativos à pasta que contém o manifesto, como `../verificar`, dentro da pasta pai do workflow que declara a dependência. Workflows obtidos por Git só podem depender de Git ou de embutidos. O limite é de 64 nós por raiz e cinco níveis abaixo dela.

> Os IDs dos 6 workflows built-in (`architecture`, `feature`, `quick-fix`, `sdd`, `verify-and-test`, `workflow-author`) são reservados e não podem ser sobrescritos por instalações externas.

---

## 4. Composição de Workflows (`kind = "workflow"`)

Workflows embutidos e raízes instaladas podem ser executados diretamente com `devx run "tarefa" -w <id>`. Dependências transitivas ficam disponíveis apenas para os workflows que as declaram, até serem instaladas também como raízes.

```toml
id = "entrega-backend"
name = "Entrega Backend"
description = "Implementa e executa a suíte reutilizável de verificação."
version = "1.0.0"

[dependencies]
verify-and-test = "builtin:verify-and-test"
# ou um workflow externo via Git:
# api-lint = "github:empresa/devx-workflows//api-lint#v1.0.0"

[routing]
complexities = ["standard"]

[[stages]]
id = "implement"
title = "Implementar"
agent = "developer"
artifact_key = "implementation"
prompt_template = "Implemente: {{task}}\n{{feedback}}"

[[stages]]
id = "test"
kind = "workflow"
title = "Testar e Verificar"
workflow = "verify-and-test"
gates = "inherit"                 # "inherit" (padrão) ou "skip" (pula gates internos do filho)
gate = "none"                     # gate opcional do próprio contêiner
max_attempts = 3
on_fail = "implement"

  [[stages.inputs]]
  key = "implementation"
  as = "implementation"           # opcional: renomeia a chave entregue ao filho
  inject = "inline"

  [[stages.outputs]]
  key = "test_report"
  from = "test_report"            # opcional: qual artefato produzido pelo filho exportar
  path = "{{artifacts_dir}}/test-report.md"   # opcional
  required = true
```

### Regras importantes da composição
- **Roteamento manual (sem `[routing]`)**: workflows utilitários como `verify-and-test` podem omitir `[routing]`. Eles aparecem na CLI (`[manual]`) e no `Tab` da TUI, podem rodar sozinhos com `-w verify-and-test` ou como sub-workflows, mas não são sorteados no roteamento automático (`auto`).
- **Múltiplas saídas exportadas**: etapas `kind = "workflow"` podem declarar vários blocos `[[stages.outputs]]` mapeando diferentes artefatos produzidos pelo filho (`from` → `key`). Uma entrada passada ao filho nunca satisfaz uma saída obrigatória se o filho não a produziu.
- **Proteção estática e em execução**: `devx validate` percorre todo o grafo, detecta ciclos (`A -> B -> A`), valida profundidade máxima (5 níveis) e verifica se todos os artefatos exportados (`from`) existem no workflow filho.
- **Gates e rascunhos seguros**: quando o contêiner pai tem `gate = "approval"` e exporta para `path`, o rascunho editável fica isolado em `.calls/` até a aprovação — só então o arquivo final é gravado e publicado.
- **Exemplo real incluso no `devx`**: o workflow built-in `verify-and-test` é reutilizado como etapa `kind = "workflow"` dentro de `feature` e `sdd`, e também pode ser rodado diretamente com `devx run "Rodar testes" -w verify-and-test`.
