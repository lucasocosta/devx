---
name: security-audit
description: Security review focused on least-privilege tool allowlists, permission boundaries, secret hygiene, and sandbox isolation.
tags: [security, audit, sandbox]
allowed-tools: [view, grep, glob]
---

# Security Audit Skill

Inspect changes for:
- Least-privilege tool access per agent and explicit human approval gates before risky actions.
- Path traversal or unsafe shell command construction (especially across Windows/POSIX boundaries).
- Secret leakage in logs, cassettes, or telemetry events.
- Readiness for container/Kubernetes sandbox isolation without host-filesystem assumptions.
