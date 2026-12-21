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
- **Order.** The repo's commands run side by side, each in its own process, while the rule steps run in
  groundwork's; `build`, `e2e` and `testTime`, which may rebuild or relink the build output, start once
  `typecheck` is done, since typecheck reads the build's generated types. `testTime` also waits for
  `e2e`, and reuses its run of the changed specs: a suite run records the working tree it judged, and a
  run on the same tree that ran a test file times it. A relink swaps each entry of `out` in with a
  rename, so a reader never finds an entry missing.
- **Reuse.** A step that passed on the same working tree (uncommitted and untracked files included),
  base, config, rule store and groundwork version passes again without running, reported as cached;
  passing verdicts are kept in the store's `cache/verdicts/`. A failure is never kept, so it runs every
  time, and `--no-reuse` runs every step.
- **Steps.** `rules` runs each rule without a baseline on the change's added lines and files; a
  command rule whose script the checkout lacks is not in force there, and the step names it;
  `ratchet` counts each baselined rule across the repo (RULES.md); `testCost` runs the test-cost guards
  (TESTS.md). `typecheck` and `build` run the repo's command whole. `lint` and `testRelated` are given
  the changed files that `gate.files.<step>` globs let through, and pass as skipped when none are.
  `test` runs through the suite runner when `tests.suites` names it, so each run is timed against its
  budget. `e2e` runs only the specs the change reaches: each changed spec, and the specs
  `gate.relatedTest.routes` maps to the screens a changed code file renders on, the routes fewest imports
  away from it, so a helper a page imports that the root layout also reaches runs the page's specs, not
  the root's; `gate.e2eReach: "all"` takes every route that renders it. A change that
  reaches no screen, such as prose alone, runs none. The specs go through `tests.suites.e2e.files`
  as a partial run, or appended to `commands.e2e` when the suite has no single-file command. `doors` runs the doors checker on the changed files. The rule steps run first,
  then the others side by side.
- **redGreen** proves each test file the change adds or modifies: in a throwaway worktree of the merge
  base, holding the change's version of the file and its snapshots and linked to the checkout's
  `node_modules`, the file must fail, and then pass at head. A file that passes on the base fails the
  step, and so does one whose base run fails only on an import that does not resolve, since it never
  reached an assertion. Code the change adds is the exception: a test of a new file, or of a name a
  changed file newly exports, cannot import it on the base, so a failure naming only such modules
  and exports counts as red. Which files are tests is `gate.redGreen.tests` (`**/*.test.*` by default,
  never under an e2e folder), and `gate.redGreen.command` (by default `commands.testRelated`, then
  `commands.test`, with `--runTestsByPath` on Jest) gets them appended and must print Jest's or Vitest's default report; both runs take
  every file at once, with `AI_AGENT` and `CLAUDECODE` unset, under which Jest 30 picks a terse reporter
  that prints no per-file lines. A file the runner never reports fails the step; when the unit runner's own
  config leaves the file out (Jest's `testMatch`, `testRegex` or `testPathIgnorePatterns`), the
  failure says so. `check --red-base <ref>` measures from that commit itself in place of the merge base:
  the test files changed since it must each fail on it, as a rework's new test must fail on the head QA
  rejected. Changes that cannot fail on the base skip it by tag, e.g. `"exempt": {
  "refactor": ["redGreen"], "foundation": ["redGreen"], "test-only": ["redGreen"] }`.
- **relatedTest** fails each changed code file that `gate.relatedTest.sources` names (every one by
  default) and that no test covers. A unit test covers it by importing it within `depth` imports (2
  by default; type-only imports run nothing and don't count). An e2e spec covers it when a Next.js
  route rendering it (an `app/` page, layout or route file, or a `pages/` file, found by walking the
  importers up) maps in `gate.relatedTest.routes` to globs that find a spec file; an unmapped route
  covers nothing. A pattern's `*` stands for one URL segment, `**` for any number, and `[param]`
  segments match literally, as in `{"/sr/[sr_id]/**": ["e2e/rosm-sr-*.spec.ts"],
  "/dashboard/v3/**": ["e2e/rosm-dashboard-*.spec.ts"]}`. `gate.relatedTest.tests` globs name the
  test files for both steps (`*.test.*`, `*.spec.*` and `__tests__/` by default). It asks no test of
  a file no runtime test can prove: a test runner's config (`jest`, `vitest` or `playwright.config.*`),
  a `.d.ts`, or a module of types alone, whose every statement is an import, a type alias, an interface
  or a type-only export; typecheck proves those. A failure names
  the test to add beside the file and the nearest unmapped routes, or the mapping whose globs find
  no spec.
- **Links** carry a change past imports. A changed SQL file (`gate.relatedTest.linked`, `**/*.sql` by
  default) is judged like code when a code file names it by its path, whole or as a tail such as
  `'sr/[sr_id]/booking/save.sql'`; that file loads it, one import away. Code holding a URL a Next.js
  route handler serves, such as ``fetch(`/api/sr/${id}/booking`)``, calls that handler, one import
  away, a template substitution fitting a dynamic segment and the handler with the most literal
  segments winning. A unit test covers a linked file through the code loading it, never through a
  route call, which unit tests stub; routes reach through both, so a query is covered by the spec of a
  screen whose components call its route, and the e2e step runs those screens' specs. A linked file no
  code names, such as SQL loaded from a computed path, is skipped. No test runner follows a link, so
  testRelated and callers leave them out.
- **callers** compares each changed code file's exports at the base (`git show <base>:<file>`) with
  the working tree. An export changed when it is gone, or when its type parameters, its parameters'
  count, rest, optionality or types, or its declared return type differ; parameter names, spacing and
  the body don't count, and a class's signature is its constructor's. For each changed export it
  takes the files importing that name (by name, through a re-export, or by a namespace import,
  `require` or `import()`), samples `gate.callers.sample` of them (3 by default) in a fixed
  hash order, and fails each sampled caller that no test that ran imports, directly or through
  others (type-only imports aside). The tests that ran are the ones `testRelated` runs, as
  `jest --findRelatedTests` picks them: each changed test file and each test file importing a
  changed file, directly or through others. A failure names the export, its old and new
  signature, and the untested callers.
- Both steps read one import graph of the repo's code files, built once per check, from import,
  export-from, dynamic `import()` and `require` specifiers resolved through relative paths,
  extensions, index files and the root tsconfig's `baseUrl` and `paths`. A template specifier such
  as `` `./notices/${name}` `` imports every code file below the folder its static text fixes that
  the rest of the template fits; one with no fixed folder imports nothing.
- **testTime** holds each change to the test time its own tests take: the new test files, and each
  test whose body the change edits (an added line from the comment and blank lines directly above it to
  those above the next test, or its title in an added line when the runner records no line). Each test file belongs to one suite: the e2e
  suite's folder, or the unit suite for the rest. The step times the files itself, running only them
  through the suite's `tests.suites.<suite>.files` command (the unit suite's own command by default,
  given `--runTestsByPath` when it runs Jest, which otherwise reads a path such as `app/[loc]/x.test.ts` as a regex),
  as a partial run that is never held to the suite's budgets. A suite with no such command uses its
  latest run at HEAD, which holds only for files committed as they are; otherwise the files are
  unmeasured, which fails. A file no test runs in costs nothing: a file under a test folder that the
  unit runner's own config leaves out, such as a helper, and a file a passing run's JUnit report
  shows no test run in, such as a spec whose tests skip. It sums the changed tests' slot time and fails above
  `tests.changeBudgetSec`, naming the costliest five with the fast-tests section that would make
  each cheaper, read from where its own steps spent the time: page loads, hooks and fixtures, or
  waiting. Without `tests.changeBudgetSec` it skips.
- **specOwner** reads each spec's frontmatter `sources:` globs (`gate.specOwner.specs`,
  `specs/**/*.md` by default) and fails when the most specific spec owning a changed file didn't
  change with it; a spec whose glob is broader never has to change, and a file no spec owns passes.
  No spec owns the files `gate.specOwner.exclude` names: by default the test files, the e2e specs, and
  `CLAUDE.md`, `AGENTS.md` and `README.md` at any depth, since changing them alters no behavior a spec
  describes. `gate.specOwner.unowned` adds globs to those, such as content a documented workflow adds
  without a spec change.
- **specWords** fails when an owning spec changed with its files but says nothing new: its body,
  after the front matter and with paths, globs, markup and punctuation dropped, must hold at least
  `gate.specOwner.minNewWords` (3 by default) more words than at the base. Words moved or kept in a
  reworded line count once, so putting a path into a sentence adds nothing. A spec that did not
  change is specOwner's to fail.
- **testDb** runs the database tests (specs/TESTS.md) the change reaches: each changed one, each one
  importing a changed file directly or through others, following code that names a file such as a
  `.sql` by its path, and each one in a changed `.sql` file's folder or its `__tests__`. It leases
  one clone from `tests.db`, runs `gate.testDb.command` with the files appended, the lease's env set
  and the clone's URL in `GROUNDWORK_DB_URL`, sharing the heavy lock as builds do, and releases the
  clone however the run ended. A run is stopped past `gate.testDb.timeoutSec` (300 by default).
  redGreen runs a changed database test the same way, on a clone of its own for the base and for head.
- **testsKept** compares the tests in each changed or deleted test file at the base and as the change
  leaves them, by title under their describe blocks. It fails when a base test is gone, unless the
  same file gained a newly titled test to stand for it (a rename) or the change carries the
  `test-move` tag, for tests moved to another layer. It also fails when a test kept under its title
  had at least 8 lines and half of its base lines rewritten: a test that now checks something else
  takes a title that says so. A test moved to another file under its title is kept.
- **sections** refuses a change to a locked scenario or instruction whose exact text the owner has not approved
  (SECTIONS.md). It runs in every check once the config has a `sections` part, no tag exempts it, and it is never
  reused. With `gate.run`, the Stop hook runs it beside the repo's own command.
- **Tags.** `--tags` names what kind of change this is, such as `refactor`, `foundation` or
  `test-only`, and `gate.exempt` maps each tag to the steps it skips; a skipped step passes and
  says `exempt: <tag>`. The steps computed from the change itself live one per file in
  `lib/gate/steps/`.
- `--staged` runs `gate.preCommit` (rules by default) on what is staged, and `--pre-push` runs
  `gate.prePush`; the installed pre-push hook runs the latter, holding the machine-wide `heavy`
  lock (specs/TESTS.md) for the whole gate.
- `--hook`, and the Stop and SubagentStop hooks, block a session from stopping while the gate fails
  on a change, up to `gate.hookBlocks` times (3 by default; checked before the gate runs, and 0 turns
  the hook off while `check` keeps its steps), running `gate.hookSteps` when set and `gate.steps`
  otherwise, then let it stop and report what still fails. A config without a `gate` section is never gated, and neither is a session whose agent-tools
  role (`AGENT_TOOLS_ROLE`) has no file-editing tool, since a reader could fix nothing it was blocked
  on. `gate.run` replaces groundwork's steps with the repo's own command.
- Each failure is appended once, by key, to the store's `observations/gate.jsonl` for tuning.
- INTERFACES.md defines the `--json` report and the exit codes.
