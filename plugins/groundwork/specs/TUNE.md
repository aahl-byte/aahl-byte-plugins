---
title: Tune
summary: How a tuned repo improves - collect the misses, convert a repeated mistake into the highest enforcer that works, and clean up what slipped through.
intent: >
  Installing guardrails once leaves a repo as good as its first guess. Tuning
  closes the loop: each mistake seen twice becomes a check proven against the
  real violation, so the environment learns where its agents go wrong.
parent: ARCHITECTURE.md
children: [OBSERVE.md, CONVERT.md, CLEANUP.md]
sources:
  - skills/tune/**
  - rh/tune.rh.mjs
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
opens one PR per converted class.
