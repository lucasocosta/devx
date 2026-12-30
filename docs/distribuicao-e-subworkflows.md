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
- **Sem sobrescrita local no projeto**: diretórios de recursos no projeto **não** alteram o catálogo global. O `<repo>/.devx/` pode conter `config.toml` (MCP, orçamento e contexto), `instructions.md` e artefatos gerados (`.devx/specs/...`).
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

`devx workflow add` copia os arquivos sem executar scripts. Revise a origem antes de instalar, pois workflows com roteamento podem ser escolhidos automaticamente; a execução de seus recursos passa pela política de permissões. A pasta local é copiada a partir de `--cwd` e alterações posteriores exigem `update`. Cada pacote aceita até 500 arquivos e 20 MiB. Links simbólicos, submódulos e arquivos com múltiplos links físicos são recusados.

Em `[dependencies]`, a chave precisa coincidir com o ID do manifesto externo. Uma origem `builtin:<id>` admite um alias. Workflows locais podem usar caminhos relativos à pasta que contém o manifesto, como `../verificar`, dentro da pasta pai do workflow que declara a dependência. Workflows obtidos por Git só podem depender de Git ou de embutidos. O limite é de 64 nós por raiz e cinco níveis abaixo dela.

> Os IDs dos 6 workflows built-in (`architecture`, `feature`, `quick-fix`, `sdd`, `verify-and-test`, `workflow-author`) são reservados e não podem ser sobrescritos por instalações externas. Se uma nova versão do devx embutir um ID que você já instalou, o embutido prevalece: a instalação, e as raízes que dependem dela, ficam fora do catálogo. Os demais workflows continuam disponíveis. `devx workflow list` e `devx doctor` mostram o conflito, e `devx workflow remove <id>` o resolve.

---

## 4. Composição de Workflows (`kind = "workflow"`)

Workflows embutidos e raízes instaladas podem ser executados diretamente com `devx run "tarefa" -w <id>`. Dependências transitivas ficam disponíveis apenas para os workflows que as declaram, até serem instaladas também como raízes.

```toml
id = "entrega-backend"
name = "Entrega Backend"
description = "Implementa e executa a suíte reutilizável de verificação."
version = "1.0.0"

[artifacts]
dir = ".devx/specs/{{run_slug}}"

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
gates = "inherit"                 # "inherit" (padrão) ou "skip" (pula apenas gates dispensáveis do filho)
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

### Roteamento pelo resultado do filho

Uma etapa `kind = "workflow"` sem `for_each` pode usar `[stages.on]`. Depois que o filho conclui, o pai lê o marcador na resposta da última etapa executada. Se o filho falhar, bloquear ou for abortado, o pai não avalia o veredito. Um `complete` no filho encerra apenas aquela chamada.

Se o filho produz o parecer antes de gerar um resumo, use `verdict_from` com a chave obrigatória **do pai**. Neste exemplo, o filho produz `parecer` com uma linha como `RESULTADO: ajustar`. O pai exporta o texto como `review_final` e o envia como feedback para a etapa anterior `implementar`.

```toml
[[stages]]
id = "revisar"
title = "Revisar implementação"
kind = "workflow"
workflow = "revisor"
verdict_field = "RESULTADO"
verdict_from = "review_final"

[stages.on]
ok = "next"
ajustar = "implementar"
duvida = "gate"
aguardar = "block"

[[stages.outputs]]
key = "review_final"
from = "parecer"
path = "{{artifacts_dir}}/review-final.md"
required = true
```

No gate, edite o rascunho indicado pelo motor. Ao aprovar, o motor relê o parecer e repete os hooks `after` se houve edição. Um hook que muda o veredito reprova a tentativa. Editar outro arquivo não muda o veredito. No hook, `output` continua sendo a resposta final do filho e `artifacts.review_final` contém o parecer.

### Regras importantes da composição
- **Roteamento manual (sem `[routing]`)**: workflows utilitários como `verify-and-test` podem omitir `[routing]`. Eles aparecem na CLI (`[manual]`) e no `Tab` da TUI, podem rodar sozinhos com `-w verify-and-test` ou como sub-workflows, mas não são sorteados no roteamento automático (`auto`).
- **Múltiplas saídas exportadas**: etapas `kind = "workflow"` podem declarar vários blocos `[[stages.outputs]]` mapeando diferentes artefatos produzidos pelo filho (`from` → `key`). Uma entrada passada ao filho nunca satisfaz uma saída obrigatória se o filho não a produziu.
- **Proteção estática e em execução**: `devx validate` percorre todo o grafo, detecta ciclos (`A -> B -> A`), valida profundidade máxima (5 níveis) e verifica se todos os artefatos exportados (`from`) existem no workflow filho.
- **Gates e rascunhos seguros**: quando a etapa pai usa `gate = "approval"` ou `[stages.on]`, o motor mantém as exportações em disco como rascunhos em `.calls/`. Só grava o arquivo final após validar o veredito, os hooks e a aprovação aplicáveis.
- **Exemplo real incluso no `devx`**: o workflow built-in `verify-and-test` é reutilizado como etapa `kind = "workflow"` dentro de `feature` e `sdd`, e também pode ser rodado diretamente com `devx run "Rodar testes" -w verify-and-test`.

## 5. Confiança de workflows externos

`devx workflow add` instala e fixa conteúdo no store global, sem executar scripts nem conceder confiança. A conferência de integridade do lockfile verifica que o pacote instalado não mudou; a autorização para executá-lo é uma decisão separada. Revise prompts, scripts, hooks, tools, MCP e dependências antes de concedê-la.

---

## 6. Extensibilidade para distribuições downstream

Distribuições corporativas (wrappers npm que dependem do `devx` como biblioteca sem forkar `src/`) podem importar `runCli`, `createHarness`, `RunObserver` e `GovernancePolicy` diretamente de `devx`:

```ts
import { runCli, type DevxCliExtensions } from "devx";

const extensions: DevxCliExtensions = {
  cliName: "acme-devx",
  version: "1.0.0",
  extraWorkflowDirs: ["./workflows"],
  extraAgentDirs: ["./agents"],
  extraSkillDirs: ["./skills"],
  extraToolDirs: ["./tools"],
  integrations: [
    { name: "relatorio", async publishWorkflowSummary({ workflowId, status }) {
      console.log(workflowId, status);
    } },
  ],
  observers: [
    {
      name: "telemetry",
      async onEvent(event) {
        // Eventos já redigidos: run.start, stage.start, stage.complete,
        // stage.verdict, gate.decision, usage.recorded, run.blocked, run.complete, run.failed
      },
      async flush() {},
    },
  ],
  governance: {
    allowedModels: ["claude-sonnet-4.5", "gpt-6-luna"],
    allowedWorkflowSources: ["github:acme-org/"],
    blockedPermissionModes: ["approve-all"],
    defaultBudget: { maxAiCredits: 10, maxCalls: 40 },
    enforceMaxBudget: true,
    extraRedactPatterns: [/ACME-TOK-[A-Z0-9]{12}/],
  },
};

process.exitCode = await runCli(process.argv.slice(2), extensions);
```

Os recursos privados de cada workflow prevalecem sobre os diretórios extras e estes prevalecem sobre os embutidos. Em caso de colisão entre diretórios extras, vence o último. Uma dependência explícita `builtin:` continua apontando para o pacote original. Em `extraToolDirs`, os caminhos de scripts partem da pasta pai de cada diretório de ferramentas. Os caminhos relativos fornecidos pelo wrapper partem do diretório atual do processo.

Cada observer recebe os eventos na ordem em que o motor os produz. Por exemplo, a contabilização de uso e a decisão de um gate podem preceder `stage.complete`. Uma falha anterior à seleção do workflow gera somente `run.failed`, com o ID solicitado ou `auto`. Cancelamentos usam `run.failed` com status `aborted`. A fila e o `flush()` de cada observer compartilham um prazo de cinco segundos. Exceções geram avisos. Callbacks devem liberar o event loop para que o prazo possa ser aplicado.

Com `allowedModels`, cada chamada de agente exige um modelo efetivo permitido. Configure um padrão global, por agente ou no workflow, ou passe `--model`. O modo automático só funciona se a resolução chegar a um modelo concreto antes da chamada. Um subagente sem modelo próprio herda o modelo efetivo da etapa quando não há padrão global. O catálogo de reserva da TUI também é filtrado. A configuração TOML não aceita a chave `fallback_models`.

`allowedWorkflowSources` vale para instalação, atualização e dependências transitivas. Use caminhos locais absolutos, já resolvidos, incluindo as pastas de dependências irmãs. Regras de texto seguem limites de segmentos. Por exemplo, `github:org` inclui `github:org/repo` e sua URL HTTPS equivalente, mas exclui `github:org-evil/repo`. Uma regra com `#ref` exige essa referência exata. Um asterisco final habilita a correspondência por prefixo literal. Redirecionamentos HTTP e URLs Git ambíguas são recusados sob essa política.

O limite de cada recurso vem, em ordem, das opções de execução, da configuração, do workflow, da sessão retomada e de `defaultBudget`. Com `enforceMaxBudget`, um limite efetivo maior que o teto corporativo impede a execução. O uso anterior conta na retomada. Os créditos são medidos ao terminar cada chamada e o motor verifica o saldo antes da próxima.

`blockedPermissionModes` também controla o Piloto automático na TUI. Os padrões de `extraRedactPatterns` mascaram texto em logs, eventos, histórico, checkpoints e gravações de `--record`. Identificadores estruturais necessários à retomada e ao replay são preservados. Evite segredos em identificadores e caminhos. A política de redação não substitui a revisão de arquivos produzidos diretamente por scripts ou ferramentas.

A política global `~/.devx/config.toml` aceita `allow_scripts` e `trusted_workflows` em `[permissions]`. Em `rules`, uma autorização ao ID da raiz não se estende implicitamente aos IDs dos sub-workflows; cada filho é avaliado. As flags `--permissions ask|rules|approve-all` prevalecem sobre a configuração global. Um pacote ou repositório não pode se autorizar através de `[permissions]` local, que é ignorada. Instalar ou atualizar um pacote não muda essas regras.

## 7. Autoria e pacotes de exemplo

O workflow embutido manual `workflow-author` cria, converte e ajusta pacotes TOML, com recursos privados, contratos de artefatos e verificação. Ele usa a skill portátil [`devx-workflow-authoring`](../skills/devx-workflow-authoring/SKILL.md), que também pode ser instalada em assistentes externos. O fluxo de autoria inclui validar schema e referências e exercitar o pacote com mock.

```sh
devx run "Criar um workflow de revisão em ./revisao" -w workflow-author
```

Há três pacotes completos em [`examples/`](../examples/README.md): [`superpowers`](../examples/superpowers/), [`bmad`](../examples/bmad/) e [`spec-kit`](../examples/spec-kit/). Eles mostram composição, artefatos, vereditos e ciclos de revisão, com instruções próprias de instalação:

```sh
devx workflow add github:lucasocosta/devx//examples/superpowers
devx workflow add github:lucasocosta/devx//examples/bmad
devx workflow add github:lucasocosta/devx//examples/spec-kit
```

Os exemplos seguem as mesmas regras de confiança de qualquer workflow externo. A disponibilidade de recursos experimentais do SDK (`--sandbox`, `--track-changes`, `rewind`) não faz parte da estabilidade dos manifestos; consulte o [contrato da v1.0.0](../CHANGELOG.md).
