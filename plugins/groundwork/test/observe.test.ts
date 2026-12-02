import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { collect } from "../lib/observe/collect.ts";
import { ledgerFile } from "../lib/observe/ledger.ts";
import { requestMisses } from "../lib/observe/requests.ts";
import { originFromEnv } from "../lib/observe/ledger.ts";
import { todoMisses } from "../lib/observe/todo.ts";
import { PLUGIN, linkProject, readLines, tmpDir } from "./helpers.ts";

function write(root: string, rel: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
}

const note = (body: string, meta: string) => `${body}\n\n<!--todo\nuid: 01ABC\n${meta}\nseen_by:\n- mrleaf\n-->\n`;

/** A repo whose .TODO holds one item that went to review, was commented on, then rejected by QA. */
function repoWithStore(): string {
  const repo = tmpDir();
  linkProject(repo, "{ // observe on\n  \"observe\": {},\n}\n");
  const item = ".TODO/OPEN/history-waiting";
  write(repo, `${item}/TODO.yaml`, "id: history-waiting\nstatus: qa-rejected\n");
  write(repo, `${item}/history/2026-11-18T10-00-00.000Z-1.yaml`, "uid: 01H1\nfrom: todo\nto: in-progress\nby: mrleaf\nvia: agent\n");
  write(repo, `${item}/history/2026-11-19T10-00-00.000Z-2.yaml`, "uid: 01H2\nfrom: in-progress\nto: review\nby: mrleaf\nvia: agent\n");
  write(repo, `${item}/history/2026-11-19T11-00-00.000Z-3.yaml`, "uid: 01H3\nfrom: null\nto: wave-1\nfield: tags\nby: mrleaf\n");
  write(repo, `${item}/history/2026-11-20T10-00-00.000Z-4.yaml`, "uid: 01H4\nfrom: review\nto: qa-rejected\nby: qa\nvia: human\n");
  write(repo, `${item}/notes/2026-11-18T12-00-00.000Z-1.md`, note("a person's comment while it was in progress", "kind: comment\nauthor: mrleaf\nvia: human"));
  write(repo, `${item}/notes/2026-11-19T12-00-00.000Z-2.md`, note("the Pending filter\nlists sent reports", "kind: comment\nauthor: mrleaf\nvia: human"));
  write(repo, `${item}/notes/2026-11-19T13-00-00.000Z-3.md`, note("an agent's comment in review", "kind: comment\nauthor: mrleaf\nvia: agent"));
  write(repo, `${item}/notes/2026-11-19T14-00-00.000Z-4.md`, note("context, not feedback", "kind: context\nauthor: mrleaf\nvia: human"));
  write(repo, `${item}/notes/2026-11-20T10-00-01.000Z-5.md`, note("sent reports still show as pending", "kind: qa-rejection\nauthor: qa\nvia: human\nwith_status: qa-rejected"));
  write(repo, ".TODO/ARCHIVED/older/notes/2026-10-01T09-00-00.000Z-1.md", "---\nkind: qa-rejection\nauthor: qa\n---\nthe old layout keeps its metadata in front\n");
  return repo;
}

/** An agent-tools ledger with requests from this repo, its worktree and another repo, plus a refused one and a Test call. */
function ledgerFor(repo: string): string {
  const file = path.join(tmpDir(), "ledger.jsonl");
  const line = (ts: string, cwd: string, more: object) => JSON.stringify({ ts, role: "dev", server: "request", tool: "RequestTool", exit: 0, cwd, ...more });
  const ask = { args: { why: "need to restart the dev server", what: "Serve({ port })" } };
  fs.writeFileSync(
    file,
    [
      line("2026-11-21T19:02:33.418Z", repo, ask),
      line("2026-11-22T16:47:09.007Z", path.join(repo, ".claude/worktrees/w1"), { role: "verify", args: { why: "walk the review screen", what: "AppStart" } }),
      line("2026-11-22T17:00:00.000Z", "/somewhere/else", ask),
      line("2026-11-22T18:00:00.000Z", repo, { args: { what: "x" }, exit: null, error: "why: Required" }),
      JSON.stringify({ ts: "2026-11-22T19:00:00.000Z", tool: "Test", cwd: repo, args: {}, exit: 1 }),
      "not json",
    ].join("\n") + "\n"
  );
  return file;
}

test("todo: each QA rejection and each comment a person wrote while the item was in review is a miss", () => {
  const misses = todoMisses(path.join(repoWithStore(), ".TODO"));
  assert.deepEqual(
    misses.map((o) => [o.key, o.at, o.what]),
    [
      ["todo:history-waiting:review:2", "2026-11-19T12:00:00.000Z", "review note: the Pending filter lists sent reports"],
      ["todo:history-waiting:qa-rejection:5", "2026-11-20T10:00:01.000Z", "QA rejected: sent reports still show as pending"],
      ["todo:older:qa-rejection:1", "2026-10-01T09:00:00.000Z", "QA rejected: the old layout keeps its metadata in front"],
    ]
  );
  assert.deepEqual(misses[0].ref, { todo: "history-waiting" });
  assert.equal(misses[0].source, "todo");
});

test("requests: each recorded RequestTool call made in the repo or its worktrees, named by the tool it asked for", () => {
  const repo = tmpDir();
  const misses = requestMisses(ledgerFor(repo), repo);
  assert.deepEqual(misses, [
    {
      at: "2026-11-21T19:02:33.418Z",
      source: "requests",
      key: "ledger:2026-11-21T19:02:33.418Z",
      tool: "Serve",
      what: "need to restart the dev server",
      fix: null,
      ref: { ledger: "2026-11-21T19:02:33.418Z", role: "dev" },
    },
    {
      at: "2026-11-22T16:47:09.007Z",
      source: "requests",
      key: "ledger:2026-11-22T16:47:09.007Z",
      tool: "AppStart",
      what: "walk the review screen",
      fix: null,
      ref: { ledger: "2026-11-22T16:47:09.007Z", role: "verify" },
    },
  ]);
});

test("collect appends only keys the ledger lacks, so collecting twice never doubles a miss", () => {
  const repo = repoWithStore();
  const env = { AGENT_TOOLS_LEDGER: ledgerFor(repo) };
  const first = collect(repo, ["todo", "requests", "gate", "transcripts"], { since: null, env });
  assert.deepEqual(first, [
    { source: "todo", found: 3, added: 3 },
    { source: "requests", found: 2, added: 2 },
    { source: "gate", skipped: "appended by the gate" },
    { source: "transcripts", skipped: "not collected: spotting a correction in a transcript takes judgement" },
  ]);
  const second = collect(repo, ["todo", "requests"], { since: null, env });
  assert.deepEqual(second, [
    { source: "todo", found: 3, added: 0 },
    { source: "requests", found: 2, added: 0 },
  ]);
  assert.equal(readLines(ledgerFile(repo, "todo")).length, 3);
  assert.equal(readLines(ledgerFile(repo, "requests")).length, 2);
});

test("collect leaves out misses before the cutoff and says when a source has nothing to read", () => {
  const repo = repoWithStore();
  const got = collect(repo, ["todo", "requests"], { since: new Date("2026-11-20T00:00:00Z"), env: { AGENT_TOOLS_LEDGER: path.join(repo, "absent.jsonl") } });
  assert.deepEqual(got, [
    { source: "todo", found: 1, added: 1 },
    { source: "requests", missing: `no agent-tools ledger at ${path.join(repo, "absent.jsonl")}` },
  ]);
});

const groundwork = (repo: string, ...args: string[]) =>
  spawnSync(process.execPath, [path.join(PLUGIN, "bin/groundwork.mjs"), "observe", ...args], { cwd: repo, encoding: "utf8", env: { ...process.env, AGENT_TOOLS_LEDGER: ledgerFor(repo) } });

test("observe collects with counts on stderr, and --read --json prints every source's misses newest first", () => {
  const repo = repoWithStore();
  fs.mkdirSync(path.dirname(ledgerFile(repo, "gate")), { recursive: true });
  fs.writeFileSync(ledgerFile(repo, "gate"), `${JSON.stringify({ at: "2026-11-21T00:00:00Z", source: "gate", key: "gate:1", rule: "r", what: "w" })}\n`);
  const collected = groundwork(repo);
  assert.equal(collected.status, 0, collected.stderr);
  assert.match(collected.stderr, /todo: 3 new of 3 found\nrequests: 2 new of 2 found\n/);
  const read = groundwork(repo, "--read", "--json");
  assert.equal(read.status, 0, read.stderr);
  const { observations } = JSON.parse(read.stdout);
  assert.deepEqual(
    observations.map((o: { key: string }) => o.key),
    ["ledger:2026-11-22T16:47:09.007Z", "ledger:2026-11-21T19:02:33.418Z", "gate:1", "todo:history-waiting:qa-rejection:5", "todo:history-waiting:review:2", "todo:older:qa-rejection:1"]
  );
  const gateOnly = JSON.parse(groundwork(repo, "--read", "--json", "--source", "gate").stdout);
  assert.deepEqual(gateOnly.observations.map((o: { key: string }) => o.key), ["gate:1"]);
});

test("observe refuses an unknown source with exit 2", () => {
  const r = groundwork(repoWithStore(), "--read", "--source", "slack");
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--source is one of gate, todo, requests/);
});

test("a miss made in a pipeline session carries the stage, agent and brief from the DEVPIPE_* variables", () => {
  assert.deepEqual(originFromEnv({ DEVPIPE_STAGE: "build", DEVPIPE_AGENT: "devpipe-build", DEVPIPE_BRIEF: "agents/devpipe-build.md" }), { stage: "build", agent: "devpipe-build", brief: "agents/devpipe-build.md" });
  assert.equal(originFromEnv({}), undefined);
  const repo = tmpDir();
  const ledger = path.join(repo, "ledger.jsonl");
  const origin = { stage: "verify", agent: "devpipe-verify" };
  fs.writeFileSync(ledger, JSON.stringify({ ts: "2026-12-01T00:00:00Z", role: "dev", tool: "RequestTool", args: { what: "Serve()", why: "x" }, cwd: repo, origin }) + "\n");
  assert.deepEqual(requestMisses(ledger, repo)[0].ref, { ledger: "2026-12-01T00:00:00Z", role: "dev", origin });
});

test("a gate miss keeps the last 20 lines of a multi-line failure as its outputTail", async () => {
  const { observeFailures } = await import("../lib/gate/observe.ts");
  const repo = tmpDir();
  linkProject(repo);
  const message = ["`npm run type-check` exited 2:", ...Array.from({ length: 25 }, (_, i) => `line ${i + 1}`)].join("\n");
  const report = { steps: [{ step: "typecheck", ok: false, ms: 1, failures: [{ rule: "typecheck", message, fix: "fix what typecheck reports above" }] }] };
  observeFailures(repo, report as never, new Date("2026-12-02T00:00:00Z"));
  const [o] = readLines(ledgerFile(repo, "gate"));
  assert.equal(o.what, "`npm run type-check` exited 2:");
  assert.deepEqual([o.outputTail.split("\n").length, o.outputTail.split("\n")[0], o.outputTail.split("\n").at(-1)], [20, "line 6", "line 25"]);
});
