---
title: Gate
summary: One command that judges a change, run where the agent cannot skip it.
intent: >
  Proof has to come from the environment. One gate, run on Stop, on SubagentStop
  and before a push, judges every change the same way and names the fix for each
  failure.
parent: RUN.md
children: []
sources:
  - lib/gate/**
  - hooks/**
  - templates/githooks/**
tags: [gate]
---
# Gate

- `groundwork check` runs `gate.steps` on the change against the merge base with `gate.base`. With no
  `gate.steps` it runs rules and the ratchet, the test-cost guards when `tests` is on, each of
  typecheck, lint and testRelated the config has a command for, and doors when doors are on. Every
  failure names its fix.
- **Steps.** `rules` runs each rule without a baseline on the change's added lines and files;
  `ratchet` counts each baselined rule across the repo (RULES.md); `testCost` runs the test-cost guards
  (TESTS.md). `typecheck` and `build` run the repo's command whole. `lint` and `testRelated` are given
  the changed files that `gate.files.<step>` globs let through, and pass as skipped when none are.
  `test` and `e2e` run through the suite runner when `tests.suites` names them, so each run is timed
  against its budget. `doors` runs the doors checker on the changed files. `redGreen` proves each test
  file the change adds or modifies: in a throwaway worktree of the merge base, holding the change's
  version of the file and its snapshots and linked to the checkout's `node_modules`, the file must fail,
  and then pass at head. A file that passes on the base fails the step, and so does one whose base run
  fails only on an import that does not resolve, since it never reached an assertion. Which files are
  tests is `gate.redGreen.tests` (`**/*.test.*` by default, never under an e2e folder), and
  `gate.redGreen.command` (by default `commands.testRelated`, then `commands.test`) gets them appended
  and must print Jest's or Vitest's default report; both runs take every file at once. Changes that
  cannot fail on the base skip it by tag, e.g. `"exempt": { "refactor": ["redGreen"], "foundation":
  ["redGreen"], "test-only": ["redGreen"] }`.
  `specOwner` reads each spec's frontmatter `sources:` globs (`gate.specOwner.specs`, `specs/**/*.md`
  by default) and fails when the most specific spec owning a changed file didn't change with it; a
  spec whose glob is broader never has to change, and a file no spec owns passes. The rule steps run
  first, then the other steps side by side.
- **Tags.** `--tags` names what kind of change this is, such as `refactor`, `foundation` or
  `test-only`, and `gate.exempt` maps each tag to the steps it skips; a skipped step passes and
  says `exempt: <tag>`. The steps computed from the change itself live one per file in
  `lib/gate/steps/`.
- `--staged` runs `gate.preCommit` (rules by default) on what is staged, and `--pre-push` runs
  `gate.prePush`; the installed pre-push hook runs the latter.
- `--hook`, and the Stop and SubagentStop hooks, block a session from stopping while the gate fails
  on a change, up to `gate.hookBlocks` times (3 by default), then let it stop and report what still
  fails. A config without a `gate` section is never gated, and neither is a session whose agent-tools
  role (`AGENT_TOOLS_ROLE`) has no file-editing tool, since a reader could fix nothing it was blocked
  on. `gate.run` replaces groundwork's steps with the repo's own command.
- Each failure is appended once, by key, to the store's `observations/gate.jsonl` for tuning.
- INTERFACES.md defines the `--json` report and the exit codes.
