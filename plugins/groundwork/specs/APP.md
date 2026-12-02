---
title: App
summary: An agent drives the running app in a browser as a person would, and saves what it did as a journey to replay.
intent: >
  Agents check their work in the app by curl or by one-off Playwright scripts, and both are
  thrown away. A named browser session that takes one action per command lets an agent look,
  act and read the console and network as a person would; journeys keep the paths worth
  walking again.
parent: RUN.md
children: []
sources:
  - lib/app/**
tags: [app, browser]
---
# App

`groundwork app` drives the running app through Microsoft's playwright-cli. Each session is one
headless Chromium on the app. The agent snapshots the page, acts on the refs the snapshot gives,
and reads what happened, one command at a time:

```sh
groundwork app open main --path /home      # the port is this worktree's lease
groundwork app main snapshot               # - link "History" [ref=e27]
groundwork app main click e27
groundwork app main console
groundwork app main requests
groundwork app main screenshot --full-page
groundwork app close main
```

## Sessions

| Command | Does |
|---|---|
| `groundwork app open <session> [--port <n> \| --url <origin>] [--path <path>] [--allow <origin>]... [--headed]` | opens the browser on the app; the origin is `--url`, else localhost on `--port`, else on the worktree's leased port, and an open with none of them is refused |
| `groundwork app <session> <command> [args...]` | runs any playwright-cli command in the session; `groundwork app <session> --help` lists them |
| `groundwork app list [--json]` | the project's sessions: origin, whether the browser is open, and any recording |
| `groundwork app close <session>` | closes the browser and forgets the session |

- **The browser stays on the app.** Its network reaches only the app's origin and each `--allow`
  origin; any other request fails as blocked. The fence is a guard rail, not a security boundary.
- **Paths go to the app.** The origin is the browser's base URL, and `goto` or `tab-new` given a
  path such as `/history` opens it on the app.
- **Sessions belong to a project.** The browser is named `<project>.<session>`, because
  playwright-cli's sessions are machine-wide. A session runs only through groundwork app, which
  refuses `open`, `attach`, `list`, `close-all`, `kill-all` and the installs.
- **Outputs stay in the store.** Each session's folder, `app/sessions/<session>/` in the project
  store, holds its record, its playwright-cli config, and `output/` for snapshots and
  screenshots; paths into it print absolute. Close keeps `output/`.
- A browser shuts itself after an hour without a command; `open` starts it again.

## Journeys

A journey is a file holding one function, `async (page, params) => {...}`, written against
Playwright's `page`. Journeys live in `app.journeys` of the config, `e2e/journeys` by default, and
navigate by path so they run against the app on any port.

```js
async (page, params) => {
  await page.goto("/history");
  const rows = page.getByRole("link", { name: new RegExp(params.status) });
  await rows.first().waitFor();
  return { status: params.status, count: await rows.count() };
}
```

| Command | Does |
|---|---|
| `groundwork app run <session> <journey\|file.js> [--param <key=value>]...` | runs the journey in the session's page with the params as strings, and prints what it returns |
| `groundwork app record start <session> <journey>` | starts recording from the page the session is on |
| `groundwork app record stop <session> [--force]` | writes the recording as `<journey>.js`; an existing journey is kept unless forced |
| `groundwork app journeys` | the journeys in the folder |

A recording is a journey written by acting. For each command that changes the page (a click,
fill, press, navigation, journey run and the like) that succeeds, it keeps the Playwright code
playwright-cli reports running. That code names elements by locator, such as
`getByTestId('home-history')`, never by snapshot ref, so the journey replays after the page has
changed. Reads (snapshot, console, requests, screenshot) and failed commands are left out, and
the app's origin in recorded URLs becomes a path.

## Setup

The plugin depends on `@playwright/cli`. Its Chromium installs once per machine:

```sh
npx playwright-cli install-browser chrome-for-testing
```
