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
