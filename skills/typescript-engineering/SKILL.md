---
name: typescript-engineering
description: Boas práticas de engenharia em Node.js 22+ com TypeScript estrito ESM, abstrações modulares e manipulação multiplataforma de caminhos.
tags: [typescript, nodejs, implementation]
---

# Skill de Engenharia TypeScript

- Mire em Node.js 22+ com TypeScript estrito (`strict: true`, `noUncheckedIndexedAccess: true`) e ESM (imports relativos com extensão `.js`).
- Use `node:path` (`path.join`, `path.resolve`) em vez de `/` ou `\` fixos para que o código funcione igualmente no Windows e no Linux.
- Mantenha módulos coesos com injeção de dependência nas fronteiras de I/O (runtime de LLM, sandbox de arquivos, integrações externas).
- Valide configurações externas (TOML, flags de CLI, payloads de API) com schemas Zod e retorne mensagens de erro acionáveis.
- Documente e resuma as alterações sempre em português do Brasil (PT-BR).
