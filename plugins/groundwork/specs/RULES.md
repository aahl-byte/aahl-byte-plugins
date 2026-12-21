---
title: Rules
summary: The repo's rules, each paired with its enforcer, proven against the violation it came from, and held by a ratchet that only falls.
intent: >
  A rule only an agent remembers is a habit. A rule with an enforcer, a fixture
  from the real violation and a ratchet on existing violations holds without
  anyone remembering it, and the guard keeps agents from loosening it.
parent: RUN.md
children: []
sources:
  - lib/rules/**
  - templates/rules.example.mjs
  - examples/rules/**
tags: [rules, ratchet]
---
# Rules

- **Rules live in category files** in the project store's `rules/`, such as `comments.mjs` or
  `files.mjs`. Each file exports a `rules` list, so the file names alone show what the repo
  checks, and related rules share helpers. An entry missing a field its kind needs, or reusing an
  id, does not load; `rules list` and the gate's rules step name it.
- **Rules that come with a tune PR wait** in the store's `rules-pending/<branch>/` until the PR
  merges, since a rule may run a script or import code only the PR adds; the gate never reads them.
  `groundwork rules pending` installs a merged PR's, drops a closed PR's and lists the rest.
- **A rule** is one entry: its id, why, layer, kind, what it reads, its fix, and fixtures: the
  real violation that must fail and sanctioned code that must pass. `examples/rules/` has each kind.
  A sample is one file's `{file, text}`, several files of one change as `{files: [{file, text}]}`
  (for a rule that relates files, such as a test mocking a module the same change edits), or the
  paths a change touches (`{changed}`) or adds (`{added}`).

  | Kind | Reads | Breaks when |
  |---|---|---|
  | `added-lines` | `files` globs, less `exclude` | an added line matches `match` |
  | `unchanged` | `paths` | the change touches one of them |
  | `paths` | `forbid`, less `allow` | the change adds or modifies a matching file |
  | `command` | `run`, given the files `files` lets through, less `exclude` | an output line matches `finding`, whose groups name the file, line and message; a nonzero exit with no finding is itself a violation. A script `run` names that the checkout lacks, such as one a branch cut before the rule's PR merged doesn't hold, puts the rule out of force there: the gate and the ratchet skip it, and the rules step says so |

- **The id is the rule's identity.** Proving, ratcheting and listing all find a rule by id, never
  by file, so a rule can move between categories without changing anything else.
- **`groundwork rules list`** shows each rule beside its enforcer, grouped by category: the table
  agents and people read.
- **`groundwork rules prove <id>|--all`** runs rules against their fixtures, each written to a
  scratch folder so a command rule reads it as a file. An id the store lacks is proven from the
  branch that holds it in `rules-pending/`, so a PR's review can prove a rule before the PR merges;
  an id several branches hold names each branch's `--dir` instead, and a held copy of a rule the
  store also has is named but not proven. A command rule whose script the checkout lacks is not
  proven: the error says to prove it in a checkout that holds the script, such as its PR's worktree. `--dir` proves a staged copy of the rules, such as a tune
  worktree's or a branch's folder in `rules-pending/`.
- **The ratchet** counts a baselined rule's violations across the repo by fingerprint (rule id plus a
  hash of the offending code with whitespace collapsed; for a command rule, the code on the line its
  finding names, or the `code` group of its `finding`), so a fix may move code across files. A
  fingerprint fails when it holds more than both its baseline and its count at the branch's merge
  base, so a baseline lowered on one branch never fails another that started before it. Counts at a
  commit are cached in the store's `cache/ratchet/`, per version of each rule. A baselined rule leaves the gate's rules step for the ratchet
  step. `groundwork ratchet --start <id>` records a rule's existing violations as its first
  baseline; `--update` only lowers counts. Baselines sit in the store's `baselines/<category>.json`.
- **Two rules any repo can take whole** sit in `examples/rules/`. Copy the file into the store's `rules/` to turn it on.
  - `no-code-comments` runs `groundwork comments` and refuses each comment line no tool executes, in TypeScript,
    JavaScript, Python, SQL, shell, CSS, SCSS, Less, YAML, HTML and Dockerfiles. TypeScript and JavaScript are read
    with the TypeScript parser and Python with python3's own; the rest are approximated by scanners in
    `lib/rules/comments/`. Code inside code is read too: a workflow's `run:` script, a `<script>` or `<style>`, a
    `RUN` command, and a quoted SQL string holding a statement or join of its own. Python docstrings and bare strings
    count as comments, except a docstring read when the program runs: its file reads `__doc__` or `getdoc()` for it,
    or a decorator of a framework the file imports registers it, such as click's `command` or MCP's `tool`.
    `DOCSTRING_DECORATORS` names the repo's own. Directives pass only without prose
    beside them, so `-- reason` after an ESLint directive is refused. License headers, shebangs and a test-cost
    guard's reason comment, where the guard reads it, also pass. `ALLOWED_COMMENTS` takes patterns for comments
    the repo's own tools read, each matched against a whole comment line, and `EXCLUDED_FILES` globs to leave out. A
    repo with existing comments runs `groundwork ratchet --start no-code-comments`, which counts comment lines by
    their text.
  - `no-new-documents` refuses adding or modifying a `.md`, `.mdx`, `.txt`, `.rst` or `.adoc` file outside its
    `allow` list: agent instruction files, `INTENT.md` and `INTENT_*.md`, licenses, text that tools read, and `specs/**`. Deleting one passes. A
    rename counts as adding the new path. Give it no baseline, since a baselined path may be modified freely.
- **A `run` that starts with `groundwork`** runs the engine that is checking, not the one on `PATH`.
- **The guard** refuses edits anywhere in the project store from a session running a role, since a
  gated agent that could edit its rules or baselines could turn its own gate off. A session with no
  role, such as a person's own Claude Code session, may edit the store. A `guard` section adds the repo files the
  gate depends on: `doors/`, `.groundwork/timing/`, `.claude/settings.json`, `.githooks/`, every
  Playwright, Vitest and Jest config, and each script a command rule runs. It also adds the repo paths
  in `guard.protect`, which come first; a protect entry's `editableBy` names the agent-tools roles that may still edit it,
  read from `AGENT_TOOLS_ROLE`. It also refuses Bash commands a part that is on replaces, naming the
  tool: `git worktree add` and `remove`, a bare `git stash`, and `pkill` or `killall` while
  `worktrees` is on, and a package install inside a worktree while `sharedDeps` is on; none of them
  while `worktrees.sessionHooks` is false.
