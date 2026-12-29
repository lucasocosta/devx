# Exemplos de Workflows Instaláveis

Esta pasta reúne workflows completos e auto-contidos gerados com a skill [`devx-workflow-authoring`](../skills/devx-workflow-authoring/SKILL.md), servindo tanto para uso prático quanto como referência de conversão de metodologias externas para o `devx`.

Eles **não** são workflows built-in (não alteram o catálogo padrão até serem instalados explicitamente) e podem ser instalados direto do GitHub ou de uma cópia local.

| Exemplo | ID do workflow | Origem adaptada | Etapas raiz (padrão → com opcionais) | Recursos modernos do motor usados |
| --- | --- | --- | --- | --- |
| [`superpowers/`](./superpowers/README.md) | `superpowers-devx` | [obra/superpowers](https://github.com/obra/superpowers) | 9 → 10 (`revisar-desenho`) | 5 agentes próprios (`sp-*`), `ask_user`, `[stages.on]`, `gate_allow_skip = false`, `reuse_session`, baseline + diff pós-testes |
| [`bmad/`](./bmad/README.md) | `entrega-adaptativa` | [bmad-code-org/BMAD-METHOD](https://github.com/bmad-code-org/BMAD-METHOD) (v7) | 7 → 11 (`descobrir`, `ux`, `arquitetura`, `retrospectiva`) | 8 agentes próprios (`bmad-*`), `ask_user`, `kind = "parallel"` (revisor cego com `isolated = true` + cobertura), `[stages.on]` por causa (`patch`/`bad_plan`/`intent_gap`/`defer`), `gate_allow_skip = false`, `reuse_session`, baseline + diff pós-testes |
| [`spec-kit/`](./spec-kit/README.md) | `spec-kit-devx` | [github/spec-kit](https://github.com/github/spec-kit) | 8 → 12 (`constitution`, `clarify`, `checklist`, `analysis`) | 7 agentes próprios (`sdd-*`), skill `sdd-implement`, `ask_user` (entrevistas e checklist), `[stages.on]` em `plan`/`analysis`/`convergence`, `gate_allow_skip = false`, `reuse_session`, baseline + diff pós-testes |
| [`software-factory/`](./software-factory/README.md) | `software-factory` | Playbook *"Como construir uma fábrica de software"* (Shubh Jain) | 11 → 12 (`fechar-circulo`) | 4 agentes próprios (`especificador-fabrica`, `construtor-fabrica`, `revisor-fabrica`, `curador-fabrica`), modo greenfield autorizado, `reuse_session`, guarda de limites (`checar-limites`), prova vermelho-antes/verde-depois no `BASE_HEAD` (`provar.mjs`), freio de erro repetido 2× em prova e revisão (`block`, exit code `2`), risco via `git show BASE_HEAD:...`, revisor `isolated = true` nota 1–5 + julgador determinístico, `card.md` com `gate_allow_skip = false` e `log.csv` pós-aprovação com `runId` e `cost` reais |
| [`egm/`](./egm/README.md) | `egm-design-review` | [google/elephant-goldfish-model](https://github.com/google/elephant-goldfish-model) | 10 → 12 (`lentes-brainstorm`, `relatorio-drift`) | 9 personas privadas `read_only`, 3 padrões de documento em `skills/`, 7 lentes opcionais de brainstorm, 5 estágios Goldfish todos com `isolated = true` (inclusive blocos `kind = "parallel"`), consolidação determinística com IDs `F-NNN` (`Intent Check` + Matriz), `resolver` com gate obrigatório + `julgar-resolucao` reconciliando cada ID |

## Instalação

### Direto do GitHub

```bash
devx workflow add github:lucasocosta/devx//examples/superpowers
devx workflow add github:lucasocosta/devx//examples/bmad
devx workflow add github:lucasocosta/devx//examples/spec-kit
devx workflow add github:lucasocosta/devx//examples/software-factory
devx workflow add github:lucasocosta/devx//examples/egm
```

### A partir de um clone local

```bash
devx workflow add ./examples/superpowers
devx workflow add ./examples/bmad
devx workflow add ./examples/spec-kit
devx workflow add ./examples/software-factory
devx workflow add ./examples/egm
```

## Uso após instalar

```bash
devx run "Sua tarefa" -w superpowers-devx
devx run "Sua tarefa" -w entrega-adaptativa
devx run "Sua tarefa" -w spec-kit-devx
devx run "Sua tarefa" -w software-factory --worktree
devx run "Sua tarefa" -w egm-design-review
```

Para habilitar etapas opcionais sem pré-gate interativo, use `--run-optional <etapa>` (ou decida no pré-gate na TUI). Para validar antes de rodar com LLM, use `devx doctor -w <id> --mock`.

## Permissões e custo

O Superpowers solicita o primeiro script em `aprovar-desenho` (`conferir-contrato.mjs`, também usado pelos hooks). BMAD e Spec Kit começam a executar scripts em `capturar-baseline` e usam, respectivamente, `checar-contrato.mjs` e `guard.mjs` nos hooks. O coletor `scripts/coletar-diff.mjs` registra a base e gera evidência após os testes. Scripts e hooks são resolvidos no pacote e executados no diretório de trabalho do projeto. O mock padrão simula essas ações.

Na execução real, revise o código antes de confirmar em `--permissions ask` (padrão). Para automatizar após auditoria, configure `mode = "rules"` em `[permissions]` de `~/.devx/config.toml` com `allow_scripts` restrito ou `trusted_workflows` para IDs integralmente confiáveis. Revise as regras após atualizar o pacote. A política local é ignorada. Escrita e shell exigem autorização própria. Com `-y` ou sem TTY, ações sem autorização prévia são recusadas. Gates obrigatórios continuam exigindo decisão humana.

Defina o orçamento conforme o projeto com `--max-credits` e `--max-calls` ou `[budget]` em `config.toml` (além dos limites `max_attempts` por etapa no manifesto). Cada flag substitui o limite correspondente.

## Execução em worktree Git

Na raiz limpa do repositório com HEAD válido, confira `.gitignore` e execute

```sh
devx doctor --worktree -w superpowers-devx
devx run "Descreva a mudança" -w superpowers-devx --worktree
```

Deixe a branch e os commits sob controle do devx. O motor registra checkpoints por etapa raiz. Nos gates, compare o diff da etapa com o acumulado. Revisar com reversão restaura apenas a etapa corrente ou todo o bloco `parallel`. Reverter a revisão preserva a implementação anterior e pode manter a memória de `reuse_session`. Em falha, a worktree fica disponível para `devx resume <runId>`. Confira arquivos e testes ao retomar.

**Antes de aplicar**, use `devx worktree list` e `devx worktree diff <runId>`. O filtro do coletor protege apenas o relatório. Os checkpoints usam `git add -A` e `apply` aplica o patch integral, inclusive arquivos rastreados e novos não ignorados como `.devx/specs/`. Evite segredos. Os arquivos novos já incluídos em checkpoints aparecem no patch do coletor. Os ainda não rastreados aparecem por nome. Se a baseline estiver inválida ou o Git mudar de disponibilidade, confira a origem e restaure a base correta antes de continuar.

Na conclusão, escolha `keep` (padrão com `-y`), `apply` ou `discard`. Se mantiver a worktree, use depois `devx worktree apply <runId>` para aplicar ou `devx worktree discard <runId>` para descartar. Sem `--worktree`, o coletor continua ativo e `--track-changes` oferece rastreamento experimental do SDK.
