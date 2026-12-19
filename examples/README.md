# Exemplos de Workflows Instaláveis

Esta pasta reúne workflows completos e auto-contidos gerados com a skill [`devx-workflow-authoring`](../skills/devx-workflow-authoring/SKILL.md), servindo tanto para uso prático quanto como referência de conversão de metodologias externas para o `devx`.

Eles **não** são workflows built-in (não alteram o catálogo padrão até serem instalados explicitamente) e podem ser instalados direto do GitHub ou de uma cópia local.

| Exemplo | ID do workflow | Origem adaptada | Etapas (padrão → com opcionais) | Hook determinístico |
| --- | --- | --- | --- | --- |
| [`superpowers/`](./superpowers/README.md) | `superpowers-devx` | [obra/superpowers](https://github.com/obra/superpowers) | 6 → 7 (`revisar-desenho`) | `scripts/conferir-contrato.mjs` |
| [`bmad/`](./bmad/README.md) | `entrega-adaptativa` | [bmad-code-org/BMAD-METHOD](https://github.com/bmad-code-org/BMAD-METHOD) (v7) | 4 → 8 (`descobrir`, `ux`, `arquitetura`, `retrospectiva`) | `scripts/checar-contrato.mjs` |
| [`spec-kit/`](./spec-kit/README.md) | `spec-kit-devx` | [github/spec-kit](https://github.com/github/spec-kit) | 6 → 10 (`constitution`, `clarify`, `checklist`, `analysis`) | `scripts/guard.mjs` |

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
