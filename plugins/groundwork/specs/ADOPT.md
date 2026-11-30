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
  - examples/output/assess.json
  - examples/output/doctor.json
tags: [adopt]
---
# Adopt

| Step | Command | Produces |
|---|---|---|
| Assess | `groundwork assess` | the stack, package manager, commands, test and e2e runners, base branches, existing hooks and scripts, and the gaps a person settles; changes nothing |
| Init | `groundwork init` | `.groundwork/config.jsonc`, each section explained in place and each guess under a `// TODO:` line; refuses when the config exists |
| Install | `groundwork install` | the parts the config turns on; running it twice changes nothing |
| Doctor | `groundwork doctor` | per part: on, off, or broken with the fix; exit 1 while any part is broken |

`/groundwork:adopt` runs the four in order and settles each TODO with the person.

- **Init turns on only what runs.** It writes `commands`, `e2e`, `worktrees`, `gate` and, with a
  `.TODO` store, `questions`. A repo's own `scripts/wt.*` and `scripts/check.*` become
  `worktrees.run` and `gate.run`. Rules, guard, observe, doors and cleanup stay off until a person
  adds their sections.
- **A TODO is settled by deleting its line.** Doctor reports the config broken while any remains.
- **Install scaffolds three parts.** `records` adds `.groundwork/observations/` and
  `.groundwork/rounds/` to `.gitignore`; `rules` makes the rules and baselines folders; `doors` runs
  `groundwork doors install`. `--part` runs one.
- **A part whose engine is not built** is off while its section is absent and broken while it is
  present. Until `groundwork check` and `groundwork wt` are built, the gate and worktrees are on only
  through `gate.run` and `worktrees.run`, and install writes no pre-push hook.
