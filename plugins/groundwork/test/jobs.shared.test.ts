import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { runGate } from "../jobs/shared/gate.ts";
import { pushFix, ship, shipTarget } from "../jobs/shared/ship.ts";
import { mergeWhenGreen } from "../jobs/shared/merge.ts";
import { checkReview, reviewComment, reviewFailure, reviewMode } from "../jobs/shared/review.ts";
import { groundwork } from "../lib/rh.ts";
import type { Config, JobMeta, Review, ReviewAnswer, ReviewFinding } from "../lib/types.ts";
import { fakeIo, fail, linkProject, ok } from "./helpers.ts";

const cfg: Config = { gate: { run: ["npm", "run", "check"], env: { CHECK_BASE: "{base}" } } };

test("the gate runs the repo's gate command in the worktree with its env, or groundwork check, and returns pass and the output's tail", async () => {
  const green = fakeIo({ run: () => ok("check: pass") });
  const r = await runGate({ io: green.io, cfg }, { worktree: "/wt", base: "origin/staging" });
  assert.equal(r.pass, true);
  assert.deepEqual([green.calls[0].cwd, green.calls[0].env], ["/wt", { CHECK_BASE: "origin/staging" }]);

  const plain = fakeIo({ run: () => ok("pass") });
  assert.equal((await runGate({ io: plain.io, cfg: {} }, { worktree: "/wt", base: "origin/main" })).pass, true);
  assert.deepEqual([plain.calls[0].program, ...plain.calls[0].args], groundwork("check"), "with no gate.run, the gate is groundwork check");

  const [program, ...args] = groundwork("check");
  assert.equal(spawnSync(program, args).status, 1, "groundwork check fails until it is built, so the fallback gate never passes");

  const red = fakeIo({ run: () => fail("[tsc] failed") });
  const r2 = await runGate({ io: red.io, cfg }, { worktree: "/wt", base: "origin/staging" });
  assert.deepEqual([r2.pass, /\[tsc\] failed/.test(r2.tail)], [false, true]);
});

test("the groundwork CLI prints its help, runs each harness, exits 0 for hooks, and refuses a command in a repo without a config", () => {
  const [node, cli] = groundwork();
  assert.match(execFileSync(node, [cli], { encoding: "utf8" }), /^groundwork: tune a repo/);
  assert.match(execFileSync(node, [cli, "cleanup", "--help"], { encoding: "utf8" }), /^groundwork cleanup: /);
  assert.equal(spawnSync(node, [cli, "tune", "--no-such-flag"]).status, 2);
  assert.equal(spawnSync(node, [cli, "hook", "stop"]).status, 0);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "groundwork-noconfig-"));
  linkProject(outside);
  const prove = spawnSync(node, [cli, "rules", "prove", "x"], { cwd: outside, encoding: "utf8" });
  assert.equal(prove.status, 1);
  assert.match(prove.stderr, /config\.jsonc is missing; run \/groundwork:adopt/);
});

test("ship commits, pushes the branch and opens a PR into prBase from the change it is given", async () => {
  const w = fakeIo({ run: (program, args) => (program === "gh" ? ok("https://github.com/o/r/pull/3\n") : ok()) });
  const change = { subject: "chore(rules): stop x", bullets: ["adding x"], body: "- converting x" };
  const pr = await ship({ io: w.io, cfg: { git: { pushEnv: { SKIP_E2E: "1" } } } }, { wt: { path: "/wt", branch: "tune-x" }, prBase: "staging", change });
  assert.equal(pr, "https://github.com/o/r/pull/3");
  assert.deepEqual(w.calls.map((c) => [c.program, c.args[0]]), [["git", "add"], ["git", "commit"], ["git", "push"], ["gh", "pr"]]);
  assert.deepEqual(w.calls[1].args, ["commit", "-m", "chore(rules): stop x", "-m", "- adding x"]);
  assert.deepEqual(w.calls[2].env, { SKIP_E2E: "1" }, "the push runs with git.pushEnv, so the repo's own pre-push hook can stand down");
  assert.deepEqual(w.calls[3].args.slice(0, 6), ["pr", "create", "--base", "staging", "--head", "tune-x"]);
  const refused = fakeIo({ run: (program, args) => (args[0] === "push" ? fail("", "rejected: non-fast-forward") : ok()) });
  await assert.rejects(ship({ io: refused.io, cfg: {} }, { wt: { path: "/wt", branch: "tune-x" }, prBase: "staging", change }), /git push -u failed: rejected/);
});

test("every session job declares what it edits and runs; a read-only session writes only into the round folder", async () => {
  const jobs = await Promise.all(
    ["tune/classify", "tune/build", "cleanup/triage", "cleanup/clean", "cleanup/evaluate"].map(async (f) => (await import(`../jobs/${f}.ts`)).meta as JobMeta)
  );
  const byId = Object.fromEntries(jobs.map((j) => [j.id, j]));
  for (const id of ["tune.classify", "cleanup.triage"]) {
    assert.deepEqual(byId[id].session?.tools, ["Read", "Grep", "Glob"], id);
    assert.ok(byId[id].effects.every((e) => e.startsWith("writes:<round>/")), id);
  }
  for (const id of ["tune.build", "cleanup.clean", "cleanup.evaluate"]) assert.ok(byId[id].effects.includes("runs:role tools in <worktree>"), id);
  for (const id of ["tune.build", "cleanup.clean"]) assert.ok(byId[id].effects.includes("writes:<worktree>"), id);
});

test("mergeWhenGreen waits on the PR's checks and merges; failed checks or a refused merge come back with gh's message", async () => {
  const green = fakeIo({ run: () => ok() });
  assert.deepEqual(await mergeWhenGreen({ io: green.io, cfg: {} }, { pr: "https://x/pull/7", cwd: "/wt" }), { ok: true });
  assert.deepEqual(
    green.calls.map((c) => c.args.slice(0, 3).join(" ")),
    ["pr checks https://x/pull/7", "pr merge https://x/pull/7"]
  );

  const none = fakeIo({ run: (_p, args) => (args[1] === "checks" ? fail("", "no checks reported on the 'tune-x' branch") : ok()) });
  assert.deepEqual(await mergeWhenGreen({ io: none.io, cfg: {} }, { pr: "p", cwd: "/wt" }), { ok: true }, "a repo with no CI merges at once");

  const red = fakeIo({ run: (_p, args) => (args[1] === "checks" ? fail("lint\tfail\t1m") : ok()) });
  const r = await mergeWhenGreen({ io: red.io, cfg: {} }, { pr: "p", cwd: "/wt" });
  assert.deepEqual([r.ok, !r.ok && /checks did not pass: lint/.test(r.error), red.calls.some((c) => c.args[1] === "merge")], [false, true, false]);

  const refused = fakeIo({ run: (_p, args) => (args[1] === "merge" ? fail("", "not mergeable") : ok()) });
  assert.deepEqual(await mergeWhenGreen({ io: refused.io, cfg: {} }, { pr: "p", cwd: "/wt" }), { ok: false, error: "not mergeable" });
});

test("reviewMode takes the kind's entry, then its harness's, then cleanup merges and the rest advise", () => {
  const cfg: Config = { review: { modes: { tune: "merge", "tune.prose": "manual", optimize: "advise" } } };
  assert.deepEqual(
    ["tune.lint", "tune.prose", "optimize", "cleanup", "pr"].map((k) => reviewMode(cfg, k)),
    ["merge", "manual", "advise", "merge", "advise"]
  );
  assert.equal(reviewMode({ review: { modes: { cleanup: "advise" } } }, "cleanup"), "advise");
});

test("a review's verdict needs evidence to ask for changes or reject, and its comment and failure note carry each finding", () => {
  const finding: ReviewFinding = { claim: "the rule fires on lib/ok.ts", evidence: { kind: "command", detail: "RuleProve: lib/ok.ts:3 flagged" }, fix: "anchor the pattern" };
  const answer = (verdict: ReviewAnswer["verdict"], findings = [finding]): ReviewAnswer => ({ verdict, summary: "one false alarm", findings, checked: [] });
  assert.deepEqual(
    [checkReview(null), checkReview(answer("approve", [])), checkReview(answer("changes")), checkReview(answer("reject", [{ ...finding, evidence: { kind: "file", detail: " " } }]))],
    ["invalid", "approve", "changes", "invalid"]
  );
  const r = { answer: answer("changes"), verdict: "changes" } as Review;
  assert.match(reviewComment(r, 2), /^\*\*Review 2: changes\*\*: one false alarm\n\n- the rule fires on lib\/ok\.ts\n  - evidence \(command\): RuleProve/);
  assert.match(reviewFailure(r), /asked for changes:\n- the rule fires on lib\/ok\.ts\n  evidence: .*\n  fix: anchor the pattern/);
});

test("pushFix commits the worktree and pushes its branch with git.pushEnv", async () => {
  const w = fakeIo({ run: () => ok() });
  await pushFix({ io: w.io, cfg: { git: { pushEnv: { SKIP_HOOK: "1" } } } }, { wt: { path: "/wt", branch: "tune-x" }, subject: "fix(x): address review 1", bullets: ["anchoring the pattern"] });
  assert.deepEqual(w.calls.map((c) => c.args[0]), ["add", "commit", "push"]);
  assert.deepEqual([w.calls[1].args.slice(1), w.calls[2].args, w.calls[2].env], [["-m", "fix(x): address review 1", "-m", "- anchoring the pattern"], ["push", "-u", "origin", "tune-x"], { SKIP_HOOK: "1" }]);
});

test("a local ship commits without pushing and merges into the base in the main checkout, or says why it can't", async () => {
  const run = (head: string, dirty: string, mergeExit = 0) =>
    fakeIo({
      run: (_p, args) => {
        if (args[0] === "symbolic-ref") return ok(`${head}\n`);
        if (args[0] === "status") return ok(dirty);
        if (args[0] === "merge" && args[1] === "--no-ff") return mergeExit ? fail("", "CONFLICT (content): agents/build.md") : ok();
        return ok();
      },
    });
  const wt = { path: "/wt", branch: "fleet-x" };
  const clean = run("main", "");
  const target = shipTarget({ io: clean.io, cfg: { git: { ship: "local" } }, repo: "/devpipe" }, "main");
  assert.equal(await target.open(wt, { subject: "fix: x", bullets: [], body: "" }), "local:fleet-x");
  assert.deepEqual(await target.merge("local:fleet-x", "/wt"), { ok: true });
  assert.deepEqual(clean.calls.map((c) => c.args[0]), ["add", "commit", "symbolic-ref", "status", "merge"]);
  assert.deepEqual([clean.calls.at(-1)!.cwd, clean.calls.at(-1)!.args], ["/devpipe", ["merge", "--no-ff", "--no-edit", "fleet-x"]]);

  const elsewhere = run("feature", "");
  assert.match((await shipTarget({ io: elsewhere.io, cfg: { git: { ship: "local" } }, repo: "/devpipe" }, "main").merge("local:fleet-x", "/wt") as { error: string }).error, /has feature checked out, not main/);
  const dirty = run("main", " M bin/run.mjs");
  assert.match((await shipTarget({ io: dirty.io, cfg: { git: { ship: "local" } }, repo: "/devpipe" }, "main").merge("local:fleet-x", "/wt") as { error: string }).error, /uncommitted changes/);
  const conflict = run("main", "", 1);
  const refused = await shipTarget({ io: conflict.io, cfg: { git: { ship: "local" } }, repo: "/devpipe" }, "main").merge("local:fleet-x", "/wt");
  assert.deepEqual([refused.ok, conflict.calls.at(-1)!.args], [false, ["merge", "--abort"]]);
});
