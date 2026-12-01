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
- In a repo without `.groundwork/config.jsonc`, every hook exits 0 and every other command says to
  run `/groundwork:adopt`.

## Runner harnesses

`groundwork tune` and `groundwork cleanup` each run one round of their harness.
Both take the same flags:

| Flag | Does |
|---|---|
| `--repo`, `--out`, `--base` | which repo, where its records go, the ref it builds on |
| `--round <round>` | the round's name; an existing round resumes, skipping every job and item its `cache.json` holds |
| `--classes`, `--items` | narrows tune or cleanup to these ids |
| `--keep` | keeps every worktree |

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
| PreToolUse (Bash) | the Bash guard, for people's sessions |
| PreToolUse (Edit, Write) | the guard on enforcement files |
| Stop, SubagentStop | `check --hook` |
