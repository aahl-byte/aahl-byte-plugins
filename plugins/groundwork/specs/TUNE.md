---
title: Tune
summary: How a tuned repo improves - collect the misses, convert a repeated mistake into the highest enforcer that works, and clean up what slipped through.
intent: >
  Installing guardrails once leaves a repo as good as its first guess. Tuning
  closes the loop: each mistake seen twice becomes a check proven against the
  real violation, so the environment learns where its agents go wrong.
parent: ARCHITECTURE.md
children: [OBSERVE.md, CONVERT.md, CLEANUP.md, REVIEW.md, FLEET.md]
sources:
  - skills/tune/**
  - rh/tune.rh.ts
tags: [tune]
---
# Tune

```mermaid
flowchart LR
  gate[gate failures] --> observe
  reviews[review findings] --> observe
  qa[QA rejections] --> observe
  requests[missing-tool requests] --> observe
  corrections[corrections in transcripts] --> observe
  observe --> convert
  convert -->|mistake class seen twice| enforcer["rule · tool · door · type<br/>proven on the real violation"]
  enforcer -->|the next agent can't repeat it| gate
```

`/groundwork:tune` runs the tune runner harness, which collects the misses, converts each class, and
opens one PR per converted class. A fresh reviewer judges each harness PR, and `review.modes` decides
which kinds merge on its approval (specs/REVIEW.md). `groundwork fleet tune` reads every repo a pipeline
runs on at once and sends a class the pipeline or groundwork owns there, not to each repo (specs/FLEET.md).

Each harness ships through the shared `ship` job: it commits, pushes and opens the PR after the
harness has run the gate itself. `git.pushEnv` is the env its push runs with, so a repo's own
pre-push hook can stand down, such as `{ "SKIP_E2E": "1" }`. A change that reaches app code gets its
browser coverage from the gate's `e2e` step, which runs the specs for the screens it changed.
