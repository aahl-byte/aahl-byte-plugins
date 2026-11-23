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
  - schemas/**
  - bin/**
tags: [architecture]
---
# Architecture

```mermaid
flowchart LR
  adopt["Adopt<br/>assess · init · install · doctor"] --> run["Run<br/>isolation · gate · rules + ratchet · doors"]
  run -->|misses| tune["Tune<br/>observe · convert · cleanup"]
  tune -->|new checks, tools, doors| run
```

## One engine, several surfaces

```mermaid
flowchart LR
  person[person] --> cli["CLI<br/>bin/groundwork.mjs"]
  hooks[session hooks] --> cli
  git[git hooks] --> cli
  agent["agent, no shell"] --> mcp["MCP tools<br/>via agent-tools"]
  cli --> engine["engine<br/>lib/"]
  mcp --> engine
  engine -->|reads and writes| repo["the repo's .groundwork/"]
```

Agents never call the CLI. See INTERFACES.md.

## Runner harnesses

A runner harness (RH) is a Node script, named `*.rh.mjs`, that runs a multi-step job. Code runs
every step and every git command, and each AI step is a fresh headless Claude session started from
a brief, on an agent-tools role with no shell, returning JSON the harness checks against a schema.
No AI decides which RH runs next: a person, a schedule or a count starts each one. groundwork has
two, `rh/tune.rh.mjs` and `rh/cleanup.rh.mjs`, sharing `lib/sessions.mjs`.

## What a tuned repo holds

```
<repo>/
  .groundwork/config.jsonc    the repo's commands and the parts it turns on (schemas/config.schema.json)
  .groundwork/rules/          the repo's own rules in category files, each with the real violation it was built from
  .groundwork/baselines/      ratchet counts by fingerprint; only `groundwork ratchet` writes them
  .groundwork/observations/   misses collected for tuning, one file per source (git-ignored)
  .groundwork/rounds/         each tune and cleanup round's records (git-ignored)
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
  `cleanup/config.json` and `devpipe.config.json` overlap with `.groundwork/config.jsonc`.
- **Generalize or re-derive.** `wt`, `check` and `guard` exist as scripts in inspection-app.
