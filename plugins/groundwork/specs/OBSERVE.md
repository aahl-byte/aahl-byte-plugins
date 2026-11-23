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
  - mcp/observations.mjs
  - schemas/observation.schema.json
  - examples/records/observations/**
tags: [observe]
---
# Observe

`groundwork observe --since <days>` appends one line per miss to
`.groundwork/observations/<source>.jsonl`: when it happened, a key that keeps a miss from being
counted twice, the file and rule or tool involved, what went wrong, what fixed it, and where the
original record is. `schemas/observation.schema.json` defines a line, and
`examples/records/observations/` has a sample file per source.

| Source | Read from |
|---|---|
| gate | `groundwork check` failures |
| todo | QA rejections and review notes in todo history |
| requests | agent-tools' missing-tool ledger |
| reviews | review findings recorded by a pipeline |
| transcripts | corrections a person made in session transcripts |
| cleanup | the cleanup evaluator's findings |

Open: spotting a correction in a transcript takes judgement, so transcripts may need the classify
session rather than code.
