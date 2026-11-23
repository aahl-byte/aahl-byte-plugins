---
title: Cleanup
summary: A scheduled round that collects what got past the doors, cleans it item by item, and sends what the evaluator finds to tune.
intent: >
  Feature work accepts small leaks. A round collects them in a batch, cleans
  each in a fresh no-shell session, and has an independent evaluator judge each
  PR. Evaluator findings become observations, so a mistake cleaners repeat is
  turned into a fix by the tune harness rather than by a loop of its own.
parent: TUNE.md
children: []
sources:
  - rh/cleanup.rh.mjs
  - lib/cleanup/**
  - briefs/cleanup-*.md
  - skills/cleanup/**
tags: [cleanup, doors]
---
# Cleanup

`rh/cleanup.rh.mjs` runs a round. It reads `.groundwork/config.jsonc` as committed at the cleanup
base (`cleanup.base`, `origin/cleanup` by default), so a round runs on the settings that branch was
merged with.

| Stage | Done by | Output |
|---|---|---|
| Report | `lib/cleanup/report.mjs` on a detached checkout of the base | `report.json`, `report.md` |
| Triage | a read-only session from `briefs/cleanup-triage.md`; its schema has one entry per report id | `triage.json`: each item real or pedantic, with a reason and a plan |
| Clean | a session per real item from `briefs/cleanup-clean.md`, on the agent-tools `cleanup` role, in its own worktree | the cleaner's account |
| Gate and ship | code: the gate, then commit, push and a PR into `cleanup.prBase` | the PR |
| Evaluate | a session from `briefs/cleanup-evaluate.md`, on the `verify` role | PASS, or FAIL with evidence |
| Record | code: merge on PASS, one line per item in `runs.jsonl` | evidenced findings appended to `.groundwork/observations/cleanup.jsonl` |

A rejected triage gets one fresh session told why. A FAIL with no evidence is recorded as INVALID and
leaves the PR open. A failed clean or gate keeps its worktree to look at, and a rerun of an item always
gets a fresh worktree and branch.

Rounds are written to `.groundwork/rounds/cleanup/<round>/`, with every item's run line in
`.groundwork/rounds/cleanup/runs.jsonl`. `examples/records/rounds/cleanup/` has a real round's report,
triage and run records, trimmed, and `examples/records/cleanup/seeds.jsonc` real seeds.

The report step needs `report.mjs`, which moves here with the doors checker it imports. Until then a
round can reuse a report made elsewhere with `--report <dir>`.
