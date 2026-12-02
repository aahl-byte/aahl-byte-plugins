---
title: Fleet
summary: A tune round across every repo a pipeline runs on, which names each mistake class's owner and fixes the pipeline's own flaws once, in the pipeline.
intent: >
  Tune fixes each class in the repo it was seen in. A flaw in the pipeline, such
  as a misleading brief, then gets patched as a rule in every repo while the flaw
  stays. The fleet round reads all the repos' misses together, so a class seen in
  several repos, or traced to one brief or tool, goes to the pipeline or to
  groundwork and agent-tools, and only what one repo owns stays with that repo.
parent: TUNE.md
children: []
sources:
  - rh/fleet.rh.ts
  - jobs/fleet/**
  - lib/fleet/**
  - briefs/fleet-classify.md
tags: [tune, fleet]
---
# Fleet

`groundwork fleet tune [--round <round>] [--classes <id,...>]` runs one fleet round. It keeps its config,
its own misses and its rounds in the fleet store, `~/.groundwork/fleet/`.

```mermaid
flowchart LR
  registry[pipeline's registry] --> stores[each project's observations]
  own[fleet observations] --> classify
  stores --> classify[classify: class + owner]
  classify -->|repo| repoTune[that repo's own tune]
  classify -->|devpipe| build[build, gate, review, merge in the pipeline's repo]
  classify -->|groundwork| todo[todo in groundwork's repo]
```

## The round

| Job | Done by | Returns |
|---|---|---|
| `jobs/fleet/projects.ts` | the `projects` command in the fleet config | the registry: `{"projects": [{"key", "checkout"}]}`, each key a groundwork store |
| `jobs/fleet/collect.ts` | code | the misses within `observe.sinceDays` in each project's store and the fleet store's `observations/`, keyed `<project>:<key>` and tagged with `project`; left out are misses the project's own tune shipped a fix for, and misses an earlier fleet class routed |
| `jobs/fleet/classify.ts` | a read-only session from `briefs/fleet-classify.md`, in the pipeline's repo with each checkout readable; Fable at high effort unless `sessions["fleet.classify"]` says otherwise | tune's classes, each with an `owner` and the `site` its misses share |
| `jobs/tune/class.ts` | tune's per-class job, for a `devpipe` class | the change built, proven, gated, shipped, reviewed as kind `fleet.devpipe` and merged as `review.modes` says |
| `jobs/fleet/file-todo.ts` | `todo add` in `groundwork.repo` | a `suggestion` todo holding the class, its fix and every miss |

A `repo` class ends `left-to-repo`: the repo's own `groundwork tune` builds it. A resumed round skips a
class that is settled, as tune does.

## The owner rule

The classify session names each class's owner, and code checks the answer against the misses. An answer
that breaks a check gets one fresh session, told why.

| Owner | Means | Must hold |
|---|---|---|
| `repo` | the cause is in one repo's code, conventions or rules | every miss is from one project, and none from the fleet store |
| `devpipe` | the pipeline caused it: a brief, a stage's order, a skipped check | `site` is a brief path or `stage/agent`, and every miss with a `ref.origin` (at least one) came from it |
| `groundwork` | a groundwork gate step or rule, or an agent-tools tool, caused it | `site` is the tool, gate step or rule every miss names |

## Claims

A `devpipe` class whose change is open or merged, and a `groundwork` class whose todo was filed, claim
their misses. Each repo's own tune leaves claimed misses out (`claimedByFleet` in `lib/fleet/store.ts`,
read from `rounds/fleet/runs.jsonl`), so no class is fixed both per repo and once in the pipeline.

## The fleet config

`~/.groundwork/fleet/config.jsonc` is a `FleetConfig` (`lib/fleet/types.ts`):

| Key | Holds |
|---|---|
| `projects` | the argv that prints the registry |
| `devpipe.repo`, `devpipe.base` | the pipeline's repo and the branch its changes go into |
| `devpipe.ship` | `local` for a repo with no remote: the change is committed to a branch, reviewed against the local base and merged with `git merge --no-ff` in the main checkout; `github` opens a PR |
| `devpipe.gate`, `devpipe.gateTimeoutMin` | the gate's argv, run in the class's worktree, until the pipeline's repo has a groundwork store; then its own config's gate and worktrees apply |
| `groundwork.repo` | the repo whose `.TODO` takes groundwork classes |
| `observe`, `review`, `sessions` | as in a project config; review kind `fleet.devpipe` |

Without a groundwork store, the pipeline's repo gets git worktrees under the fleet store's `worktrees/`,
and a class there stages and holds no rules. Deploying a merged change to the pipeline's running install
is the pipeline's job.

## What the pipeline provides

- The registry command.
- `DEVPIPE_PROJECT`, `DEVPIPE_STAGE`, `DEVPIPE_AGENT` and `DEVPIPE_BRIEF` on every session it starts, which
  the gate and agent-tools copy into each miss's `ref.origin` (specs/OBSERVE.md); and `ref.origin` on the
  misses it writes itself.
- Its run audits' findings that belong to no repo, in the fleet store's `observations/audits.jsonl`, one
  observation per line (`schemas/observation.schema.json`) with `source: "audits"`. A finding seen in several
  sessions is one line with `occurrences` and `sessions`, and counts that many times toward a class.
