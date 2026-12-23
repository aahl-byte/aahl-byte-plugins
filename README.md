# aahl-byte plugins

Claude Code plugins, served from this repo as the `aahl-byte` marketplace.

- **plan-clarity** — multi-facet interactive design review; parallel agents produce risk, execution, logic, data, and layout reviews as a single-file HTML
- **spec-management** — living architecture documentation; audit, create, and maintain spec files with parent/child hierarchy, source tracking, and staleness detection
- **dev-kernel** — end-to-end AI dev pipeline (vision → design → plan → review → execute) built from context-isolated skills
- **notes-architect** — living study-notes sites; decomposes a topic right→left into onion tiers, delegates one sub-agent per page, hosts via docsify (and as one page for the Watchtower viewer), and turns the notes into a narrated explainer-video series drawn in code, narrated by local Chatterbox and checked by Whisper
- **thinking** — habits of clear thought on the page: right-to-left for planning backward from the end state, explaining for building a reader's mental model, writing-style for sentence craft, requirements for Gherkin scenarios and .feature files, requirements-board for reviewing them with the user on one artifact page, and all for the merged toolkit in one load
- **research** — a research programme that makes a wrong result expensive: catalogued questions ranked by kill-risk, criteria audited before they freeze, mutation-tested instruments, adversarial review by tier, results re-derived at fold, a literature scout per question, standing experts, and cloud compute through the `gpu` CLI
- **env-map** — a deterministic map of the agent environment: every hook, script, rule, skill, CLAUDE.md and deny rule acting on a session, drawn as lifecycle, responsibility, dependency and compare views with pattern flags; `env-map check` gates missing why, layer and takes. Page at `.claude/env-map/index.html`, redrawn on each session start
- **agent-tools** — typed MCP tools so agent sessions run with no shell: each tool is one file with zod input and a fixed program, grouped into dev, verify and ops roles; `agent-tools run --role dev --cwd <worktree>` builds the restricted `claude` command line, and every call lands in a ledger
- **groundwork** — tunes a repo into an environment agents can work in unattended: one gate they cannot skip, rules with enforcers and a ratchet, doors and flags, and tune and cleanup harnesses that turn a mistake seen twice into a check. The `groundwork` CLI installs with `npm link` in `plugins/groundwork`

# Plan Clarity

`/pc-review --help`

the plan-clarity plugin generates a static html to reduce the cognitive load of reviewing a plan.
it has the added benefit of improving the quality and clarity of a plan

- see intended diffs
- see data structures and transformations
- outline logic flows and where logic is added, transformed or removed
- see data lifecycles and how this plan will change them
- list questions and concerns categorized and ranked by severity and make it easy to respond to all of them at once.
- outline execution steps and phases with annotations

it currently has a few behaviors that I still want to change
- api page is redundant with logic page
- difficult/slow to make edits
- I would like to make the code diffs more consistent by using real code diffs and applying some sort of comment style syntax for annotations

## screenshots

!TODO - I'll post screenshots in a bit

## dependencies

``` bash
npm i -g bun live-server
```

- `bun` reduces the size of the `node_modules` on disk by using hardlinks. useful when we have multiple reviews.
- live-server auto-updates the html on edit/build

## how to use

call `/pc-review` or `/plan-clarity:pc-review` and point it to the plan or code you want to present. It will decide which phases are appropriate to display and execute sub-agents to build those pages.

a svelte website will be created in `/docs/review/`

``` bash
cd /docs/review/{name} && bun i
```

``` bash
bun dev # see live app - edits appear as they're made, may be annoying as the page tends to reset while you're looking at it
```

``` bash
bun run build && cd dist && live-server index.html # app only refreshes after all changes are made and `bun run build` is called
```
