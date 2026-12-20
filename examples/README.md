# Exemplos de Workflows Instaláveis

Esta pasta reúne workflows completos e auto-contidos gerados com a skill [`devx-workflow-authoring`](../skills/devx-workflow-authoring/SKILL.md), servindo tanto para uso prático quanto como referência de conversão de metodologias externas para o `devx`.

Eles **não** são workflows built-in (não alteram o catálogo padrão até serem instalados explicitamente) e podem ser instalados direto do GitHub ou de uma cópia local.

| Exemplo | ID do workflow | Origem adaptada | Etapas raiz (padrão → com opcionais) | Recursos modernos do motor usados |
| --- | --- | --- | --- | --- |
| [`superpowers/`](./superpowers/README.md) | `superpowers-devx` | [obra/superpowers](https://github.com/obra/superpowers) | 9 → 10 (`revisar-desenho`) | `ask_user`, `[stages.on]`, `gate_allow_skip = false`, `reuse_session`, baseline + diff pós-testes |
| [`bmad/`](./bmad/README.md) | `entrega-adaptativa` | [bmad-code-org/BMAD-METHOD](https://github.com/bmad-code-org/BMAD-METHOD) (v7) | 7 → 11 (`descobrir`, `ux`, `arquitetura`, `retrospectiva`) | `ask_user`, `kind = "parallel"` (revisor cego + cobertura), `[stages.on]` por causa (`patch`/`bad_plan`/`intent_gap`/`defer`), `gate_allow_skip = false`, `reuse_session`, baseline + diff pós-testes |
| [`spec-kit/`](./spec-kit/README.md) | `spec-kit-devx` | [github/spec-kit](https://github.com/github/spec-kit) | 8 → 12 (`constitution`, `clarify`, `checklist`, `analysis`) | `ask_user` (entrevistas e checklist), `[stages.on]` em `plan`/`analysis`/`convergence`, `gate_allow_skip = false`, `reuse_session`, baseline + diff pós-testes |

## Instalação

### Direto do GitHub

```bash
devx workflow add github:lucasocosta/devx//examples/superpowers
devx workflow add github:lucasocosta/devx//examples/bmad
devx workflow add github:lucasocosta/devx//examples/spec-kit
```

### A partir de um clone local

```bash
devx workflow add ./examples/superpowers
devx workflow add ./examples/bmad
devx workflow add ./examples/spec-kit
```

## Uso após instalar

```bash
devx run "Sua tarefa" -w superpowers-devx
devx run "Sua tarefa" -w entrega-adaptativa
devx run "Sua tarefa" -w spec-kit-devx
```

Para habilitar etapas opcionais sem pré-gate interativo, use `--run-optional <etapa>` (ou decida no pré-gate na TUI). Para validar antes de rodar com LLM, use `devx doctor -w <id> --mock`.
