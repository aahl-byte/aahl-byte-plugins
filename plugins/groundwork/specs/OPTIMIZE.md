---
title: Optimize
summary: A runner harness that makes a suite faster on a test-only branch, each change proven by mutation, measured against the noise and audited cold.
intent: >
  A suite over its soft line needs someone whose whole job is its cost. Developers
  pay only for their own tests, so the suite's shared cost belongs to a dedicated
  optimizer. An optimizer that can delete or loosen tests is dangerous, so every
  change has to prove it still catches what the old tests caught.
parent: TESTS.md
children: []
sources:
  - rh/optimize.rh.ts
  - jobs/optimize/**
  - lib/optimize/**
  - briefs/optimize-*.md
tags: [tests, optimizer, harness]
---
# Optimize

`groundwork tests optimize <suite>` runs one round. It leaves a branch holding test files and test
config only, one commit per kept change, and a report. A person or a product such as devpipe decides
what happens to the branch; groundwork never starts a round itself.

```
groundwork tests optimize e2e [--base origin/main] [--branch <name>] [--backlog <file>]
                              [--max-changes 5] [--max-hours 4] [--pairs 3] [--candidates <id,id>]
```

It exits 0 when it kept a change, 3 when nothing was worth doing, which removes the branch, and 1 when
the baseline is red or the round errored. A product imports `harness` from `rh/optimize.rh.ts` and
runs it with `runHarness`, as it runs any harness.

## A round

1. **Baseline.** The suites run `--pairs` times at the branch's head through `tests run --no-observe`.
   Each heavy suite takes the heavy lock for its own run only, so other repos' gates slot in between,
   and a run's wall time leaves out its wait for the lock. A red run is run again once.
2. **Candidates,** in order: the baseline's flaky tests, since a flaky suite makes every keep decision
   noise; then the `--backlog` file's items; then the baseline's profile findings by fast-tests section.
3. **Per candidate, until `--max-changes` are kept or `--max-hours` pass,** stopping only between
   candidates:
   - **The change.** A fresh session in the `optimize` role, with no shell, makes it, or answers
     `proposal` when the saving needs app code, or `nothing`. The harness commits it.
   - **Checks.** The commit may touch only test files and test config: the test globs, the e2e folder,
     runner configs, `.groundwork/timing/` and `tests.optimizer.testPaths`, and nothing the build reads.
     The test-cost guards must pass. A test file that asserts less, or trades a stronger matcher for a
     weaker one, needs a mutation proof in the answer, and no test may mock the module it tests.
   - **Mutation proofs.** For each test the change adds, rewrites, removes, merges or weakens, the
     answer names a mutation of the app code it covers and the tests that must catch it: the test
     itself when new or rewritten, others when removed or merged. The harness applies each mutation,
     runs the catchers through agent-tools' Test or E2E, and restores the file. One must fail.
   - **Measurement.** The parent and the commit run in turn, `--pairs` times each. A `speed` change is
     kept when the median saving beats both half the baseline's spread and 2% of its median, and most
     pairs agree. A `timeouts` or `flakes` change is kept when every run is green and it is no slower.
   - **Audit.** A fresh session in the `audit-tests` role, which never saw the change's reasoning,
     judges what code can't: whether each changed test still proves what its title claims, whether a
     lower-layer replacement covers what the browser test did, whether a test now checks a mock. The
     harness runs any mutation it asks for. A fresh `optimize` session fixes the findings or reverts;
     the fix is checked, proven and run green again. After three rounds, anything unresolved is reverted.
   - **Gate.** `groundwork check --tags optimize` must pass. A repo exempts the per-change allowance
     for the optimizer with `"gate": { "exempt": { "optimize": ["testTime"] } }`.
4. **Proposals.** The three largest by estimate are built in a throwaway worktree, measured, and kept
   as patches in the round folder; the rest stay estimates.

A dropped change is reset off the branch with its reason. A resumed round, `--round <name>`, starts
from its last kept change.

## The report

`<store>/rounds/optimize/<round>/report.json`, with `report.md` beside it, as `OptimizeReport` in
`lib/optimize/types.ts`:

| Field | Holds |
|---|---|
| `outcome` | `improved` or `nothing-worth-doing` |
| `before`, `after` | `{ wallMs, runsMs }`: both suites summed, the median and each run |
| `changes` | each kept change: its candidate, commit, `savedMs`, summary, `mutations` with the test that caught each, `auditorVerdict` and `rounds` |
| `dropped` | each candidate tried and dropped, with why |
| `proposals` | each app-code saving: summary, files, `estimateSec`, measured `savedMs` or null, and its patch |
| `configChanges` | store config the branch can't carry, such as routes naming a removed spec |
| `flakes` | each test that failed or retried in some runs: its failure and in how many of the round's runs |
| `next` | the first candidate not tried |
