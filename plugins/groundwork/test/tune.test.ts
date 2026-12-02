import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { harness as tune } from "../rh/tune.rh.ts";
import { checkClasses, classifySchema } from "../jobs/tune/classify.ts";
import { runHarness } from "../lib/harness/run.ts";
import { groundwork } from "../lib/rh.ts";
import { storePath } from "../lib/store.ts";
import type { HarnessOptions, Io, ReviewAnswer, SessionSpec } from "../lib/types.ts";
import type { BuildAnswer, Classes, MistakeClass, TuneCache, TuneLine } from "../lib/tune/types.ts";
import { CLASSES, EXAMPLES, answered, fakeIo, fail, linkProject, ok, readLines, tmpDir, type Call, type FakeRun, type FakeSession } from "./helpers.ts";

type SchemaOf = (s: SessionSpec) => { properties: { class: { const: string }; classes: { items: { properties: { observations: { items: { enum: string[] } } } } } } };

const config = (more = "") => `// test repo
{${more}
  "commands": { "test": ["npm", "test"] },
  "worktrees": {
    "base": "origin/staging",
    "run": { "new": ["node", "scripts/wt.mjs", "new", "{name}", "--base", "{base}"], "rm": ["node", "scripts/wt.mjs", "rm", "{name}"] },
  },
  "gate": { "run": ["npm", "run", "check"], "env": { "CHECK_BASE": "{base}" } },
  "observe": { "repeatsBeforeConvert": 2, "sinceDays": 30 },
}`;

const APPROVE: ReviewAnswer = { verdict: "approve", summary: "stops the miss at its cause", findings: [], checked: ["Check: pass"] };

/** A repo holding the example observations, and a world whose git, gh, wt, gate and sessions answer from a script. */
function world({
  observations = ["gate", "requests", "todo", "cleanup"],
  classify,
  build,
  review = () => APPROVE,
  proveExit = () => 0,
  gateExit = () => 0,
  prState = () => "OPEN",
  status = " M src/app.ts\n",
  more = "",
}: {
  observations?: string[];
  classify?: (s: SessionSpec) => unknown;
  build?: (s: SessionSpec, fallback: BuildAnswer) => unknown;
  review?: (s: SessionSpec, n: number) => ReviewAnswer;
  proveExit?: (rule: string) => number;
  gateExit?: (n: number) => number;
  prState?: (pr: string) => string;
  status?: string;
  /** more top-level config entries, each followed by a comma */
  more?: string;
} = {}) {
  const repo = tmpDir();
  const store = linkProject(repo, config(more));
  let gates = 0;
  let reviews = 0;
  fs.mkdirSync(path.join(store, "observations"), { recursive: true });
  for (const source of observations) fs.copyFileSync(path.join(EXAMPLES, `observations/${source}.jsonl`), path.join(store, `observations/${source}.jsonl`));
  const run: FakeRun = (program, args) => {
    if (args[0] === "scripts/wt.mjs" && args[1] === "new") {
      fs.mkdirSync(path.join(repo, ".claude/worktrees", args[2]), { recursive: true });
      return ok();
    }
    if (args[0] === "scripts/wt.mjs") return ok();
    if (args[1] === "rules" && args[2] === "prove") return proveExit(args[3]) === 0 ? ok(`{"rule":"${args[3]}","ok":true}`) : fail(`{"rule":"${args[3]}","ok":false}`, "the violation passed");
    if (program === "git" && args[0] === "rev-parse") return fail();
    if (program === "git" && args[0] === "ls-remote") return ok("");
    if (program === "git" && args[0] === "status") return ok(status);
    if (program === "git") return ok();
    if (program === "npm") return gateExit(++gates) ? fail("[tsc] failed") : ok("check: pass");
    if (program === "gh" && args[1] === "create") return ok("https://github.com/o/r/pull/12\n");
    if (program === "gh" && ["comment", "close", "checks", "merge"].includes(args[1])) return ok();
    if (program === "gh" && args[1] === "view") return ok(`${prState(args[2])}\n`);
    throw new Error(`unexpected ${program} ${args.join(" ")}`);
  };
  const session: FakeSession = (s, n) => {
    const meta = { exit: 0, costUsd: 0.4, durationMs: 120_000, turns: 10, sessionId: `${s.kind}-${n}` };
    if (s.kind === "classify") return { ...meta, structured: classify ? classify(s) : structuredClone(CLASSES) };
    if (s.kind === "review") return { ...meta, structured: review(s, ++reviews) };
    const id = (s.schema as ReturnType<SchemaOf>).properties.class.const;
    const cls = CLASSES.classes.find((c) => c.id === id) as MistakeClass;
    const fallback: BuildAnswer = {
      class: id,
      outcome: "built",
      subject: `chore(rules): stop ${id}`,
      changes: [`adding the fix for ${id}`],
      rules: cls.fix.kind === "gate-rule" ? ["tsconfig-untouched"] : [],
      proof: "rules prove passed",
    };
    if (cls.fix.kind === "gate-rule") {
      fs.mkdirSync(path.join(s.cwd ?? "", ".groundwork/rules"), { recursive: true });
      fs.writeFileSync(path.join(s.cwd ?? "", ".groundwork/rules/files.mjs"), `export default [{ id: "tsconfig-untouched" }];\n`);
    }
    return { ...meta, structured: build ? build(s, fallback) : fallback };
  };
  const { io, calls, sessions } = fakeIo({ run, session });
  return { repo, store, calls, sessions, io };
}

const runTune = (opts: HarnessOptions, io: Io) => runHarness(tune, opts, io);
const tuneDir = (repo: string) => storePath(repo, "rounds", "tune");
const cached = (roundDir: string): TuneCache => JSON.parse(fs.readFileSync(path.join(roundDir, "cache.json"), "utf8"));
const touching = (calls: Call[]) => calls.filter((c) => c.program === "gh" || (c.program === "git" && ["add", "commit", "push"].includes(c.args[0])));

test("with fewer pending misses than a class needs, the round stops before any session", async () => {
  const w = world({ observations: ["todo"] });
  const r = await runTune({ repo: w.repo }, w.io);
  assert.equal(cached(r.roundDir).pending?.length, 1);
  assert.deepEqual(w.sessions, []);
  assert.match(fs.readFileSync(path.join(r.roundDir, "summary.md"), "utf8"), /1 observations pending; a class needs 2/);
});

test("every pending miss goes to one read-only classify session, keys pinned, and the round caches the misses and classes", async () => {
  const w = world();
  const r = await runTune({ repo: w.repo }, w.io);
  assert.equal(r.roundDir, path.join(tuneDir(w.repo), "round-1"));
  const cache = cached(r.roundDir);
  assert.equal(cache.pending?.length, 8);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(r.roundDir, "pending.json"), "utf8")), cache.pending, "the file classify's prompt names");
  const [s] = w.sessions;
  assert.deepEqual([w.sessions.filter((x) => x.kind === "classify").length, s.kind, s.model, s.effort, s.tools, s.role, s.cwd], [1, "classify", "sonnet", "high", ["Read", "Grep", "Glob"], undefined, w.repo]);
  assert.equal((s.schema as ReturnType<SchemaOf>).properties.classes.items.properties.observations.items.enum.length, 8);
  assert.match(s.prompt, /A class needs at least 2 occurrences/);
  const classes = cache.classes as Classes;
  assert.deepEqual(classes.classes.map((c) => c.id), ["tsconfig-rewrite", "no-app-start", "note-input-rebuilt"]);
});

test("a rerun of a round skips the jobs and classes its cache holds and retries a class that errored before its PR", async () => {
  const w = world();
  await runTune({ repo: w.repo, round: "round-1", only: ["tsconfig-rewrite", "note-input-rebuilt"] }, w.io);
  const cacheFile = path.join(tuneDir(w.repo), "round-1/cache.json");
  const cache: TuneCache = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
  cache.items["note-input-rebuilt"].outcome = "error";
  delete cache.items["note-input-rebuilt"].pr;
  fs.writeFileSync(cacheFile, JSON.stringify(cache));
  w.sessions.length = 0;
  await runTune({ repo: w.repo, round: "round-1", only: ["tsconfig-rewrite", "note-input-rebuilt"] }, w.io);
  assert.deepEqual(w.sessions.map((s) => s.kind), ["build", "review"]);
  assert.match(w.sessions[0].prompt, /note-input-rebuilt/);
});

test("the example classes pass the check, and each kind of misuse is named", () => {
  const keys = CLASSES.classes.flatMap((c) => c.observations).concat(CLASSES.skipped.map((s) => s.key));
  assert.deepEqual(checkClasses(CLASSES, keys, 2), []);
  const broken = structuredClone(CLASSES);
  broken.classes[0].observations.pop();
  broken.classes[1].fixture = broken.classes[1].observations[0];
  broken.classes[2].fixture = keys[0];
  const errors = checkClasses(broken, keys, 2);
  assert.ok(errors.some((e) => /class tsconfig-rewrite: its misses happened 1 times, and a class needs at least 2/.test(e)));
  const once = broken.classes[0].observations[0];
  assert.ok(!checkClasses(broken, keys, 2, new Map([[once, 3]])).some((e) => /class tsconfig-rewrite: its misses happened/.test(e)), "one miss seen three times is a class");
  assert.ok(errors.some((e) => /class no-app-start: a tool class has no fixture/.test(e)));
  assert.ok(errors.some((e) => /class note-input-rebuilt: the fixture must be one of the class's own/.test(e)));
  assert.ok(errors.some((e) => /is in no class and is not skipped/.test(e)));
  assert.equal(classifySchema(keys).properties.skipped.items.properties.key.enum.length, keys.length);
});

test("a classify answer that misuses keys gets one fresh session, told why, then the round stops", async () => {
  const w = world({ classify: () => ({ classes: [], skipped: [], questions: [] }) });
  await assert.rejects(runTune({ repo: w.repo }, w.io), /classify is invalid after 2 sessions/);
  assert.equal(w.sessions.length, 2);
  assert.match(w.sessions[1].prompt, /rejected for:\n- gate:3f2a9c1:tsconfig-untouched:tsconfig\.json is in no class/);
});

test("a gate-rule class that also changes repo code: fresh worktree, a build session, each rule proved, the gate, a PR into the base, one run line", async () => {
  const w = world();
  const r = await runTune({ repo: w.repo, only: ["tsconfig-rewrite"] }, w.io);
  const [o] = r.lines as TuneLine[];
  assert.equal(o.outcome, "approved");
  const build = w.sessions.find((s) => s.kind === "build") as SessionSpec;
  const wt = path.join(w.repo, ".claude/worktrees/tune-tsconfig-rewrite");
  assert.deepEqual([build.role, build.model, build.effort, build.cwd, build.env], ["dev", "opus", "xhigh", wt, { CHECK_BASE: "origin/staging" }]);
  assert.match(build.prompt, /- \(the fixture\) \{"at":"2026-11-12T17:04:11Z"/);
  const prove = w.calls.find((c) => c.args[1] === "rules") as Call;
  assert.deepEqual([prove.program, ...prove.args], groundwork("rules", "prove", "tsconfig-untouched", "--json", "--dir", path.join(wt, ".groundwork/rules")));
  assert.equal(w.calls.find((c) => c.program === "npm")?.cwd, wt);
  const create = w.calls.find((c) => c.program === "gh") as Call;
  assert.deepEqual(create.args.slice(0, 6), ["pr", "create", "--base", "staging", "--head", "tune-tsconfig-rewrite"]);
  assert.match(create.args[create.args.indexOf("--body") + 1], /^- converting `tsconfig-rewrite`/);
  const [line] = readLines(path.join(tuneDir(w.repo), "runs.jsonl"));
  assert.deepEqual([line.class, line.fix, line.outcome, line.pr, line.observations.length, line.prove.pass, line.gate.pass], ["tsconfig-rewrite", "gate-rule", "approved", "https://github.com/o/r/pull/12", 2, true, true]);
  assert.ok(w.calls.some((c) => c.args[0] === "scripts/wt.mjs" && c.args[1] === "rm" && c.args[2] === "tune-tsconfig-rewrite"));
});

test("a gate-rule class with no other change installs its rule into the store, opens no PR, and removes the worktree", async () => {
  const w = world({ status: "" });
  const r = await runTune({ repo: w.repo, only: ["tsconfig-rewrite"] }, w.io);
  const [o] = r.lines as TuneLine[];
  assert.deepEqual([o.outcome, o.pr, o.installed], ["rules-installed", undefined, ["files.mjs"]]);
  assert.ok(fs.existsSync(path.join(w.store, "rules/files.mjs")));
  assert.deepEqual(touching(w.calls), []);
  assert.ok(w.calls.some((c) => c.args[0] === "scripts/wt.mjs" && c.args[1] === "rm" && c.args[2] === "tune-tsconfig-rewrite"));
});

test("a failed proof gets one fresh build session told why; a second failure keeps the worktree and opens nothing", async () => {
  const w = world({ proveExit: () => 1 });
  const r = await runTune({ repo: w.repo, only: ["tsconfig-rewrite"] }, w.io);
  const builds = w.sessions.filter((s) => s.kind === "build");
  assert.equal(builds.length, 2);
  assert.match(builds[1].prompt, /## The last attempt failed[\s\S]*tsconfig-untouched:[\s\S]*the violation passed/);
  assert.equal(r.lines[0].outcome, "prove-failed");
  assert.deepEqual(touching(w.calls), []);
  assert.ok(!w.calls.some((c) => c.args[1] === "rm"), "the failing worktree is kept to look at");
});

test("a class with no rule to prove still runs the gate before its PR", async () => {
  const w = world();
  const r = await runTune({ repo: w.repo, only: ["note-input-rebuilt"] }, w.io);
  assert.deepEqual([(r.lines as TuneLine[])[0].outcome, (r.lines as TuneLine[])[0].prove?.rules], ["approved", []]);
  assert.ok(!w.calls.some((c) => c.args[1] === "rules"));
  assert.ok(w.calls.some((c) => c.program === "npm"));
});

test("a question, a no-change answer or a red gate opens nothing", async () => {
  const asks = world({ build: (s, f) => ({ ...f, outcome: "question", question: "Which logger?" }) });
  assert.deepEqual(
    (await runTune({ repo: asks.repo, only: ["tsconfig-rewrite"] }, asks.io)).lines.map((o) => [o.outcome, (o as TuneLine).build?.answer?.question]),
    [["question", "Which logger?"]]
  );
  const tool = world({ build: (s, f) => ({ ...f, outcome: "no-change", notes: "needs an AppStart tool" }), status: "" });
  assert.equal((await runTune({ repo: tool.repo, only: ["no-app-start"] }, tool.io)).lines[0].outcome, "no-change");
  const red = world({ gateExit: () => 1 });
  const o = (await runTune({ repo: red.repo, only: ["tsconfig-rewrite"] }, red.io)).lines[0] as TuneLine;
  assert.deepEqual([o.outcome, /\[tsc\] failed/.test(o.gate?.tail ?? "")], ["gate-failed", true]);
  for (const w of [asks, tool, red]) assert.deepEqual(touching(w.calls), []);
});

test("misses a shipped class used are not offered again in the next round", async () => {
  const w = world();
  await runTune({ repo: w.repo, only: ["tsconfig-rewrite"] }, w.io);
  const next = world();
  fs.cpSync(path.join(w.store, "rounds"), path.join(next.store, "rounds"), { recursive: true });
  const remaining = CLASSES.classes.filter((c) => c.id !== "tsconfig-rewrite");
  const r = await runTune(
    { repo: next.repo },
    { ...next.io, session: async (s) => (next.sessions.push(s), answered({ ...CLASSES, classes: remaining })) }
  );
  assert.equal(r.roundDir, path.join(tuneDir(next.repo), "round-2"));
  const pending = cached(r.roundDir).pending ?? [];
  assert.equal(pending.length, 6);
  assert.ok(!pending.some((o) => o.rule === "tsconfig-untouched"));
});

test("a red gate goes back to a fresh builder with the gate's output, and a second red gate keeps the worktree", async () => {
  const once = world({ gateExit: (n) => (n === 1 ? 1 : 0) });
  const r = await runTune({ repo: once.repo, only: ["note-input-rebuilt"] }, once.io);
  const builds = once.sessions.filter((s) => s.kind === "build");
  assert.equal(builds.length, 2);
  assert.match(builds[1].prompt, /## The last attempt failed[\s\S]*The gate failed:\n[\s\S]*\[tsc\] failed/);
  assert.equal(r.lines[0].outcome, "approved");

  const twice = world({ gateExit: () => 1 });
  const red = await runTune({ repo: twice.repo, only: ["note-input-rebuilt"] }, twice.io);
  assert.deepEqual([red.lines[0].outcome, twice.sessions.filter((s) => s.kind === "build").length], ["gate-failed", 2]);
});

test("a resumed round runs a gate-failed class again", async () => {
  let red = true;
  const w = world({ gateExit: () => (red ? 1 : 0) });
  await runTune({ repo: w.repo, round: "round-1", only: ["note-input-rebuilt"] }, w.io);
  red = false;
  const r = await runTune({ repo: w.repo, round: "round-1", only: ["note-input-rebuilt"] }, w.io);
  assert.equal(r.lines[0].outcome, "approved");
});

/** Wraps the world's sessions so each takes a moment, and counts the most builds in flight at once. */
function timedBuilds(w: ReturnType<typeof world>) {
  const seen = { inFlight: 0, most: 0 };
  const session = w.io.session;
  w.io.session = async (s) => {
    if (s.kind !== "build") return session(s);
    seen.most = Math.max(seen.most, ++seen.inFlight);
    await new Promise((r) => setTimeout(r, 20));
    seen.inFlight--;
    return session(s);
  };
  return seen;
}

test("classes build up to tune.concurrency at once, 3 by default", async () => {
  const parallel = world();
  const seen = timedBuilds(parallel);
  const r = await runTune({ repo: parallel.repo }, parallel.io);
  assert.equal(r.lines.length, 3);
  assert.ok(seen.most > 1, `the most builds at once was ${seen.most}`);

  const serial = world({ more: `"tune": { "concurrency": 1 },` });
  const one = timedBuilds(serial);
  await runTune({ repo: serial.repo }, serial.io);
  assert.equal(one.most, 1);
});

test("review mode manual opens the PR and runs no reviewer", async () => {
  const w = world({ more: `"review": { "modes": { "tune": "manual" } },` });
  const r = await runTune({ repo: w.repo, only: ["note-input-rebuilt"] }, w.io);
  assert.equal(r.lines[0].outcome, "pr-open");
  assert.ok(!w.sessions.some((s) => s.kind === "review"));
  assert.ok(!w.calls.some((c) => c.program === "gh" && c.args[1] === "comment"));
});

test("review mode merge: the verdict goes on the PR, and an approved PR merges once its checks pass", async () => {
  const w = world({ more: `"review": { "modes": { "tune": "merge" } },` });
  const r = await runTune({ repo: w.repo, only: ["note-input-rebuilt"] }, w.io);
  const line = r.lines[0] as TuneLine;
  assert.deepEqual([line.outcome, line.merge, line.reviews?.map((x) => x.verdict)], ["merged", { ok: true }, ["approve"]]);
  const review = w.sessions.find((s) => s.kind === "review") as SessionSpec;
  assert.deepEqual([review.role, review.model, review.effort], ["verify", "fable", "high"]);
  assert.match(review.prompt, /kind: tune\.architecture[\s\S]*## What it claims\n\n- converting `note-input-rebuilt`/);
  const gh = w.calls.filter((c) => c.program === "gh").map((c) => c.args[1]);
  assert.deepEqual(gh, ["create", "comment", "checks", "merge"]);
  assert.match(w.calls.find((c) => c.args[1] === "comment")!.args.at(-1)!, /^\*\*Review 1: approve\*\*: stops the miss at its cause/);
});

const CHANGES: ReviewAnswer = {
  verdict: "changes",
  summary: "the test asserts the markup, not the behavior",
  findings: [{ claim: "the new test checks a class name", evidence: { kind: "file", detail: "src/note.test.ts:12" }, fix: "assert the saved note's text" }],
  checked: [],
};

test("a changes verdict sends the findings to a fresh builder, pushes the fix onto the PR, and the next review decides", async () => {
  const w = world({ more: `"review": { "modes": { "tune": "merge" } },`, review: (_s, n) => (n === 1 ? CHANGES : APPROVE) });
  const r = await runTune({ repo: w.repo, only: ["note-input-rebuilt"] }, w.io);
  assert.deepEqual(w.sessions.filter((s) => s.kind !== "classify").map((s) => s.kind), ["build", "review", "build", "review"]);
  const fixer = w.sessions.filter((s) => s.kind === "build")[1];
  assert.match(fixer.prompt, /asked for changes:\n- the new test checks a class name\n  evidence: src\/note\.test\.ts:12\n  fix: assert the saved note's text/);
  assert.notEqual(w.sessions.filter((s) => s.kind === "review")[1].logFile, w.sessions.filter((s) => s.kind === "review")[0].logFile);
  const commits = w.calls.filter((c) => c.program === "git" && c.args[0] === "commit").map((c) => c.args[2]);
  assert.deepEqual(commits.slice(1), ["fix(note-input-rebuilt): address review 1"]);
  assert.deepEqual([r.lines[0].outcome, (r.lines[0] as TuneLine).reviews?.map((x) => x.verdict)], ["merged", ["changes", "approve"]]);
});

test("a rejected PR in merge mode is closed, its held rules are dropped, and its misses are offered again", async () => {
  const reject: ReviewAnswer = { ...CHANGES, verdict: "reject", summary: "the rule flags every tsconfig edit" };
  const w = world({ more: `"review": { "modes": { "tune": "merge" } },`, review: () => reject });
  const r = await runTune({ repo: w.repo, only: ["tsconfig-rewrite"] }, w.io);
  const line = r.lines[0] as TuneLine;
  assert.deepEqual([line.outcome, line.closed, line.held, line.installed], ["review-rejected", true, ["files.mjs"], undefined]);
  assert.ok(!fs.existsSync(path.join(w.store, "rules/files.mjs")));
  assert.ok(!fs.existsSync(path.join(w.store, "rules-pending/tune-tsconfig-rewrite")));
  const close = w.calls.find((c) => c.program === "gh" && c.args[1] === "close") as Call;
  assert.match(close.args.at(-1)!, /^Closing unmerged: the rule flags every tsconfig edit/);

  const next = world();
  fs.cpSync(path.join(w.store, "rounds"), path.join(next.store, "rounds"), { recursive: true });
  const again = await runTune({ repo: next.repo, only: ["tsconfig-rewrite"] }, next.io);
  assert.equal(cached(again.roundDir).pending?.length, 8);
});

test("in advise mode a PR still asking for changes after the fix rounds stays open for a person", async () => {
  const w = world({ more: `"review": { "modes": { "tune": "advise" }, "fixRounds": 0 },`, review: () => CHANGES });
  const r = await runTune({ repo: w.repo, only: ["note-input-rebuilt"] }, w.io);
  assert.deepEqual([r.lines[0].outcome, (r.lines[0] as TuneLine).closed], ["review-unresolved", undefined]);
  assert.ok(!w.calls.some((c) => c.program === "gh" && ["close", "merge"].includes(c.args[1])));
  assert.equal(w.sessions.filter((s) => s.kind === "build").length, 1);
});

test("a class with a PR holds its rules until the PR merges: a merge-mode merge installs them, and a later round installs a person's merge", async () => {
  const merged = world({ more: `"review": { "modes": { "tune": "merge" } },` });
  const m = (await runTune({ repo: merged.repo, only: ["tsconfig-rewrite"] }, merged.io)).lines[0] as TuneLine;
  assert.deepEqual([m.outcome, m.held, m.installed], ["merged", ["files.mjs"], ["files.mjs"]]);
  assert.ok(fs.existsSync(path.join(merged.store, "rules/files.mjs")));
  assert.ok(!fs.existsSync(path.join(merged.store, "rules-pending/tune-tsconfig-rewrite")));

  let state = "OPEN";
  const advised = world({ prState: () => state });
  const a = (await runTune({ repo: advised.repo, round: "round-1", only: ["tsconfig-rewrite"] }, advised.io)).lines[0] as TuneLine;
  assert.deepEqual([a.outcome, a.held], ["approved", ["files.mjs"]]);
  assert.ok(!fs.existsSync(path.join(advised.store, "rules/files.mjs")), "no rule goes live before its PR merges");
  assert.ok(fs.existsSync(path.join(advised.store, "rules-pending/tune-tsconfig-rewrite/rules/files.mjs")));
  state = "MERGED";
  await runTune({ repo: advised.repo, round: "round-1", only: ["tsconfig-rewrite"] }, advised.io);
  assert.ok(fs.existsSync(path.join(advised.store, "rules/files.mjs")));
});
