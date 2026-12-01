---
title: Observe
summary: Collect an agent's misses from every place they show up into one ledger.
intent: >
  Conversion needs evidence that a mistake repeats. The misses already exist,
  scattered across gate logs, todo history, review notes, the missing-tool
  ledger and transcripts; observe gathers them in one shape.
parent: TUNE.md
children: []
sources:
  - lib/observe/**
  - ../agent-tools/servers/plugin-scripts/groundwork-observations.mjs
  - schemas/observation.schema.json
  - examples/records/observations/**
tags: [observe]
---
# Observe

`groundwork observe [--since <days>] [--source <s>]` appends one line per miss to
`observations/<source>.jsonl` in the project store, which every checkout and worktree shares: when it
happened, a key that keeps a miss from being counted twice, the file and rule or tool involved, what
went wrong, what fixed it, and where the original record is. A key already in the file is never
appended again, so collecting twice changes nothing. `schemas/observation.schema.json` defines a line,
and `examples/records/observations/` has a sample file per source.

| Source | Written by |
|---|---|
| gate | the gate, on each `groundwork check` failure |
| todo | collect: each `qa-rejection` note in the `.TODO` store, and each comment a person wrote while the item's history had it in `review` |
| requests | collect: each `RequestTool` call in agent-tools' ledger made from this repo or one of its worktrees |
| reviews | a pipeline's harness, for each review finding |
| transcripts | nothing yet: spotting a correction a person made takes judgement, so it may need the classify session rather than code |
| cleanup | the cleanup round, for each evaluator finding |

Collect reads the sources in `observe.sources` (all by default) and only misses within `--since`, or
`observe.sinceDays` when the flag is absent; it prints a count per source on stderr.

`groundwork observe --read [--since <days>] [--source <s>] [--json]` prints the ledger, newest first;
`--json` prints `{"observations": [...]}`. The `Groundwork_Observations` tool runs it.
