---
title: Review
summary: A fresh reviewer session judges each harness PR, and the repo's config decides, per kind of change, whether an approval merges it or a person still does.
intent: >
  A harness can open more PRs than a person can read. A reviewer that did not
  write the change judges each one, so the kinds of change the repo trusts it
  with merge on its approval, and the rest reach a person with its verdict
  already on the PR.
parent: TUNE.md
children: []
sources:
  - jobs/shared/review.ts
  - jobs/shared/merge.ts
  - rh/review.rh.ts
  - briefs/review.md
tags: [tune, review]
---
# Review

Every PR a harness opens has a kind: `tune.<fix kind>` (such as `tune.lint` or `tune.prose`),
`cleanup`, `fleet.devpipe` for the fleet round's pipeline changes, or the kind `groundwork review --kind` names,
such as `optimize`. A locally shipped change (`git.ship: "local"`) has no PR, so its verdicts stay in the
round's records and an unmerged branch is left as it is. `review.modes` in the
project's config gives each kind a mode. The kind's own key wins, then its harness's, so
`{ "tune": "merge", "tune.prose": "advise" }` merges every tune PR except written guidance.

| Mode | The reviewer | An approved PR | A rejected or unresolved PR |
|---|---|---|---|
| `merge` | judges it | merges once its checks pass | is closed, with the reason |
| `advise` | judges it | waits for a person | stays open for a person |
| `manual` | doesn't run | waits for a person | - |

With no entry, `cleanup` is `merge`, since it merges into its own batch branch that a person
reviews as a whole, and every other kind is `advise`.

## The reviewer

`jobs/shared/review.ts` runs a session from `briefs/review.md` on the agent-tools `verify` role,
on Fable at high effort; `sessions["pr.review"]` overrides that. It gets the PR checked out, what
the PR claims, its diff, and anything it changes outside the diff, such as a tune class's rules.
It answers `approve`, `changes` or `reject`. A `changes` or `reject` with no evidenced finding is
`invalid`, and counts as unresolved. Every verdict goes on the PR as a comment.

Cleanup's evaluator (specs/CLEANUP.md) is that harness's reviewer, so cleanup's mode decides
whether the evaluator runs and whether its PASS merges.

## Fix rounds

In tune, a `changes` verdict goes to a fresh builder with the findings, in the class's worktree.
The fix is proven and gated as the first build was, its rules are held again, and it is pushed
onto the open PR for another review. `review.fixRounds` (2 by default) is how many fix rounds a PR
gets before it is unresolved. A tune PR's rules stay out of the store until it merges
(specs/CONVERT.md); a tune PR closed in `merge` mode drops them, and its misses are offered to the
next round again.

## Merging

`jobs/shared/merge.ts` waits on `gh pr checks --watch` and merges with `gh pr merge --merge`. A PR
with no checks merges at once. A failed check, a wait past `review.checksTimeoutMin` (30 by
default) or a refused merge ends the item `merge-failed`, with gh's message.

## Reviewing a PR no harness of groundwork opened

`groundwork review <pr>... [--kind <kind>]` runs the reviewer on open PRs, such as the branch
devpipe opens from an optimizer round, in a fresh detached worktree of each. It applies the kind's
mode but has no builder, so a `changes` verdict ends `changes-requested` and leaves the fix to
whoever owns the PR. The command exits 0 when every PR was approved or merged, and 1 otherwise.
Each PR's line, with its review and merge, is in the store's `rounds/review/runs.jsonl`.
