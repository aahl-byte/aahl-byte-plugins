import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { exampleConfig, fakeCtx, INJECTION, PLUGIN_ROOT, tmpDir } from "./helpers.mjs";
import { loadServer, serverNames } from "../lib/server.mjs";
import { buildSpec, callTool } from "../lib/call.mjs";
import { runSpec } from "../lib/exec.mjs";
import { execFileSync } from "node:child_process";

const WT = "/repo/.claude/worktrees/probe";
const P = (name) => `/plugins/${name}`;
const DEVPIPE = tmpDir();
fs.mkdirSync(path.join(DEVPIPE, "tools"));
fs.writeFileSync(path.join(DEVPIPE, "tools/project.mjs"), 'export const todoDir = (root, id) => "/pipeline/todos/" + id;\n');

const CAPTURES = {
  "notice-pictures": {
    build: ["npm", "run", "build"],
    start: ["npx", "next", "start", "-H", "127.0.0.1", "-p", "{port}"],
    setup: ["node", "scripts/approve-notices.mjs"],
    run: ["npx", "playwright", "test", "--config", "scripts/tutorials-walk/notice-pictures.config.ts"],
    baseUrlEnv: "WALK_BASE_URL",
    onlyEnv: "CAPTURE_ONLY",
  },
};
const capturePlan = (only, db) => {
  const plan = {
    port: "3530",
    build: ["npm", "run", "build"],
    start: ["npx", "next", "start", "-H", "127.0.0.1", "-p", "3530"],
    seed: [],
    setup: ["node", "scripts/approve-notices.mjs"],
    run: ["npx", "playwright", "test", "--config", "scripts/tutorials-walk/notice-pictures.config.ts"],
    baseUrlEnv: "WALK_BASE_URL",
    onlyEnv: "CAPTURE_ONLY",
    only,
    name: "capture",
  };
  const runner = [path.join(PLUGIN_ROOT, "bin/with-app.mjs")];
  const onClone = db ? [`${P("groundwork")}/bin/groundwork.mjs`, "tests", "lease", "db", "--", process.execPath, ...runner] : runner;
  return { program: db ? process.execPath : process.execPath, args: onClone, stdin: JSON.stringify(plan) };
};

// [server, tool, input, expected spec fields]
const CASES = [
  ["dev", "Test", { files: ["src/lib/a.test.ts"] }, { program: "npx", args: ["vitest", "run", "--reporter=json", "--outputFile=/tmp/T/vitest.json", "src/lib/a.test.ts"] }],
  ["dev", "Test", { files: ["src/lib/a.ts"], related: true }, { program: "npx", args: ["vitest", "related", "--run", "--reporter=json", "--outputFile=/tmp/T/vitest.json", "src/lib/a.ts"] }],
  ["dev", "Check", {}, { program: "npm", args: ["run", "check"] }],
  ["dev", "App_Snapshot", {}, { program: process.execPath, args: [`${P("groundwork")}/bin/groundwork.mjs`, "app", "probe", "snapshot"] }],
  ["dev", "App_Screenshot", { fullPage: true }, { args: [`${P("groundwork")}/bin/groundwork.mjs`, "app", "probe", "screenshot", "--full-page"] }],
  ["dev", "App_Click", { ref: "e27" }, { args: [`${P("groundwork")}/bin/groundwork.mjs`, "app", "probe", "click", "e27"] }],
  ["dev", "App_Fill", { ref: "e4", text: "-5 units" }, { args: [`${P("groundwork")}/bin/groundwork.mjs`, "app", "probe", "fill", "e4", "--", "-5 units"] }],
  ["dev", "App_Press", { key: "Shift+Tab" }, { args: [`${P("groundwork")}/bin/groundwork.mjs`, "app", "probe", "press", "Shift+Tab"] }],
  ["dev", "App_Goto", { path: "/history?status=open" }, { args: [`${P("groundwork")}/bin/groundwork.mjs`, "app", "probe", "goto", "/history?status=open"] }],
  ["dev", "App_Console", {}, { args: [`${P("groundwork")}/bin/groundwork.mjs`, "app", "probe", "console"] }],
  ["dev", "App_Requests", {}, { args: [`${P("groundwork")}/bin/groundwork.mjs`, "app", "probe", "requests"] }],
  ["dev", "App_Run", { journey: "history-filter", params: { status: "open" } }, { args: [`${P("groundwork")}/bin/groundwork.mjs`, "app", "run", "probe", "history-filter", "--param=status=open"] }],
  ["dev", "Test", { files: ["src/lib/a.test.ts"], db: "session" }, { program: "npx", env: { DATABASE_URL: "postgres://u:p@127.0.0.1:5999/clone", GROUNDWORK_DB_URL: "postgres://u:p@127.0.0.1:5999/clone" } }],
  [
    "dev",
    "LocalDb_Read",
    { sql: "select id from sr limit 1" },
    {
      program: "psql",
      args: ["--no-psqlrc", "--set=ON_ERROR_STOP=1", "--pset=pager=off", "--dbname=postgres://u:p@127.0.0.1:5999/clone", "--file=-"],
      stdin: "select id from sr limit 1",
      env: { PGOPTIONS: "-c default_transaction_read_only=on" },
    },
  ],
  ["dev", "LocalDb_Write", { sql: "update sr set status = 'open'" }, { program: "psql", stdin: "update sr set status = 'open'", env: {} }],
  [
    "dev",
    "Test",
    { files: ["src/lib/a.test.ts"], db: "fresh" },
    { program: process.execPath, args: [`${P("groundwork")}/bin/groundwork.mjs`, "tests", "lease", "db", "--", "npx", "vitest", "run", "--reporter=json", "--outputFile=/tmp/T/vitest.json", "src/lib/a.test.ts"] },
  ],
  [
    "dev",
    "E2E",
    { spec: "e2e/access.spec.ts", db: "fresh" },
    {
      program: process.execPath,
      args: [`${P("groundwork")}/bin/groundwork.mjs`, "tests", "lease", "db", "--", "npx", "playwright", "test", "-c", "e2e/playwright.config.ts", "--reporter=json", "e2e/access.spec.ts"],
      env: { E2E_PORT: "3530", PLAYWRIGHT_JSON_OUTPUT_NAME: "/tmp/T/playwright.json" },
    },
  ],
  ["dev", "Git_Status", {}, { program: "git", args: ["--no-pager", "status", "--porcelain=v1", "--branch", "--untracked-files=all"] }],
  ["dev", "Git_Diff", { path: "src/a.ts", staged: true }, { program: "git", args: ["--no-pager", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--staged", "--", "src/a.ts"] }],
  [
    "dev",
    "E2E",
    { spec: "e2e/access.spec.ts", project: "phone" },
    {
      program: "npx",
      args: ["playwright", "test", "-c", "e2e/playwright.config.ts", "--reporter=json", "--project=phone", "e2e/access.spec.ts"],
      env: { E2E_PORT: "3530", PLAYWRIGHT_JSON_OUTPUT_NAME: "/tmp/T/playwright.json" },
    },
  ],
  ["dev", "Build", {}, { program: "npm", args: ["run", "build"] }],
  ["dev", "Lint", { name: "sql" }, { program: "npm", args: ["run", "--silent", "lint:sql", "--"] }],
  ["dev", "Lint", { name: "sql", filter: "calendar/appointment/tags" }, { program: "npm", args: ["run", "--silent", "lint:sql", "--", "--filter", "calendar/appointment/tags"] }],
  ["dev", "Git_Diff", { base: "origin/master", head: "feature/x" }, { program: "git", args: ["--no-pager", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "origin/master...feature/x"] }],
  ["dev", "Git_Diff", { base: "origin/master", path: "src" }, { program: "git", args: ["--no-pager", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "origin/master...HEAD", "--", "src"] }],
  ["dev", "Git_Log", {}, { program: "git", args: ["--no-pager", "log", "--no-color", "--max-count=20", "--date=short", "--format=%h %ad %an %s"] }],
  [
    "dev",
    "Git_Log",
    { path: "src/a.ts", range: "origin/master..HEAD", count: 5 },
    { program: "git", args: ["--no-pager", "log", "--no-color", "--max-count=5", "--date=short", "--format=%h %ad %an %s", "origin/master..HEAD", "--", "src/a.ts"] },
  ],
  ["dev", "Git_Log", { all: true, path: "scripts/lint-copy.mjs" }, { program: "git", args: ["--no-pager", "log", "--no-color", "--max-count=20", "--date=short", "--format=%h %ad %an %s", "--all", "--", "scripts/lint-copy.mjs"] }],
  ["dev", "Git_Show", { ref: "a1b2c3d" }, { program: "git", args: ["--no-pager", "show", "--no-color", "--no-ext-diff", "--no-textconv", "a1b2c3d"] }],
  ["dev", "Git_Show", { ref: "HEAD~1", path: "src/a.ts" }, { program: "git", args: ["--no-pager", "show", "--no-color", "--no-ext-diff", "--no-textconv", "HEAD~1:./src/a.ts"] }],
  ["dev", "Git_Blame", { path: "src/a.ts" }, { program: "git", args: ["--no-pager", "blame", "--no-textconv", "--date=short", "--", "src/a.ts"] }],
  ["dev", "Git_Blame", { path: "src/a.ts", start: 10, end: 20, ref: "v1.2" }, { program: "git", args: ["--no-pager", "blame", "--no-textconv", "--date=short", "-L10,20", "v1.2", "--", "src/a.ts"] }],

  ["todo", "Todo_Get", { query: "w1-qa", log: true }, { program: "todo", args: ["--agent", "get", "--log", "--", "w1-qa"] }],
  ["todo", "Todo_Notes", { query: "w1-qa", ids: [208], kind: "clarification" }, { program: "todo", args: ["--agent", "notes", "--kind", "clarification", "--", "w1-qa"] }],
  ["todo", "Todo_Logs", { query: "w1-qa", last: 5 }, { program: "todo", args: ["--agent", "logs", "-n", "5", "--", "w1-qa"] }],
  ["todo", "Todo_List", { status: "review", tag: "wave-1" }, { program: "todo", args: ["--agent", "list", "--status=review", "--tag=wave-1"] }],
  ["todo", "Todo_Note", { query: "w1-qa", text: "found it" }, { program: "todo", args: ["--agent", "note", "--", "w1-qa", "found it"] }],
  ["todo", "Todo_Log", { query: "w1-qa", text: "ran e2e" }, { program: "todo", args: ["--agent", "log", "--", "w1-qa", "ran e2e"] }],
  ["todo", "Todo_Task", { query: "w1-qa", action: "add", title: "write spec", phase: 2 }, { program: "todo", args: ["--agent", "task", "add", "--phase=2", "--", "w1-qa", "write spec"] }],
  ["todo", "Todo_Task", { query: "w1-qa", action: "done", id: 3 }, { program: "todo", args: ["--agent", "task", "done", "--", "w1-qa", "3"] }],
  ["todo", "Todo_Url", { query: "w1-qa", url: "https://github.com/o/r/pull/1", type: "pr" }, { program: "todo", args: ["--agent", "url", "--type=pr", "--", "w1-qa", "https://github.com/o/r/pull/1"] }],
  ["todo", "Todo_Doc", { query: "w1-qa", file: "tmp/brief.md", name: "brief.md" }, { program: "todo", args: ["--agent", "doc", "add", "--name=brief.md", "--", "w1-qa", "tmp/brief.md"] }],
  ["todo", "Todo_Request", { query: "w1-qa", text: "new request" }, { program: "todo", args: ["--agent", "request", "--text=new request", "--", "w1-qa"] }],
  ["todo", "Todo_Status", { query: "w1-qa", to: "review" }, { program: "todo", args: ["--agent", "review", "--", "w1-qa"] }],
  ["todo", "Todo_Ask", { query: "w1-qa", text: "which port?" }, { program: "todo", args: ["--agent", "ask", "--", "w1-qa", "which port?"] }],

  ["jira", "Jira_Read", { key: "SR-1234" }, { program: "jira", args: ["read:ticket", "--", "SR-1234"] }],
  ["jira", "Jira_Comments", { key: "SR-1234" }, { program: "jira", args: ["read:comments", "--", "SR-1234"] }],
  ["jira", "Jira_Search", { jql: "project = SR AND status = Done" }, { program: "jira", args: ["read:jql", "--list", "--limit=20", "--", "project = SR AND status = Done"] }],
  ["jira", "Jira_Search", { project: "SR", title: "ROSM", allUsers: true }, { program: "jira", args: ["read:project", "--list", "--limit=20", "--title=ROSM", "--all-users", "--", "SR"] }],
  ["jira", "Jira_Comment", { key: "SR-1234", body: "h3. Done\nShipped." }, { program: "jira", args: ["add:comment", "--", "SR-1234", "-"], stdin: "h3. Done\nShipped." }],
  ["jira", "Jira_Link", { from: "SR-1", to: "SR-2", type: "Relates" }, { program: "jira", args: ["add:link", "--type=Relates", "--", "SR-1", "SR-2"] }],
  ["jira", "Jira_Transition", { key: "SR-1", status: "In Progress" }, { program: "jira", args: ["set:status", "--", "SR-1", "In Progress"] }],

  ["wt-session", "Session_List", { since: "7d", dir: "/mnt/rain/git" }, { program: "wt-session", args: ["list", "--since", "7d", "--dir", "/mnt/rain/git"] }],
  ["wt-session", "Session_Read", { id: "@expert" }, { program: "wt-session", args: ["read", "@expert"] }],
  [
    "wt-session",
    "Session_Ask",
    { dir: "/mnt/rain/git/repo", text: "how does X work?", model: "sonnet", effort: "low" },
    { program: "wt-session", args: ["ask", "/mnt/rain/git/repo", "-", "--model", "sonnet", "--effort", "low", "--timeout", "900"], stdin: "how does X work?" },
  ],
  ["wt-session", "Session_Send", { who: "a1b2", text: "done" }, { program: "wt-session", args: ["send", "a1b2", "-"], stdin: "done" }],

  ["explore-db", "Db_Query", { env: "dev", sql: "SELECT 1" }, { program: "explore-db", args: ["--dev", "--format=table", "--no-pager"], stdin: "SET LOCAL statement_timeout = '60s';\nSELECT 1", timeoutMs: 120_000 }],
  ["explore-db", "Db_Schema", { env: "staging", action: "show", target: "service.inspection" }, { program: "explore-db", args: ["schema", "show", "--staging", "--", "service.inspection"] }],
  ["explore-db", "Db_Schema", { env: "dev", action: "list" }, { program: "explore-db", args: ["schema", "list", "--dev"] }],

  ["db-request", "DbRequest_Status", { id: "photo-assoc", open: true }, { program: "db-request", args: ["status", "--id=photo-assoc", "--open"] }],
  ["db-request", "DbRequest_Lint", { script: "docs/db/a.sql" }, { program: "db-request", args: ["lint", "--", "docs/db/a.sql"] }],
  ["db-request", "DbRequest_Diff", { id: "51" }, { program: "db-request", args: ["diff", "--id=51"] }],
  [
    "db-request",
    "DbRequest_Submit",
    { name: "photo-assoc", description: "photo association table", script: "docs/db/a.sql", ticket: "SR-4878" },
    { program: "db-request", args: ["submit", "--name=photo-assoc", "--description=photo association table", "--script=docs/db/a.sql", "--ticket=SR-4878"] },
  ],
  ["db-request", "DbRequest_Note", { id: "51", body: "rebased" }, { program: "db-request", args: ["note", "--id=51", "--", "rebased"] }],

  ["plugin-scripts", "EnvMap_Check", {}, { program: "node", args: [`${P("env-map")}/bin/env-map.mjs`, "check", "--root", WT] }],
  ["plugin-scripts", "DevKernel_Validate", { file: "tmp/initiatives/x/status.yaml" }, { program: "python3", args: [`${P("dev-kernel")}/scripts/dk/validate.py`, "tmp/initiatives/x/status.yaml", "--verbose"] }],
  ["plugin-scripts", "DevKernel_Notify", { message: "Initiative x complete" }, { program: "node", args: [`${P("dev-kernel")}/scripts/comms/ntfy.js`, "Initiative x complete"] }],
  ["plugin-scripts", "Notes_Verify", { root: "notes" }, { program: "node", args: [`${P("notes-architect")}/scripts/verify-content.js`, "notes"] }],
  ["plugin-scripts", "PlanClarity_Init", { name: "auth-redesign" }, { program: "bash", args: [`${P("plan-clarity")}/scripts/review/init.sh`, "auth-redesign"], env: { CLAUDE_PLUGIN_ROOT: P("plan-clarity") } }],
  ["plugin-scripts", "PlanClarity_Validate", { name: "auth-redesign", configs: ["risk.config.yaml"] }, { program: "node", args: ["scripts/validate.js", "risk.config.yaml"], cwd: `${WT}/docs/review/auth-redesign` }],
  ["plugin-scripts", "Groundwork_DoorsCheck", {}, { program: "node", args: [`${P("groundwork")}/lib/doors/check.mjs`, "--repo", WT, "--report-only"] }],
  [
    "plugin-scripts",
    "Groundwork_DoorsCheck",
    { files: ["src/components/A.tsx", "src/b.ts"] },
    { program: "node", args: [`${P("groundwork")}/lib/doors/check.mjs`, "--repo", WT, "--report-only", "--files=src/components/A.tsx,src/b.ts"] },
  ],
  ["plugin-scripts", "Groundwork_Observations", {}, { program: "node", args: [`${P("groundwork")}/bin/groundwork.mjs`, "observe", "--read", "--json"], cwd: WT }],
  [
    "plugin-scripts",
    "Groundwork_Observations",
    { since: 30, source: "todo" },
    { program: "node", args: [`${P("groundwork")}/bin/groundwork.mjs`, "observe", "--read", "--json", "--since=30", "--source=todo"], cwd: WT },
  ],
  ["plugin-scripts", "Groundwork_TestsProfile", { suite: "e2e" }, { program: "node", args: [`${P("groundwork")}/bin/groundwork.mjs`, "tests", "profile", "e2e"], cwd: WT }],
  ["plugin-scripts", "Groundwork_RulesList", {}, { program: "node", args: [`${P("groundwork")}/bin/groundwork.mjs`, "rules", "list", "--json"], cwd: WT }],
  ["plugin-scripts", "Groundwork_RuleProve", { id: "tsconfig-untouched" }, { program: "node", args: [`${P("groundwork")}/bin/groundwork.mjs`, "rules", "prove", "tsconfig-untouched", "--json"], cwd: WT }],
  ["plugin-scripts", "Groundwork_RatchetStatus", {}, { program: "node", args: [`${P("groundwork")}/bin/groundwork.mjs`, "ratchet", "--json"], cwd: WT }],
  ["plugin-scripts", "Groundwork_CleanupReport", {}, { program: "node", args: [`${P("groundwork")}/lib/cleanup/report.mjs`, "--repo", WT, "--out", "/tmp/T/report"] }],
  [
    "plugin-scripts",
    "Research_PdfToText",
    { source: "https://arxiv.org/pdf/1.pdf", pages: "1-8", downloadDir: "tmp/pdfs" },
    { program: "uv", args: ["run", "--script", `${P("research")}/scripts/pdf_to_text.py`, "--download-dir=tmp/pdfs", "--pages=1-8", "--", "https://arxiv.org/pdf/1.pdf"] },
  ],
  ["plugin-scripts", "Specs_Tree", { json: true }, { program: "python3", args: [`${P("spec-management")}/scripts/spec-tree.py`, "--json"] }],
  [
    "devpipe",
    "Devpipe_Spinoff",
    { todo: "SR-1234", from: "build", title: "stale cache", text: "the list keeps a deleted row", findings: "the fix is in the API" },
    {
      program: "node",
      args: [`${DEVPIPE}/tools/spinoff.mjs`, "ask", "SR-1234", "--from=build", "--title=stale cache", "--text=the list keeps a deleted row", "--findings=the fix is in the API", `--worktree=${WT}`],
    },
  ],
  ["devpipe", "Devpipe_Scout", { model: "haiku", folder: "src/lib", question: "where is the cache cleared?" }, { program: `${DEVPIPE}/tools/scout.sh`, args: ["haiku", "src/lib", "where is the cache cleared?"], env: {} }],
  [
    "devpipe",
    "Devpipe_Scout",
    { model: "sonnet", folder: ".", question: "who calls lease?", todo: "SR-1234" },
    { program: `${DEVPIPE}/tools/scout.sh`, args: ["sonnet", ".", "who calls lease?"], env: { SCOUT_LOG: "/pipeline/todos/SR-1234/scouts.jsonl" } },
  ],
  [
    "devpipe",
    "Devpipe_Check",
    { kind: "walk", checks: "docs/handoff/stale-cache/checks.json", todo: "SR-1234" },
    { program: "node", args: [`${DEVPIPE}/tools/walk.mjs`, "--validate=docs/handoff/stale-cache/checks.json", "--art=/pipeline/todos/SR-1234"] },
  ],
  [
    "devpipe",
    "Devpipe_PlanCheck",
    { todo: "SR-1234", plan: { phases: [{ title: "Route", tasks: ["t"], files: ["app/route.ts"], pins: [] }], classCheck: { class: "PATCH" } } },
    { program: "node", stdin: JSON.stringify({ phases: [{ title: "Route", tasks: ["t"], files: ["app/route.ts"], pins: [] }], classCheck: { class: "PATCH" } }) },
  ],
  ["dev", "Capture", { name: "notice-pictures" }, capturePlan(undefined, false)],
  ["dev", "Capture", { name: "notice-pictures", only: ["dark-mode", "sr-list/filters"], db: "fresh" }, capturePlan(["dark-mode", "sr-list/filters"], true)],
  ["devpipe", "Devpipe_Check", { kind: "handoff", slug: "stale-cache" }, { program: "node", args: [`${DEVPIPE}/handoff/scripts/handoff-shape.mjs`, "stale-cache", "--check"] }],
  [
    "devpipe",
    "Devpipe_Check",
    { kind: "onboarding", file: "/pipeline/todos/SR-1234/onboarding.yaml", todo: "SR-1234", rework: true },
    { program: "node", args: [`${DEVPIPE}/tools/onboarding.mjs`, "check", "/pipeline/todos/SR-1234/onboarding.yaml", "--rework"] },
  ],
];

/** The session clone the pool hands out, and a run that answers groundwork's lease with it and the port command with 3530. */
const CLONE = { identity: "pool-7", url: "postgres://u:p@127.0.0.1:5999/clone", env: { DATABASE_URL: "postgres://u:p@127.0.0.1:5999/clone" } };
const fakeRun = async ({ args = [] }) => ({ exit: 0, stdout: args.includes("lease") ? JSON.stringify(CLONE) : "3530\n", stderr: "" });
/** The command a spec runs inside groundwork's shared heavy lock, or the spec itself when it takes no lock. */
const LOCK = [`${P("groundwork")}/bin/groundwork.mjs`, "lock", "heavy", "--shared", "--"];
const SLOT = ["--slot", "e2e"];
/** The spec's lock flags: the heavy lock shared, with an e2e slot for a browser run. */
const lockOf = (spec) => (spec.args[LOCK.length - 1] === SLOT[0] ? [...LOCK.slice(0, -1), ...SLOT, "--"] : LOCK);
const inner = (spec) => {
  const lock = lockOf(spec);
  return spec.program === process.execPath && lock.every((a, i) => spec.args[i] === a) ? { ...spec, program: spec.args[lock.length], args: spec.args.slice(lock.length + 1) } : spec;
};
const built = async (tool, input, c) => inner(await buildSpec(tool, input, c));

const ctx = { ...fakeCtx({ cwd: WT, env: { DEVPIPE_HOME: DEVPIPE }, config: { ...exampleConfig, captures: CAPTURES }, run: fakeRun }), pluginDir: P };
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "/bin/sh", "/bin/bash"]);

async function toolsByName() {
  const all = new Map();
  for (const server of serverNames()) for (const t of await loadServer(server)) all.set(`${server}/${t.name}`, t);
  return all;
}

/** Tools whose command starts the app, which test/app.test.mjs covers against a real one. */
const STARTS_A_PROCESS = new Set(["dev/App_Open", "dev/App_Close"]);

test("every tool on every server has an argument-building case", async () => {
  const covered = new Set(CASES.map(([s, t]) => `${s}/${t}`));
  const all = await toolsByName();
  const missing = [...all.keys()].filter((k) => !covered.has(k) && !all.get(k).handle && !STARTS_A_PROCESS.has(k));
  assert.deepEqual(missing, []);
});

for (const [server, name, input, expected] of CASES) {
  test(`${server} ${name} builds ${JSON.stringify(expected.args)}`, async () => {
    const tool = (await toolsByName()).get(`${server}/${name}`);
    assert.ok(tool, `${server}/${name} exists`);
    const spec = await built(tool, input, ctx);
    for (const [key, value] of Object.entries(expected)) assert.deepEqual(spec[key], value, key);
    assert.equal(spec.shell, undefined, "no shell option");
  });
}

/** Every string field, top level or inside an array, as [path, setter]. */
function stringFields(shape) {
  const out = [];
  for (const [key, schema] of Object.entries(shape)) {
    const inner = schema instanceof z.ZodOptional || schema instanceof z.ZodDefault ? schema.unwrap() : schema;
    if (inner instanceof z.ZodString) out.push([key, () => INJECTION]);
    else if (inner instanceof z.ZodArray && inner.element instanceof z.ZodString) out.push([key, () => [INJECTION]]);
  }
  return out;
}

for (const [server, name, input] of CASES) {
  test(`${server} ${name}: "${INJECTION}" in any string field is refused or stays one literal argv element`, async () => {
    const tool = (await toolsByName()).get(`${server}/${name}`);
    for (const [field, value] of stringFields(tool.input)) {
      let spec;
      try {
        spec = await buildSpec(tool, { ...input, [field]: value() }, ctx);
      } catch {
        continue; // refused by the input schema or the tool's own check
      }
      assert.ok(!(SHELLS.has(spec.program) && spec.args.includes("-c")), `${field}: no shell -c`);
      if (spec.stdin === INJECTION) continue;
      const holders = spec.args.filter((a) => a.includes(INJECTION));
      assert.ok(holders.length <= 1, `${field}: at most one argv element holds the value`);
      if (holders.length) assert.match(holders[0], /^(--[a-z-]+=|[A-Za-z0-9_@][\w./@{}~^+-]*:(?:\.\/)?)?; rm -rf \/$/, `${field}: the element is the value, --flag=value or rev:value`);
      const fragments = spec.args.filter((a) => !a.includes(INJECTION) && /^;$|rm -rf|^-rf$/.test(a));
      assert.deepEqual(fragments, [], `${field}: no piece of the value lands in argv on its own`);
    }
  });
}

const jestConfig = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, "examples/jest.agent-tools.json"), "utf8"));
const jestCtx = { ...fakeCtx({ cwd: WT, config: jestConfig }), pluginDir: P };

test("Test on Jest writes Jest's JSON report and runs the files named, or the tests related to them", async () => {
  const tool = (await toolsByName()).get("dev/Test");
  const report = ["--json", "--outputFile=/tmp/T/jest.json", "--testLocationInResults"];
  const run = await built(tool, { files: ["src/lib/a.test.ts"] }, jestCtx);
  assert.deepEqual([run.program, run.args], ["npx", ["jest", "--ci", ...report, "--runTestsByPath", "src/lib/a.test.ts"]]);
  const related = await built(tool, { files: ["src/lib/a.ts"], related: true }, jestCtx);
  assert.deepEqual(related.args, ["jest", "--ci", "--findRelatedTests", ...report, "src/lib/a.ts"]);
});

test("Test on Jest returns the same status line and file:line failures as on vitest", async () => {
  const tool = (await toolsByName()).get("dev/Test");
  const dir = tmpDir();
  fs.copyFileSync(path.join(PLUGIN_ROOT, "test/fixtures/jest.json"), path.join(dir, "jest.json"));
  const report = tool.shape({ exit: 1, stdout: "", stderr: "" }, {}, { ...jestCtx, cwd: "/repo", tmp: (name) => path.join(dir, name) });
  assert.equal(report.status, "Test: 1 failed, 1 passed, 1 file failed to load");
  assert.equal(report.failures.length, 2);
});

test("Test refuses a runner it does not know, naming the ones it does", async () => {
  const tool = (await toolsByName()).get("dev/Test");
  const config = { test: { runner: "mocha", run: ["npx", "mocha"] } };
  await assert.rejects(buildSpec(tool, { files: ["src/lib/a.test.ts"] }, { ...fakeCtx({ cwd: WT, config }), pluginDir: P }), /test.runner is "mocha"; use one of vitest, jest/);
});

test("Test with no files under a devpipe role is refused: the harness runs the whole suite, and the call asks for the paths the edit touched", async () => {
  const tool = (await toolsByName()).get("dev/Test");
  const ran = [];
  const ctx = { ...fakeCtx({ cwd: WT, config: jestConfig, run: async (s) => (ran.push(s), { exit: 0, stdout: "", stderr: "" }) }), pluginDir: P, role: "devpipe-build" };
  for (const input of [{}, { files: [] }, { related: true }]) {
    const result = await callTool(tool, input, ctx);
    assert.equal(result.isError, true);
    assert.match(result.text, /^Test: refused: the harness runs the whole suite at its gate/);
    assert.match(result.text, /name the test files your edit touched in files, or the source files it touched with related: true/);
  }
  assert.deepEqual(ran, []);
});

test("Test with no files under any other role runs the whole suite", async () => {
  const tool = (await toolsByName()).get("dev/Test");
  for (const role of ["dev", "optimize", undefined]) {
    const all = await built(tool, {}, { ...jestCtx, role });
    assert.deepEqual(all.args, ["jest", "--ci", "--json", "--outputFile=/tmp/T/jest.json", "--testLocationInResults"]);
  }
  await assert.rejects(buildSpec(tool, { related: true }, { ...jestCtx, role: "dev" }), /related needs at least one file/);
});

test("a value starting with a dash is refused, so it can never become a flag", async () => {
  const all = await toolsByName();
  await assert.rejects(buildSpec(all.get("dev/Test"), { files: ["--watch"] }, ctx));
  await assert.rejects(buildSpec(all.get("dev/Git_Diff"), { path: "--output=/etc/passwd" }, ctx));
  await assert.rejects(buildSpec(all.get("wt-session/Session_Read"), { id: "--port" }, ctx));
});

test("git revisions refuse dashes, spaces and paths, and only Git_Log's range takes a..b", async () => {
  const all = await toolsByName();
  await assert.rejects(buildSpec(all.get("dev/Git_Diff"), { base: "--output=/tmp/x" }, ctx));
  await assert.rejects(buildSpec(all.get("dev/Git_Diff"), { base: "a..b" }, ctx));
  await assert.rejects(buildSpec(all.get("dev/Git_Diff"), { base: "main", staged: true }, ctx), /not both/);
  await assert.rejects(buildSpec(all.get("dev/Git_Diff"), { head: "feature" }, ctx), /head needs a base/);
  await assert.rejects(buildSpec(all.get("dev/Git_Diff"), { base: "main", head: "--output=/tmp/x" }, ctx));
  await assert.rejects(buildSpec(all.get("dev/Git_Show"), { ref: "HEAD:src/a.ts" }, ctx));
  await assert.rejects(buildSpec(all.get("dev/Git_Show"), { ref: "HEAD", path: "../../x" }, ctx));
  await assert.rejects(buildSpec(all.get("dev/Git_Log"), { range: "a....b" }, ctx));
  await assert.rejects(buildSpec(all.get("dev/Git_Log"), { range: "main ..HEAD" }, ctx));
  await assert.rejects(buildSpec(all.get("dev/Git_Log"), { count: 500 }, ctx));
  await assert.rejects(buildSpec(all.get("dev/Git_Blame"), { path: "a.ts", end: 4 }, ctx), /end needs start/);
  const spec = await buildSpec(all.get("dev/Git_Log"), { range: "v1.2...HEAD@{1}" }, ctx);
  assert.ok(spec.args.includes("v1.2...HEAD@{1}"));
});

test("a path that leaves the working directory is refused", async () => {
  const all = await toolsByName();
  await assert.rejects(buildSpec(all.get("dev/Test"), { files: ["../../../etc/passwd"] }, ctx));
  await assert.rejects(buildSpec(all.get("todo/Todo_Doc"), { query: "x", file: "/etc/passwd" }, ctx));
});

test("Jira_Comment refuses non-ASCII text, which the Jira stack turns into mojibake", async () => {
  const tool = (await toolsByName()).get("jira/Jira_Comment");
  await assert.rejects(buildSpec(tool, { key: "SR-1", body: "done — shipped" }, ctx), /ASCII/);
});

test("E2E reads the worktree's port with the project's port command", async () => {
  const calls = [];
  const tool = (await toolsByName()).get("dev/E2E");
  const spec = await buildSpec(tool, { spec: "e2e/access.spec.ts" }, { ...ctx, run: async (s) => (calls.push(s), { exit: 0, stdout: "3540\n", stderr: "" }) });
  assert.deepEqual(calls.map((c) => [c.program, c.args]), [["node", ["scripts/wt.mjs", "port", "probe"]]]);
  assert.equal(spec.env.E2E_PORT, "3540");
});

test("Devpipe_Check refuses a missing field for its kind and a file outside the working directory and the todo's folder", async () => {
  const check = (await toolsByName()).get("devpipe/Devpipe_Check");
  await assert.rejects(buildSpec(check, { kind: "walk" }, ctx), /walk needs checks/);
  await assert.rejects(buildSpec(check, { kind: "walk", checks: "../x/checks.json" }, ctx), /is outside/);
  const inTodo = await buildSpec(check, { kind: "walk", checks: "/pipeline/todos/SR-1234/checks.json", todo: "SR-1234" }, ctx);
  assert.deepEqual(inTodo.args.slice(1), ["--validate=/pipeline/todos/SR-1234/checks.json", "--art=/pipeline/todos/SR-1234"]);
  await assert.rejects(buildSpec(check, { kind: "handoff", slug: "../../../etc" }, ctx), /outside the working directory/);
  await assert.rejects(buildSpec(check, { kind: "onboarding", file: "/pipeline/todos/SR-9/onboarding.yaml", todo: "SR-1234" }, ctx), /is outside/);
  await assert.rejects(buildSpec(check, { kind: "onboarding", file: "/pipeline/todos/SR-1234/onboarding.yaml" }, ctx), /is outside/);
});

test("Devpipe_PlanCheck checks the plan against the main checkout, and reports each failure as the CLI prints it", async () => {
  const tool = (await toolsByName()).get("devpipe/Devpipe_PlanCheck");
  const main = { ...ctx, run: async () => ({ exit: 0, stdout: "/repo/.git\n", stderr: "" }) };
  const spec = await buildSpec(tool, { todo: "SR-1234", plan: { phases: [{ title: "P", tasks: ["t"], files: ["a.ts"] }] } }, main);
  assert.deepEqual(spec.args, [`${DEVPIPE}/tools/plan-check.mjs`, "check", "SR-1234", "--root", "/repo"]);
  await assert.rejects(buildSpec(tool, { todo: "SR-1234", plan: { phases: [] } }, main), /phases/);
  const failures = [{ id: "spec-1-specs/A.md", text: "phase 1 (P) changes a.ts, which specs/A.md owns" }];
  const shaped = tool.shape({ exit: 0, stdout: `${JSON.stringify({ failures })}\n`, stderr: "" });
  assert.deepEqual([shaped.failures, shaped.isError], [["spec-1-specs/A.md: phase 1 (P) changes a.ts, which specs/A.md owns"], false]);
  assert.equal(tool.shape({ exit: 0, stdout: '{"failures":[]}', stderr: "" }).status, "Devpipe_PlanCheck: the plan passes");
  assert.equal(tool.shape({ exit: 1, stdout: '{"error":"no todo SR-1234 in /repo"}', stderr: "" }).isError, true);
});

test("the devpipe tools are refused without DEVPIPE_HOME, and the scout is refused a folder outside the working directory", async () => {
  const all = await toolsByName();
  const scout = all.get("devpipe/Devpipe_Scout");
  const input = { model: "haiku", folder: "src", question: "where?" };
  await assert.rejects(buildSpec(scout, input, { ...ctx, env: {} }), /DEVPIPE_HOME is not set/);
  await assert.rejects(buildSpec(scout, { ...input, folder: "../other" }, ctx), /outside the working directory/);
});

test("Specs_Tree runs the project's own specs command when its config has one", async () => {
  const tool = (await toolsByName()).get("plugin-scripts/Specs_Tree");
  const own = { ...ctx, config: { specs: ["python3", "scripts/spec-tree.py"] } };
  assert.deepEqual((await buildSpec(tool, { json: true }, own)).args, ["scripts/spec-tree.py", "--json"]);
});

test("Git_Status with mainCheckout reads the repo's main checkout from inside a worktree", async () => {
  const repo = tmpDir();
  const sh = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
  sh(repo, "init", "-q", "-b", "main");
  sh(repo, "commit", "-q", "--allow-empty", "-m", "init");
  sh(repo, "worktree", "add", "-q", "-b", "wt", path.join(repo, "wt"));
  const tool = (await toolsByName()).get("dev/Git_Status");
  const wtCtx = { ...fakeCtx({ cwd: path.join(repo, "wt") }), run: (spec) => runSpec({ cwd: path.join(repo, "wt"), ...spec }) };
  assert.equal((await buildSpec(tool, { mainCheckout: true }, wtCtx)).cwd, fs.realpathSync(repo));
  assert.equal((await buildSpec(tool, {}, wtCtx)).cwd, undefined, "without it, the session's own folder");
});

test("Capture refuses a capture the config doesn't name, and items when the capture can't take them", async () => {
  const tool = (await toolsByName()).get("dev/Capture");
  await assert.rejects(buildSpec(tool, { name: "tutorials" }, ctx), /no capture tutorials; the project config names notice-pictures/);
  await assert.rejects(buildSpec(tool, { name: "notice-pictures", only: ["a,b"] }, ctx), /comma/);
  const noOnly = { ...ctx, config: { ...ctx.config, captures: { all: { ...CAPTURES["notice-pictures"], onlyEnv: undefined } } } };
  await assert.rejects(buildSpec(tool, { name: "all", only: ["x"] }, noOnly), /has no onlyEnv/);
});

test("the App tools refuse another origin, a ref that isn't one, and a journey path", async () => {
  const all = await toolsByName();
  await assert.rejects(buildSpec(all.get("dev/App_Goto"), { path: "//evil.example/x" }, ctx), /path on the app/);
  await assert.rejects(buildSpec(all.get("dev/App_Goto"), { path: "https://evil.example" }, ctx), /path on the app/);
  await assert.rejects(buildSpec(all.get("dev/App_Click"), { ref: "button.submit" }, ctx), /ref from App_Snapshot/);
  await assert.rejects(buildSpec(all.get("dev/App_Run"), { journey: "../../tmp/x.js" }, ctx), /journey's name/);
});

test("a capture takes the app config's build, start and readiness unless it names its own", async () => {
  const tool = (await toolsByName()).get("dev/Capture");
  const app = { build: ["npm", "run", "build"], start: ["npx", "next", "start", "-p", "{port}"], ready: "/api/health", env: { A: "1" } };
  const config = { ...ctx.config, app, captures: { pics: { run: ["npx", "playwright", "test"], baseUrlEnv: "BASE", env: { B: "2" } } } };
  const spec = await built(tool, { name: "pics" }, { ...ctx, config });
  const plan = JSON.parse(spec.stdin);
  assert.deepEqual([plan.build, plan.start, plan.ready], [["npm", "run", "build"], ["npx", "next", "start", "-p", "3530"], "/api/health"]);
  assert.deepEqual(spec.env, { A: "1", B: "2" });
});

test("a capture on a clone seeds it with app.seed from the worktree first; one with no clone seeds nothing; a seed outside the worktree is refused", async () => {
  const tool = (await toolsByName()).get("dev/Capture");
  const config = { ...ctx.config, app: { seed: ["e2e/app-seed.sql"] } };
  const onClone = JSON.parse((await built(tool, { name: "notice-pictures", db: "fresh" }, { ...ctx, config })).stdin);
  assert.deepEqual(onClone.seed, [path.join(ctx.cwd, "e2e/app-seed.sql")]);
  assert.deepEqual(JSON.parse((await built(tool, { name: "notice-pictures" }, { ...ctx, config })).stdin).seed, []);
  const outside = { ...ctx.config, app: { seed: ["../other/seed.sql"] } };
  await assert.rejects(buildSpec(tool, { name: "notice-pictures", db: "fresh" }, { ...ctx, config: outside }), /app.seed file \.\.\/other\/seed\.sql is outside the worktree/);
});

test("E2E filters by title as literal text, and starts the app itself when the project's Playwright config starts none", async () => {
  const tool = (await toolsByName()).get("dev/E2E");
  const grepped = await built(tool, { spec: "e2e/access.spec.ts", grep: "saves (draft)" }, ctx);
  assert.ok(grepped.args.includes("--grep=saves \\(draft\\)"), grepped.args.join(" "));

  const app = { start: ["npx", "next", "start", "-p", "{port}"], ready: "/api/auth/providers", env: { VERCEL_ENV: "preview" } };
  const config = { ...ctx.config, app, e2e: { ...ctx.config.e2e, startApp: true, build: undefined } };
  const spec = await built(tool, { spec: "e2e/access.spec.ts" }, { ...ctx, config });
  assert.deepEqual([spec.program, spec.args], [process.execPath, [path.join(PLUGIN_ROOT, "bin/with-app.mjs")]]);
  const plan = JSON.parse(spec.stdin);
  assert.deepEqual([plan.port, plan.start, plan.ready, plan.run.slice(-2)], ["3530", ["npx", "next", "start", "-p", "3530"], "/api/auth/providers", ["--reporter=json", "e2e/access.spec.ts"]]);
  assert.deepEqual([spec.env.VERCEL_ENV, spec.env.E2E_PORT], ["preview", "3530"]);
});

test("Test, E2E and Capture run holding groundwork's heavy lock shared, outside any database lease, and E2E holds an e2e slot too", async () => {
  const all = await toolsByName();
  const withSlot = [...LOCK.slice(0, -1), ...SLOT, "--"];
  for (const [name, input, lock] of [["Test", { files: ["src/lib/a.test.ts"], db: "fresh" }, LOCK], ["E2E", { spec: "e2e/access.spec.ts" }, withSlot], ["Capture", { name: "notice-pictures" }, LOCK]]) {
    const spec = await buildSpec(all.get(`dev/${name}`), input, ctx);
    assert.deepEqual([spec.program, spec.args.slice(0, lock.length)], [process.execPath, lock], name);
  }
});

test("a git read naming an origin branch this clone hasn't fetched fetches it first, and says so when origin has none", async () => {
  const all = await toolsByName();
  const calls = [];
  const run = (fetchExit) => async (spec) => {
    calls.push(spec.args.join(" "));
    if (spec.args[0] === "rev-parse") return { exit: 1, stdout: "", stderr: "" };
    if (spec.args[0] === "fetch") return { exit: fetchExit, stdout: "", stderr: fetchExit ? "fatal: couldn't find remote ref refs/heads/gone" : "" };
    return { exit: 0, stdout: "", stderr: "" };
  };
  await buildSpec(all.get("dev/Git_Log"), { range: "origin/staging..origin/tune-x~2" }, { ...ctx, run: run(0) });
  assert.deepEqual(calls, [
    "rev-parse --verify --quiet refs/remotes/origin/staging",
    "fetch --quiet --no-tags origin refs/heads/staging:refs/remotes/origin/staging",
    "rev-parse --verify --quiet refs/remotes/origin/tune-x",
    "fetch --quiet --no-tags origin refs/heads/tune-x:refs/remotes/origin/tune-x",
  ]);
  await assert.rejects(buildSpec(all.get("dev/Git_Show"), { ref: "origin/gone" }, { ...ctx, run: run(1) }), /origin\/gone isn't fetched here, and fetching it failed: fatal: couldn't find remote ref/);
  await assert.rejects(buildSpec(all.get("dev/Git_Log"), { all: true, range: "HEAD" }, ctx), /range or all, not both/);
});

test("Todo_Notes and Todo_Logs return only the entries asked for, whole, and name an id the item lacks", async () => {
  const all = await toolsByName();
  const notes = ["[1] (AI) first", "    more of the first", "[208] (clarification · AI) the one", "    → (mrleaf) its answer", "    [3] not a note of its own", "[209] (AI) last"].join("\n");
  const picked = all.get("todo/Todo_Notes").shape({ exit: 0, stdout: notes, stderr: "" }, { ids: [208, 7] });
  assert.deepEqual(picked.lines, ["[208] (clarification · AI) the one", "    → (mrleaf) its answer", "    [3] not a note of its own"]);
  assert.equal(picked.status, "1 of 2 notes; no note [7]");
  const logs = ["  [76] 2026-12-02 13:57  tried x", "      and then y", "  [77] 2026-12-02 13:58  ran the gate"].join("\n");
  assert.deepEqual(all.get("todo/Todo_Logs").shape({ exit: 0, stdout: logs, stderr: "" }, { ids: [77] }).lines, ["  [77] 2026-12-02 13:58  ran the gate"]);
  await assert.rejects(buildSpec(all.get("todo/Todo_Logs"), { query: "x", ids: [1], last: 2 }, ctx), /ids or last, not both/);
});

test("a capture flag the config declares sets its variables for that call only; an undeclared flag is refused", async () => {
  const tool = (await toolsByName()).get("dev/Capture");
  const captures = { pics: { start: ["npx", "next", "start"], run: ["npx", "playwright", "test"], baseUrlEnv: "BASE", env: { A: "1" }, flags: { updateCommitted: { env: { CAPTURE_UPDATE_COMMITTED: "1" } } } } };
  const config = { ...ctx.config, captures };
  assert.deepEqual((await built(tool, { name: "pics", flags: ["updateCommitted"] }, { ...ctx, config })).env, { A: "1", CAPTURE_UPDATE_COMMITTED: "1" });
  assert.deepEqual((await built(tool, { name: "pics" }, { ...ctx, config })).env, { A: "1" });
  await assert.rejects(buildSpec(tool, { name: "pics", flags: ["anything"] }, { ...ctx, config }), /capture pics declares no flag anything; it declares updateCommitted/);
});

test("Db_Query caps how long the server runs a query, lets a call ask for more up to the project's cap, and says to narrow a query that ran over", async () => {
  const tool = (await toolsByName()).get("explore-db/Db_Query");
  const config = { ...ctx.config, dbQuery: { timeoutSec: 30, maxTimeoutSec: 120 } };
  assert.match((await built(tool, { env: "production", sql: "SELECT 1" }, { ...ctx, config })).stdin, /^SET LOCAL statement_timeout = '30s';\n/);
  assert.match((await built(tool, { env: "production", sql: "SELECT 1", timeoutSec: 90 }, { ...ctx, config })).stdin, /'90s'/);
  await assert.rejects(buildSpec(tool, { env: "production", sql: "SELECT 1", timeoutSec: 600 }, { ...ctx, config }), /timeoutSec 600 is over the 120 s this project allows/);
  const r = tool.shape({ exit: 1, stdout: "", stderr: "Query failed: canceling statement due to statement timeout" }, {}, { ...ctx, config });
  assert.deepEqual([r.status, r.failures], ["Db_Query: the query ran past its 30 s limit and the server canceled it", ["narrow it: add a WHERE on an indexed column, a LIMIT, or a date range"]]);
});

test("dev Lint strips the entry's filterRelativeTo folder from a filter and leaves other paths", async () => {
  const tool = (await toolsByName()).get("dev/Lint");
  const relative = { ...ctx, config: { ...exampleConfig, lint: { sql: { run: ["lint"], filter: ["--filter"], filterRelativeTo: "app/api/" } } } };
  const filterOf = async (filter) => (await built(tool, { name: "sql", filter }, relative)).args.at(-1);
  assert.equal(await filterOf("app/api/x/y.sql"), "x/y.sql");
  assert.equal(await filterOf("./app/api/x/y.sql"), "x/y.sql");
  assert.equal(await filterOf("x/y.sql"), "x/y.sql");
  assert.equal(await filterOf("app/apiary/y.sql"), "app/apiary/y.sql");
  assert.equal(await filterOf("other/x.sql"), "other/x.sql");
  const bare = { ...ctx, config: { ...exampleConfig, lint: { sql: { run: ["lint"], filter: ["--filter"], filterRelativeTo: "app/api" } } } };
  assert.equal((await built(tool, { name: "sql", filter: "app/api/x.sql" }, bare)).args.at(-1), "x.sql");
});

test("dev Lint refuses a name the project does not list and a filter its command does not take", async () => {
  const tool = (await toolsByName()).get("dev/Lint");
  await assert.rejects(built(tool, { name: "css" }, ctx), /no lint command "css".*sql/);
  const noFilter = { ...ctx, config: { ...exampleConfig, lint: { sql: { run: ["npm", "run", "lint:sql"] } } } };
  await assert.rejects(built(tool, { name: "sql", filter: "a" }, noFilter), /takes no filter/);
  await assert.rejects(built(tool, { name: "constructor" }, ctx), /no lint command/);
});
