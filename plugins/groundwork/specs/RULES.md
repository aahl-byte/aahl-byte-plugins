---
title: Rules
summary: The repo's rules, each paired with its enforcer, proven against the violation it came from, and held by a ratchet that only falls.
intent: >
  A rule only an agent remembers is a habit. A rule with an enforcer, a fixture
  from the real violation and a ratchet on existing violations holds without
  anyone remembering it, and the guard keeps agents from loosening it.
parent: RUN.md
children: []
sources:
  - lib/rules/**
  - templates/rules.example.mjs
  - examples/rules/**
tags: [rules, ratchet]
---
# Rules

- **Rules live in category files** in `.groundwork/rules/`, such as `comments.mjs` or
  `files.mjs`. Each file exports a `rules` list, so the file names alone show what the repo
  checks, and related rules share helpers.
- **A rule** is one entry: its id, why, layer, kind, what it reads, its fix, and fixtures: the
  real violation that must fail and sanctioned code that must pass. Kinds: `added-lines`,
  `unchanged`, `paths` and `command`; `examples/rules/` covers all four.
- **The id is the rule's identity.** Proving, ratcheting, listing and the guard all find a rule
  by id, never by file, so a rule can move between categories without changing anything else.
- **`groundwork rules list`** shows each rule beside its enforcer, grouped by category: the table
  agents and people read.
- **`groundwork rules prove <id>`** runs a rule against its fixtures.
- **The ratchet** counts violations by fingerprint (rule id plus a hash of the offending code),
  so a fix may move code across files. New fingerprints fail; `groundwork ratchet --update` only
  lowers counts.
- **The guard** refuses agent edits to the enforcement files named in `guard.protect`. In people's
  sessions it also refuses Bash commands the repo has a better tool for, naming the tool.
