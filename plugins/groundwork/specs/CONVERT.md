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
  - rh/tune.rh.mjs
  - jobs/tune/**
  - lib/tune/**
  - briefs/tune-*.md
  - lib/rules/prove.mjs
  - examples/tune/**
  - schemas/classes.schema.json
  - schemas/build.schema.json
  - examples/records/rounds/tune/**
tags: [convert]
---
# Convert

```js
stage("survey", [collect, classify, plan]),
stage("build", each("plan", { as: "cls", worktree: "tune", line, done: "pr-open", gives: "outcomes" },
  [retry(2, [build, prove]), gate, describe, ship])),
```

| Job | Done by | Gives |
|---|---|---|
| `jobs/tune/collect.mjs` | code | the misses no shipped class used; the round stops when fewer than `observe.repeatsBeforeConvert` remain |
| `jobs/tune/classify.mjs` | a read-only session from `briefs/tune-classify.md` | mistake classes, each with its misses and the highest fix kind that can stop it |
| `jobs/tune/plan.mjs` | code | the classes to build, narrowed by `--classes` |
| `jobs/tune/build.mjs` | a session from `briefs/tune-build.md`, on the `dev` role, in the class's own worktree | the rule, tool, door or type, with the real violation as a fixture; a new rule joins the category file it belongs to |
| `jobs/tune/prove.mjs` | `groundwork rules prove` per rule | the violation fails, the sanctioned code passes; a failure reruns build once, told why |
| `jobs/shared/gate.mjs` | the repo's gate | pass, or the item stops with its worktree kept |
| `jobs/tune/describe.mjs`, `jobs/shared/ship.mjs` | code | the PR into the base branch, naming the misses it came from |

`examples/tune/` walks two classes through: one that lands on a gate rule, one on a door.

Classify returns `schemas/classes.schema.json`; each builder returns `schemas/build.schema.json`.
A class's fix kind is one of architecture, type, lint, gate-rule, test or prose, in that order of
strength, or `tool` when the miss is a capability agents lack. `examples/records/rounds/tune/` has
a round's classes, one build result and its run record.

Gate: every built enforcer passes its proof, and the repo's gate stays green with the ratchet
baseline unchanged or lower.
