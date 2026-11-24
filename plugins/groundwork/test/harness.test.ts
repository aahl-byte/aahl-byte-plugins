import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { harnessHelp, runHarness } from "../lib/harness.ts";
import type { Config, Ended, Harness, JobMeta, SessionSpec, RunLine } from "../lib/types.ts";
import { answered, fakeIo, ok, readLines, tmpDir } from "./helpers.ts";

interface Params {
  base: string;
}

/** A world whose worktree commands make folders, and a record of every program run. */
function world() {
  const repo = tmpDir();
  const { io, calls: recorded } = fakeIo({
    run: (program, args) => {
      if (args[0] === "wt" && args[1] === "new") fs.mkdirSync(path.join(repo, ".claude/worktrees", args[2]), { recursive: true });
      return args[0] === "rev-parse" ? { exit: 1, stdout: "", stderr: "", ms: 1 } : ok();
    },
    now: "2026-11-24T00:00:00Z",
  });
  const cfg: Config = { worktrees: { run: { new: ["git", "wt", "new", "{name}"], rm: ["git", "wt", "rm", "{name}"] } } };
  const harness = (run: Harness<Params>["run"], extra: Partial<Harness<Params>> = {}): Harness<Params> => ({
    name: "t",
    usage: "",
    list: { flag: "--items", does: "" },
    prepare: async () => ({ cfg, base: "origin/main" }),
    run,
    ...extra,
  });
  return { repo, get calls() { return recorded.map((c) => [c.program, ...c.args].join(" ")); }, io, harness };
}

test("a step's value is saved as <round>/<name>.json and kept by name, and summary.md is rewritten after it", async () => {
  const w = world();
  const h = w.harness(async (rh) => {
    const plan = await rh.step("plan", () => [{ id: "a" }]);
    await rh.step("count", () => plan.length);
  }, { summary: (values) => `count ${values.count}` });
  const r = await runHarness(h, { repo: w.repo }, w.io);
  assert.deepEqual([r.plan, r.count], [[{ id: "a" }], 1]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(r.roundDir, "plan.json"), "utf8")), [{ id: "a" }]);
  assert.equal(fs.readFileSync(path.join(r.roundDir, "summary.md"), "utf8"), "count 1");
});

test("inWorktree runs an item in a fresh worktree, writes the log the harness filled, and keeps the worktree only on keep or an error", async () => {
  const w = world();
  const h = w.harness(async (rh) => {
    for (const id of ["a", "b", "c", "d"]) {
      const log: RunLine & { item: string; seen?: string } = { item: id };
      await rh.inWorktree(`t-${id}`, log, async (wt) => {
        log.seen = path.basename(wt.path);
        if (id === "b") return wt.end("red", { keep: true });
        if (id === "c") throw new Error("boom");
        if (id === "d") return "forgot to end" as unknown as Ended;
        return wt.end("shipped");
      });
    }
  });
  const r = await runHarness(h, { repo: w.repo }, w.io);
  const lines = readLines(path.join(w.repo, ".groundwork/rounds/t/runs.jsonl"));
  assert.deepEqual(lines.map((l) => [l.item, l.branch, l.seen, l.outcome, l.error]), [
    ["a", "t-a", "t-a", "shipped", undefined],
    ["b", "t-b", "t-b", "red", undefined],
    ["c", "t-c", "t-c", "error", "boom"],
    ["d", "t-d", "t-d", "error", "t-d: the item finished without wt.end(outcome)"],
  ]);
  assert.deepEqual(r.outcomes, lines);
  assert.deepEqual(w.calls.filter((c) => c.startsWith("git wt rm")), ["git wt rm t-a"]);
});

test("--keep keeps every worktree", async () => {
  const w = world();
  const h = w.harness((rh) => rh.inWorktree("t-a", {}, async (wt) => wt.end("shipped")));
  await runHarness(h, { repo: w.repo, keep: true }, w.io);
  assert.ok(!w.calls.some((c) => c.startsWith("git wt rm")));
});

test("--until ends the round after a step, running finally blocks; --from loads the steps before it", async () => {
  const w = world();
  const ran: string[] = [];
  const h = w.harness(async (rh) => {
    ran.push("setup");
    try {
      await rh.step("report", () => (ran.push("report"), "r"));
      await rh.step("triage", () => (ran.push("triage"), "t"));
    } finally {
      ran.push("cleanup");
    }
    await rh.step("plan", () => (ran.push("plan"), "p"));
  });
  const until = await runHarness(h, { repo: w.repo, round: "round-1", until: "triage" }, w.io);
  assert.deepEqual([ran, until.until], [["setup", "report", "triage", "cleanup"], "triage"]);

  ran.length = 0;
  const from = await runHarness(h, { repo: w.repo, round: "round-1", from: "triage" }, w.io);
  assert.deepEqual([ran, from.report], [["setup", "triage", "cleanup", "plan"], "r"]);

  await assert.rejects(runHarness(h, { repo: w.repo, round: "round-9", from: "plan" }, w.io), /--from plan needs .*round-9\/report\.json from an earlier run/);
  await assert.rejects(runHarness(h, { repo: w.repo, round: "round-1", from: "nope" }, w.io), /--from nope: the round has no step by that name/);
});

test("a session takes the job's settings, overridden by sessions[<id>], and gets one fresh session when its answer is rejected", async () => {
  const w = world();
  const specs: SessionSpec[] = [];
  const io = { ...w.io, session: async (s: SessionSpec) => (specs.push(s), answered({ n: specs.length })) };
  const meta: JobMeta = { id: "t.ask", why: "", effects: [], brief: "tune-classify", session: { tools: ["Read"], model: "sonnet", effort: "high", timeoutMin: 5 } };
  const h = w.harness(
    (rh) => rh.step("answer", () => rh.session(meta, { cwd: "/x", schema: {}, accept: (a) => ((a as { n: number }).n === 1 ? { errors: ["n must be 2"] } : { value: a }) })),
    { prepare: async () => ({ cfg: { sessions: { "t.ask": { effort: "low" } } }, base: "origin/main" }) }
  );
  const r = await runHarness(h, { repo: w.repo }, io);
  assert.deepEqual(specs.map((s) => [s.kind, s.model, s.effort, s.cwd]), [["ask", "sonnet", "low", "/x"], ["ask", "sonnet", "low", "/x"]]);
  assert.match(specs[1].prompt, /rejected for:\n- n must be 2/);
  const asked = r.answer as { answer: { n: number }; session: unknown };
  assert.deepEqual([asked.answer.n, typeof asked.session], [2, "object"]);
});

test("the help names the shared flags and the harness's own list flag", () => {
  const help = harnessHelp({ name: "t", usage: "do t", list: { flag: "--items", does: "only these" } });
  assert.match(help, /^groundwork t: do t/);
  assert.match(help, /--from {5}rerun the round from this step/);
  assert.match(help, /--items {4}only these/);
});
