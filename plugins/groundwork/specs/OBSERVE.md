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
tags: [observe]
---
# Observe

`groundwork observe --since <days>` appends one line per miss to `.groundwork/observations/`:
where it came from, the file and rule or tool involved, what the agent did, and what fixed it.

| Source | Read from |
|---|---|
| gate | `groundwork check` failures |
| todo | QA rejections and review notes in todo history |
| requests | agent-tools' missing-tool ledger |
| reviews | review findings recorded by a pipeline |
| transcripts | corrections a person made in session transcripts |
