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
    for (const id of ["a", "b", "c", "d"]) {
      const log: RunLine & { item: string; seen?: string } = { item: id };
      lines.push(log);
      await rh.inWorktree(`t-${id}`, log, async (wt) => {
        log.seen = path.basename(wt.path);
        if (id === "b") return wt.end("red", { keep: true });
        if (id === "c") throw new Error("boom");
        if (id === "d") return "forgot to end" as unknown as Ended;
        return wt.end("shipped");
      });
    }
    return lines;
  });
  const r = await runHarness(h, { repo: w.repo }, w.io);
  const lines = readLines(path.join(w.repo, ".groundwork/rounds/t/runs.jsonl"));
  assert.deepEqual(lines.map((l) => [l.item, l.branch, l.seen, l.outcome, l.error]), [
    ["a", "t-a", "t-a", "shipped", undefined],
    ["b", "t-b", "t-b", "red", undefined],
    ["c", "t-c", "t-c", "error", "boom"],
    ["d", "t-d", "t-d", "error", "t-d: the item finished without wt.end(outcome)"],
  ]);
  assert.deepEqual(r.lines, lines);
  assert.deepEqual(w.calls.filter((c) => c.startsWith("git wt rm")), ["git wt rm t-a"]);
});

test("--keep keeps every worktree", async () => {
  const w = world();
  const h = w.harness(async (rh) => [await rh.inWorktree("t-a", {}, async (wt) => wt.end("shipped"))]);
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
    { prepare: async () => ({ cfg: { sessions: { "t.ask": { effort: "low" } } }, base: "origin/main" }) }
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
