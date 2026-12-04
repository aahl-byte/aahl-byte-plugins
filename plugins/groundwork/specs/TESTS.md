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
children: [OPTIMIZE.md]
sources:
  - lib/tests/**
  - skills/fast-tests/**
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
2. **Every run is measured and profiled.** Each suite writes a JUnit report and a timeline: every
   setup phase, test module, test and step as a span, so any run can be broken down to where its
   time went, whoever started it.
3. **Infrastructure is shared, never rebuilt.** One build per source fingerprint serves every
   instance, and each worker leases its own database clone from a pool.

## Commands

| Command | Does |
|---|---|
| `groundwork tests run <suite>...` | runs each suite's command, records its wall time and slowest tests, and fails a suite that fails or runs past its hard line |
| `groundwork tests report [--json]` | each suite's latest run against its budget, from the records; runs nothing |
| `groundwork tests profile [<suite>...] [--run <dir>]` | where a run's time went: setup before the first test, test time against the slots, idle slots, CPU use, worker churn, setup phases, steps by their own time (navigation, clicks, expects, each fixture and hook), server requests, module phases, projects, timeouts, slowest files and tests |
| `groundwork tests check [--files <f,...>]` | the test-cost guards on changed lines; see below |
| `groundwork tests build` | the build for the current source fingerprint, from the cache or built once into it |
| `groundwork lock <name> -- <command>` / `lock status` | the command run holding a machine-wide lock, and who holds and waits for each; see the heavy lock below |
| `groundwork tests lease db` / `tests release db <identity>` | a database clone from the configured pool, as env lines mapped to the repo's names; with `-- <command>`, the command run on its own clone |

The profile ends with findings: each names what it measured and the section of the
`groundwork:fast-tests` skill that addresses it, so every run points at its next saving. The skill
is the playbook agents load before changing tests or test infrastructure.

A suite is one of the repo's `commands` (`test`, `e2e`) with a `tests.suites` entry naming its
JUnit report. Records go to the project store's `timings/<suite>.jsonl`, so every checkout's and
worktree's runs land in one place: when, the branch and commit, wall time, test and failure counts,
and the ten slowest tests.

`tests build` hashes the tracked and changed files under `inputs`, with the env the build reads:
`tests.build.env`, each of `tests.build.envFiles` (Next.js's `.env`, `.env.local`, `.env.production` and
`.env.production.local` by default, read even when git ignores them, and their absence), and each process env
value `tests.build.envVars` names (`NEXT_PUBLIC_*` by default), since a build bakes those in. Values enter the key as
hashes. A hit links the cached build in
the main checkout's `.groundwork/cache/builds/` (git-ignored) into `out`, which stays in the repo's
tree so a built server still finds the repo's `node_modules` by walking up; a miss runs the command
once and moves its output there.

- **`out` is a real folder of links,** one per entry of the cached build, never a link to the build
  itself. A build run straight in the checkout, such as `next build`, empties `out` by removing those
  links, so it can't reach the cached files another checkout links.
- **`tests.build.unshared`** names the entries each checkout keeps as its own, `["cache"]` by
  default: Next's build cache stays per checkout and is never cached.
- **A build's links that lead out of it are repointed** when it is cached. Next links each hashed
  external, such as `node_modules/pg-<hash>`, relative to the checkout that built it, and a cached
  server resolves it from the cache. Each such link leads to the same path in the main checkout, or
  stays on the building checkout's path when the main checkout lacks it. A link within the build
  becomes relative.
- **A cached build proves it is whole** with a `.groundwork-build.json` naming its fingerprint,
  entries and outward links, written once the build is in place. A hit whose sentinel is missing or
  wrong, or that lost an entry, or whose outward link leads nowhere, is renamed `<fingerprint>.corrupt-<UTC time>` and built again; the newest two set aside
  are kept for a look. The database pool's `acquire` prints JSON; `env` maps its fields into the names
the repo reads, and `prepareInputs` hashes into `{prepareKey}` so a prepared base is rebuilt only
when what it reads changes.

## The heavy lock

One full browser suite or production build can saturate the machine, so heavy work from every repo
takes turns behind one machine-wide lock. `groundwork lock <name> -- <command>` runs the command
holding an flock(1) on `<data root>/locks/<name>.lock`, so the lock goes when the command ends however
it ends, and exits with the command's code.

- **Who holds it** is written beside the lock while the command runs: its pid, repo, branch, command
  and start time. A run that finds the lock busy prints that, and `--wait-msg <text>` after it, lists
  itself as a waiter, and blocks.
- **`groundwork lock status [--json]`** lists each lock's holder and waiters. A record left by a
  process that has exited, or whose pid the kernel has since given another process, is removed when
  the locks are read.
- **A nested lock of a name already held passes straight through**: the holder's command runs with
  `GROUNDWORK_LOCKS` naming it, so a pre-push gate whose heavy suite takes the lock again never waits
  on itself.

- **Exclusive or shared.** `--shared` holds it beside other shared holders. A plain take holds it
  alone, and a waiting exclusive taker goes ahead of shared takers that arrive after it, through a
  turnstile every taker passes. `--polite` takes it alone without the turnstile: it waits for a moment
  nothing holds the lock and never holds up shared work behind it.
- **Slots.** `--slot <class>` holds the lock shared and then one of the class's slots, so only that
  many such holders run at once while other shared work runs beside them. The count is
  `locks.slots.<class>` in the data root's `config.jsonc` (2 by default). The lock always comes before
  the slot, so a slot holder never waits on the lock, and a take nested in a slot holder, or in an
  exclusive holder, passes straight through.
- **`--timeout-sec <n>`** runs the command in a process group of its own and stops the whole group `n`
  seconds after everything is held, exiting 124.

The `heavy` lock is taken alone by a full run of a suite whose `tests.suites.<suite>.heavy` is true, by
`check --pre-push` for the whole gate, and by `tests run --exclusive`, the optimizer's measured runs,
which add `--polite` since they are background work. groundwork's own improvement loops (tune, cleanup,
the optimizer, the fleet round and review) are background harnesses: they run with `GROUNDWORK_POLITE=1`,
so every exclusive take beneath them, a heavy suite or a pre-push gate inside their gate included, is
polite, and a ticket's gate or E2E never queues behind them. Check's CPU-heavy steps, other suite runs, builds
on a cache miss, and agent-tools' Test, E2E and Capture hold it shared. A browser suite run shared and
agent-tools' E2E also hold an `e2e` slot, since one browser run can take a third of the machine's memory.
A suite marked `tests.suites.<suite>.light` runs a few of its files without the lock, and so does check's
`testRelated` when the unit suite is light, so a small run never queues behind a full browser run; it still
stops at its timeout. A full run of a light suite, or one with `--exclusive`, takes the lock as before.
A browser suite's file runs keep the lock and their `e2e` slot whether or not it is light.

## Timelines

`tests run` gives each run a folder under the store's `timings/runs/` and names
its `timeline.jsonl` in `GROUNDWORK_TIMELINE` for every process the run starts. Each line is a span
(`lib/tests/timeline.ts`): a name, a category (`suite`, `setup`, `module`, `test`, `step`), start
and end in epoch milliseconds, and the worker, project, file and kind it belongs to.

- **Runners** write tests and steps through groundwork's reporters, which `groundwork install`
  puts in `.groundwork/timing/`: `playwright.mjs` records every test and every step, from hooks and
  fixtures to each action and expect; `vitest.mjs` records each module with its environment,
  prepare, collect and setup times and its slowest imports, and each test; `jest.mjs` records each
  test file with its environment, setup, collect and test times, and each test. Jest tells a
  reporter nothing about its workers, so a Jest run's slots are its peak number of files at once.
- **Setup code** records its own phases with `span(name, fn)` from `.groundwork/timing/span.mjs`:
  global setup, builds, server starts, database leases. Any language can append the same JSON line.
- **groundwork's own steps** (`tests build`, `tests lease db`, `tests release db`) record themselves.
- **The app's server** records each request it handles with `serverSpan(name, headers, fn)` from
  `span.mjs`. A test sends its span id in the `x-groundwork-test` header (`testHeaderValue(testInfo)`
  through `setExtraHTTPHeaders`), so each server span names the test that caused it and the profile
  shows how much of the test time the server spent.
- **`tests run`** samples the machine's CPU every half second, so the profile shows whether a run
  was CPU-bound or waiting, and how much room more workers have.

A run whose runner wrote no test spans is unprofiled, and `tests run` fails it like a run with no
JUnit report. A run that exits nonzero before any test runs did not run: its setup failed, such as the
build, the server or the database lease, so the gate asks for the setup to be fixed and shows the run's
last 20 lines, which the record keeps as `outputTail`. A run that exits nonzero with tests run and none
failing exited: when its timeline shows a test failing a try and passing a retry, the record keeps it in
`flaky` and the gate names it, since a runner such as Playwright with `failOnFlakyTests` fails the run for
it; otherwise the gate shows the run's last lines.

Each run goes in a process group of its own, ended with the groundwork process that started it however
that process ends, SIGKILL included (a detached reaper, `bin/reaper.mjs`, holds a pipe from it). A run
that passes its timeout, `timeoutSec` (5 times its hard line, at least 30 min, by default; counted from
when it holds the heavy lock), has its whole group stopped and is recorded `timedOut`, which blocks the
gate with its last lines.

## Guards

`tests check` reads the added lines of the changed files and fails each of these unless a reason
comment sits on the line or the line above. The reason names why the cheaper choice cannot work.
The gate runs them as its `testCost` step.

| Guard | Fails | Reason comment |
|---|---|---|
| browser-test | a new test in `e2e.specDir` | `browser: <what only a browser proves>` |
| serial | a setting that runs tests one at a time: Playwright `workers` of 1 or 2, `fullyParallel: false`, `mode: 'serial'`, `describe.serial`, vitest `fileParallelism: false`, jest `--runInBand` | `serial: <the shared state that forces it>` |
| sleep | a fixed wait in a test: `waitForTimeout`, `setTimeout` with a literal, `time.sleep` | `sleep: <why no condition can be awaited>` |
| trace | a trace or video kept for passing tests: `trace` or `video` set to `on` or `retain-on-failure` | `trace: <why>` |
| timeout | a raised timeout in a test or runner config: `test.setTimeout`, `test.slow`, any `timeout` of 2 s or more | `slow: <why it needs longer>` |
| focus | a focused test: `.only`, `fit`, `fdescribe` | none; a focused test always fails |
| skip | a skipped test: `.skip`, `.fixme`, `xit`, `xdescribe` | `skip: <what it waits on>` |

Timeouts sit close to what a test really costs, so a broken test fails in about a second and is
retried, rather than waiting out a long default. `assess` flags an e2e config left on the runner's
defaults, and the profile lists tests that timed out or passed using half their timeout or more.

Each refused line is appended to the store's `observations/gate.jsonl` as rule `tests-<guard>`, so
`/groundwork:tune` can turn a recurring cost into a repo-specific rule.

## Budgets

Each change pays for its own tests, and the whole suite's cost belongs to a dedicated optimizer, so a
developer's change is never held up by a suite it didn't slow down.

- **The soft line,** `budgetSec` (180 by default), is where the optimizer (specs/OPTIMIZE.md) starts. A run over it
  passes, says it is over its soft line, and is recorded as rule `tests-soft-budget`, whose
  `what` names the suite; a consumer that runs the optimizer watches for it.
- **The hard line,** `hardBudgetSec` (360 by default), fails `tests run`, the gate's suite steps and
  doctor, and is recorded as rule `tests-hard-budget`.
- **The change's allowance,** `changeBudgetSec`, is the most slot time the change's own new and
  edited tests may take; the gate's `testTime` step (specs/GATE.md) holds each change to it.

Both lines, and `timeoutSec`, are set per suite under `tests.suites.<suite>` or as the default under `tests`.

## Config

```jsonc
"tests": {
  "budgetSec": 150,
  "hardBudgetSec": 360,
  "changeBudgetSec": 30,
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

`gate.prePush` names the gate steps to run before a push, suites among them; `groundwork install`
writes a pre-push hook that runs them with `groundwork check --pre-push`, where each suite runs
through `tests run` and is timed against its lines.

A lease belongs to the process named by `--owner-pid` (the caller's parent by default) and lasts
until `tests release db`, until that process exits, or until its TTL runs out. `--ttl <min>`,
`--tag <tag>` and `--setup <dir>` ask the pool for a longer TTL, a tagged base and a folder of setup
SQL; `tests.db.options` says how the repo's acquire command takes each, such as
`"ttl": ["--ttl", "{ttl}"]`, and a lease asking for one the config can't pass is refused.
`tests.db.setup` makes the branch's schema part of every clone: groundwork runs it in the checkout
before each lease that names no `--setup`, and passes the folder it prints, such as the branch's
schema scripts in apply order, as the lease's setup. The same folder seeds data every clone needs, for
the tests and the app alike. Data the repo's own tests must start without, such as a test user's
settings that E2E expects bare, goes in agent-tools' `app.seed` instead, which only the App tools and
Capture apply. A command run by `tests lease db --` also gets the clone's url in
`GROUNDWORK_DB_URL`, whatever the repo's own env names are. A command that prints nothing adds no setup;
one that fails fails the lease. Every lease takes it, whoever asks: the gate, `tests run`, `tests
lease db` and agent-tools' database tools. A walk or a long session that makes many
requests to a running app holds one lease by passing the pid of the process that lives as long as it.

`tests lease db -- <command>` runs one command on its own clone: it leases the clone for itself, runs
the command with the lease's env, releases the clone however the command ended, and exits with the
command's code. agent-tools' Test and E2E run this way when a call asks for a database.

### Database tests

A database test runs code against a real database, so SQL is proven by executing it rather than by
reading its text. Database tests are named `*.db.test.*` (or the globs `gate.testDb.tests` gives),
read the clone's URL from `GROUNDWORK_DB_URL`, and run only through `gate.testDb.command`, which the
gate gives a leased clone. The repo keeps them out of its plain unit runs, the pre-commit hook's
included, with one pattern in its main Jest config:

```js
testPathIgnorePatterns: ["/node_modules/", "\\.db\\.test\\.[jt]sx?$"],
```

The recommended `gate.testDb.command` runs the main config with both settings overridden on the command
line, so it needs no second config and works on branches that predate one:

```json
"testDb": { "command": ["npx", "jest", "--testMatch=**/*.db.test.[jt]s?(x)", "--testPathIgnorePatterns=/node_modules/", "--ci", "--runTestsByPath"] }
```

The gate appends the test files straight after the command, so its order matters. Jest's parser
takes every word after a list option such as `--testPathIgnorePatterns` as one more entry, the files
included; then no file reaches Jest, and `--runTestsByPath` runs the whole suite. So give each list
option in `=` form, put them first, and end on a boolean flag. `--runTestsByPath` keeps Jest from
reading a path such as `app/[loc]/x.db.test.ts` as a pattern; it still applies `testMatch` and the
ignore patterns, which is why both are overridden.

A repo with its own database config can use `["npx", "jest", "-c", "jest.db.config.js", "--ci",
"--runTestsByPath"]` instead, where that config spreads the main one and sets `testMatch` to the
database tests and `testPathIgnorePatterns` to `["/node_modules/"]`. When the main config is
TypeScript or exports an async factory, as `next/jest` does, the database config can't `require` it;
it awaits the factory itself, or the repo uses the recommended command above.

## Doctor

`tests` is on when every suite has a JUnit path and its latest record passed inside its hard line;
broken when a suite has no record, failed, or ran over its hard line, naming the slowest tests.

`test db` leases one clone, runs `tests.db.verify` against it with the lease's env, and releases
it. `verify` is the repo's own check that a fresh clone holds every table and column the code
reads, so a stale image shows up here by name rather than as every e2e test failing.
