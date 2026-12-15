---
name: typescript-engineering
description: Node.js 22+ strict TypeScript ESM engineering practices, modular abstractions, and cross-platform path handling.
tags: [typescript, nodejs, implementation]
---

# TypeScript Engineering Skill

- Target Node.js 22+ with strict TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`) and ESM (`.js` relative imports).
- Use `node:path` (`path.join`, `path.resolve`) rather than hardcoded `/` or `\` so code runs identically on Windows and Linux.
- Keep modules cohesive with dependency injection at I/O boundaries (LLM runtime, filesystem sandbox, external integrations).
- Validate external configuration (TOML, CLI flags, API payloads) with Zod schemas and return actionable error messages.
