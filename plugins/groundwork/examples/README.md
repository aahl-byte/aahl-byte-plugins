# Examples

Use these to set up groundwork in a repo and to write its rules. Each one comes from a real repo:
inspection-app, rosm or db-request.

## Pick a config

Copy the config closest to your repo into its project store, `~/.groundwork/<project>/config.jsonc`,
then change the commands to
your own. Each config's comments say what each section turns on and how groundwork uses it. A part is on only when its section is in the file, so delete any section you don't want.

- [`configs/minimal.jsonc`](configs/minimal.jsonc) suits any repo with a test command. It gives each
  agent its own worktree and runs the tests before the agent can stop.
- [`configs/nextjs-doors.jsonc`](configs/nextjs-doors.jsonc) is inspection-app's, a Next.js app tested
  with Vitest and Playwright. It turns on every part, including doors (the app's approved components,
  which mark what they render) and the scheduled cleanup round.
- [`configs/nextjs-e2e-gate.jsonc`](configs/nextjs-e2e-gate.jsonc) is rosm's, a Next.js app tested with
  Jest. It runs the full unit suite on every commit and the full e2e suite before every push.
- [`configs/python-cli.jsonc`](configs/python-cli.jsonc) is db-request's, a Python command-line tool
  built with uv and pytest. It needs no ports and has no e2e suite.

## Write a rule

A rule tells the gate what counts as a mistake and what to do instead. Each rule carries two small
samples: the mistake it was written for, which must fail, and correct code, which must pass.

Rules live in category files, one file per subject, each holding a list of rules. Reading the file
names in the store's `rules/` tells you what a repo checks. Each rule also has a kind, set by what
it looks at, and one category can mix kinds:

- [`rules/comments.mjs`](rules/comments.mjs) holds `no-ticket-ids-in-comments`, which reads the
  lines a change adds (kind `added-lines`) and fails a comment that names a ticket such as SR-6126.
- [`rules/files.mjs`](rules/files.mjs) holds two rules. `tsconfig-untouched` checks that a file
  still matches the base branch (kind `unchanged`), and `no-env-files` fails a change that adds an
  env file (kind `paths`).
- [`rules/testing.mjs`](rules/testing.mjs) holds `interactive-testids`, which runs rosm's own
  `lint:testids` script and turns each line it prints into a failure (kind `command`).

- [`rules/no-code-comments.mjs`](rules/no-code-comments.mjs) holds `no-code-comments`, which refuses
  a comment no tool executes (kind `command`). Any repo can copy it as it is.
- [`rules/no-new-documents.mjs`](rules/no-new-documents.mjs) holds `no-new-documents`, which refuses a
  new or edited document outside its allow list (kind `paths`). Any repo can copy it and change the list.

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

## Records groundwork keeps

These are samples of every file groundwork writes into a repo, in the folders they'd sit in. Files
people edit are JSON with comments (`.jsonc`), and their comments explain each part. Files code
writes stay strict JSON or JSON lines, and each folder's README explains them. Files
marked *real* are copied from inspection-app or groundwork's own test fixtures and trimmed. The rest are illustrative: they
follow the formats in `schemas/`, built around inspection-app's real rules and tools.

| Sample | Where it lives in a repo | Written by | Data |
|---|---|---|---|
| [`records/observations/`](records/observations/) | `<store>/observations/<source>.jsonl` | the gate, as it fails, and `groundwork observe` for the other sources | illustrative |
| [`records/baselines/testing.json`](records/baselines/testing.json) | `<store>/baselines/<category>.json` | `groundwork ratchet --update`, and nothing else | illustrative |
| [`records/rounds/tune/`](records/rounds/tune/) | `<store>/rounds/tune/` | the tune RH: classify's classes, each builder's result, one run record per class | illustrative |
| [`records/rounds/cleanup/`](records/rounds/cleanup/) | `<store>/rounds/cleanup/` | the cleanup RH: report, triage and one run record per item | real, from inspection-app's round 0 |
| [`records/cleanup/seeds.jsonc`](records/cleanup/seeds.jsonc) | the path in `cleanup.seeds` | a person, listing known leaks for the first round | real, from inspection-app |
| [`records/doors/config.jsonc`](records/doors/config.jsonc) | `doors/config.json` | `groundwork doors install`, then a person | real, from inspection-app |
| [`records/doors/flags.jsonc`](records/doors/flags.jsonc) | `doors/flags.json` | cleanup and tune rounds | real, from the doors test fixture; one flag of each kind |

The observation samples are built to be read together. Two `tsconfig.json` failures in `gate.jsonl`,
two tool requests in `requests.jsonl` and two raw note inputs in `cleanup.jsonl` become the three
classes in `records/rounds/tune/2026-11-28/classes.json`. The single misses in `gate.jsonl` and
`todo.jsonl` show up there as skipped, because each was seen only once.

## What commands print

Every read command takes `--json`. These samples show what it prints, built from inspection-app's
real setup.

| Sample | Command |
|---|---|
| [`output/assess.json`](output/assess.json) | `groundwork assess --json`: what adopt found, and the TODOs it leaves for a person |
| [`output/doctor.json`](output/doctor.json) | `groundwork doctor --json`: each part on, off, or broken with its fix |
| [`output/check.json`](output/check.json) | `groundwork check --json`: each gate step, and each failure with its fix |
| [`output/rules-prove.json`](output/rules-prove.json) | `groundwork rules prove <id> --json`: each sample and whether it failed or passed as it should |
