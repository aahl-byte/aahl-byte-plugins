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
  - rh/cleanup.rh.ts
  - jobs/cleanup/**
  - lib/cleanup/**
  - briefs/cleanup-*.md
  - skills/cleanup/**
tags: [cleanup, doors]
---
# Cleanup

`rh/cleanup.rh.ts` runs a round on the project store's config, from the cleanup base (`cleanup.base`,
`origin/cleanup` by default).

`cleanup()` in that file makes a detached checkout of the base, runs the report and triage jobs
in it, removes it, and plans the real items. A rerun whose cache holds the report and triage makes
no checkout. Then it runs each item in its own worktree, and finally
records the evaluator's findings.

| Job | Done by | Returns |
|---|---|---|
| `jobs/cleanup/report.ts` | `lib/cleanup/report.mjs` on that checkout | `report.json` and `report.md` |
| `jobs/cleanup/triage.ts` | a read-only session from `briefs/cleanup-triage.md`; its schema has one entry per report id | each item real or pedantic, with a reason and a plan |
| `jobs/cleanup/plan.ts` | code | the real items in rank order; the loop runs only `--items` when given |
| `jobs/cleanup/clean.ts` | a session per item from `briefs/cleanup-clean.md`, on the agent-tools `cleanup` role, in the item's own worktree | the cleaner's account |
| `jobs/shared/gate.ts` | the repo's gate | pass or fail, with the output's tail |
| `jobs/cleanup/describe.ts`, `jobs/shared/ship.ts` | code | a PR into `cleanup.prBase` |
| `jobs/cleanup/evaluate.ts` | a session from `briefs/cleanup-evaluate.md`, on the `verify` role, unless `review.modes.cleanup` is `manual` | PASS, FAIL with evidence, or INVALID, posted on the PR; anything but PASS leaves the PR open |
| `jobs/shared/merge.ts` | `gh pr checks --watch`, then `gh pr merge`, when the mode is `merge` (the default) | the PR merged into the cleanup branch once its checks pass, or gh's message; in `advise` mode a passed PR ends `approved` and waits for a person (specs/REVIEW.md) |
| `jobs/cleanup/observe-findings.ts` | code, once every item has run | each evidenced finding, on any verdict, appended to the store's `observations/cleanup.jsonl` |

A rejected triage gets one fresh session told why. A FAIL with no evidence is recorded as INVALID.
A failed clean or gate keeps its worktree to look at, and a rerun of an item always gets a fresh
worktree and branch.

Rounds are written to the store's `rounds/cleanup/<round>/`, with every item's run line in
`rounds/cleanup/runs.jsonl`. `examples/records/rounds/cleanup/` has a real round's report,
triage and run records, trimmed, and `examples/records/cleanup/seeds.jsonc` real seeds.
