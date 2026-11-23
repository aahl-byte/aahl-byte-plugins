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
  - briefs/tune-*.md
  - lib/rules/prove.mjs
  - examples/tune/**
  - schemas/classes.schema.json
  - schemas/build.schema.json
  - examples/records/rounds/tune/**
tags: [convert]
---
# Convert

| Stage | Who | Output |
|---|---|---|
| Classify | a session from `briefs/tune-classify.md` | mistake classes seen at least `observe.repeatsBeforeConvert` times, each with its observations |
| Choose | same agent | the highest enforcer level that can stop each class |
| Build | a session from `briefs/tune-build.md`, one per class, in its own worktree | the rule, tool, door or type, with the real violation as a fixture; a new rule joins the category file it belongs to |
| Prove | `groundwork rules prove` | the violation fails, the sanctioned code passes |

`examples/tune/` walks two classes through: one that lands on a gate rule, one on a door.

Classify returns `schemas/classes.schema.json`; each builder returns `schemas/build.schema.json`.
A class's fix kind is one of architecture, type, lint, gate-rule, test or prose, in that order of
strength, or `tool` when the miss is a capability agents lack. `examples/records/rounds/tune/` has
a round's classes, one build result and its run record.

Gate: every built enforcer passes its proof, and the repo's gate stays green with the ratchet
baseline unchanged or lower.
