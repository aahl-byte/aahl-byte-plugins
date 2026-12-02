---
title: Convert
summary: Turn a repeated mistake class into the highest enforcer that works, built from and proven against the real violation.
intent: >
  A mistake fixed in prose comes back. The enforcer ladder (architecture, types,
  lint, gate rule, test, then prose) puts each class at the highest level that
  can stop it, and the real violation becomes the fixture that proves it does.
parent: TUNE.md
children: []
sources:
  - rh/tune.rh.ts
  - jobs/tune/**
  - lib/tune/**
  - briefs/tune-*.md
  - lib/rules/prove.ts
  - examples/tune/**
  - schemas/classes.schema.json
  - schemas/build.schema.json
  - examples/records/rounds/tune/**
tags: [convert]
---
# Convert

`tune()` in that file collects the misses and ends the round when fewer than
`observe.repeatsBeforeConvert` remain. Otherwise it classifies them, plans the classes, and builds
each class in its own worktree through `jobs/tune/class.ts`, `tune.concurrency` classes at once (3 by default).
`git.ship: "local"` ships a repo with no remote: each class commits to its branch, and an approved one merges
into the base in the main checkout. Gate-rule
classes take turns, so each stages the rules the one before it installed.

A build whose rules fail their proof, or whose gate fails, gets one more build session, told the
failure. A resumed round runs a class again when it ended `error`, `build-failed`, `gate-failed`
or `rules-conflict`; a class with a PR, or any other outcome, is settled.

| Job | Done by | Returns |
|---|---|---|
| `jobs/tune/collect.ts` | code | the misses no shipped class used, here or in the fleet round (specs/FLEET.md) |
| `jobs/tune/classify.ts` | a read-only session from `briefs/tune-classify.md` | mistake classes, each with its misses and the highest fix kind that can stop it |
| `jobs/tune/plan.ts` | code | each class's run line; the loop builds only `--classes` when given |
| `jobs/tune/rules.ts` | code, before the build | the store's rules copied into the worktree's `.groundwork/rules/` to edit, and into `.groundwork/rules-staged-from/` as they stood; git ignores both |
| `jobs/tune/build.ts` | a session from `briefs/tune-build.md`, on the `dev` role, in the class's own worktree | the rule, tool, door or type, with the real violation as a fixture; a new rule joins the staged category file it belongs to |
| `jobs/tune/prove.ts` | `groundwork rules prove --dir <staged>` per rule | whether each violation fails and the sanctioned code passes |
| `jobs/shared/gate.ts` | the repo's gate | pass or fail, with the output's tail |
| `jobs/tune/rules.ts` | code, once the gate passes, for a class that changed only rules | each changed category file copied into the store, so the rule is live, and the class ends `rules-installed` with no PR; when another class installed into the same file since staging, nothing is copied and the class ends `rules-conflict` |
| `jobs/tune/describe.ts`, `jobs/shared/ship.ts` | code | the PR into the base branch for the class's changes to the repo, naming the misses it came from |
| `lib/rules/pending.ts` | code, once the PR opens | the class's changed category files held in the store's `rules-pending/<branch>/` until the PR merges, since a rule may run code only the PR adds |
| `jobs/shared/review.ts`, `jobs/shared/merge.ts` | a reviewer session, then code (specs/REVIEW.md) | the PR's review as kind `tune.<fix kind>`, fix rounds for a `changes` verdict, then the PR merged, closed or left as the kind's mode says |

Held rules go live when the harness merges the PR, or, for a PR a person merges, at the start of
the next tune round or on `groundwork rules pending`. Either installs each file as held, or merged
with `git merge-file` when another class installed into it since; a file that won't merge stays
held and is named. A closed PR's held rules are dropped.

A class's misses count as used, and are not offered again, once its rules are installed or while
its PR is open or merged.

`examples/tune/` walks two classes through: one that lands on a gate rule, one on a door.

Classify returns `schemas/classes.schema.json`; each builder returns `schemas/build.schema.json`.
A class's fix kind is one of architecture, type, lint, gate-rule, test or prose, in that order of
strength, or `tool` when the miss is a capability agents lack. `examples/records/rounds/tune/` has
a round's classes, one build result and its run record.

Gate: every built enforcer passes its proof, and the repo's gate stays green with the ratchet
baseline unchanged or lower.
