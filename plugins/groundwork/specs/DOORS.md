---
title: Doors
summary: Components sign their work; flags list the doors that own a pattern and ask probing questions when unsigned code uses it.
intent: >
  Agents rebuild what a sanctioned component already does. A signature proves
  where output came from, and a flag turns unsigned use into a discovery message
  rather than an instruction.
parent: RUN.md
children: []
sources:
  - lib/doors/**
  - templates/doors/**
tags: [doors, flags]
---
# Doors

`lib/doors/` holds the flag registry, the checker and the installer; `templates/doors/` holds the
signing helper and the e2e request recorder that `groundwork doors install` writes into a repo.
groundwork reads
`doors/config.json` and `doors/flags.json` as JSON with comments, so people can explain a door or a flag
in place.

`groundwork doors install` writes the helper's test for Vitest or Jest, whichever the repo uses. It
guesses `sources` as `src` when the repo has one, else each top-level folder holding code other than
tests, e2e, scripts and docs, under a `// TODO:` to settle. It writes the cleanup configs only with
`--cleanup`.

A door sits in a door folder, or signs outside one with an entry in `signedDoors`. `doors/` is closed to
agents, so only a person adds that entry. `doors check` reports an unlisted door that signs outside the
folders. Given `--base`, as the gate gives it, a file that signs now but not at the base, and isn't
listed, became a door in this change: its uses of a flagged pattern stay findings and it is no authority,
so signing a file never silences its own findings.
