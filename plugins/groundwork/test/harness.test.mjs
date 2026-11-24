import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { checkHarness, describeHarness, each, harness, job, retry, runHarness, sessionJob, stage, stop } from "../lib/harness.mjs";
import { ok, readLines, tmpDir } from "./helpers.mjs";

const give = (id, gives, needs = [], run = async () => id) => job({ id, why: `gives ${gives}`, needs, gives, run });

/** A world whose worktree commands make folders, and a record of every program run. */
function world() {
  const repo = tmpDir();
  const calls = [];
  const run = async (program, args) => {
    calls.push([program, ...args].join(" "));
    if (args[0] === "wt" && args[1] === "new") fs.mkdirSync(path.join(repo, ".claude/worktrees", args[2]), { recursive: true });
    return args[0] === "rev-parse" ? { exit: 1, stdout: "", stderr: "" } : ok();
  };
  const cfg = { worktrees: { run: { new: ["git", "wt", "new", "{name}"], rm: ["git", "wt", "rm", "{name}"] } } };
  return { repo, calls, io: { run, session: async () => ({ exit: 0 }), now: () => new Date("2026-11-24T00:00:00Z"), log: () => {} }, prepare: async () => ({ cfg, base: "origin/main" }) };
}

test("a job that needs what nothing gives fails the harness at load time, naming the gap", () => {
  assert.throws(
    () => harness("t", { params: ["base"], stages: [stage("one", [give("a", "x", ["y"])])] }),
    /a needs "y", which no earlier job gives and no param supplies/
  );
  const h = { params: ["base"], stages: [stage("one", [give("a", "list"), each("list", { as: "it", worktree: "t", gives: "runs" }, [give("b", "x", ["it", "worktree", "branch"])]), give("c", "y", ["runs"])])] };
  assert.deepEqual(checkHarness(h), []);
  h.stages[0].steps[1].steps.push(give("d", "z", ["failure"]));
  assert.match(checkHarness(h).join("\n"), /d needs "failure"/);
  assert.deepEqual(checkHarness({ params: [], stages: [stage("s", [give("a", "x"), retry(2, [give("b", "y", ["failure", "x"])]), give("c", "z", ["y"])])] }), []);
});

test("a job declaring an effect of an unknown kind is refused", () => {
  assert.throws(() => job({ id: "j", why: "w", gives: "g", effects: ["email:boss"], run() {} }), /effect "email:boss" is not one of/);
});

test("each runs per item in a fresh worktree, writes a line per item, and keeps the worktree only on a keep stop or an error", async () => {
  const w = world();
  const h = harness("t", {
    params: ["base"],
    prepare: w.prepare,
    stages: [
      stage("plan", [give("t.plan", "plan", [], async () => [{ id: "a" }, { id: "b" }, { id: "c" }])]),
      stage(
        "work",
        each("plan", { as: "item", worktree: "t", line: (i) => ({ item: i.id }), done: "shipped", gives: "outcomes" }, [
          give("t.work", "work", ["item", "worktree"], async (env, { item, worktree }) => {
            if (item.id === "b") return stop("red", { keep: true, value: { why: "red" } });
            if (item.id === "c") throw new Error("boom");
            return { at: path.basename(worktree) };
          }),
        ])
      ),
    ],
  });
  const r = await runHarness(h, { repo: w.repo }, w.io);
  const lines = readLines(path.join(w.repo, ".groundwork/rounds/t/runs.jsonl"));
  assert.deepEqual(lines.map((l) => [l.item, l.branch, l.outcome, l.work ?? l.error]), [
    ["a", "t-a", "shipped", { at: "t-a" }],
    ["b", "t-b", "red", { why: "red" }],
    ["c", "t-c", "error", "boom"],
  ]);
  assert.deepEqual(r.outcomes.length, 3);
  assert.deepEqual(w.calls.filter((c) => c.startsWith("git wt rm")), ["git wt rm t-a"]);
  assert.ok(fs.existsSync(path.join(r.roundDir, "plan.json")), "a top-level job's value is its record");
});

test("retry reruns the group when its last job stops, passing the stop's detail as failure", async () => {
  const w = world();
  const seen = [];
  let proofs = 0;
  const h = harness("t", {
    params: ["base"],
    prepare: w.prepare,
    stages: [
      stage("s", [
        give("t.plan", "plan", [], async () => [{ id: "x" }]),
        each("plan", { as: "item", worktree: "t", done: "ok", gives: "outcomes" }, [
          retry(2, [
            give("t.build", "build", ["failure"], async (env, { failure }) => (seen.push(failure), "built")),
            give("t.prove", "prove", ["build"], async () => (++proofs === 1 ? stop("prove-failed", { keep: true, detail: "rule r let the violation pass" }) : "proved")),
          ]),
        ]),
      ]),
    ],
  });
  const r = await runHarness(h, { repo: w.repo }, w.io);
  assert.deepEqual(seen, [null, "rule r let the violation pass"]);
  assert.deepEqual([r.outcomes[0].outcome, r.outcomes[0].attempts, r.outcomes[0].prove], ["ok", 2, "proved"]);
});

test("a stop from a job that is not the group's last ends the item without a retry", async () => {
  const w = world();
  let builds = 0;
  const h = harness("t", {
    params: ["base"],
    prepare: w.prepare,
    stages: [
      stage("s", [
        give("t.plan", "plan", [], async () => [{ id: "x" }]),
        each("plan", { as: "item", worktree: "t", done: "ok", gives: "outcomes" }, [
          retry(2, [give("t.build", "build", [], async () => (builds++, stop("question", { value: { question: "which?" } }))), give("t.prove", "prove", ["build"])]),
        ]),
      ]),
    ],
  });
  const r = await runHarness(h, { repo: w.repo }, w.io);
  assert.deepEqual([builds, r.outcomes[0].outcome, r.outcomes[0].build], [1, "question", { question: "which?" }]);
});

test("--until stops after a job; --from reuses the records before it, and runs a record:false job only when a running job needs it", async () => {
  const w = world();
  const ran = [];
  const track = (id, gives, needs, extra = {}) => job({ id, why: "w", needs, gives, ...extra, run: async () => (ran.push(id), `${id}-value`) });
  const tree = job({ id: "t.tree", why: "w", gives: "tree", record: false, run: async (env) => (ran.push("t.tree"), env.defer(async () => ran.push("tree removed")), "/tree") });
  const h = harness("t", {
    params: ["base"],
    prepare: w.prepare,
    stages: [stage("survey", [tree, track("t.report", "report", ["tree"]), track("t.triage", "triage", ["report", "tree"]), track("t.plan", "plan", ["triage"])]), stage("after", [track("t.last", "last", ["plan"])])],
  });
  const logs = [];
  const until = await runHarness(h, { repo: w.repo, round: "round-1", until: "triage" }, { ...w.io, log: (l) => logs.push(l) });
  assert.deepEqual(ran, ["t.tree", "t.report", "t.triage", "tree removed"]);
  assert.deepEqual([until.until, until.stopped, logs.at(-1)], ["t.triage", null, "round-1: stopping after t.triage"]);

  ran.length = 0;
  const r = await runHarness(h, { repo: w.repo, round: "round-1", from: "triage" }, w.io);
  assert.deepEqual(ran, ["t.tree", "t.triage", "t.plan", "tree removed", "t.last"]);
  assert.equal(r.report, "t.report-value");

  ran.length = 0;
  await runHarness(h, { repo: w.repo, round: "round-1", from: "plan" }, w.io);
  assert.deepEqual(ran, ["t.plan", "t.last"], "no running job needs the tree, so it is never made");

  await assert.rejects(runHarness(h, { repo: w.repo, round: "round-9", from: "plan" }, w.io), /--from plan needs .*round-9\/report\.json from an earlier run/);
  await assert.rejects(runHarness(h, { repo: w.repo, from: "nope" }, w.io), /--from nope: not a job outside each/);
});

test("a stop at the top level ends the run with its outcome and records its value", async () => {
  const w = world();
  const h = harness("t", {
    params: ["base"],
    prepare: w.prepare,
    summary: (scope) => `pending ${scope.pending?.length}`,
    stages: [stage("s", [give("t.collect", "pending", [], async () => stop("too-few", { value: [1] })), give("t.next", "next", ["pending"])])],
  });
  const r = await runHarness(h, { repo: w.repo }, w.io);
  assert.deepEqual(r.stopped, { by: "t.collect", outcome: "too-few" });
  assert.equal(r.next, undefined);
  assert.equal(fs.readFileSync(path.join(r.roundDir, "summary.md"), "utf8"), "pending 1");
});

test("a session job takes its settings from the job, overridden by sessions[<id>], and gets one fresh session when its answer is rejected", async () => {
  const w = world();
  const specs = [];
  w.io.session = async (s) => (specs.push(s), { exit: 0, structured: { n: specs.length } });
  const ask = sessionJob({
    id: "t.ask",
    why: "w",
    needs: ["repo"],
    gives: "answer",
    brief: "tune-classify",
    session: { tools: ["Read"], model: "sonnet", effort: "high", timeoutMin: 5 },
    schema: { type: "object" },
    accept: (a) => (a.n === 1 ? { errors: ["n must be 2"] } : { value: a }),
  });
  const h = harness("t", { params: [], prepare: async () => ({ cfg: { sessions: { "t.ask": { effort: "low" } } } }), stages: [stage("s", [ask])] });
  const r = await runHarness(h, { repo: w.repo }, w.io);
  assert.deepEqual(specs.map((s) => [s.kind, s.model, s.effort, s.cwd]), [["ask", "sonnet", "low", w.repo], ["ask", "sonnet", "low", w.repo]]);
  assert.match(specs[1].prompt, /rejected for:\n- n must be 2/);
  assert.deepEqual([r.answer.n, typeof r.answer.session], [2, "object"]);
});

test("describeHarness gives env-map the pipeline as data: stages, each, retry, and every job's why, needs, gives and effects", () => {
  const h = harness("t", {
    params: ["base"],
    stages: [stage("s", [give("t.plan", "plan"), each("plan", { as: "it", worktree: "t", gives: "runs", done: "ok" }, [retry(2, [give("t.b", "b", ["it"])])])])],
  });
  assert.deepEqual(describeHarness(h), {
    harness: "t",
    why: undefined,
    params: ["repo", "round", "base"],
    stages: [
      {
        stage: "s",
        steps: [
          { job: "t.plan", why: "gives plan", needs: [], gives: "plan", effects: [] },
          { each: "plan", as: "it", worktree: true, gives: "runs", done: "ok", steps: [{ retry: 2, steps: [{ job: "t.b", why: "gives b", needs: ["it"], gives: "b", effects: [] }] }] },
        ],
      },
    ],
  });
});

test("a job sees only what it declares in needs, so an undeclared read comes back empty", async () => {
  const w = world();
  let seen;
  const h = harness("t", {
    params: ["base"],
    prepare: w.prepare,
    stages: [stage("s", [give("t.a", "a"), give("t.b", "b", ["repo"], async (env, needs) => ((seen = needs), "b"))])],
  });
  await runHarness(h, { repo: w.repo }, w.io);
  assert.deepEqual(seen, { repo: w.repo });
});
