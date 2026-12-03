# agent-tools

Agent sessions run with no Bash tool. Each role gets a few built-in file tools and a set of typed MCP tools, and each tool runs one fixed program with an argv array built from its typed input. A tool's limits live in its own file, so no guard script has to patch shell commands one rule at a time.

```
/plugin install agent-tools --marketplace aahl-byte/aahl-byte-plugins
```

## Run a session

```
agent-tools run --role dev --cwd <worktree> --model haiku --effort low -- "<prompt>"
```

The launcher runs `claude` in `<worktree>` with:

```
claude -p --tools Read,Edit,Write,Grep,Glob --strict-mcp-config --mcp-config '<role servers>' \
  --allowedTools Read,Edit,Write,Grep,Glob,mcp__dev__Test,... --permission-mode dontAsk --model haiku --effort low "<prompt>"
```

`--tools` limits the built-in tools to the role's list, so Bash is never loaded. `--strict-mcp-config` drops every MCP server but the role's own. `dontAsk` denies anything `--allowedTools` doesn't name. Arguments after `--` go to `claude` unchanged, such as `--output-format stream-json` or `--max-budget-usd 1`. `--dry-run` prints the command instead of running it. `agent-tools roles` and `agent-tools tools` list what exists.

On first use the launcher installs the MCP SDK and zod from the pinned lockfile (`npm ci`).

## Roles

| Role | Built-in | MCP tools |
|---|---|---|
| `dev` | Read, Edit, Write, Grep, Glob | Test, Check, Build, the git reads, Todo_Get, Todo_Notes, Todo_Logs, Todo_List, Todo_Note, Todo_Log, Groundwork_RulesList, Groundwork_RuleProve, Groundwork_RatchetStatus, RequestTool |
| `verify` | Read, Grep, Glob | Test, Check, Build, the git reads, E2E, Todo_Get, Todo_Notes, Todo_Logs, Todo_List, Groundwork_RulesList, Groundwork_RuleProve, RequestTool, the Playwright browser tools |
| `cleanup` | Read, Edit, Write, Grep, Glob | Test, Check, Build, E2E, the git reads, Groundwork_DoorsCheck, Groundwork_CleanupReport, RequestTool |
| `ops` | Read, Grep, Glob | every todo tool, every jira tool, every wt-session tool, RequestTool |
| `optimize` | Read, Edit, Write, Grep, Glob | Test, Check, Build, E2E, the git reads, Groundwork_TestsProfile, Groundwork_RulesList, RequestTool |
| `audit-tests` | Read, Grep, Glob | Test, Build, E2E, the git reads, Groundwork_TestsProfile, RequestTool |
| `devpipe-look` | Read | RequestTool |
| `devpipe-read` | Read, Grep, Glob, Skill | the git reads, Todo_Get, Todo_Notes, Todo_Logs, Todo_List, Specs_Tree, Devpipe_Spinoff, RequestTool |
| `devpipe-investigate` | Read, Grep, Glob, Skill | devpipe-read's, plus Db_Query, Db_Schema and the LocalDb tools |
| `devpipe-write` | Read, Write, Edit, Grep, Glob, Skill | devpipe-read's, plus Db_Query, Db_Schema, LocalDb_Read, LocalDb_Write and LocalDb_Reset on its own clone, Devpipe_Scout, Devpipe_Check, Capture, Lint and Groundwork_DoorsCheck |
| `devpipe-plan` | Read, Write, Edit, Grep, Glob, Skill | devpipe-write's, plus Devpipe_PlanCheck |
| `devpipe-build` | Read, Write, Edit, Grep, Glob, Skill | devpipe-investigate's, plus Devpipe_Scout, Devpipe_Check, Test, Check, Lint, Build, E2E, DbRequest_Lint, Groundwork_DoorsCheck and the App tools |
| `devpipe-review` | Read, Write, Edit, Grep, Glob, Skill | devpipe-build's without Check: the reviewer works from the gate record the harness ran at the implementer's head, and the gate after the phase judges its own |

The git reads are Git_Status, Git_Diff, Git_Log, Git_Show and Git_Blame. Git_Status with `mainCheckout` reads the repo's main checkout, so a worktree session can confirm it left that untouched; Git_Diff with `base` and `head` reads another branch against a base. `cleanup` is the role groundwork's cleanup harness gives each cleaner session: one triaged item, no shell, and the doors flag checker and cleanup report as typed tools.

A role is a JSON file in `roles/`. Each MCP server starts with `--only <its tools>`, so a tool the role lacks is never listed to the model. A role's `disallowedTools` go to `claude --disallowedTools`: `devpipe-build` denies `Skill(test-driven-development)`, since its sessions follow devpipe's run-loop skill.

Db_Query runs each query with a server-side `statement_timeout`, so a slow query is canceled in seconds and the call says to narrow it. The limit is `dbQuery.timeoutSec` in `.claude/agent-tools.json` (60 s by default); a call's `timeoutSec` asks for more, up to `dbQuery.maxTimeoutSec` (300 s by default).

The `devpipe-*` roles are the ones devpipe's agent types run under. Only they grant `explore-db`, `devpipe` and `db-request`, and of `db-request` only DbRequest_Lint; no role grants a db-request tool that queues or annotates a migration. To grant others, add a role file naming the server, e.g. `"db-request": ["DbRequest_Status", "DbRequest_Lint"]`.

### devpipe

A launcher that sets `AGENT_TOOLS_PLUGINS`, a path-list of plugin names and plugin folders, keeps the operator's setup out of the session: `run` opens claude on the project's and local settings only (`--setting-sources project,local`), which drops the user's plugins, hooks and skills, and loads each listed plugin with `--plugin-dir`. A name is the plugin of that name beside this agent-tools, so a pinned copy of the plugins loads its own; a folder must hold `.claude-plugin/plugin.json`. Left unset, the session reads every setting source.

The `devpipe` server runs devpipe's own programs from the install named by `DEVPIPE_HOME`; each tool refuses with that fix when it is unset. The launcher passes `DEVPIPE_HOME`, `AGENT_TOOLS_LEDGER`, `AGENT_TOOLS_CONFIG` and the `DEVPIPE_PROJECT`, `DEVPIPE_STAGE`, `DEVPIPE_AGENT` and `DEVPIPE_BRIEF` origin from its own environment to every server, so a harness sets them once on `agent-tools run`. Each ledger line records the stage, agent and brief as its `origin`, which groundwork's fleet round reads to route a miss to the pipeline.

- **Devpipe_Spinoff** reports a problem the todo doesn't cover to `tools/spinoff.mjs ask`, with the session's folder as `--worktree`, and returns the gate's reply for the agent to follow.
- **Devpipe_Scout** runs `tools/scout.sh` on a folder inside the session's folder, with haiku or sonnet. Given the todo, it sets `SCOUT_LOG` to the todo's `scouts.jsonl`, so the scout's token use is logged with it.
- **Devpipe_PlanCheck** runs `tools/plan-check.mjs check` on a draft Design plan for the todo, against the repo's main checkout and the in-flight file the design stage wrote, and returns each failure as its id and text, as the stage's own run of the check finds them.
- **Devpipe_Check** holds a session's work to devpipe's own checks before it answers: `walk` runs `walk.mjs --validate` on a checks.json in the session's folder or the todo's, `handoff` runs `handoff-shape.mjs <slug> --check`, and `onboarding` runs `onboarding.mjs check` on a file in the session's folder or the todo's.

A todo's folder is devpipe's own `todoDir` for the repo's main checkout, read from `tools/project.mjs`.

### Browser tools in verify

`verify` reuses the official Playwright plugin. The launcher reads that plugin's `.mcp.json` (`~/.claude/plugins/marketplaces/claude-plugins-official/external_plugins/playwright`), appends `--headless --isolated --allowed-origins http://localhost:<port>`, and tells the session the app's URL. The port comes from the project config's `e2e.port` command. The browser expects the app to be running on that port already: start it in the harness before launching `verify`. `--allowed-origins` keeps the browser on that app; Playwright documents it as a guard rail, not a security boundary.

## Project config

Each repo states its own commands in `.claude/agent-tools.json`. A worktree without the file uses the main checkout's. Example for inspection-app, in `examples/inspection-app.agent-tools.json`:

```json
{
  "gate": ["npm", "run", "check"],
  "build": ["npm", "run", "build"],
  "test": {
    "run": ["npx", "vitest", "run"],
    "related": ["npx", "vitest", "related", "--run"]
  },
  "e2e": {
    "run": ["npx", "playwright", "test", "-c", "e2e/playwright.config.ts"],
    "specDir": "e2e",
    "projects": ["phone", "tablet", "sso", "mail-fail"],
    "portEnv": "E2E_PORT",
    "port": ["node", "scripts/wt.mjs", "port", "{worktree}"]
  }
}
```

`lint` names the project's own lint commands for the Lint tool, one entry per name. `run` is the argv; `filter`, when the command takes one, is the flag words that carry the tool's `filter` value:

```json
"lint": { "sql": { "run": ["npm", "run", "--silent", "lint:sql", "--"], "filter": ["--filter"] } }
```

A linter that matches the filter against paths relative to a subfolder can declare `filterRelativeTo`, that folder: Lint strips it, and a leading `./`, from the filter before passing it on, so a full repo path such as `app/api/x/y.sql` reaches the linter as `x/y.sql`. A path outside the folder is passed as given. `emptyPattern` is a regex for the output a run prints when the filter selected no files, such as `audited 0\b`; when the output of a filtered run matches it, Lint returns an error naming the filter instead of a pass.

```json
"lint": { "sql": { "run": ["npm", "run", "--silent", "lint:sql", "--"], "filter": ["--filter"], "filterRelativeTo": "app/api", "emptyPattern": "audited 0\\b" } }
```

Lint `{ "name": "sql", "filter": "calendar/appointment/tags" }` runs `npm run --silent lint:sql -- --filter calendar/appointment/tags` and returns its output. A name the project does not list, or a filter on a command with none, is refused. Check runs the repo's gate, which may include a linter on a whole-repo run; Lint runs one linter, narrowed.

A `specs` command, such as `["npm", "run", "specs:list"]`, is what Specs_Tree runs for the project's spec tree; without one it runs spec-management's `spec-tree.py`.

### Database clones

Clones come from the repo's `tests.db` pool in groundwork's config, and each carries the branch's schema when `tests.db.setup` names how to find it. A session works with two kinds:

- **Its own clone,** leased by the `dev` server on first use and held until the session ends, when the pool takes it back. LocalDb_Read runs SQL on it with every transaction read-only; LocalDb_Write runs SQL that changes it, such as a schema script to try or the rows that reproduce a bug; LocalDb_Reset gives it back and leases a fresh one. SQL goes to `psql` on stdin.
- **A fresh clone per call,** for a run that must start from the pool's base.

Test, E2E and Capture take `db: "session"` to run on the session's clone, so they see what LocalDb_Write set up, or `db: "fresh"` to run under `groundwork tests lease db --`, which leases a clone, runs the command with its env and releases it after. For E2E and Capture the app gets the same env.

### The running app

`app` says how the worktree's app runs, for the App tools and as every capture's default:

```json
"app": {
  "build": ["npm", "run", "build"],
  "start": ["npx", "next", "start", "-H", "127.0.0.1", "-p", "{port}"],
  "ready": "/",
  "env": { "VERCEL_ENV": "preview" }
}
```

App_Open builds the app, starts it on the worktree's `e2e.port` on the session's own database clone (unless `"db": false`), waits for `ready` to answer below 500, and opens a headless browser fenced to it through `groundwork app`. The app and browser stay up across calls until App_Close, or until the session ends: a supervisor stops the app's process group when the server that started it exits, however it exits, SIGKILL included. App_Snapshot returns the page's accessibility tree with refs, which App_Click and App_Fill take; App_Press, App_Goto (a path on the app, never another origin), App_Console, App_Requests and App_Screenshot (a file path to Read) do what they say, and App_Run replays a journey from groundwork's `app.journeys` folder by name. playwright-cli's `run-code` is not a tool. Opening the app takes no lock.

An app that gates its pages behind a sign-in names how its own e2e setup signs in, and App_Open signs the browser in the same way:

```json
"app": {
  "signIn": { "run": ["node", "scripts/sign-in.mjs"], "storageState": "e2e/.auth/user.json" }
}
```

Once per app start, App_Open runs `signIn.run` in the worktree against the running app, with the app's env, the port in `e2e.portEnv` (`E2E_PORT` by default) and `APP_URL`; the command signs in as the test user and saves Playwright storage state to `storageState`. A recipe signs in as the account in `SIGN_IN_EMAIL`, which App_Open sets to `signIn.email` when the block names one (and which devpipe's walk and handoff runner set to the QA account), and as its own test account when `SIGN_IN_EMAIL` is unset. Each App_Open then loads that state into the browser before opening the page, so the session lands signed in. A sign-in that fails ends App_Open with its output.

An app whose test user starts bare on a clone, because the repo's tests want it that way, names SQL files that make it usable for a person looking at the app, such as copying a QA account's settings to the test user:

```json
"app": { "seed": ["e2e/app-seed.sql"] }
```

The App tools run each file with psql on the session's clone before the app first starts on it, once per clone, and Capture runs them on its clone, fresh or the session's, before it builds. Test, E2E and groundwork's gate never apply them. The session's clone is shared with LocalDb and with Test or E2E run with `db: "session"`, so those see the seed once the app has started. A failed seed ends App_Open or Capture with psql's output.

`captures` names the project's picture captures, which the Capture tool runs. Each starts the app on the worktree's `e2e.port`, waits for it to answer, runs the capture against it and stops it, so no agent starts or kills a server. A capture holds groundwork's machine-wide `heavy` lock shared, as Test and E2E do, so it runs beside other builds and test runs and waits out a full heavy suite. E2E also holds one of groundwork's `e2e` slots, two by default, so only so many browser runs go at once:

```json
"captures": {
  "notice-pictures": {
    "build": ["npm", "run", "build"],
    "start": ["npx", "next", "start", "-H", "127.0.0.1", "-p", "{port}"],
    "ready": "/",
    "setup": ["node", "scripts/tutorials-walk/approve-notices.mjs"],
    "run": ["npx", "playwright", "test", "--config", "scripts/tutorials-walk/notice-pictures.config.ts"],
    "baseUrlEnv": "WALK_BASE_URL",
    "onlyEnv": "CAPTURE_ONLY",
    "flags": { "updateCommitted": { "env": { "CAPTURE_UPDATE_COMMITTED": "1" } } }
  }
}
```

- **`run`** and **`baseUrlEnv`**, the variable that hands the capture `http://127.0.0.1:<port>`, are required; **`build`**, **`start`**, **`ready`** and **`readyTimeoutSec`** default to `app`'s, and **`env`** adds to it.
- **`build`** runs before the app starts, and **`setup`** after it answers, for state the capture needs, such as approving every notice and marking it read. A step that fails ends the capture.
- **`ready`** is the path polled until the app answers below 500 (`/` by default), for up to `readyTimeoutSec` (180).
- **`onlyEnv`** takes the call's `only` items, comma-joined; **`env`** adds variables to every step.
- **`flags`** are switches a call may turn on by name, such as `flags: ["updateCommitted"]`; each sets its `env` for that call only. The config names every variable and value, so an agent switches a flag on and sets nothing else.
- With `db: "fresh"` or `db: "session"` the whole capture runs on that clone, the same way as Test and E2E.

`e2e.startApp: true` has E2E start the app itself, from `app`, on the worktree's port before the spec and stop it after, for a repo whose Playwright config starts no server. E2E's `grep` runs only the tests whose title contains its text. A run that passed is kept by the exact working tree (uncommitted and untracked files included), spec, project, grep, database and e2e and app config, and the same call on the same code returns that report without building or running anything; a failure is never kept, and a run on the session's own clone, whose data other calls change, always runs.

`{worktree}` is the worktree folder's name, `{cwd}` its path, and in a capture `{port}` its port. Test adds `--reporter=json` to the vitest command; E2E adds `--reporter=json`, the project and the spec, and sets `portEnv` to the port. Build runs `build` as written.

Two optional `e2e` keys prepare the app before the specs:

```json
"e2e": {
  "build": ["npm", "run", "build"],
  "env": { "VERCEL_ENV": "preview" }
}
```

- **Adding `e2e.build`** runs it before every E2E call; a failed build ends the call with the build's errors and runs no spec. With no `e2e.build`, E2E goes straight to the specs.
- **Adding `e2e.buildOut`**, the folder the build writes (`.next`, `dist`), skips the build when the last one ran the same command and env on the same working tree and its output is still there as that build left it: a marker E2E writes inside it, and the folder's mtime. A deleted or rebuilt output, an edit, or Build, App_Open or a Capture building since all build again.
- **Adding `e2e.env`** sets those variables for both the build and the specs. `portEnv` and Playwright's report path win over a key of the same name.

`test.runner` names the unit test runner: `vitest` when unset, or `jest`. For Jest, Test adds `--json --outputFile=<file> --testLocationInResults` and passes files after `--runTestsByPath`, so each is the file named rather than a path pattern; `related` passes them as they are, after the config's `--findRelatedTests`. The agent gets the same status line and `file:line` failures either way. Test with no files runs the whole suite, except under a `devpipe-*` role, where it refuses and asks for the files the edit touched: devpipe's harness runs the whole suite at its gate. The `test` section for a Jest repo, in `examples/jest.agent-tools.json`:

```json
{
  "test": {
    "runner": "jest",
    "run": ["npx", "jest", "--ci"],
    "related": ["npx", "jest", "--ci", "--findRelatedTests"]
  }
}
```

## Output and the ledger

Every tool returns a status line, then failures, then anything else, cut at 200 lines or 24 KB with a note saying how much was cut. Test and E2E return failures only, each as `file:line`, test name and message. Build returns each error line with the six lines after it. Connection strings, URL credentials, tokens and `*_PASSWORD=`-style values are redacted from all output.

Every call appends one JSON line to `$AGENT_TOOLS_LEDGER` (default `~/.local/state/agent-tools/ledger.jsonl`):

```json
{"ts":"…","role":"dev","server":"dev","tool":"Test","args":{"files":["e2e/a.test.ts"]},"exit":1,"ms":5210,"cwd":"…"}
```

`RequestTool({ why, what })` runs nothing and returns `recorded`. Its ledger line is how a missing tool shows up: count the `RequestTool` lines to decide what to build next.

## Add a tool

Drop one file in `servers/<server>/`. The file exports env-map's `meta` and a `defineTool` default:

```js
import { z } from "zod";
import { arg, defineTool } from "../../lib/tool.mjs";

export const meta = { why: "…", layer: "type", takes: ["read-git-state"] };

export default defineTool({
  name: "Git_Log",
  description: "…",
  input: { path: arg("a path relative to the repo root").optional() },
  meta,
  readOnly: true,
  command: ({ path }) => ({ program: "git", args: ["--no-pager", "log", "--oneline", "-20", ...(path ? ["--", path] : [])] }),
});
```

- `command` returns `{ program, args, stdin?, env?, cwd?, timeoutMs? }`. It never runs a shell. Put user text after `--`, in `--flag=value`, or on `stdin`; `arg()` refuses values that start with a dash.
- The program runs in its own process group, killed whole at `timeoutMs`. Every group a server starts, and the app that E2E, Capture and App_Open start, ends with the process that started it: on SIGTERM, SIGINT, SIGHUP or stdin closing at once, and on a SIGKILL through a detached reaper (`bin/reaper.mjs`) that holds a pipe from it.
- `shape(result, input, ctx)` is optional and returns `{ status, failures, lines }`. A nonzero exit is an error unless the shape returns `isError: false`, as `verdictReport` does for a command whose JSON verdict, such as a failed proof, is the answer.
- `readOnly` and `outward` mark reads and outward-facing writes. Keep reads and writes in separate tools so a role can be granted one without the other.
- `takes` ids must be in `plugins/env-map/responsibilities.yaml`. `npm test` checks the meta with env-map's own parser and every tool's argv, including that `; rm -rf /` stays one literal argument.

## What each server leaves out

- **todo:** every lifecycle verb past review (done, QA, deploy, cancel, block), `set`, `add`, `archive`, `sync`, `link`, `connection`, `plugin`, `action`. `task` covers add, start, review and done.
- **jira:** `create:ticket` and `create:epic` (made only when the user says so), labels, worklog, assignee, priority, parent, `init`, `test`.
- **wt-session:** `new`, `stop`, `schedule`, the local-model verbs, and `send --as-user`, which speaks with the user's authority.
- **explore-db:** `config`, `password`, `token` (they handle credentials), `--file`, and the whole-schema dump and DDL.
- **db-request:** `deploy`, `drain`, `init`, `land`, `ready`, `record`, `rehearse`, `reclassify`, `pull`, `withdraw`, `ticket`, `upgrade`. The CLI has no verb that applies one script to a worktree's own clone: `rehearse` starts a throwaway clone of its own and `deploy` runs against execute-db environments.
- **plugin-scripts:** dev-kernel's `init.sh` (a person runs it once to install scripts into a project) and `launch.ts` (it opens a terminal window for a person); env-map `map` (its SessionStart hook draws the page for a person).
