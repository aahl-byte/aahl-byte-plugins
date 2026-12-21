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
  engine -->|reads and writes| store["the project store<br/>~/.groundwork/&lt;project&gt;/"]
  engine -->|checks and changes| repo["the repo"]
```

Agents never call the CLI. See INTERFACES.md.

## Runner harnesses

A runner harness (RH) is a TypeScript file, named `*.rh.ts`, that runs one round of multi-step work.
A person, a schedule or a count starts it; no AI decides which RH runs next. Code runs every git
step, and each AI step is a fresh headless Claude session with no shell, returning JSON that code
checks against a schema. groundwork has two, `rh/tune.rh.ts` and `rh/cleanup.rh.ts`.

Each harness is an async function that calls its jobs in order, one job per file under `jobs/`.
A job is a plain function: it takes `rh` and its inputs as arguments and returns a value. The
harness keeps each value in a variable, passes it to the next job, and decides with plain `if`
statements when an item ends.

Each job's value goes into the round's cache, which `rh.loadCache` reads from `<round>/cache.json`
and `rh.saveCache` writes back. A job runs only when the cache has no value for it, so a rerun of a
round with `--round <round>` picks up where it stopped:

```ts
const cache = rh.loadCache<CleanupCache>({ items: {} });
cache.report ??= await makeReport(rh, { checkout });
rh.saveCache(cache);
cache.triage ??= await triageReport(rh, { report: cache.report, checkout, base });
rh.saveCache(cache);
```

This is cleanup's loop over its plan:

```ts
for (const entry of pickIds(cache.plan, only)) {
  const done = cache.items[entry.id];
  const finished = done && done.outcome !== "error";
  const shipped = done?.pr;
  if (finished || shipped) continue;

  const log = line(entry);
  await rh.inWorktree(`cleanup-${entry.id}`, log, async (wt) => {
    log.clean = await clean(rh, { entry, worktree: wt.path, base });
    if (!log.clean.answer) return { outcome: "clean-failed", keep: true };
    log.gate = await runGate(rh, { worktree: wt.path, base });
    if (!log.gate.pass) return { outcome: "gate-failed", keep: true };
    // describe, ship, evaluate, then merge on PASS
  });

  cache.items[entry.id] = log;
  rh.saveCache(cache);
}
```

`log` is the item's line in `runs.jsonl`, typed as `CleanupLine`. The harness fills it as the item
runs, and the round reads it back afterwards: `summary.md` builds its outcome table from the logs,
a person reads one to see why an item failed, and cleanup hands them to `observeFindings`.

`rh` holds what every job shares: `io`, the config, the round's records, the cache calls, and two
calls from `lib/harness/`.

| Call | Does |
|---|---|
| `rh.inWorktree(stem, log, fn)` | runs one item in a fresh worktree, adds the worktree, the `outcome` the item returned and the finish time to `log`, and appends it to `runs.jsonl` however the item ends. The worktree is removed unless the item ends with `keep: true` or throws |
| `rh.session(meta, spec)` | runs one headless session from the job's brief, on the settings in its `meta`, which the config's `sessions["<job id>"]` overrides. With `accept`, a rejected answer gets one fresh session told why |

A job's file also declares an `export const meta` literal, which env-map reads without running it:
its `id` and `why`, its side effects as `kind:target`, and for a session its brief and settings.
The effect kinds are `git`, `gh`, `worktree`, `runs`, `writes` and `appends`, e.g. `gh:pr-create`
or `appends:<store>/observations/cleanup.jsonl`. A session that edits files or runs its role's
tools declares `writes:<worktree>` and `runs:role tools in <worktree>`. `jobs/shared/` holds the
gate and ship, which both harnesses call.

## Where a tuned repo's settings and records live

groundwork keeps a repo's config, rules and records outside the repo, in one project store that
every checkout and worktree of the repo shares. The store is `~/.groundwork/<project>/`
(`GROUNDWORK_DATA` moves the root), and `<project>` is the key of the repo's linked todo store, the
folder `todo link` made at `~/.todo/projects/<project>/`. devpipe names a project the same way. A
repo whose `.TODO` is not a link is refused with the fix, `todo link`. `lib/store.ts` resolves it.

```
~/.groundwork/<project>/
  config.jsonc     the repo's commands and the parts it turns on (schemas/config.schema.json)
  rules/           the repo's rules in category files, each with the real violation it was built from
  baselines/       ratchet counts by fingerprint; only `groundwork ratchet` writes them
  observations/    misses collected for tuning, one file per source
  rounds/          each tune and cleanup round's records
  timings/         each suite run's record and timeline
  sections/        proposed scenarios and instructions, the owner's verdicts on them, notes and questions
  cache/           counts the ratchet took at past commits
```

The guard refuses every edit inside the store from a role session, with or without a guard section, so
only a person's own sessions and groundwork's code change it. The repo itself keeps only what its code or tools load:

```
<repo>/
  .claude/worktrees/          each agent's worktree, made by groundwork wt
  .claude/settings.json       the WorktreeCreate and WorktreeRemove hooks, when groundwork wt makes worktrees
  .groundwork/timing/         the span helper and timeline reporters the repo's test configs import
  .groundwork/cache/builds/   the shared build, one per source fingerprint (git-ignored), kept where it finds node_modules
  doors/flags.json            flags and their probing questions, when doors are on
  .githooks/pre-push          the gate, run where an agent cannot reach it
```

## What groundwork relies on

- **agent-tools** for typed access: roles, the no-shell launcher, and the missing-tool ledger.
- **env-map** for visibility of every part acting on a session.
- **todo** for parking a real decision on one item, and for the project key that names the store.
- **Node 22.18 or later**, which runs the TypeScript in `lib/`, `jobs/` and `rh/` directly. `npm test`
  type-checks it with `tsc` before the tests run.

## Open

- **One config or several.** `doors/config.json` and `cleanup/config.json` still sit in the repo
  beside the store's config. `.claude/agent-tools.json` belongs to agent-tools, and devpipe keeps
  its own config in `~/.devpipe/<project>/config/`.
- **Tools and roles from a consumer.** agent-tools loads tools and roles only from its own folders, so
  a product built on groundwork, such as devpipe, has no place to register its own.
