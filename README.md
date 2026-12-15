# devx

CLI/TUI orchestration harness for AI-assisted software development using **Node.js 22+**, **TypeScript**, **Ink + React**, **Microsoft Copilot SDK 2.0** (`@microsoft/copilot-sdk`), and **TOML workflows** with on-demand loading of agents and skills.

## Highlights

- **TOML Workflows** (`workflows/*.toml` and project overrides in `.devx/workflows/*.toml`):
  - `quick-fix.toml` (`simple`)
  - `feature.toml` (`standard` — plan + HITL approval -> implement -> test <-> fix -> review + HITL approval)
  - `architecture.toml` (`complex` — deep design + subagents + security audit + critical approval gates)
- **Adaptive Routing**: Automatically classifies task complexity (`simple` | `standard` | `complex`) and selects the matching TOML workflow (or accepts `--workflow <id>`).
- **Strict On-Demand Loading (Agents & Skills)**:
  - `AgentRegistry` (`agents/*.toml`) and `SkillRegistry` (`skills/<id>/SKILL.md`) discover IDs without reading full files eagerly.
  - Each stage loads **only** the agents and skills declared for that stage.
  - Optional skills stay unloaded and are exposed via Microsoft Copilot SDK 2.0's `SkillProvider` (`listSkills` + lazy `readSkill`), loading only when invoked at runtime and isolating out-of-scope skills.
- **Human-in-the-Loop TUI (Ink + React)**: Live stage pipeline, on-demand loaded resources, streaming conversations/tool calls, `[a]` Approve / `[r]` Revise with feedback / `[s]` Skip / `[q]` Abort gates, and `[i]` mid-run developer interventions.
- **Extensible Architecture**: Ready for isolated Kubernetes sandboxes (`src/sandbox/kubernetes-sandbox.ts`) and GitLab/Jira integrations (`src/integrations/provider.ts`).

## Usage

```bash
# Validate all TOML workflows and cross-references (lazy, zero body reads)
npm run dev -- validate

# List discovered workflows, agents, and skills
npm run dev -- list

# Run interactively in TUI with Copilot SDK 2.0
npm run dev -- run "Add CSV export feature to reports"

# Fast local preview / demo without LLM calls
npm run dev -- run "Add CSV export feature to reports" --mock

# Headless CI/scripting mode
npm run dev -- run "Fix typo in README" --mock --headless --auto-approve

# Record a real Copilot SDK run to a cassette and replay it offline in ms
npm run dev -- run "Fix typo in README" --record .devx/cassettes/quick-fix.json
npm run dev -- run "Fix typo in README" --replay .devx/cassettes/quick-fix.json
```

## Fast Automated Testing Strategy (4 Tiers, < 2s default)

Run everything automatically with zero manual approval clicking:

```bash
npm test          # Tiers 1-3: Unit + Engine/Mock + Record/Replay + Ink TUI (~1.8s)
npm run typecheck # Strict TypeScript verification
npm run test:live # Tier 4 (opt-in): Live Microsoft Copilot SDK 2.0 smoke test
```

1. **Unit & Contract Tests (`tests/unit/`)**: TOML schemas, cross-reference checks, strict lazy-loading invariants (`diskReadCount === 0` before stage run), adaptive routing, and Copilot SDK 2.0 `CreateSessionOptions` + event translation contract tests.
2. **Engine & Cassette Integration Tests (`tests/integration/`)**: Deterministic multi-stage orchestration (`plan -> revise -> approve -> implement -> test fail -> dev fix -> pass -> review`), mid-run interventions, abort isolation, and offline Record & Replay cassettes.
3. **Interactive Ink TUI Tests (`tests/tui/`)**: Renders the real React+Ink TUI in memory via `ink-testing-library` and drives real keypresses (`r`, feedback text, `Enter`, `a`) to validate UI + HITL gates automatically.
4. **Opt-in Live Smoke Test (`tests/live/`)**: Runs against real `@microsoft/copilot-sdk` 2.0 only when `DEVX_LIVE_TESTS=1` (`npm run test:live`).
