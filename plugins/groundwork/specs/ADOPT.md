---
title: Adopt
summary: Fitting groundwork to a repo once - assess what it has, write its config, install the parts, and check the result.
intent: >
  Every run and tune mechanic needs the repo's own commands and conventions.
  Adoption finds them, records them in one config, and leaves the repo in a
  state the doctor can confirm before any tuning starts.
parent: ARCHITECTURE.md
children: []
sources:
  - lib/adopt/**
  - skills/adopt/**
  - templates/**
  - examples/configs/**
tags: [adopt]
---
# Adopt

| Step | Command | Produces |
|---|---|---|
| Assess | `groundwork assess` | the stack, package manager, commands, test and e2e runners, existing hooks and rules |
| Init | `groundwork init` | `.groundwork/config.json`, each gap marked TODO |
| Install | `groundwork install` | the parts the config turns on, from `templates/`; running it twice changes nothing |
| Doctor | `groundwork doctor` | per part: on, off, or broken with the fix |

`/groundwork:adopt` runs the four in order and settles each TODO with the person. Init starts
from the closest config in `examples/configs/`.
