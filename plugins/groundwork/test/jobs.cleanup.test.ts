import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createCheckout, removeCheckout } from "../jobs/cleanup/checkout.ts";
import { makeReport } from "../jobs/cleanup/report.ts";
import { triageReport } from "../jobs/cleanup/triage.ts";
import { line, planItems } from "../jobs/cleanup/plan.ts";
import { clean } from "../jobs/cleanup/clean.ts";
import { describe } from "../jobs/cleanup/describe.ts";
import { evaluate } from "../jobs/cleanup/evaluate.ts";
import { merge } from "../jobs/cleanup/merge.ts";
import { observeFindings } from "../jobs/cleanup/observe-findings.ts";
import type { CleanAnswer, CleanupLine, PlanEntry, Report, Triage } from "../lib/cleanup/types.ts";
import { PLUGIN, fail, fakeRh, ok, readLines, tmpDir, type FakeRun } from "./helpers.ts";

const REPORT: Report = JSON.parse(fs.readFileSync(path.join(PLUGIN, "test/fixtures/cleanup-report.json"), "utf8"));
const TRIAGE: Triage = {
  round: "round-1",
  items: REPORT.items.map((i, n): Triage["items"][number] => (n === 0 ? { id: i.id, verdict: "real", reason: "five raw controls", plan: "render the ui doors", rank: 1 } : { id: i.id, verdict: "pedantic", reason: "reads fine" })),
};
const ENTRY: PlanEntry = { id: REPORT.items[0].id, item: REPORT.items[0], verdict: "real", reason: "five raw controls", plan: "render the ui doors" };
const rh = (opts: Parameters<typeof fakeRh>[0] = {}) => fakeRh({ rh: "cleanup", ...opts });

test("the checkout is a detached worktree of the base, removed afterwards unless the round keeps worktrees", async () => {
  const w = await rh();
  const dir = await createCheckout(w.rh, { repo: w.repo, base: "origin/cleanup", round: "round-1" });
  assert.equal(dir, path.join(w.repo, ".claude/worktrees/cleanup-round-1"));
  assert.deepEqual(w.calls[0].args.slice(-4), ["cleanup-round-1", "--base", "origin/cleanup", "--detach"]);
  await removeCheckout(w.rh, { repo: w.repo, base: "origin/cleanup", round: "round-1" });
  assert.deepEqual(w.calls[1].args.slice(-2), ["rm", "cleanup-round-1"]);
  w.rh.keep = true;
  await removeCheckout(w.rh, { repo: w.repo, base: "origin/cleanup", round: "round-1" });
  assert.equal(w.calls.length, 2);
});

test("makeReport runs the report script on the checkout into the round folder and returns the parsed report", async () => {
  const w = await rh({
    run: async (program, args) => {
      fs.writeFileSync(path.join(args[args.indexOf("--out") + 1], "report.json"), JSON.stringify(REPORT));
      return ok();
    },
  });
  assert.equal((await makeReport(w.rh, { checkout: "/tree" })).items.length, REPORT.items.length);
  assert.deepEqual([w.calls[0].program, w.calls[0].args.slice(1, 3), w.calls[0].cwd], [process.execPath, ["--repo", "/tree"], "/tree"]);
  await assert.rejects(makeReport((await rh({ run: async () => fail("", "no doors") })).rh, { checkout: "/tree" }), /report failed: no doors/);
});

test("triageReport runs read-only in the checkout and gets one fresh session when its answer leaves items untriaged", async () => {
  const answers = [{ items: {} }, { items: Object.fromEntries(TRIAGE.items.map(({ id, ...t }) => [id, t])) }];
  const w = await rh({ session: (s, n) => ({ exit: 0, structured: answers[n - 1] }) });
  const t = await triageReport(w.rh, { report: REPORT, checkout: "/tree", base: "origin/cleanup" });
  assert.deepEqual([w.sessions.length, w.sessions[0].cwd, w.sessions[0].tools, t.round, t.head], [2, "/tree", ["Read", "Grep", "Glob"], "round-1", REPORT.head]);
  assert.match(w.sessions[1].prompt, /not triaged/);
  assert.equal(t.items.filter((i) => i.verdict === "real").length, 1);
});

test("planItems lists the real items, narrowed to the ids asked for, and line names each on its run line", () => {
  assert.deepEqual(planItems({ triage: TRIAGE, report: REPORT, only: [] }).map((p) => p.id), [ENTRY.id]);
  assert.deepEqual(line(ENTRY), { item: ENTRY.id, kind: ENTRY.item.kind, title: ENTRY.item.title, size: ENTRY.item.size, triage: { verdict: "real", reason: "five raw controls", plan: "render the ui doors" } });
});

test("clean runs on the cleanup role in the worktree and says whether the worktree changed", async () => {
  const answer = { outcome: "changed", subject: "refactor(screen): use doors", changes: ["using doors"], behavior: "tests pass" };
  const w = await rh({ session: () => ({ exit: 0, structured: answer }), run: async () => ok(" M a\n") });
  const r = await clean(w.rh, { entry: ENTRY, worktree: "/wt/cleanup-x", base: "origin/cleanup" });
  assert.ok(r.answer);
  assert.deepEqual([r.answer.outcome, r.changed, w.sessions[0].role, w.sessions[0].cwd], ["changed", true, "cleanup", "/wt/cleanup-x"]);
  assert.match(w.sessions[0].prompt, new RegExp(`id: ${ENTRY.id}[\\s\\S]*plan: render the ui doors`));
  assert.match(w.sessions[0].logFile, /cleanup-x\.clean\.jsonl$/);
  const quiet = await clean((await rh({ run: async () => ok("") })).rh, { entry: ENTRY, worktree: "/wt/x", base: "origin/cleanup" });
  assert.deepEqual([quiet.answer, quiet.changed], [null, false]);
});

test("describe keeps a conventional subject and writes the body from the triage and the cleaner's account", () => {
  const c = describe(ENTRY, { subject: "refactor(screen): use doors", changes: ["using doors"], flags: ["raw-input"], behavior: "tests pass" } as CleanAnswer);
  assert.equal(c.subject, "refactor(screen): use doors");
  assert.match(c.body, /^- cleaning `[^`]+`[\s\S]*- triaged real: five raw controls\n- using doors\n- tuning flags: raw-input\n- keeping behavior: tests pass$/);
});

test("evaluate reads the PR's diff, saves it in the round, runs with the gate's environment, and checks the verdict: a FAIL with no evidence is INVALID", async () => {
  const needs = { entry: ENTRY, cleaned: { changes: ["using doors"], behavior: "tests pass" } as unknown as CleanAnswer, pr: "https://x/pull/7", worktree: "/wt/cleanup-x", base: "origin/cleanup" };
  const diffOk: FakeRun = async (_program, args) => (args[0] === "diff" ? ok("diff --git a/x b/x\n") : ok());
  const pass = await rh({ cfg: { gate: { env: { CHECK_BASE: "{base}" } } }, run: diffOk, session: () => ({ exit: 0, structured: { verdict: "PASS", summary: "fine", findings: [], checked: [] } }) });
  const v = await evaluate(pass.rh, needs);
  assert.deepEqual([v.verdict, pass.sessions[0].role, pass.sessions[0].model, pass.sessions[0].env], ["PASS", "verify", "fable", { CHECK_BASE: "origin/cleanup" }]);
  assert.match(pass.sessions[0].prompt, /## The PR: https:\/\/x\/pull\/7[\s\S]*diff --git a\/x b\/x/);
  assert.equal(fs.readFileSync(pass.rh.rec.file("cleanup-x.diff"), "utf8"), "diff --git a/x b/x\n");

  const bare = await rh({ run: diffOk, session: () => ({ exit: 0, structured: { verdict: "FAIL", summary: "risky", findings: [{ claim: "risky", evidence: { kind: "behavior", detail: " " } }], checked: [] } }) });
  assert.equal((await evaluate(bare.rh, needs)).verdict, "INVALID");
});

test("merge merges the PR, and a refused merge returns gh's message", async () => {
  const w = await rh();
  assert.deepEqual(await merge(w.rh, { pr: "https://x/pull/7", worktree: "/wt" }), { ok: true });
  assert.deepEqual(w.calls[0].args, ["pr", "merge", "https://x/pull/7", "--merge"]);
  assert.deepEqual(await merge((await rh({ run: async () => fail("", "not mergeable") })).rh, { pr: "p", worktree: "/wt" }), { ok: false, error: "not mergeable" });
});

test("observeFindings appends every evidenced finding, on a FAIL or a PASS, keyed by round, item and number", async () => {
  const w = await rh();
  const finding = (claim: string, detail: string) => ({ claim, evidence: { kind: "command", detail } });
  const logs = [
    { round: "round-1", item: ENTRY.id, pr: "https://x/pull/7", finished: "2026-11-23T12:00:00Z", evaluate: { verdict: "FAIL", answer: { findings: [finding("focus ring gone", "E2E: 1 failed"), finding("vague", "  ")] } } },
    { round: "round-1", item: "other", pr: "https://x/pull/8", finished: "2026-11-23T12:00:00Z", evaluate: { verdict: "PASS", answer: { findings: [finding("a stray console.log", "grep: src/x.ts:4")] } } },
  ] as unknown as CleanupLine[];
  const lines = await observeFindings({ logs, plan: [ENTRY], repo: w.repo });
  const written = readLines(path.join(w.repo, ".groundwork/observations/cleanup.jsonl"));
  assert.deepEqual(written, lines);
  assert.deepEqual(written.map((o) => [o.key, o.file, o.what, o.ref.pr]), [
    [`cleanup:round-1:${ENTRY.id}:1`, ENTRY.item.files[0], "focus ring gone", "https://x/pull/7"],
    ["cleanup:round-1:other:1", undefined, "a stray console.log", "https://x/pull/8"],
  ]);
  assert.deepEqual(await observeFindings({ logs: [], plan: [], repo: tmpDir() }), []);
});
