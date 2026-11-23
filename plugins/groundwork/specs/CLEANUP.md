---
title: Cleanup
summary: A scheduled round that collects what got past the doors, cleans it item by item, and sharpens the flags.
intent: >
  Feature work accepts small leaks. A round collects them in a batch, cleans
  each in a fresh no-shell session, has an independent evaluator judge each PR,
  and turns an evaluator finding seen twice into a flag or brief change.
parent: TUNE.md
children: []
sources:
  - lib/cleanup/**
  - skills/cleanup/**
tags: [cleanup, doors]
---
# Cleanup

Moves here from `plugins/pstack/scripts/cleanup` and `skills/cleanup` with its behaviour
unchanged: report, triage, clean, evaluate, tune. `examples/records/rounds/cleanup/` has a real
round's report, triage and run records, trimmed, and `examples/records/cleanup/seeds.jsonc` real seeds.
