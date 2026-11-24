import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { harness as tune } from "../rh/tune.rh.mjs";
import { checkClasses, classifySchema } from "../jobs/tune/classify.mjs";
import { runHarness } from "../lib/harness.mjs";
import { groundwork } from "../lib/rh.mjs";
import { PLUGIN, fail, ok, readLines, tmpDir } from "./helpers.mjs";

const EXAMPLES = path.join(PLUGIN, "examples/records");
const CLASSES = JSON.parse(fs.readFileSync(path.join(EXAMPLES, "rounds/tune/2026-11-28/classes.json"), "utf8"));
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
function world({ observations = ["gate", "requests", "todo", "cleanup"], classify, build, proveExit = () => 0, gateExit = 0, status = " M .groundwork/rules/files.mjs\n" } = {}) {
  const repo = tmpDir();
  fs.mkdirSync(path.join(repo, ".groundwork/observations"), { recursive: true });
  fs.writeFileSync(path.join(repo, ".groundwork/config.jsonc"), CONFIG);
  for (const source of observations) fs.copyFileSync(path.join(EXAMPLES, `observations/${source}.jsonl`), path.join(repo, `.groundwork/observations/${source}.jsonl`));
  const calls = [];
  const sessions = [];
  const run = async (program, args, opts = {}) => {
    calls.push({ program, args, cwd: opts.cwd, env: opts.env });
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
  const session = async (s) => {
    sessions.push(s);
    const meta = { exit: 0, costUsd: 0.4, durationMs: 120_000, turns: 10, sessionId: `${s.kind}-${sessions.length}` };
    if (s.kind === "classify") return { ...meta, structured: classify ? classify(s) : structuredClone(CLASSES) };
    const id = s.schema.properties.class.const;
    const cls = CLASSES.classes.find((c) => c.id === id);
    const fallback = {
      class: id,
      outcome: "built",
      subject: `chore(rules): stop ${id}`,
      changes: [`adding the fix for ${id}`],
      rules: cls.fix.kind === "gate-rule" ? ["tsconfig-untouched"] : [],
      proof: "rules prove passed",
    };
    return { ...meta, structured: build ? build(s, fallback) : fallback };
  };
  return { repo, calls, sessions, io: { run, session, now: () => new Date("2026-11-28T12:00:00Z"), log: () => {} } };
}

const runTune = (opts, io) => runHarness(tune, opts, io);
const tuneDir = (repo) => path.join(repo, ".groundwork/rounds/tune");
const touching = (calls) => calls.filter((c) => c.program === "gh" || (c.program === "git" && ["add", "commit", "push"].includes(c.args[0])));

test("with fewer pending misses than a class needs, the round stops before any session", async () => {
  const w = world({ observations: ["todo"] });
  const r = await runTune({ repo: w.repo }, w.io);
  assert.equal(r.pending.length, 1);
  assert.deepEqual(w.sessions, []);
  assert.match(fs.readFileSync(path.join(r.roundDir, "summary.md"), "utf8"), /1 observations pending; a class needs 2/);
});

test("a run until plan sends every pending miss to one read-only classify session, keys pinned, and changes nothing", async () => {
  const w = world();
  const r = await runTune({ repo: w.repo, until: "plan" }, w.io);
  assert.equal(r.roundDir, path.join(tuneDir(w.repo), "round-1"));
  assert.equal(JSON.parse(fs.readFileSync(path.join(r.roundDir, "pending.json"), "utf8")).length, 8);
  const [s] = w.sessions;
  assert.deepEqual([w.sessions.length, s.kind, s.model, s.effort, s.tools, s.role, s.cwd], [1, "classify", "sonnet", "high", ["Read", "Grep", "Glob"], undefined, w.repo]);
  assert.equal(s.schema.properties.classes.items.properties.observations.items.enum.length, 8);
  assert.match(s.prompt, /A class needs at least 2 observations/);
  const classes = JSON.parse(fs.readFileSync(path.join(r.roundDir, "classes.json"), "utf8"));
  assert.deepEqual(classes.classes.map((c) => c.id), ["tsconfig-rewrite", "no-app-start", "note-input-rebuilt"]);
  assert.equal(classes.round, "round-1");
  assert.deepEqual(touching(w.calls), []);
  assert.ok(!w.calls.some((c) => c.args[0] === "scripts/wt.mjs"));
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
  const w = world({ classify: () => ({ round: "x", classes: [], skipped: [], questions: [] }) });
  await assert.rejects(runTune({ repo: w.repo, until: "plan" }, w.io), /classify is invalid after 2 sessions/);
  assert.equal(w.sessions.length, 2);
  assert.match(w.sessions[1].prompt, /rejected for:\n- gate:3f2a9c1:tsconfig-untouched:tsconfig\.json is in no class/);
});

test("a gate-rule class: fresh worktree, a build session, each rule proved, the gate, a PR into the base, one run line", async () => {
  const w = world();
  const r = await runTune({ repo: w.repo, classes: ["tsconfig-rewrite"] }, w.io);
  const [o] = r.outcomes;
  assert.equal(o.outcome, "pr-open");
  const build = w.sessions.find((s) => s.kind === "build");
  const wt = path.join(w.repo, ".claude/worktrees/tune-tsconfig-rewrite");
  assert.deepEqual([build.role, build.model, build.effort, build.cwd, build.env], ["dev", "opus", "xhigh", wt, { CHECK_BASE: "origin/staging" }]);
  assert.match(build.prompt, /- \(the fixture\) \{"at":"2026-11-12T17:04:11Z"/);
  const prove = w.calls.find((c) => c.args[1] === "rules");
  assert.deepEqual([prove.program, ...prove.args], groundwork("rules", "prove", "tsconfig-untouched", "--json"));
  assert.equal(w.calls.find((c) => c.program === "npm").cwd, wt);
  const create = w.calls.find((c) => c.program === "gh");
  assert.deepEqual(create.args.slice(0, 6), ["pr", "create", "--base", "staging", "--head", "tune-tsconfig-rewrite"]);
  assert.match(create.args[create.args.indexOf("--body") + 1], /^- converting `tsconfig-rewrite`/);
  const [line] = readLines(path.join(tuneDir(w.repo), "runs.jsonl"));
  assert.deepEqual([line.class, line.fix, line.outcome, line.pr, line.observations.length, line.prove.pass, line.gate.pass], ["tsconfig-rewrite", "gate-rule", "pr-open", "https://github.com/o/r/pull/12", 2, true, true]);
  assert.ok(w.calls.some((c) => c.args[0] === "scripts/wt.mjs" && c.args[1] === "rm" && c.args[2] === "tune-tsconfig-rewrite"));
});

test("a failed proof gets one fresh build session told why; a second failure keeps the worktree and opens nothing", async () => {
  const w = world({ proveExit: () => 1 });
  const r = await runTune({ repo: w.repo, classes: ["tsconfig-rewrite"] }, w.io);
  const builds = w.sessions.filter((s) => s.kind === "build");
  assert.equal(builds.length, 2);
  assert.match(builds[1].prompt, /## The last attempt failed[\s\S]*tsconfig-untouched:[\s\S]*the violation passed/);
  assert.equal(r.outcomes[0].outcome, "prove-failed");
  assert.deepEqual(touching(w.calls), []);
  assert.ok(!w.calls.some((c) => c.args[1] === "rm"), "the failing worktree is kept to look at");
});

test("a class with no rule to prove still runs the gate before its PR", async () => {
  const w = world();
  const r = await runTune({ repo: w.repo, classes: ["note-input-rebuilt"] }, w.io);
  assert.deepEqual([r.outcomes[0].outcome, r.outcomes[0].prove.rules], ["pr-open", []]);
  assert.ok(!w.calls.some((c) => c.args[1] === "rules"));
  assert.ok(w.calls.some((c) => c.program === "npm"));
});

test("a question, a no-change answer or a red gate opens nothing", async () => {
  const asks = world({ build: (s, f) => ({ ...f, outcome: "question", question: "Which logger?" }) });
  assert.deepEqual(
    (await runTune({ repo: asks.repo, classes: ["tsconfig-rewrite"] }, asks.io)).outcomes.map((o) => [o.outcome, o.build.answer.question]),
    [["question", "Which logger?"]]
  );
  const tool = world({ build: (s, f) => ({ ...f, outcome: "no-change", notes: "needs an AppStart tool" }), status: "" });
  assert.equal((await runTune({ repo: tool.repo, classes: ["no-app-start"] }, tool.io)).outcomes[0].outcome, "no-change");
  const red = world({ gateExit: 1 });
  const o = (await runTune({ repo: red.repo, classes: ["tsconfig-rewrite"] }, red.io)).outcomes[0];
  assert.deepEqual([o.outcome, /\[tsc\] failed/.test(o.gate.tail)], ["gate-failed", true]);
  for (const w of [asks, tool, red]) assert.deepEqual(touching(w.calls), []);
});

test("misses a shipped class used are not offered again in the next round", async () => {
  const w = world();
  await runTune({ repo: w.repo, classes: ["tsconfig-rewrite"] }, w.io);
  const next = world();
  fs.cpSync(path.join(w.repo, ".groundwork/rounds"), path.join(next.repo, ".groundwork/rounds"), { recursive: true });
  const remaining = CLASSES.classes.filter((c) => c.id !== "tsconfig-rewrite");
  const r = await runTune(
    { repo: next.repo, until: "plan" },
    { ...next.io, session: async (s) => (next.sessions.push(s), { exit: 0, structured: { ...CLASSES, classes: remaining } }) }
  );
  assert.equal(r.roundDir, path.join(tuneDir(next.repo), "round-2"));
  assert.equal(r.pending.length, 6);
  assert.ok(!r.pending.some((o) => o.rule === "tsconfig-untouched"));
});
