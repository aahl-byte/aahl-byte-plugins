# Examples

Use these to set up groundwork in a repo and to write its rules. Each one comes from a real repo:
inspection-app, rosm or db-request.

## Pick a config

Copy the config closest to your repo into `.groundwork/config.json`, then change the commands to
your own. A part is on only when its section is in the file, so delete any section you don't want.

- [`configs/minimal.json`](configs/minimal.json) suits any repo with a test command. It gives each
  agent its own worktree and runs the tests before the agent can stop.
- [`configs/nextjs-doors.json`](configs/nextjs-doors.json) is inspection-app's, a Next.js app tested
  with Vitest and Playwright. It turns on every part, including doors (the app's approved components,
  which mark what they render) and the scheduled cleanup round.
- [`configs/nextjs-e2e-gate.json`](configs/nextjs-e2e-gate.json) is rosm's, a Next.js app tested with
  Jest. It runs the full unit suite on every commit and the full e2e suite before every push.
- [`configs/python-cli.json`](configs/python-cli.json) is db-request's, a Python command-line tool
  built with uv and pytest. It needs no ports and has no e2e suite.

## Write a rule

A rule tells the gate what counts as a mistake and what to do instead. Each rule carries two small
samples: the mistake it was written for, which must fail, and correct code, which must pass.

Rules live in category files, one file per subject, each holding a list of rules. Reading the file
names in `.groundwork/rules/` tells you what a repo checks. Each rule also has a kind, set by what
it looks at, and one category can mix kinds:

- [`rules/comments.mjs`](rules/comments.mjs) holds `no-ticket-ids-in-comments`, which reads the
  lines a change adds (kind `added-lines`) and fails a comment that names a ticket such as SR-6126.
- [`rules/files.mjs`](rules/files.mjs) holds two rules. `tsconfig-untouched` checks that a file
  still matches the base branch (kind `unchanged`), and `no-env-files` fails a change that adds an
  env file (kind `paths`).
- [`rules/testing.mjs`](rules/testing.mjs) holds `interactive-testids`, which runs rosm's own
  `lint:testids` script and turns each line it prints into a failure (kind `command`).

These four kinds are a proposal that `specs/RULES.md` will settle.

## See a mistake become a check

When agents make the same mistake twice, groundwork builds something that stops the next agent. It
tries the strongest fix first: change the code's structure so the mistake can't be written, then add
a type, then a lint rule, then a gate rule, then a test. A written instruction comes last, when
nothing else can catch the mistake. The specs call this order the ladder.

- [`tune/gate-rule.md`](tune/gate-rule.md) follows a mistake caused by a tool outside the code, so a
  gate rule is the strongest fix that works.
- [`tune/door.md`](tune/door.md) follows a mistake the code's structure can prevent: the app already
  has the right component, and the agent only needs to find it.
