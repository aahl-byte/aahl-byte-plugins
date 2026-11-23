import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { commitSubject, groundwork, nextRound, parseArgs, roundRecords, runGate, sessionSettings, ship, worktrees } from "../lib/rh.mjs";
import { fail, ok, tmpDir } from "./helpers.mjs";

function recorder(answer = () => ok()) {
  const calls = [];
  return { calls, io: { run: async (program, args, opts = {}) => (calls.push({ program, args, cwd: opts.cwd, env: opts.env }), answer(program, args)) } };
}

test("worktrees go through groundwork wt by default, into worktrees.dir", async () => {
  const { calls, io } = recorder();
  const wts = worktrees(io, "/repo", { worktrees: { dir: ".claude/worktrees" } }, "origin/staging");
  assert.equal(await wts.create("tune-x"), "/repo/.claude/worktrees/tune-x");
  await wts.remove("tune-x");
  assert.deepEqual(calls.map((c) => [c.program, ...c.args]), [
    groundwork("wt", "new", "tune-x", "--base", "origin/staging"),
    groundwork("wt", "rm", "tune-x"),
  ]);
});

test("a repo's own worktree commands in worktrees.run replace groundwork wt", async () => {
  const { calls, io } = recorder();
  const cfg = { worktrees: { run: { newDetached: ["node", "scripts/wt.mjs", "new", "{name}", "--base", "{base}", "--detach"] } } };
  await worktrees(io, "/repo", cfg, "origin/cleanup").createDetached("cleanup-round-1");
  assert.deepEqual(calls[0].args, ["scripts/wt.mjs", "new", "cleanup-round-1", "--base", "origin/cleanup", "--detach"]);
});

test("a failing worktree command stops with its output", async () => {
  const { io } = recorder(() => fail("", "no such base"));
  await assert.rejects(worktrees(io, "/repo", {}, "origin/x").create("a"), /worktree new a failed: no such base/);
});

test("a fresh name skips names taken by a worktree folder, a local branch or a remote branch", async () => {
  const repo = tmpDir();
  fs.mkdirSync(path.join(repo, ".claude/worktrees/tune-x"), { recursive: true });
  const { io } = recorder((program, args) => {
    if (args[0] === "rev-parse") return args[3] === "refs/heads/tune-x-2" ? ok() : fail();
    if (args[0] === "ls-remote") return ok(args[3] === "tune-x-3" ? "abc\trefs/heads/tune-x-3\n" : "");
    return ok();
  });
  assert.equal(await worktrees(io, repo, {}, "origin/main").freshName("tune-x"), "tune-x-4");
});

test("the gate runs groundwork check, or the repo's own command with its env filled in", async () => {
  const { calls, io } = recorder((program) => (program === "npm" ? fail("[tsc] failed") : ok("pass")));
  assert.equal((await runGate(io, {}, "/wt", "origin/main")).pass, true);
  assert.deepEqual([calls[0].program, ...calls[0].args], groundwork("check"));
  const red = await runGate(io, { gate: { run: ["npm", "run", "check"], env: { CHECK_BASE: "{base}" } } }, "/wt", "origin/staging");
  assert.deepEqual([red.pass, calls[1].env], [false, { CHECK_BASE: "origin/staging" }]);
  assert.match(red.tail, /\[tsc\] failed/);
});

test("shipping commits everything, pushes the branch and opens a PR into the base, returning its URL", async () => {
  const { calls, io } = recorder((program, args) => (args[1] === "create" ? ok("https://github.com/o/r/pull/9\n") : ok()));
  const pr = await ship(io, "/wt", { branch: "tune-x", prBase: "staging", subject: "chore(rules): fail x", bullets: ["adding x"], body: "- why" });
  assert.equal(pr, "https://github.com/o/r/pull/9");
  assert.deepEqual(calls.map((c) => [c.program, c.args[0], c.cwd]), [
    ["git", "add", "/wt"],
    ["git", "commit", "/wt"],
    ["git", "push", "/wt"],
    ["gh", "pr", "/wt"],
  ]);
  assert.deepEqual(calls[1].args, ["commit", "-m", "chore(rules): fail x", "-m", "- adding x"]);
  assert.deepEqual(calls[3].args.slice(0, 6), ["pr", "create", "--base", "staging", "--head", "tune-x"]);
});

test("a commit subject that is not conventional is replaced by the fallback", () => {
  assert.equal(commitSubject("fix(gate): keep x", "chore: y"), "fix(gate): keep x");
  assert.equal(commitSubject("Fixed stuff", "chore(rules): fail x"), "chore(rules): fail x");
});

test("session settings take the config's per-stage overrides over the harness's defaults", () => {
  const s = sessionSettings("tune", { build: { role: "dev", model: "opus", effort: "xhigh" } }, { sessions: { "tune.build": { effort: "high" } } });
  assert.deepEqual(s.build, { role: "dev", model: "opus", effort: "high" });
});

test("rounds are numbered past the highest taken, and their records sit under .groundwork/rounds/<rh>", () => {
  const repo = tmpDir();
  const root = path.join(repo, ".groundwork/rounds/tune");
  assert.equal(nextRound(root), "round-1");
  const rec = roundRecords(repo, "tune", "round-1");
  rec.write("classes.json", { a: 1 });
  rec.append({ outcome: "pr-open" });
  fs.mkdirSync(path.join(root, "round-7"));
  assert.equal(nextRound(root), "round-8");
  assert.deepEqual(rec.runs(), [{ outcome: "pr-open" }]);
  assert.equal(rec.sessionLog("classify"), path.join(root, "round-1/sessions/classify.jsonl"));
});

test("the command line takes the shared flags and a harness's own lists and files", () => {
  const o = parseArgs(["--repo", ".", "--dry-run", "--classes", "a,b", "--classify", "c.json", "--round", "round-2"], { lists: ["--classes"], files: ["--classify"] });
  assert.deepEqual([o.dryRun, o.classes, o.round, path.isAbsolute(o.classify)], [true, ["a", "b"], "round-2", true]);
  assert.throws(() => parseArgs(["--bogus"]), /unknown argument --bogus/);
});
