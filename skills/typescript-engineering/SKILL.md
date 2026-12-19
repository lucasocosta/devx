---
name: typescript-engineering
description: Boas práticas de engenharia para projetos TypeScript/Node.js (tipagem estrita, modularidade, validação de entradas e portabilidade).
tags: [typescript, nodejs, implementation]
---

# Skill de Engenharia TypeScript

Use esta skill quando o projeto alvo adotar TypeScript/Node.js:
- Respeite a configuração de módulo e compilação do repositório (`strict`, ESM ou CommonJS conforme `package.json`/`tsconfig.json`), preferindo tipagem estrita (`strict: true`, `noUncheckedIndexedAccess: true`) em projetos novos.
- Use `node:path` (`path.join`, `path.resolve`) em vez de `/` ou `\` fixos para compatibilidade entre Windows e POSIX.
- Mantenha módulos coesos com injeção de dependência nas fronteiras de I/O (rede, sistema de arquivos, relógio, integrações externas) para facilitar testes determinísticos.
- Valide entradas externas (argumentos de CLI, configurações e payloads de API) retornando mensagens de erro claras e acionáveis.
- Documente e resuma as alterações sempre em português do Brasil (PT-BR).
