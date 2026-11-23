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
tags: [doors, flags]
---
# Doors

Moves here from `plugins/pstack/scripts/doors` with its behaviour unchanged: the signing helper,
the flag registry, the checker and the installer. groundwork reads
`doors/config.json` and `doors/flags.json` as JSON with comments, so people can explain a door or a flag
in place.
