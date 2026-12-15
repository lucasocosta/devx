---
name: automated-testing
description: Fast, deterministic Vitest test authoring using fakes, contract tests, cassette replays, and ink-testing-library.
tags: [testing, vitest, quality]
---

# Automated Testing Skill

- Keep the default test suite under a few seconds and 100% deterministic (zero live LLM/network calls).
- Test behavior through public contracts: TOML schema validation, lazy loading invariants, workflow state transitions, and Ink TUI interactions.
- Use scripted `MockAgentRuntime` for multi-stage loops (reject/revise, test-fail -> dev-fix) and `RecordReplayRuntime` for replaying captured SDK traces.
- Gate live SDK smoke tests behind an explicit opt-in flag (`DEVX_LIVE_TESTS=1`).
