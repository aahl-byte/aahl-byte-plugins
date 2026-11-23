# Examples

Real cases from inspection-app and rosm, each showing one way to use groundwork. Start from the one
closest to your repo. The rule shapes are the proposal `specs/RULES.md` will settle.

## Configs: fitting a repo

| Example | Repo shape | What it turns on |
|---|---|---|
| [`configs/minimal.json`](configs/minimal.json) | any repo with a test command | worktrees and a gate that runs the tests |
| [`configs/nextjs-doors.json`](configs/nextjs-doors.json) | Next.js app with Vitest and Playwright (inspection-app) | every part: worktrees with ports, a diff gate, rules and ratchet, guard, doors, cleanup, observe |
| [`configs/nextjs-e2e-gate.json`](configs/nextjs-e2e-gate.json) | Next.js app with Jest and a full e2e suite on push (rosm) | full unit suite on commit, build and e2e on push, no doors yet |
| [`configs/python-cli.json`](configs/python-cli.json) | Python CLI on uv and pytest (db-request) | worktrees, rules and tests; no ports, no e2e |

## Rules: one per kind

| Example | Kind | Checks |
|---|---|---|
| [`rules/no-ticket-ids-in-comments.mjs`](rules/no-ticket-ids-in-comments.mjs) | `added-lines` | a pattern on the lines a change adds |
| [`rules/tsconfig-untouched.mjs`](rules/tsconfig-untouched.mjs) | `unchanged` | a file that must match the base |
| [`rules/no-env-files.mjs`](rules/no-env-files.mjs) | `paths` | files that must not be added |
| [`rules/interactive-testids.mjs`](rules/interactive-testids.mjs) | `command` | a repo's existing audit script, one finding per line |

## Tune: from a repeated mistake to an enforcer

| Example | Rung on the ladder | Why that rung |
|---|---|---|
| [`tune/gate-rule.md`](tune/gate-rule.md) | gate rule | a tool outside the code causes it, so nothing higher can stop it |
| [`tune/door.md`](tune/door.md) | architecture | a sanctioned component exists; the agent has to find it |
