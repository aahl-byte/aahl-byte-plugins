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
  - lib/harness.mjs
  - lib/harness/**
  - mcp/**
  - hooks/**
tags: [cli, mcp, hooks]
---
# Interfaces

## CLI

- `--help` at every level is the manual.
- A refusal names the fix. Exit 0 ok, 1 refused or failed, 2 bad arguments.
- Results go to stdout, counts and progress to stderr; read commands take `--json`.
- In a repo without `.groundwork/config.jsonc`, every hook exits 0 and every other command says to
  run `groundwork adopt`.

## Runner harnesses

`node rh/<name>.rh.mjs` runs one round; `groundwork tune` and `groundwork cleanup` will call them.
Both take the same flags. A step is a value the harness saves in the round folder, such as
`report`, `triage` or `plan`:

| Flag | Does |
|---|---|
| `--repo`, `--round`, `--out`, `--base` | which repo, the round's name, where its records go, the ref it builds on |
| `--from <step>` | reruns the round from this step, loading the saved `<step>.json` of every step before it |
| `--until <step>` | stops after this step; `--until plan` surveys without changing anything |
| `--classes`, `--items` | narrows tune or cleanup to these ids |
| `--keep` | keeps every worktree |

## MCP tools for agents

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
| PreToolUse (Bash) | the Bash guard, for people's sessions |
| PreToolUse (Edit, Write) | the guard on enforcement files |
| Stop, SubagentStop | `check --hook` |
