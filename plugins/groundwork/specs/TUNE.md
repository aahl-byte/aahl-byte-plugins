---
title: Tune
summary: How a tuned repo improves: collect the misses, convert a repeated mistake into the highest enforcer that works, and clean up what slipped through.
intent: >
  Installing guardrails once leaves a repo as good as its first guess. Tuning
  closes the loop: each mistake seen twice becomes a check proven against the
  real violation, so the environment learns where its agents go wrong.
parent: ARCHITECTURE.md
children: [OBSERVE.md, CONVERT.md, CLEANUP.md]
sources:
  - skills/tune/**
tags: [tune]
---
# Tune

```
 gate failures ─┐
 review findings┤                      mistake class seen twice
 QA rejections ─┼──▶ observe ──▶ convert ─────────────────────▶ rule / tool / door / type
 missing tools ─┤                                                proven on the real violation
 corrections ───┘                                                          │
        ▲                                                                  │
        └──────────────────────── the next agent can't repeat it ◀─────────┘
```

`/groundwork:tune` runs observe, then the convert workflow, and opens one PR per converted class.
