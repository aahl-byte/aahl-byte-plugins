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

A runner harness (RH) is a Node script, named `*.rh.mjs`, that runs one round of multi-step work.
A person, a schedule or a count starts it; no AI decides which RH runs next. Code runs every git
step, and each AI step is a fresh headless Claude session with no shell, returning JSON that code
checks against a schema. groundwork has two, `rh/tune.rh.mjs` and `rh/cleanup.rh.mjs`.

Each harness is a short composition of jobs, one job per file under `jobs/`. This is cleanup:

```js
stage("survey", [checkout, report, triage, plan]),
stage("clean", each("plan", { as: "entry", worktree: "cleanup", line, done: "merged", gives: "outcomes" },
  [clean, gate, describe, ship, evaluate, merge])),
stage("learn", [observeFindings]),
```

A job's file declares what it owns in an `export const meta` literal, which env-map reads without
running it:

- **`needs`**: the data it receives, either a value an earlier job gave or a param. The harness's
  `prepare` computes the params from the command line and the config: `repo`, `round`, `base`,
  `prBase` and `only`. A job is handed only what it names here.
- **`gives`**: the one value it owns.
- **`effects`**: the side effects it causes, as `kind:target`. The kinds are `git`, `gh`,
  `worktree`, `runs`, `writes` and `appends`, e.g. `gh:pr-create` or
  `appends:.groundwork/observations/cleanup.jsonl`. A session that edits files or runs its role's
  tools declares that too, as `writes:<worktree>` and `runs:role tools in <worktree>`.
- **`brief` and `session`**, on a session job: the brief it starts from and its default settings,
  which the config's `sessions["<job id>"]` overrides.

A harness whose job needs something nothing supplies fails when it loads, before any session
starts. `lib/harness/` composes jobs with four shapes, and `lib/harness.mjs` exports them:

| Shape | Does |
|---|---|
| `stage(name, steps)` | runs steps in order; a job can `defer` a cleanup to the stage's end, as cleanup's checkout does |
| `each(key, opts, steps)` | runs steps once per item, each in a fresh worktree, and writes one `runs.jsonl` line per item |
| `retry(n, steps)` | reruns the group when its last job stops, handing that failure to the group as `failure` |
| `stop(outcome, { keep })` | ends an item's pipeline, or the round at the top level; `keep` keeps the worktree to look at |

Each top-level job's value is saved as `<round>/<gives>.json`. `--from <job>` reruns a round from
that job on those records, and `--until <job>` stops after it. `describeHarness` returns the whole
composition as data. `jobs/shared/` holds the gate and ship, which both harnesses use.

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
