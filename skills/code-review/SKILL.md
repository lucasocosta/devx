---
name: code-review
description: Structured code review checklist focusing on correctness, edge cases, typing safety, and test coverage.
tags: [review, quality]
allowed-tools: [view, grep, glob]
---

# Code Review Skill

Evaluate the change against:
1. **Correctness**: Does the implementation satisfy every requirement in the approved plan?
2. **Edge cases**: Error paths, missing files, invalid TOML, retries/abort handling, cross-platform paths.
3. **Modularity**: Are SDK, sandbox, UI, and orchestration concerns cleanly decoupled?
4. **Tests**: Do automated tests prove the new behavior without slowing down CI or requiring manual clicks?
