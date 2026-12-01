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
  against its budget. `doors` runs the doors checker on the changed files. The rule steps run first,
  then the repo's commands side by side.
- **relatedTest** fails each changed code file that `gate.relatedTest.sources` names (every one by
  default) and that no test covers. A unit test covers it by importing it within `depth` imports (2
  by default; type-only imports run nothing and don't count). An e2e spec covers it when a Next.js
  route rendering it (an `app/` page, layout or route file, or a `pages/` file, found by walking the
  importers up) maps in `gate.relatedTest.routes` to globs that find a spec file; an unmapped route
  covers nothing. A pattern's `*` stands for one URL segment, `**` for any number, and `[param]`
  segments match literally, as in `{"/sr/[sr_id]/**": ["e2e/rosm-sr-*.spec.ts"],
  "/dashboard/v3/**": ["e2e/rosm-dashboard-*.spec.ts"]}`. `gate.relatedTest.tests` globs name the
  test files (`*.test.*`, `*.spec.*` and `__tests__/` by default). A failure names the test to add
  beside the file and the nearest unmapped routes, or the mapping whose globs find no spec.
  It reads one import graph of the repo's code files, built once per check, from
  import, export-from, dynamic `import()` and `require` specifiers resolved through
  relative paths, extensions, index files and the root tsconfig's `baseUrl` and `paths`.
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
