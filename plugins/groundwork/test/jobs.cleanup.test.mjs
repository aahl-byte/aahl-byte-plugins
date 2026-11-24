import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import checkout from "../jobs/cleanup/checkout.mjs";
import report from "../jobs/cleanup/report.mjs";
import triage from "../jobs/cleanup/triage.mjs";
import plan, { line } from "../jobs/cleanup/plan.mjs";
import clean from "../jobs/cleanup/clean.mjs";
import describe from "../jobs/cleanup/describe.mjs";
import evaluate from "../jobs/cleanup/evaluate.mjs";
import merge from "../jobs/cleanup/merge.mjs";
import observeFindings from "../jobs/cleanup/observe-findings.mjs";
import { roundRecords } from "../lib/rh.mjs";
import { PLUGIN, fail, ok, readLines, tmpDir } from "./helpers.mjs";

const REPORT = JSON.parse(fs.readFileSync(path.join(PLUGIN, "test/fixtures/cleanup-report.json"), "utf8"));
const TRIAGE = {
  round: "round-1",
  items: REPORT.items.map((i, n) => (n === 0 ? { id: i.id, verdict: "real", reason: "five raw controls", plan: "render the ui doors", rank: 1 } : { id: i.id, verdict: "pedantic", reason: "reads fine" })),
};
const ENTRY = { id: REPORT.items[0].id, item: REPORT.items[0], verdict: "real", reason: "five raw controls", plan: "render the ui doors" };

function env({ run = async () => ok(), session = () => ({ exit: 0, structured: null }), cfg = {} } = {}) {
  const repo = tmpDir();
  const calls = [];
  const sessions = [];
  const deferred = [];
  const io = {
    run: async (program, args, opts = {}) => (calls.push({ program, args, cwd: opts.cwd }), run(program, args, opts)),
    session: async (s) => (sessions.push(s), session(s, sessions.length)),
    now: () => new Date("2026-11-23T12:00:00Z"),
    log: () => {},
  };
  const rec = roundRecords(repo, "cleanup", "round-1");
  return { repo, calls, sessions, deferred, env: { io, cfg, rec, round: "round-1", defer: (fn) => deferred.push(fn) } };
}

test("checkout makes a detached worktree of the base and defers its removal to the end of the stage", async () => {
  const w = env();
  const dir = await checkout.run(w.env, { repo: w.repo, base: "origin/cleanup", round: "round-1" });
  assert.equal(dir, path.join(w.repo, ".claude/worktrees/cleanup-round-1"));
  assert.deepEqual(w.calls[0].args.slice(-4), ["cleanup-round-1", "--base", "origin/cleanup", "--detach"]);
  await w.deferred[0]();
  assert.deepEqual(w.calls[1].args.slice(-2), ["rm", "cleanup-round-1"]);
});

test("report runs the report script on the checkout into the round folder and gives the parsed report; a failed script stops the round", async () => {
  const w = env({
    run: async (program, args) => {
      fs.writeFileSync(path.join(args[args.indexOf("--out") + 1], "report.json"), JSON.stringify(REPORT));
      return ok();
    },
  });
  const r = await report.run(w.env, { checkout: "/tree" });
  assert.equal(r.items.length, REPORT.items.length);
  assert.deepEqual([w.calls[0].program, w.calls[0].args.slice(1, 3), w.calls[0].cwd], [process.execPath, ["--repo", "/tree"], "/tree"]);
  await assert.rejects(report.run(env({ run: async () => fail("", "no doors") }).env, { checkout: "/tree" }), /report failed: no doors/);
});

test("triage runs read-only in the checkout and gets one fresh session when its answer leaves items untriaged", async () => {
  const answers = [{ items: {} }, { items: Object.fromEntries(TRIAGE.items.map(({ id, ...t }) => [id, t])) }];
  const w = env({ session: (s, n) => ({ exit: 0, structured: answers[n - 1] }) });
  const t = await triage.run(w.env, { report: REPORT, checkout: "/tree", base: "origin/cleanup", round: "round-1" });
  assert.deepEqual([w.sessions.length, w.sessions[0].cwd, w.sessions[0].tools, t.round, t.head], [2, "/tree", ["Read", "Grep", "Glob"], "round-1", REPORT.head]);
  assert.match(w.sessions[1].prompt, /not triaged/);
  assert.equal(t.items.filter((i) => i.verdict === "real").length, 1);
});

test("plan lists the real items, narrowed to the ids asked for, and line names each on its run line", async () => {
  assert.deepEqual((await plan.run({}, { triage: TRIAGE, report: REPORT, only: [] })).map((p) => p.id), [ENTRY.id]);
  assert.deepEqual(line(ENTRY), { item: ENTRY.id, kind: ENTRY.item.kind, title: ENTRY.item.title, size: ENTRY.item.size, triage: { verdict: "real", reason: "five raw controls", plan: "render the ui doors" } });
});

test("clean runs on the cleanup role in the worktree; no answer keeps the worktree, and no diff ends the item", async () => {
  const answer = { outcome: "changed", subject: "refactor(screen): use doors", changes: ["using doors"], behavior: "tests pass" };
  const w = env({ session: () => ({ exit: 0, structured: answer }), run: async () => ok(" M a\n") });
  const needs = { entry: ENTRY, worktree: "/wt", base: "origin/cleanup" };
  const v = await clean.run(w.env, needs);
  assert.deepEqual([v.outcome, w.sessions[0].role, w.sessions[0].cwd], ["changed", "cleanup", "/wt"]);
  assert.match(w.sessions[0].prompt, new RegExp(`id: ${ENTRY.id}[\\s\\S]*plan: render the ui doors`));
  const none = await clean.run(env().env, needs);
  assert.deepEqual([none.outcome, none.keep], ["clean-failed", true]);
  const quiet = await clean.run(env({ session: () => ({ exit: 0, structured: answer }), run: async () => ok("") }).env, needs);
  assert.deepEqual([quiet.outcome, quiet.keep], ["no-change", false]);
});

test("describe keeps a conventional subject and writes the body from the triage and the cleaner's account", async () => {
  const c = await describe.run({}, { entry: ENTRY, clean: { subject: "refactor(screen): use doors", changes: ["using doors"], flags: ["raw-input"], behavior: "tests pass" } });
  assert.equal(c.subject, "refactor(screen): use doors");
  assert.match(c.body, /^- cleaning `[^`]+`[\s\S]*- triaged real: five raw controls\n- using doors\n- tuning flags: raw-input\n- keeping behavior: tests pass$/);
});

test("evaluate reads the PR's diff, saves it in the round, and stops the item unless the verdict is PASS", async () => {
  const needs = { entry: ENTRY, clean: { changes: ["using doors"], behavior: "tests pass" }, pr: "https://x/pull/7", worktree: "/wt", branch: "cleanup-x", base: "origin/cleanup" };
  const diffOk = async (program, args) => (args[0] === "diff" ? ok("diff --git a/x b/x\n") : ok());
  const pass = env({ run: diffOk, session: () => ({ exit: 0, structured: { verdict: "PASS", summary: "fine", findings: [], checked: [] } }) });
  const v = await evaluate.run(pass.env, needs);
  assert.deepEqual([v.verdict, pass.sessions[0].role, pass.sessions[0].model], ["PASS", "verify", "fable"]);
  assert.match(pass.sessions[0].prompt, /## The PR: https:\/\/x\/pull\/7[\s\S]*diff --git a\/x b\/x/);
  assert.equal(fs.readFileSync(pass.env.rec.file("cleanup-x.diff"), "utf8"), "diff --git a/x b/x\n");

  const bare = env({ run: diffOk, session: () => ({ exit: 0, structured: { verdict: "FAIL", summary: "risky", findings: [{ claim: "risky", evidence: { kind: "behavior", detail: " " } }], checked: [] } }) });
  const s = await evaluate.run(bare.env, needs);
  assert.deepEqual([s.outcome, s.keep, s.value.verdict], ["left-open", false, "INVALID"]);
});

test("merge merges the PR, and a refused merge stops the item with gh's message", async () => {
  const w = env();
  assert.equal(await merge.run(w.env, { pr: "https://x/pull/7", worktree: "/wt" }), true);
  assert.deepEqual(w.calls[0].args, ["pr", "merge", "https://x/pull/7", "--merge"]);
  const s = await merge.run(env({ run: async () => fail("", "not mergeable") }).env, { pr: "https://x/pull/7", worktree: "/wt" });
  assert.deepEqual([s.outcome, s.value, s.error], ["merge-failed", false, "not mergeable"]);
});

test("observe-findings appends every evidenced finding, on a FAIL or a PASS, keyed by round, item and number", async () => {
  const w = env();
  const finding = (claim, detail) => ({ claim, evidence: { kind: "command", detail } });
  const outcomes = [
    { round: "round-1", item: ENTRY.id, pr: "https://x/pull/7", finished: "2026-11-23T12:00:00Z", evaluate: { verdict: "FAIL", findings: [finding("focus ring gone", "E2E: 1 failed"), finding("vague", "  ")] } },
    { round: "round-1", item: "other", pr: "https://x/pull/8", finished: "2026-11-23T12:00:00Z", evaluate: { verdict: "PASS", findings: [finding("a stray console.log", "grep: src/x.ts:4")] } },
  ];
  const lines = await observeFindings.run(w.env, { outcomes, plan: [ENTRY], repo: w.repo });
  const written = readLines(path.join(w.repo, ".groundwork/observations/cleanup.jsonl"));
  assert.deepEqual(written, lines);
  assert.deepEqual(written.map((o) => [o.key, o.file, o.what, o.ref.pr]), [
    [`cleanup:round-1:${ENTRY.id}:1`, ENTRY.item.files[0], "focus ring gone", "https://x/pull/7"],
    ["cleanup:round-1:other:1", undefined, "a stray console.log", "https://x/pull/8"],
  ]);
  assert.deepEqual(await observeFindings.run(env().env, { outcomes: [], plan: [], repo: tmpDir() }), []);
});
