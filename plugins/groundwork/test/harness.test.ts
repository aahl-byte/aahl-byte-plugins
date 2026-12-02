import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { harnessHelp } from "../lib/harness/cli.ts";
import { runHarness } from "../lib/harness/run.ts";
import type { Config, Harness, JobMeta, SessionSpec, RunLine } from "../lib/types.ts";
import { answered, fakeIo, linkProject, ok, readLines, tmpDir } from "./helpers.ts";

/** A world whose worktree commands make folders, and a record of every program run. */
function world() {
  const repo = tmpDir();
  const store = linkProject(repo);
  const { io, calls: recorded } = fakeIo({
    run: (program, args) => {
      if (args[0] === "wt" && args[1] === "new") fs.mkdirSync(path.join(repo, ".claude/worktrees", args[2]), { recursive: true });
      return args[0] === "rev-parse" ? { exit: 1, stdout: "", stderr: "", ms: 1 } : ok();
    },
    now: "2026-11-24T00:00:00Z",
  });
  const cfg: Config = { worktrees: { run: { new: ["git", "wt", "new", "{name}"], rm: ["git", "wt", "rm", "{name}"] } } };
  const harness = (run: Harness["run"], extra: Partial<Harness> = {}): Harness => ({
    name: "t",
    usage: "",
    list: { flag: "--items", does: "" },
    prepare: async () => ({ cfg, base: "origin/main", prBase: "main", only: [] }),
    run,
    ...extra,
  });
  return { repo, store, get calls() { return recorded.map((c) => [c.program, ...c.args].join(" ")); }, io, harness };
}

test("loadCache returns the round's saved cache.json over the empty cache, and saveCache writes it", async () => {
  const w = world();
  const seen: { plan?: string[]; items: Record<string, string> }[] = [];
  const h = w.harness(async (rh) => {
    const cache = rh.loadCache<{ plan?: string[]; items: Record<string, string> }>({ items: {} });
    seen.push(structuredClone(cache));
    cache.plan ??= ["a"];
    rh.saveCache(cache);
    return [];
  });
  const r = await runHarness(h, { repo: w.repo, round: "round-1" }, w.io);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(r.roundDir, "cache.json"), "utf8")), { items: {}, plan: ["a"] });
  await runHarness(h, { repo: w.repo, round: "round-1" }, w.io);
  assert.deepEqual(seen, [{ items: {} }, { items: {}, plan: ["a"] }]);
});

test("inWorktree runs an item in a fresh worktree, writes the log the harness filled, and keeps the worktree only on keep or an error", async () => {
  const w = world();
  const h = w.harness(async (rh) => {
    const lines: RunLine[] = [];
    for (const id of ["a", "b", "c"]) {
      const log: RunLine & { item: string; seen?: string } = { item: id };
      lines.push(log);
      await rh.inWorktree(`t-${id}`, log, async (wt) => {
        log.seen = path.basename(wt.path);
        if (id === "b") return { outcome: "red", keep: true };
        if (id === "c") throw new Error("boom");
        return { outcome: "shipped" };
      });
    }
    return lines;
  });
  const r = await runHarness(h, { repo: w.repo }, w.io);
  const lines = readLines(path.join(w.store, "rounds/t/runs.jsonl"));
  assert.deepEqual(lines.map((l) => [l.item, l.branch, l.seen, l.outcome, l.error]), [
    ["a", "t-a", "t-a", "shipped", undefined],
    ["b", "t-b", "t-b", "red", undefined],
    ["c", "t-c", "t-c", "error", "boom"],
  ]);
  assert.deepEqual(r.lines, lines);
  assert.deepEqual(w.calls.filter((c) => c.startsWith("git wt rm")), ["git wt rm t-a"]);
});

test("inNamedWorktree makes the named worktree once, resumes it in a later round, and never removes it", async () => {
  const w = world();
  const h = w.harness(async (rh) => [
    await rh.inNamedWorktree("todo-42", {}, async (wt) => {
      fs.writeFileSync(path.join(wt.path, "progress.txt"), rh.round);
      return { outcome: rh.round === "round-1" ? "designed" : "built" };
    }),
  ]);
  await runHarness(h, { repo: w.repo }, w.io);
  await runHarness(h, { repo: w.repo }, w.io);
  const lines = readLines(path.join(w.store, "rounds/t/runs.jsonl"));
  assert.deepEqual(lines.map((l) => [l.round, l.branch, l.outcome]), [["round-1", "todo-42", "designed"], ["round-2", "todo-42", "built"]]);
  assert.deepEqual(w.calls.filter((c) => c.startsWith("git wt")), ["git wt new todo-42"]);
  assert.equal(fs.readFileSync(path.join(w.repo, ".claude/worktrees/todo-42/progress.txt"), "utf8"), "round-2");
});

test("a session's brief comes from the harness's own brief folder first, then groundwork's, and it reads the folders the ask adds", async () => {
  const w = world();
  const briefs = tmpDir();
  fs.writeFileSync(path.join(briefs, "consumer-plan.md"), "# Plan the todo\n");
  const specs: SessionSpec[] = [];
  const io = { ...w.io, session: async (s: SessionSpec) => (specs.push(s), answered({})) };
  const meta = (brief: string): JobMeta => ({ id: `c.${brief}`, why: "", effects: [], brief, session: { tools: ["Read"], model: "sonnet", effort: "low", timeoutMin: 1 } });
  const h = w.harness(
    async (rh) => {
      const asked = await rh.session(meta("consumer-plan"), { cwd: w.repo, schema: {}, addDirs: ["/artifacts/todo-42"] });
      assert.deepEqual(asked.attempts.map((a) => path.basename(a.log ?? "")), ["consumer-plan.jsonl"]);
      await rh.session(meta("tune-classify"), { cwd: w.repo, schema: {} });
      await assert.rejects(rh.session(meta("missing"), { cwd: w.repo, schema: {} }), new RegExp(`no brief missing\\.md in ${briefs}`));
      return [];
    },
    { briefs },
  );
  await runHarness(h, { repo: w.repo }, io);
  assert.match(specs[0].prompt, /^# Plan the todo/);
  assert.deepEqual(specs[0].addDirs?.slice(1), ["/artifacts/todo-42"], "the round folder comes first, then the ask's own folders");
  assert.match(specs[1].prompt, /classif/i);
});

test("--keep keeps every worktree", async () => {
  const w = world();
  const h = w.harness(async (rh) => [await rh.inWorktree("t-a", {}, async () => ({ outcome: "shipped" }))]);
  await runHarness(h, { repo: w.repo, keep: true }, w.io);
  assert.ok(!w.calls.some((c) => c.startsWith("git wt rm")));
});

test("a session takes the job's settings, overridden by sessions[<id>], and gets one fresh session when its answer is rejected", async () => {
  const w = world();
  const specs: SessionSpec[] = [];
  const io = { ...w.io, session: async (s: SessionSpec) => (specs.push(s), answered({ n: specs.length })) };
  const meta: JobMeta = { id: "t.ask", why: "", effects: [], brief: "tune-classify", session: { tools: ["Read"], model: "sonnet", effort: "high", timeoutMin: 5 } };
  let asked: unknown;
  const h = w.harness(
    async (rh) => {
      asked = await rh.session(meta, { cwd: "/x", schema: {}, accept: (a) => ((a as { n: number }).n === 1 ? { errors: ["n must be 2"] } : { value: a }) });
      return [];
    },
    { prepare: async () => ({ cfg: { sessions: { "t.ask": { effort: "low" } } }, base: "origin/main", prBase: "main", only: [] }) }
  );
  await runHarness(h, { repo: w.repo }, io);
  assert.deepEqual(specs.map((s) => [s.kind, s.model, s.effort, s.cwd]), [["ask", "sonnet", "low", "/x"], ["ask", "sonnet", "low", "/x"]]);
  assert.match(specs[1].prompt, /rejected for:\n- n must be 2/);
  const { answer, session } = asked as { answer: { n: number }; session: unknown };
  assert.deepEqual([answer.n, typeof session], [2, "object"]);
});

test("the help names the shared flags and the harness's own list flag", () => {
  const help = harnessHelp({ name: "t", usage: "do t", list: { flag: "--items", does: "only these" } });
  assert.match(help, /^groundwork t: do t/);
  assert.match(help, /--round .*resumes from its cache\.json/);
  assert.match(help, /--items {4}only these/);
});

test("a background harness runs with GROUNDWORK_POLITE set, so its exclusive locks yield, and puts the env back after; another doesn't set it", async () => {
  const w = world();
  const seen: (string | undefined)[] = [];
  const looking: Harness["run"] = async () => (seen.push(process.env.GROUNDWORK_POLITE), []);
  await runHarness(w.harness(looking, { background: true }), { repo: w.repo }, w.io);
  await runHarness(w.harness(looking), { repo: w.repo }, w.io);
  assert.deepEqual([...seen, process.env.GROUNDWORK_POLITE], ["1", undefined, undefined]);
  const { harness: tune } = await import("../rh/tune.rh.ts");
  const { harness: cleanup } = await import("../rh/cleanup.rh.ts");
  const { harness: optimize } = await import("../rh/optimize.rh.ts");
  const { harness: fleet } = await import("../rh/fleet.rh.ts");
  const { harness: review } = await import("../rh/review.rh.ts");
  assert.deepEqual([tune, cleanup, optimize, fleet, review].map((h) => h.background), [true, true, true, true, true]);
});
