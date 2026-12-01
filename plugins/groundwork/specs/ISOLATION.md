---
title: Isolation
summary: A ready-to-run workspace per agent, collected once its work is safe.
intent: >
  Agents running at once collide on files, ports, dependencies and the stash. A
  workspace per agent, ready on creation and removed when its work is merged or
  idle, removes the collisions.
parent: RUN.md
children: []
sources:
  - lib/isolation/**
tags: [worktrees]
---
# Isolation

- `groundwork wt new <name>` makes a worktree from the configured base with dependencies linked,
  env files copied and a port block reserved. A block is leased, never hashed from the name: the
  first block no live worktree holds and nothing is bound to, recorded so the worktree keeps it.
- `groundwork wt gc` removes trees whose work is merged or idle; it never drops unpushed work.
- Session start runs `gc`; the WorktreeCreate and WorktreeRemove hooks route through `wt`.
