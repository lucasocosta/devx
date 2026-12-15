---
name: repo-analysis
description: Systematic repository exploration, dependency mapping, and context gathering before proposing changes.
tags: [analysis, discovery, planning]
allowed-tools: [view, grep, glob]
---

# Repository Analysis Skill

1. Inspect repository structure, package manifests, TypeScript config, and existing tests.
2. Trace call sites and interfaces touching the requested behavior before proposing edits.
3. Identify platform assumptions (Windows path separators, Node 22+ ESM conventions) and existing conventions.
4. Keep analysis evidence-based: reference concrete file paths and symbols.
