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
  - jobs/cleanup/**
  - lib/cleanup/**
  - briefs/cleanup-*.md
  - skills/cleanup/**
tags: [cleanup, doors]
---
# Cleanup

`rh/cleanup.rh.mjs` runs a round. It reads `.groundwork/config.jsonc` as committed at the cleanup
base (`cleanup.base`, `origin/cleanup` by default), so a round runs on the settings that branch was
merged with.

```js
stage("survey", [checkout, report, triage, plan]),
stage("clean", each("plan", { as: "entry", worktree: "cleanup", line, done: "merged", gives: "outcomes" },
  [clean, gate, describe, ship, evaluate, merge])),
stage("learn", [observeFindings]),
```

| Job | Done by | Gives |
|---|---|---|
| `jobs/cleanup/checkout.mjs` | code | a detached checkout of the base, removed when the survey ends |
| `jobs/cleanup/report.mjs` | `lib/cleanup/report.mjs` on that checkout | `report.json` and `report.md` |
| `jobs/cleanup/triage.mjs` | a read-only session from `briefs/cleanup-triage.md`; its schema has one entry per report id | each item real or pedantic, with a reason and a plan |
| `jobs/cleanup/plan.mjs` | code | the real items in rank order, narrowed by `--items` |
| `jobs/cleanup/clean.mjs` | a session per item from `briefs/cleanup-clean.md`, on the agent-tools `cleanup` role, in the item's own worktree | the cleaner's account |
| `jobs/shared/gate.mjs` | the repo's gate | pass, or the item stops with its worktree kept |
| `jobs/cleanup/describe.mjs`, `jobs/shared/ship.mjs` | code | a PR into `cleanup.prBase` |
| `jobs/cleanup/evaluate.mjs` | a session from `briefs/cleanup-evaluate.md`, on the `verify` role | PASS, or FAIL with evidence; anything but PASS leaves the PR open |
| `jobs/cleanup/merge.mjs` | `gh pr merge` | the PR merged into the cleanup branch |
| `jobs/cleanup/observe-findings.mjs` | code, once every item has run | each evidenced finding, on any verdict, appended to `.groundwork/observations/cleanup.jsonl` |

A rejected triage gets one fresh session told why. A FAIL with no evidence is recorded as INVALID.
A failed clean or gate keeps its worktree to look at, and a rerun of an item always gets a fresh
worktree and branch.

Rounds are written to `.groundwork/rounds/cleanup/<round>/`, with every item's run line in
`.groundwork/rounds/cleanup/runs.jsonl`. `examples/records/rounds/cleanup/` has a real round's report,
triage and run records, trimmed, and `examples/records/cleanup/seeds.jsonc` real seeds.

The report job needs `lib/cleanup/report.mjs`, which moves here with the doors checker it imports.
Until then a round can reuse a report made elsewhere: copy its `report.json` and `report.md` into the
round's folder and run with `--round <round> --from triage`.
