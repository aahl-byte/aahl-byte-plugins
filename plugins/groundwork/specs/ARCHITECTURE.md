---
title: Architecture
summary: groundwork's three groups of mechanics (adopt, run, tune), the surfaces that reach them, and what a tuned repo holds.
intent: >
  Each mechanic exists because a later one needs it: tuning needs observations,
  observations need a gate and rules that record misses, and all of it needs the
  repo's own commands, which adoption finds. Keeping one engine behind every
  surface means a person, a hook and an agent get the same answer.
parent: null
children: [ADOPT.md, RUN.md, TUNE.md, INTERFACES.md]
sources:
  - .claude-plugin/plugin.json
  - config.schema.json
  - bin/**
tags: [architecture]
---
# Architecture

```
  ADOPT ───────────────▶ RUN ────────────────────▶ TUNE ──┐
  assess · init ·        isolation · gate ·          observe · convert ·
  install · doctor       rules + ratchet · doors     cleanup
         ▲                                                  │
         └─────────── new checks, tools, doors ─────────────┘
```

## One engine, several surfaces

```
 person ─────────────▶ CLI (bin/groundwork.mjs) ─┐
 session hooks ──────▶ CLI ──────────────────────┤
 git hooks ──────────▶ CLI ──────────────────────┼──▶ engine (lib/) ──▶ the repo's .groundwork/
 agent, no shell ────▶ MCP tools via agent-tools ┘
```

Agents never call the CLI. See INTERFACES.md.

## What a tuned repo holds

```
<repo>/
  .groundwork/config.json     the repo's commands and the parts it turns on (config.schema.json)
  .groundwork/rules/          the repo's own rules, each with the real violation it was built from
  .groundwork/baselines/      ratchet counts by fingerprint; only `groundwork ratchet` writes them
  .groundwork/observations/   misses collected for tuning (git-ignored)
  doors/flags.json            flags and their probing questions, when doors are on
  .githooks/pre-push          the gate, run where an agent cannot reach it
```

## What groundwork relies on

- **agent-tools** for typed access: roles, the no-shell launcher, and the missing-tool ledger.
- **env-map** for visibility of every part acting on a session.
- **todo** for parking a real decision on one item.

## Open

- **MCP hosting.** agent-tools loads tool files only from its own `servers/`. Either groundwork's
  `mcp/` files move there as a `groundwork` server, or agent-tools learns to load them from here.
- **One config or several.** `.claude/agent-tools.json`, `doors/config.json`,
  `cleanup/config.json` and `devpipe.config.json` overlap with `.groundwork/config.json`.
- **Generalize or re-derive.** `wt`, `check` and `guard` exist as scripts in inspection-app.
- **Workflow agents and tool lists.** Whether a Workflow agent can be held to MCP-only tools
  depends on the session that launches it having the role's servers.
