# Elephant-Goldfish Model (`egm-design-review`)

Adaptação auto-contida do núcleo de design e revisão do [google/elephant-goldfish-model](https://github.com/google/elephant-goldfish-model) (EGM) para o `devx`, seguindo o princípio central: **"Desenhe com um Elefante. Revise com Peixes-Dourados."**

> Licença Apache 2.0 integral preservada em [`LICENSE`](./LICENSE) e aviso de atribuição/modificações da Seção 4 em [`NOTICE`](./NOTICE). Este pacote é uma adaptação independente para o harness `devx`.

## Instalação e uso

Requer Node.js 22+ e `devx`. Instale a pasta inteira do pacote:

```sh
devx workflow add ./examples/egm
cd /caminho/do/seu-projeto
```

### Fluxo completo (Brainstorm → Rascunho → 5 Estágios Goldfish → Consolidação → Resolução → Reconciliação)

```sh
devx run "Adicionar entrega de webhooks com retry e idempotência" -w egm-design-review
```

### Revisar um documento de design já existente (equivale ao `/egm-review`)

Aceita documentos pré-carregados tanto no formato PT-BR quanto no formato oficial em inglês do EGM (`## Overview`, `## The Problem`, `## Alternatives Considered`, etc.). Como o fluxo executa todos os estágios de revisão (incluindo o Estágio 9 de prontidão de implementação), a revisão direta espera um documento completo contendo especificação e plano de implementação (diferente do `/egm-review` original, que pode pular o Estágio 9 quando não há plano detalhado):

```sh
devx run "Revisar design de webhooks" -w egm-design-review \
  --from-stage revisao-zoom-out \
  -a design_draft=docs/designs/webhooks.md
```

### Detectar drift entre design e código (equivale ao `/egm-drift-report`)

Após uma revisão concluída (retomando a sessão aprovada) ou junto com a revisão de um documento existente:

```sh
# Junto com a revisão de um documento existente
devx run "Revisar e detectar drift de webhooks" -w egm-design-review \
  --from-stage revisao-zoom-out \
  --run-optional relatorio-drift \
  -a design_draft=docs/designs/webhooks.md

# Ou retomando uma sessão já aprovada diretamente no relatório de drift
devx resume <runId> --from-stage relatorio-drift --run-optional relatorio-drift
```

### Rota ampla (com todas as 7 lentes de brainstorm + drift)

```sh
devx run "Sua tarefa de design" -w egm-design-review \
  --run-optional lentes-brainstorm \
  --run-optional relatorio-drift
```

Para pular o Estágio 8 (`zoom-out-intermediario`, ativo por padrão):

```sh
devx run "Sua tarefa de design" -w egm-design-review --skip-optional zoom-out-intermediario
```

## Perímetro e origem convertida

- **Repositório clonado e inspecionado:** `https://github.com/google/elephant-goldfish-model`, commit `b60338cdfbccfd2783ada25473513f3b2a20ac5f`.
- **Inventário global:** 367 arquivos fora de `.git` (`agents/`: 10, `skills/`: 48, `resources/`: 10, `docs/`: 61, `tests/`: 66, `site/`: 72, `adapters/`: 2, `tools/`: 4, raiz e manifests de harnesses).
- **Núcleo lido integralmente e convertido:**
  - `docs/harnesses.md` e `README.md`
  - Todas as 8 personas Goldfish (`agents/zoom_out.md`, `inventive_catalyst.md`, `comprehension.md`, `design_critic.md`, `structural.md`, `style.md`, `implementation_readiness.md`, `codebase_details.md`) → `agents/egm-*.toml` + `agents/egm-elephant.toml` (todas com `tools = ["view", "grep", "glob"]` estritamente somente leitura de código)
  - Os 3 padrões de documento (`resources/document_standards/{zoom-out-standard,feature-spec-standard,implementation-readiness-standard}.md`) → empacotados como skills privadas (`egm-padrao-zoom-out`, `egm-padrao-spec`, `egm-padrao-prontidao`) para entrega em memória pelo `SkillProvider`
  - As skills principais (`skills/egm-brainstorm/SKILL.md`, `egm-draft/SKILL.md` + `references/design_doc.md`, `egm-review/SKILL.md`, `egm-resolve/SKILL.md`, `egm-drift-report/SKILL.md`)

| Conceito no EGM original | Tradução idiomática no `devx` |
| --- | --- |
| `/egm-brainstorm` + `concepts_brief.md` | `brainstorm` (`optional_default = "run"`, `read_only = true`, `ask_user = true`) + `lentes-brainstorm` (`kind = "parallel"`, 7 lentes, opcional) |
| `/egm-draft` + `design_draft.md` | `rascunho` (`egm-elephant`, `read_only = true`, `ask_user = true`, `reuse_session = true`, `gate = "approval"`) + hook `checar-rascunho` (seções PT-BR ou inglês oficial, Regra das Alternativas, `Create`/`Modify`/`Delete` e guarda sem código de produção) |
| Estágio 5 (Initial Zoom Out + TRIZ) | `revisao-zoom-out` (`kind = "parallel"`, `egm-zoom-out` + `egm-inventive-catalyst`) |
| Estágio 6 (Comprehension Test sem contexto extra) | `teste-compreensao` (`egm-comprehension`, `isolated = true`, `read_only = true`, sem standard) + hook `checar-compreensao` garantindo as duas paráfrases completas |
| Estágio 7 (Critic Review) | `revisao-critica` (`kind = "parallel"`, `egm-design` + `egm-structural` + `egm-style`) |
| Estágio 8 (Intermediate Zoom Out) | `zoom-out-intermediario` (`optional = true`, `optional_default = "run"`, `isolated = true`, `read_only = true`) |
| Estágio 9 (Implementation Readiness) | `revisao-prontidao` (`kind = "parallel"`, `egm-implementation-readiness` + `egm-codebase-details` + `egm-style`) |
| Consolidação (`consolidated_review_report.md` + Intent Check) | `consolidar-revisao` (`kind = "script"`, custo zero de LLM) preservando paráfrases multi-parágrafo verbatim no topo, contagem estruturada de severidades e `## Matriz de Rastreabilidade` (`F-001..F-NNN`) |
| `/egm-resolve` (`CONTEST \| ESCALATE \| PROPOSE FIX \| DECLINE`) | `resolver` (`egm-elephant`, `read_only = true`, `gate = "approval"`, `gate_allow_skip = false`, aprovação humana antes de editar) + `julgar-resolucao` (`kind = "script"`, reconciliação estrita por ID `F-NNN`, veto a `CONTEST` no Estágio 6 e `DECLINE` fora de `Nit`, precedência `ESCALATE > PROPOSE FIX > aprovado` e preservação do `design_draft` no retorno) |
| `/egm-drift-report` | `relatorio-drift` (`optional = true`, `egm-codebase-details`, `read_only = true`) |

- **Fora de escopo nesta v1.0.0:**
  - Modo opcional OpenSpec Change (`resources/formats/openspec.md`, dependente do CLI externo `@fission-ai/openspec`), `egm-bootstrap` e manifests específicos de outros hosts (`.claude-plugin/`, `.codex-plugin/`, `.cursor-plugin/`, `.windsurf/`, `site/`).

## Permissões, isolamento e custo

- **Sem edição de código:** todos os 9 agentes do pacote possuem `tools = ["view", "grep", "glob"]` explícito e todas as etapas de agente do Elefante e dos Goldfish executam em modo somente leitura (`read_only = true` nas etapas raiz e `readOnlyStrict` nas branches `parallel`). Os documentos são gravados pelo motor em `.devx/specs/{{run_slug}}/`.
- **Isolamento Goldfish no `devx`:**
  - Todos os 5 estágios de revisão Goldfish (`revisao-zoom-out`, `teste-compreensao`, `revisao-critica`, `zoom-out-intermediario` e `revisao-prontidao`) executam com `isolated = true` e modo estritamente somente leitura (`read_only = true` / `readOnlyStrict`), removendo histórico de conversa do Elefante, anexos e `[project_context]` (`AGENTS.md`/`CLAUDE.md`) sem exigir `--no-project-context` global.
  - Em caso de escalonamento (`VERDICT: escalar -> block`), a CLI encerra com código de saída **`2`** (`blocked`) preservando `goldfish_review_report.md` para retomada via `devx resume <runId> --feedback "<decisão>"`.
- **Scripts locais:** `scripts/_markdown.mjs`, `scripts/checar-egm.mjs`, `scripts/consolidar-revisao.mjs` e `scripts/julgar-resolucao.mjs` são determinísticos e somente leitura. Em `--permissions rules`, audite os scripts e configure `allow_scripts` restrito aos scripts auditados.
- **Custo estimado por percurso (etapas raiz, chamadas de agente e scripts):**
  - Padrão completo (`brainstorm`, `rascunho`, Estágios 5, 6, 7, 8, 9, `consolidar-revisao`, `resolver`, `julgar-resolucao`): **10 etapas raiz** (13 chamadas de agente + 2 scripts + 2 hooks).
  - Com todos os opcionais (`lentes-brainstorm` +7 lentes e `relatorio-drift` +1 agente): **12 etapas raiz** (21 chamadas de agente + 2 scripts + 2 hooks).
  - Revisão direta de documento existente (`--from-stage revisao-zoom-out -a design_draft=...`): **8 etapas raiz** (11 chamadas de agente + 2 scripts + 1 hook).
  - Cada volta `julgar-resolucao (revisar) -> rascunho`: reexecuta `rascunho` (com `reuse_session = true` e snapshot preservado em `resolution_handoff`) + Estágios 5, 6, 7, 8, 9 + `consolidar-revisao` + `resolver` + `julgar-resolucao`.
