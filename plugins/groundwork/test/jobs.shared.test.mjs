import { test } from "node:test";
import assert from "node:assert/strict";
import { runGate } from "../jobs/shared/gate.mjs";
import { ship } from "../jobs/shared/ship.mjs";
import { groundwork } from "../lib/rh.mjs";
import { fail, ok } from "./helpers.mjs";

function recorder(answer = () => ok()) {
  const calls = [];
  return { calls, io: { run: async (program, args, opts = {}) => (calls.push({ program, args, cwd: opts.cwd, env: opts.env }), answer(program, args)) } };
}
const cfg = { gate: { run: ["npm", "run", "check"], env: { CHECK_BASE: "{base}" } } };

test("the gate runs the repo's gate command in the worktree with its env, or groundwork check, and returns pass and the output's tail", async () => {
  const green = recorder(() => ok("check: pass"));
  const r = await runGate({ io: green.io, cfg }, { worktree: "/wt", base: "origin/staging" });
  assert.equal(r.pass, true);
  assert.deepEqual([green.calls[0].cwd, green.calls[0].env], ["/wt", { CHECK_BASE: "origin/staging" }]);

  const plain = recorder(() => ok("pass"));
  assert.equal((await runGate({ io: plain.io, cfg: {} }, { worktree: "/wt", base: "origin/main" })).pass, true);
  assert.deepEqual([plain.calls[0].program, ...plain.calls[0].args], groundwork("check"), "with no gate.run, the gate is groundwork check");

  const red = recorder(() => fail("[tsc] failed"));
  const r2 = await runGate({ io: red.io, cfg }, { worktree: "/wt", base: "origin/staging" });
  assert.deepEqual([r2.pass, /\[tsc\] failed/.test(r2.tail)], [false, true]);
});

test("ship commits, pushes the branch and opens a PR into prBase from the change it is given", async () => {
  const w = recorder((program, args) => (program === "gh" ? ok("https://github.com/o/r/pull/3\n") : ok()));
  const change = { subject: "chore(rules): stop x", bullets: ["adding x"], body: "- converting x" };
  const pr = await ship({ io: w.io }, { worktree: "/wt", branch: "tune-x", prBase: "staging", change });
  assert.equal(pr, "https://github.com/o/r/pull/3");
  assert.deepEqual(w.calls.map((c) => [c.program, c.args[0]]), [["git", "add"], ["git", "commit"], ["git", "push"], ["gh", "pr"]]);
  assert.deepEqual(w.calls[1].args, ["commit", "-m", "chore(rules): stop x", "-m", "- adding x"]);
  assert.deepEqual(w.calls[3].args.slice(0, 6), ["pr", "create", "--base", "staging", "--head", "tune-x"]);
  const refused = recorder((program, args) => (args[0] === "push" ? fail("", "rejected: non-fast-forward") : ok()));
  await assert.rejects(ship({ io: refused.io }, { worktree: "/wt", branch: "tune-x", prBase: "staging", change }), /git push -u failed: rejected/);
});

test("every session job that edits files or runs its role's tools declares it, and only read-only sessions declare nothing", async () => {
  const jobs = await Promise.all(
    ["tune/classify", "tune/build", "cleanup/triage", "cleanup/clean", "cleanup/evaluate"].map(async (f) => (await import(`../jobs/${f}.mjs`)).meta)
  );
  const byId = Object.fromEntries(jobs.map((j) => [j.id, j]));
  for (const id of ["tune.classify", "cleanup.triage"]) assert.deepEqual([byId[id].session.tools, byId[id].effects], [["Read", "Grep", "Glob"], []]);
  for (const id of ["tune.build", "cleanup.clean", "cleanup.evaluate"]) assert.ok(byId[id].effects.includes("runs:role tools in <worktree>"), id);
  for (const id of ["tune.build", "cleanup.clean"]) assert.ok(byId[id].effects.includes("writes:<worktree>"), id);
});
