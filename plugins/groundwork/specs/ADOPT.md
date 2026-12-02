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
| Init | `groundwork init [--redetect]` | the store's `config.jsonc`, each section explained in place and each guess under a `// TODO:` line; refuses when the config exists, unless `--redetect` writes it afresh carrying the `consumers` section over, or when the repo's todo store isn't linked |
| Install | `groundwork install` | the parts the config turns on; running it twice changes nothing |
| Doctor | `groundwork doctor` | per part: on, off, or broken with the fix; exit 1 while any part is broken |

`/groundwork:adopt` runs the four in order and settles each TODO with the person.

- **Init turns on only what runs.** It writes `commands`, `e2e`, `tests`, `gate` and, with a
  `.TODO` store, `questions`. A repo's own `scripts/wt.*` and `scripts/check.*` become
  `worktrees.run` and `gate.run`, and the base, port variable and gate base variable those scripts
  name beat a guess from git. Rules, guard, observe, doors and cleanup stay off until a person adds
  their sections.
- **Worktrees are opt-in.** Init writes the `worktrees` section commented out under a TODO, since
  turning it on makes the guard refuse `git worktree add`, `git stash` and `pkill` in every session.
  Uncommenting it brings its own TODOs live.
- **Init's `gate.steps` start with `rules` and `ratchet`**, then `testCost` when `tests` is on, then
  typecheck, lint and testRelated as the repo has them.
- **A repo with no remote is local-only.** Its base is its own `main` or `master` branch, and since
  nothing is pushed, init sets `gate.preCommit` to the gate's steps in place of `gate.prePush`.
- **`consumers` belongs to other tools.** A tool built on groundwork keeps its own section there, such as
  `consumers.devpipe`. groundwork never reads or validates inside it, and `init --redetect` carries it
  over as it was.
- **Init leaves the Stop hook off** (`hookBlocks: 0`, with a TODO to raise it to 3), so sessions in a
  repo still settling its config aren't held by a gate nobody has seen pass.
- **Jest's `testRelated` passes `--passWithNoTests`**, so a change no test imports passes.
  `vitest related --run` already exits 0 when it finds no related test.
- **Assess reads the tests before anything runs:** test files per layer, e2e tests, whether each
  runner writes a JUnit report and a groundwork timeline, and the standing costs the test guards
  would refuse today. A runner's reporters count whether its config or its package script names
  them. For Jest, the unit files are those its `testMatch` or `testRegex` selects less its
  `testPathIgnorePatterns`, read from the config text, with Jest's defaults where it names none.
- **Assess names what breaks a fresh worktree:** a registry config that reads an env var this
  environment lacks, such as `${GITHUB_TOKEN}` in `.npmrc`, and a git-ignored code file that
  tracked code imports, which a fresh worktree lacks until something generates it.
- **Init says how to add the missing reporters** for each runner: `jest-junit` and `jest.mjs` for
  Jest, Vitest's `junit` and `vitest.mjs`, Playwright's `junit` and `playwright.mjs`. Playwright counts
  as the repo's e2e runner only with a Playwright config beside the dependency.
- **A TODO is settled by deleting its line.** Doctor reports the config broken while any remains.
- **Install scaffolds four parts.** `records` adds groundwork's local records and build cache to
  `.gitignore`; `timing` writes the span helper and the timeline reporter of each runner the repo uses;
  `hooks` writes the pre-push hook that runs `gate.prePush`'s suites, the pre-commit hook that runs
  `gate.preCommit` on what is staged, and the worktree hooks unless `worktrees.run.new` or
  `worktrees.sessionHooks: false` says the repo's worktrees aren't groundwork's; `rules` makes the
  rules and baselines folders; `doors` runs `groundwork doors install`, with `--cleanup` while
  `cleanup` is on. `--part` runs one.
- **A part whose engine is not built** is off while its section is absent and broken while it is
  present. Until `groundwork check` and `groundwork wt` are built, the gate and worktrees are on only
  through `gate.run` and `worktrees.run`, and `gate.prePush` may name only suites.
