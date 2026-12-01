import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { harness as tune } from "../rh/tune.rh.ts";
import { checkClasses, classifySchema } from "../jobs/tune/classify.ts";
import { runHarness } from "../lib/harness/run.ts";
import { groundwork } from "../lib/rh.ts";
import { storePath } from "../lib/store.ts";
import type { HarnessOptions, Io, SessionSpec } from "../lib/types.ts";
import type { BuildAnswer, Classes, MistakeClass, TuneCache, TuneLine } from "../lib/tune/types.ts";
import { CLASSES, EXAMPLES, answered, fakeIo, fail, linkProject, ok, readLines, tmpDir, type Call, type FakeRun, type FakeSession } from "./helpers.ts";

type SchemaOf = (s: SessionSpec) => { properties: { class: { const: string }; classes: { items: { properties: { observations: { items: { enum: string[] } } } } } } };

const CONFIG = `// test repo
{
  "commands": { "test": ["npm", "test"] },
  "worktrees": {
    "base": "origin/staging",
    "run": { "new": ["node", "scripts/wt.mjs", "new", "{name}", "--base", "{base}"], "rm": ["node", "scripts/wt.mjs", "rm", "{name}"] },
  },
  "gate": { "run": ["npm", "run", "check"], "env": { "CHECK_BASE": "{base}" } },
  "observe": { "repeatsBeforeConvert": 2, "sinceDays": 30 },
}`;

/** A repo holding the example observations, and a world whose git, gh, wt, gate and sessions answer from a script. */
function world({
  observations = ["gate", "requests", "todo", "cleanup"],
  classify,
  build,
  proveExit = () => 0,
  gateExit = 0,
  status = " M src/app.ts\n",
}: {
  observations?: string[];
  classify?: (s: SessionSpec) => unknown;
  build?: (s: SessionSpec, fallback: BuildAnswer) => unknown;
  proveExit?: (rule: string) => number;
  gateExit?: number;
  status?: string;
} = {}) {
  const repo = tmpDir();
  const store = linkProject(repo, CONFIG);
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
    if (program === "npm") return gateExit ? fail("[tsc] failed") : ok("check: pass");
    if (program === "gh" && args[1] === "create") return ok("https://github.com/o/r/pull/12\n");
    throw new Error(`unexpected ${program} ${args.join(" ")}`);
  };
  const session: FakeSession = (s, n) => {
    const meta = { exit: 0, costUsd: 0.4, durationMs: 120_000, turns: 10, sessionId: `${s.kind}-${n}` };
    if (s.kind === "classify") return { ...meta, structured: classify ? classify(s) : structuredClone(CLASSES) };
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
  assert.match(s.prompt, /A class needs at least 2 observations/);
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
  assert.deepEqual(w.sessions.map((s) => s.kind), ["build"]);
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
  assert.ok(errors.some((e) => /class tsconfig-rewrite: it has 1 observations/.test(e)));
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
  assert.equal(o.outcome, "pr-open");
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
  assert.deepEqual([line.class, line.fix, line.outcome, line.pr, line.observations.length, line.prove.pass, line.gate.pass], ["tsconfig-rewrite", "gate-rule", "pr-open", "https://github.com/o/r/pull/12", 2, true, true]);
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
  assert.deepEqual([(r.lines as TuneLine[])[0].outcome, (r.lines as TuneLine[])[0].prove?.rules], ["pr-open", []]);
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
  const red = world({ gateExit: 1 });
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
