---
title: Tests
summary: Test architecture as a first-class mechanic - every behavior proven at its cheapest layer, every suite inside a time budget, and shared infrastructure that makes parallel runs free.
intent: >
  A suite grows slow through many small choices: a browser test where a function
  call would do, a serial setting nobody explained, a trace kept for every passing
  test, a database shared by every worker. Each looks harmless when added, and
  together they turn a two-minute check into a twenty-minute one. groundwork
  makes the cheap choice the default and the expensive one a stated decision,
  and measures every run, so a slow suite is caught the day it slows.
parent: RUN.md
children: []
sources:
  - lib/tests/**
  - templates/githooks/**
tags: [tests]
---
# Tests

A tuned repo's suites each finish inside their budget, three minutes unless the config says
otherwise. Three things hold that:

1. **Each behavior is proven at the cheapest layer that can prove it.** Layers, cheapest first:
   `unit` (a pure function), `component` (a render without a browser), `server` (a route or
   service against a database, no browser), `e2e` (the real browser, server and database
   together). The code is shaped so the cheap layers can reach the logic: decisions live in
   pure functions, components render state, route handlers delegate to tested services.
2. **Every run is measured.** Each suite writes a JUnit report, so every run leaves per-test
   times, whoever started it.
3. **Infrastructure is shared, never rebuilt.** One build per source fingerprint serves every
   instance, and each worker leases its own database clone from a pool.

## Commands

| Command | Does |
|---|---|
| `groundwork tests run <suite>...` | runs each suite's command, records its wall time and slowest tests, and fails a suite that fails or runs past its budget |
| `groundwork tests report [--json]` | each suite's latest run against its budget, from the records; runs nothing |
| `groundwork tests check [--files <f,...>]` | the test-cost guards on changed lines; see below |
| `groundwork tests build` | the build for the current source fingerprint, from the cache or built once into it |
| `groundwork tests lease db` / `tests release db <identity>` | a database clone from the configured pool, as env lines mapped to the repo's names |

A suite is one of the repo's `commands` (`test`, `e2e`) with a `tests.suites` entry naming its
JUnit report. Records go to the main checkout's `.groundwork/timings/<suite>.jsonl`, so every
worktree's runs land in one place: when, the branch and commit, wall time, test and failure counts,
and the ten slowest tests.

`tests build` hashes the tracked and changed files under `inputs`. A hit links `out` to the cached
build in the main checkout's `.groundwork/cache/builds/`; a miss runs the command once and moves
its output there. The database pool's `acquire` prints JSON; `env` maps its fields into the names
the repo reads, and `prepareInputs` hashes into `{prepareKey}` so a prepared base is rebuilt only
when what it reads changes.

## Guards

`tests check` reads the added lines of the changed files and fails each of these unless a reason
comment sits on the line or the line above. The reason names why the cheaper choice cannot work.

| Guard | Fails | Reason comment |
|---|---|---|
| browser-test | a new test in `e2e.specDir` | `browser: <what only a browser proves>` |
| serial | a setting that runs tests one at a time: Playwright `workers` of 1 or 2, `fullyParallel: false`, `mode: 'serial'`, `describe.serial`, vitest `fileParallelism: false`, jest `--runInBand` | `serial: <the shared state that forces it>` |
| sleep | a fixed wait in a test: `waitForTimeout`, `setTimeout` with a literal, `time.sleep` | `sleep: <why no condition can be awaited>` |
| trace | a trace or video kept for passing tests: `trace` or `video` set to `on` or `retain-on-failure` | `trace: <why>` |

Each refused line and each over-budget run is appended to `.groundwork/observations/gate.jsonl` as
rule `tests-<guard>` or `tests-budget-<suite>`, so `/groundwork:tune` can turn a recurring cost into
a repo-specific rule.

## Config

```jsonc
"tests": {
  "budgetSec": 180,
  "suites": {
    "test": { "junit": "test-results/junit-vitest.xml" },
    "e2e": { "junit": "test-results/junit-e2e.xml" }
  },
  "build": { "command": ["npm", "run", "build"], "out": ".next", "inputs": ["src", "public", "package-lock.json"] },
  "db": {
    "acquire": ["bishs-local-db", "pool:acquire", "--json", "--owner-pid", "{pid}"],
    "release": ["bishs-local-db", "pool:release", "{identity}"],
    "env": { "WRITE_DATABASE_URI": "{url}", "READ_DATABASE_URI": "{url}" },
    "prepareInputs": ["docs/db"]
  }
}
```

`gate.prePush` names suites; `groundwork install` writes a pre-push hook that runs them with
`groundwork tests run`.

## Doctor

`tests` is on when every suite has a JUnit path and its latest record is inside budget; broken
when a suite has no record, failed, or ran over, naming the slowest tests.

`test db` leases one clone, runs `tests.db.verify` against it with the lease's env, and releases
it. `verify` is the repo's own check that a fresh clone holds every table and column the code
reads, so a stale image shows up here by name rather than as every e2e test failing.
