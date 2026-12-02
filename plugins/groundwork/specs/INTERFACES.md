---
title: Interfaces
summary: How people, hooks, git hooks and agents reach the engine - the CLI's conventions, the MCP tools, and the session hooks.
intent: >
  A person, a hook and an agent should get the same answer from the same engine.
  The CLI serves people and hooks; agents have no shell, so they reach a chosen
  subset through typed MCP tools whose limits live in code.
parent: ARCHITECTURE.md
children: []
sources:
  - bin/**
  - lib/harness/**
  - ../agent-tools/servers/plugin-scripts/groundwork-*.mjs
  - hooks/**
tags: [cli, mcp, hooks]
---
# Interfaces

## CLI

- `--help` at every level is the manual.
- A refusal names the fix. Exit 0 ok, 1 refused or failed, 2 bad arguments.
- Results go to stdout, counts and progress to stderr; read commands take `--json`.
- Every command reads the config from the project store (ARCHITECTURE.md). Where the store has no
  `config.jsonc`, every plugin hook exits 0 and every other command says to run `/groundwork:adopt`.
  A repo whose `.TODO` is not a todo link has no project, and is refused with `todo link`.

## Runner harnesses

`groundwork tune` and `groundwork cleanup` each run one round of their harness, and
`groundwork review <pr>... [--kind <kind>]` reviews open PRs (specs/REVIEW.md), and `groundwork fleet tune`
runs a round across every repo a pipeline runs on (specs/FLEET.md). All take the same flags:

| Flag | Does |
|---|---|
| `--repo`, `--out`, `--base` | which repo, where its records go (the store's `rounds/<harness>/` by default), the ref it builds on |
| `--round <round>` | the round's name; an existing round resumes, skipping every job and item its `cache.json` holds |
| `--classes`, `--items`, `--prs` | narrows tune or cleanup to these ids, or adds PRs to review |
| `--keep` | keeps every worktree |

## The gate's report

`groundwork check --json` prints one object, and the Stop hook, the pre-push hook and runner harnesses
branch on it. `examples/output/check.json` is a sample.

| Field | Holds |
|---|---|
| `version` | 1; it rises only when a field changes meaning or goes away, never for an added field |
| `ok` | true only when every step is |
| `base`, `baseSha` | the ref the change is measured from, and the commit it resolved to (the merge base with HEAD) |
| `head`, `dirty` | the commit judged, and whether the working tree held uncommitted changes; a pass holds for `head` only when `dirty` is false |
| `files` | the files the change adds or modifies |
| `steps[]` | each step in the configured order: `step`, `ok`, `ms`, `skipped` (why a step with nothing to read passed), `failures` |
| `failures[]` | `rule` (a rule id, or the step's name for a repo command), `file` and `line` when known, `message`, and `fix` |

The command exits 0 when `ok`, 1 when not, and 2 for bad arguments. A step that cannot run, such as a
missing command or a timeout, is a failed step with its fix, never a crash.

## For products built on groundwork

A product that runs its own rounds, such as devpipe, imports the runner-harness engine and keeps to
these exports; each changes only with a note in this section.

| Export | From | Gives |
|---|---|---|
| `runHarness(def, opts, io?)`, `harnessCli(def, argv)` | `lib/harness/run.ts`, `lib/harness/cli.ts` | one round of a `Harness`, with the flags above |
| `realIo()` | `lib/harness/run.ts` | the `Io` a round runs on: programs and sessions killed by process group on timeout; wrap it to observe or change `io.session` |
| `Harness`, `Rh`, `RunLine`, `Ended`, `JobMeta`, `Verdict` | `lib/types.ts` | the shapes a harness, its jobs and their sessions use |
| `rh.inWorktree`, `rh.session`, `rh.loadCache`, `rh.saveCache` | the `rh` a round is given | an item in a fresh worktree, a schema-checked session with one retry, and the round's cache |
| `AskSpec.addDirs`, `AskSpec.accept` | `lib/types.ts` | folders a session may use beside its cwd and the round folder; an `accept` that may be async, so a check that runs a program goes through `io` and its timeouts |
| `Asked.session`, `Asked.attempts` | `lib/types.ts` | the session that gave the answer and every session the ask ran, each a `SessionSummary` with its cost, time, token `usage` and `log` path |
| `rh.inNamedWorktree(name, log, fn)` | the `rh` a round is given | an item in the worktree called `name`, made when missing and never removed, so a later round or stage resumes it; `wt gc` collects it once merged or idle |
| `Harness.background` | `lib/types.ts` | marks a harness as background work: it runs with `GROUNDWORK_POLITE=1`, so every exclusive lock beneath it yields to other work; leave it off for ticket work that must keep its priority |
| `Harness.briefs` | `lib/types.ts` | a folder of the harness's own briefs; a session's `meta.brief` is looked up there first, then in groundwork's `briefs/` |
| `runCheck`, `CheckReport`, `CHECK_VERSION` | `lib/gate/check.ts` | the gate in process, with the report above |
| `projectKey`, `projectDir`, `storePath` | `lib/store.ts` | the project store |
| `readConfig(checkout)`, `parseJsonc(text)` | `lib/config.ts` | the project's config from the store, and the JSONC reader it uses; `consumers.<tool>` is each product's own section, which groundwork keeps through `init --redetect` and never reads |
| `harness`, `OptimizeParams` / `OptimizeReport` | `rh/optimize.rh.ts` / `lib/optimize/types.ts` | the test optimizer as a harness to run with `runHarness`, and its report; specs/OPTIMIZE.md |
| `harness`, `ReviewLine` / `reviewMode(cfg, kind)` | `rh/review.rh.ts` / `jobs/shared/review.ts` | the reviewer as a harness for PRs a product opened, and the mode `review.modes` gives a kind; specs/REVIEW.md |
| `FleetConfig`, `FleetLine`, `claimedByFleet`, `fleetDir` | `lib/fleet/types.ts`, `lib/fleet/store.ts` | the fleet store's config and run lines, and the misses a fleet class claimed; specs/FLEET.md |
| `specOwners(checkout, cfg, files, { ref? })` | `lib/gate/steps/spec-owner.ts` | each file a spec could own, mapped to its most specific owning specs, read at `ref` or in the working tree; honours `gate.specOwner.specs` and `gate.specOwner.exclude`, as the gate's specOwner step does |
| `Origin`, `originFromEnv(env)` | `lib/tune/types.ts`, `lib/observe/ledger.ts` | a miss's pipeline origin, from the DEVPIPE_* variables |
| `lease(checkout, db, ownerPid, options)`, `release`, `Lease` | `lib/tests/db.ts` | a database clone; `tests lease db --json` prints the same `Lease`: `identity`, `env`, `url` and `expiresAt` when the pool gives them, and every pool field in `fields` |

## MCP tools for agents

Each tool is a file in agent-tools' `plugin-scripts` server that runs groundwork's code. A tool whose
command prints a JSON verdict returns it as a result even when the command exits 1, so a failed proof or
an over-baseline ratchet reaches the agent as an answer, not an error.

| Tool | Gives an agent |
|---|---|
| Groundwork_RulesList | each rule with its enforcer |
| Groundwork_RuleProve | a rule run against its fixtures |
| Groundwork_RatchetStatus | current counts against the baseline, read-only |
| Groundwork_DoorsCheck | flag findings with authorities and probing questions |
| Groundwork_Observations | the observation ledger, read-only |
| Groundwork_CleanupReport | the cleanup report for its worktree |

The gate reaches agents through agent-tools' existing `Check` tool, configured to run
`groundwork check`. No tool writes a baseline, a rule's fixture verdict or the guard list.

## Session hooks

| Event | Runs |
|---|---|
| SessionStart | `wt gc` in the background |
| PreToolUse (Bash) | the Bash guard |
| PreToolUse (Edit, Write) | the guard on the project store and enforcement files |
| Stop, SubagentStop | `check --hook` |
| WorktreeCreate, WorktreeRemove | `wt new` and `wt rm`; installed into the repo's `.claude/settings.json` by `groundwork install`, so a repo groundwork doesn't make worktrees for keeps Claude Code's own |
