---
name: fast-tests
description: Load before writing or changing tests, test configs, test fixtures or test infrastructure (builds, servers, databases, workers), before refactoring code so it can be tested more cheaply, and whenever a suite runs over its budget or `groundwork tests profile` reports a finding. Covers how a suite stays inside three minutes with each test at tens of milliseconds - proving each behavior at its cheapest layer, shaping the code so the cheap layers reach it, setting up shared infrastructure once per run, keeping the browser warm, failing fast, overlapping waits - and how to read a profile to find the next saving.
---

# Fast tests

A suite finishes inside its budget, three minutes by default, and a browser test costs tens of
milliseconds. Suites reach twenty minutes through many small choices, each harmless when added, so
every choice here is made on purpose and checked against the profile.

Work in this order. Each step shrinks what the next one has to speed up, and parallelism comes last
because it only hides cost that the earlier steps remove.

1. Prove each behavior at its cheapest layer.
2. Shape the code so the cheap layers can reach the logic.
3. Set up shared infrastructure once per run.
4. Make each remaining browser test cheap.
5. Fail fast.
6. Overlap the waiting.

Measure every change with `groundwork tests run <suite>` and `groundwork tests profile <suite>`.
Never time a suite by running it just to watch the clock, and never cut a run off at the budget: a
partial run says nothing about where the time went. Read the last profile instead.

## 1. The cheapest layer that proves it

Layers, cheapest first: **unit** (a pure function), **component** (a render without a browser),
**server** (a route or service against a database, no browser), **e2e** (browser, server and
database together). A browser test is right only for what nothing else can prove: layout and
geometry, canvas, barcode decoding, IndexedDB across a reload, real cookies and redirects, the
content security policy, and journeys across screens. Every new e2e test carries
`// browser: <what only a browser proves>`.

Before adding a test, look for one that already proves the behavior. Before deleting a test as a
duplicate, break the code it covers and watch the remaining test fail.

A viewport repeat (tablet beside phone) earns its run only for layout; tag those `@layout` and run
the second viewport on the tag alone.

## 2. Code the cheap layers can reach

A behavior gets proven in a browser only because its logic is trapped where nothing cheaper can
call it. Move it out, keeping behavior identical:

- Decisions (what to show, what may be sent, the order of exit checks) live in pure functions.
- Components render the state they are given.
- Route handlers and server actions delegate to services with their own tests.
- A screen's data comes with the page from the server render, never from a fan of client fetches
  after hydration. That removes a whole round trip from every navigation, for users and tests
  alike.
- A shared value (a 44px tap target, a timeout) is one token, checked by a lint rule, never a
  literal copied into many files and measured by a browser.

## 3. Infrastructure once per run

- **One build per source fingerprint**, cached and linked into every worktree: `groundwork tests
  build`. Settings that differ between test servers are read at runtime, so one build serves them
  all; anything inlined at build time forces a second build.
- **One database clone per worker**, leased from a warm pool: `groundwork tests lease db`. A clone
  costs a few hundred KB and about a second, and a prepared base (pending SQL, seed rows) is built
  once per hash of its inputs. Shared databases make tests see each other's rows.
- **Servers and clones live for the whole run**, held by global setup and handed to workers by
  `parallelIndex`. Playwright restarts a worker whenever its project changes or a file overrides a
  worker-scoped option, so expensive state in a worker fixture is rebuilt on every restart.
- **Warm each server** by requesting its main routes before the first test; a cold server costs
  about 0.7 s on its first test.
- **Caching is off** in test servers, so one clone's data never answers for another.
- **`tests.db.verify`** checks that a fresh clone holds every table and column the code reads, so a
  stale image is named by `groundwork doctor` instead of failing every test.

## 4. A cheap browser test

Measured on Chromium with a 20-chunk, 660 KB page: a fresh context costs about 40 ms and its first
navigation about 130 ms; a reused page navigates in about 25 ms because its HTTP and code caches
hit.

- **Keep one page per worker and reset between tests**: go to `about:blank`, clear cookies, local
  and session storage, IndexedDB and service workers, and reset the app's own client state. Check
  at each test's start that storage is empty, and rerun a sample of tests in fresh contexts so a
  test that passes only on leftovers is caught.
- **A persistent profile per worker** shares the disk and code cache across pages and relaunches;
  warm one profile and copy it per worker with `cp --reflink`. Separate contexts in one browser
  share nothing.
- **Navigate inside the loaded app** when the test is about a screen, not about loading it.
- **Few actions per test.** A click costs 40-60 ms of actionability checks plus the app's
  re-render; `force: true` skips the checks but clicks covered or disabled elements, so keep it out
  of general use.
- **Wait on the exact condition.** Locator assertions retry at 0, 20, 50, 100 and 500 ms;
  `expect.poll` defaults to `[100, 250, 500, 1000]`, so pass `{ intervals: [10, 25, 50, 100] }`.
- **No fixed sleeps** (`// sleep:` only where nothing can be awaited), no animations (an init script
  zeroing animation and transition), no link prefetch in test builds, and slow external work
  stubbed (OCR, mail, media) with one test kept on the real thing.
- **Traces and video only on a retry.** A trace adds about 20 ms per test and video about 95 ms.
  One retry with failures on flaky tests keeps the trace without letting a flake pass.
- **Keep Playwright's default headless shell**; new headless is slower to launch and to open
  contexts.

For Vitest, run pure-logic tests in `node` and keep `jsdom` for files that render; run files in
parallel; and read the profile's module phases, since environment setup and imports often cost
more than the tests.

## 5. Fail fast

Timeouts sit near what a step really costs: about a second for actions and expects on a local
server, a few seconds per test. A broken test then fails in about a second and is retried, rather
than holding a worker for the runner's 30-second default. Raising one needs `// slow: <why>`. The
profile lists tests that timed out or used half their timeout.

## 6. Overlap the waiting

Most of a browser test is waiting on the server, the network or a render. When the profile shows
the CPU below about half busy, more workers fill that waiting; servers are the CPU-heavy part, so
run a few shared servers and many browser workers, each with its own clone selected per request.
Lease the next clone and reset the next page in the background while a test runs. Stop adding
workers where the profile shows the CPU above 90% for most of the run.

## Reading a profile

`groundwork tests profile` ends with findings, each naming what it saw and the step above that
addresses it. The lines to read first:

| Profile line | What it means | Step |
|---|---|---|
| before the first test is a large share of the wall | build, leases or server starts in the critical path | 3 |
| worker processes well above slots | workers restart and rebuild their state | 3 |
| a worker's first test far slower than later ones | cold servers or browsers | 3, 4 |
| idle slots a large share of slot time | the run waits on a few long tests or on setup | 1, 2 |
| Navigate, Create or the page fixture among the top steps | full page loads and fresh contexts per test | 4 |
| `Expect poll` steps at 100 ms or more | default poll intervals | 4 |
| server requests a large share of test time | the app's own latency; local requests should take single-digit ms | 2 |
| module environmentSetup or collect above tests | test environment and imports per file | 4 |
| timed out, or near timeout | tests waiting on something that will not come | 5 |
| CPU mean low with idle slots | room for more workers | 6 |

Instrument new setup with `span(name, fn)` and server handlers with `serverSpan(name, headers, fn)`
from `.groundwork/timing/span.mjs`, so the next profile shows them. `specs/TESTS.md` is the
contract behind every command named here.
