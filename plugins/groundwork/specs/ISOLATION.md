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
  - The base is `--base`, else worktrees.base, else gate.base, else origin's default branch. The
    tree goes on a new branch `<name>` (an existing branch is checked out), `--branch`, or `--detach`.
  - With sharedDeps on, node_modules is hard-linked from `<dir>/.deps/<lockfile hash>`, built once
    by `commands.install` in a folder holding only the manifest, the lockfile and the registry config
    (`.npmrc`, `.yarnrc`, `.yarnrc.yml`). An install the registry refuses names the token the
    registry config reads and this environment lacks.
  - The lease records the lockfile hash node_modules were linked for. When a merge or rebase
    changes the lockfile, `groundwork wt deps [<name|path>]` relinks from the cache for the new
    hash, building it first; `groundwork check` and every suite run do this before they start. A
    tree whose lease has no hash is relinked once. A run that changes a tree's lockfile outside
    groundwork, such as a pipeline merging its base in, calls `wt deps` after, since the repo's own
    git hooks run the tests without groundwork.
  - The lease is taken under a lock and recorded as `wt.json` in the worktree's git dir, so it never
    shows as untracked. With no `ports` config there are no ports.
  - A `new` that fails after git made the tree removes the tree, and the branch if it made it.
  - `git worktree add` and `remove` run under `flock` on `worktrees.addLock` (relative to the main
    checkout; a file in the git dir by default), so another tool taking the same lock, such as a
    pipeline's own provisioning, never collides with groundwork on `.git/worktrees`.
- `groundwork wt list [--json]` gives each tree's branch, port, idle time, dirty, unpushed and merged
  state, and whether git holds it locked (`git worktree lock`) with the reason given.
- `groundwork wt rm` refuses uncommitted changes or commits on no remote unless `--force`; in a repo
  with no remote, a commit counts as kept once a mergeTargets entry holds it, the base by default, which
  is the repo's own `main` or `master` branch when nothing else names one. A branch
  holding the only copy of a commit is kept; a folder git does not know as a worktree is removed.
- `groundwork wt gc` removes trees whose work is merged or idle; it never drops unpushed work.
  - Merged means an ancestor of a mergeTargets entry, by default the base; a merged tree is
    removed after two idle hours, any safe tree after idleDays.
  - It skips locked trees and trees a process has its cwd in, and runs under a lock, so a second gc
    does nothing.
  - It also removes stray folders, and deps caches no live tree uses that are older than a day.
  - Looking at a tree (list, gc) never resets its idle time.
- Session start runs `gc`; the WorktreeCreate and WorktreeRemove hooks route through `wt`, by
  `worktreeCreateHook`, `worktreeRemoveHook` and `gcInBackground` in lib/isolation/hooks.ts.
- `worktrees.sessionHooks: false` keeps the section out of every session: no Bash refusals and no gc
  at session start, while `wt` still leases ports and links the deps cache. A repo another pipeline
  also runs in uses it, so groundwork's guard doesn't block that pipeline's commands.
