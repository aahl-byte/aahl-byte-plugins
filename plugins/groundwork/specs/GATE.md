---
title: Gate
summary: One command that judges a change, run where the agent cannot skip it.
intent: >
  Proof has to come from the environment. One gate, run on Stop, on SubagentStop
  and before a push, judges every change the same way and names the fix for each
  failure.
parent: RUN.md
children: []
sources:
  - lib/gate/**
  - hooks/**
  - templates/githooks/**
tags: [gate]
---
# Gate

- `groundwork check` runs the configured steps on the changed files: repo rules, the ratchet,
  typecheck, lint, related tests and doors. Every failure names its fix.
- `--hook` blocks a session from stopping while the gate fails, up to `gate.hookBlocks` times.
- The pre-push hook runs the whole-repo gate.
- Each failure is appended to `.groundwork/observations/` for tuning.
