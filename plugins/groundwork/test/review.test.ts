import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { harness, type ReviewLine } from "../rh/review.rh.ts";
import { runHarness } from "../lib/harness/run.ts";
import type { ReviewAnswer } from "../lib/types.ts";
import { fakeIo, linkProject, ok, tmpDir, type FakeRun } from "./helpers.ts";

const APPROVE: ReviewAnswer = { verdict: "approve", summary: "test-only and proven", findings: [], checked: ["Test: pass"] };
const REJECT: ReviewAnswer = {
  verdict: "reject",
  summary: "drops the only test of the refund path",
  findings: [{ claim: "refund coverage gone", evidence: { kind: "file", detail: "e2e/refund.spec.ts deleted" }, fix: "keep one refund spec" }],
  checked: [],
};

/** A repo whose gh serves PR 41 and whose reviewer answers `answer`. */
function world(answer: ReviewAnswer, modes: string) {
  const repo = tmpDir();
  linkProject(repo, `{ "worktrees": { "run": { "new": ["node", "wt.mjs", "new", "{name}"], "rm": ["node", "wt.mjs", "rm", "{name}"] } }, "review": { "modes": ${modes} } }`);
  const run: FakeRun = (program, args) => {
    if (args[0] === "wt.mjs" && args[1] === "new") fs.mkdirSync(path.join(repo, ".claude/worktrees", args[2]), { recursive: true });
    if (program === "gh" && args[1] === "view") return ok(JSON.stringify({ url: "https://github.com/o/r/pull/41", title: "test(e2e): share one sign-in", body: "- sharing the sign-in", baseRefName: "groundwork-adopt" }));
    if (program === "git" && args[0] === "rev-parse") return { exit: 1, stdout: "", stderr: "", ms: 1 };
    return ok();
  };
  return { repo, ...fakeIo({ run, session: () => ({ structured: answer }) }) };
}

test("groundwork review: an approved optimize PR in merge mode merges once its checks pass", async () => {
  const w = world(APPROVE, `{ "optimize": "merge" }`);
  const r = await runHarness(harness, { repo: w.repo, args: ["41"], flags: { kind: "optimize" } }, w.io);
  const [line] = r.lines as ReviewLine[];
  assert.deepEqual([line.outcome, line.pr, line.kind, line.merge], ["merged", "https://github.com/o/r/pull/41", "optimize", { ok: true }]);
  assert.deepEqual(w.calls.filter((c) => c.program === "gh").map((c) => c.args[1]), ["view", "checkout", "comment", "checks", "merge"]);
  assert.equal(w.calls.find((c) => c.args[1] === "checkout")?.args.at(-1), "--detach");
  assert.match(w.sessions[0].prompt, /kind: optimize[\s\S]*test\(e2e\): share one sign-in/);
  assert.equal(harness.exitCode!(r.lines), 0);
});

test("groundwork review: a rejection closes the PR in merge mode and only comments in advise mode, and exits 1", async () => {
  const merge = world(REJECT, `{ "optimize": "merge" }`);
  const r = await runHarness(harness, { repo: merge.repo, args: ["41"], flags: { kind: "optimize" } }, merge.io);
  assert.equal(r.lines[0].outcome, "review-rejected");
  assert.match(merge.calls.find((c) => c.args[1] === "close")!.args.at(-1)!, /^Closing unmerged: drops the only test/);
  assert.equal(harness.exitCode!(r.lines), 1);

  const advise = world(REJECT, `{}`);
  await runHarness(harness, { repo: advise.repo, args: ["41"] }, advise.io);
  assert.deepEqual(advise.calls.filter((c) => c.program === "gh").map((c) => c.args[1]), ["view", "checkout", "comment"]);
});
