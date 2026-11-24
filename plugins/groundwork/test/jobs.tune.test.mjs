import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import collect from "../jobs/tune/collect.mjs";
import classify from "../jobs/tune/classify.mjs";
import plan, { line } from "../jobs/tune/plan.mjs";
import build from "../jobs/tune/build.mjs";
import prove from "../jobs/tune/prove.mjs";
import describe from "../jobs/tune/describe.mjs";
import { isStop } from "../lib/harness.mjs";
import { roundRecords } from "../lib/rh.mjs";
import { PLUGIN, fail, ok, tmpDir } from "./helpers.mjs";

const EXAMPLES = path.join(PLUGIN, "examples/records");
const CLASSES = JSON.parse(fs.readFileSync(path.join(EXAMPLES, "rounds/tune/2026-11-28/classes.json"), "utf8"));
const TSCONFIG = CLASSES.classes.find((c) => c.id === "tsconfig-rewrite");

function env({ run = async () => ok(), session, cfg = {} } = {}) {
  const repo = tmpDir();
  const calls = [];
  const sessions = [];
  const io = {
    run: async (program, args, opts = {}) => (calls.push({ program, args, cwd: opts.cwd }), run(program, args)),
    session: async (s) => (sessions.push(s), session(s)),
    now: () => new Date("2026-11-28T12:00:00Z"),
    log: () => {},
  };
  return { repo, calls, sessions, env: { io, cfg, rec: roundRecords(repo, "tune", "round-1"), round: "round-1" } };
}

function withObservations(sources) {
  const w = env();
  fs.mkdirSync(path.join(w.repo, ".groundwork/observations"), { recursive: true });
  for (const s of sources) fs.copyFileSync(path.join(EXAMPLES, `observations/${s}.jsonl`), path.join(w.repo, `.groundwork/observations/${s}.jsonl`));
  return w;
}

test("collect gives every miss in the window once, minus misses a shipped class used, and stops the round when too few remain", async () => {
  const w = withObservations(["gate", "requests", "todo", "cleanup"]);
  assert.equal((await collect.run(w.env, { repo: w.repo })).length, 8);
  w.env.rec.append({ outcome: "pr-open", observations: TSCONFIG.observations });
  w.env.rec.append({ outcome: "gate-failed", observations: ["cleanup:2026-11-20:raw-components-screen:1"] });
  const after = await collect.run(w.env, { repo: w.repo });
  assert.equal(after.length, 6);
  assert.ok(!after.some((o) => TSCONFIG.observations.includes(o.key)));

  const few = withObservations(["todo"]);
  const s = await collect.run(few.env, { repo: few.repo });
  assert.deepEqual([isStop(s), s.outcome, s.value.length], [true, "too-few", 1]);
});

test("classify asks one read-only session with the keys pinned, and stamps the round on the accepted answer", async () => {
  const source = withObservations(["gate", "requests", "todo", "cleanup"]);
  const pending = await collect.run(source.env, { repo: source.repo });
  const w = env({ session: () => ({ exit: 0, structured: structuredClone(CLASSES), costUsd: 0.09 }) });
  const r = await classify.run(w.env, { pending, repo: w.repo, round: "round-1" });
  assert.deepEqual([r.round, r.classes.length, r.session.costUsd], ["round-1", 3, 0.09]);
  const [s] = w.sessions;
  assert.deepEqual([s.tools, s.model, s.cwd, s.schema.properties.classes.items.properties.observations.items.enum.length], [["Read", "Grep", "Glob"], "sonnet", w.repo, 8]);
  assert.match(s.prompt, /pending\.json, 8 of them/);
});

test("plan keeps every class, or only the ones asked for in that order, and refuses an unknown one", async () => {
  assert.equal((await plan.run({}, { classes: CLASSES, only: [] })).length, 3);
  assert.deepEqual((await plan.run({}, { classes: CLASSES, only: ["no-app-start", "tsconfig-rewrite"] })).map((c) => c.id), ["no-app-start", "tsconfig-rewrite"]);
  await assert.rejects(plan.run({}, { classes: CLASSES, only: ["nope"] }), /nope is not a class/);
  assert.deepEqual(line(TSCONFIG), { class: "tsconfig-rewrite", fix: "gate-rule", observations: TSCONFIG.observations });
});

test("build runs one session in the worktree on the dev role, marks the fixture, and stops on no answer, a question or no change", async () => {
  const pending = TSCONFIG.observations.map((key, n) => ({ key, at: `2026-11-1${n}T00:00:00Z`, what: "edited tsconfig" }));
  const needs = { cls: TSCONFIG, pending, worktree: "/wt", base: "origin/staging", failure: null };
  const answer = { class: TSCONFIG.id, outcome: "built", subject: "chore(rules): x", changes: ["adding x"], rules: ["tsconfig-untouched"], proof: "proved" };
  const dirty = (structured) => env({ session: () => ({ exit: 0, structured }), run: async () => ok(" M a\n"), cfg: { gate: { env: { CHECK_BASE: "{base}" } } } });

  const w = dirty(answer);
  const r = await build.run(w.env, needs);
  const [s] = w.sessions;
  assert.deepEqual([r.outcome, s.role, s.model, s.effort, s.cwd, s.env], ["built", "dev", "opus", "xhigh", "/wt", { CHECK_BASE: "origin/staging" }]);
  assert.match(s.prompt, /\(the fixture\) /);

  const none = await build.run(dirty(null).env, needs);
  assert.deepEqual([none.outcome, none.keep], ["build-failed", true]);
  const asked = await build.run(dirty({ ...answer, outcome: "question", question: "Which logger?" }).env, needs);
  assert.deepEqual([asked.outcome, asked.value.question, asked.keep], ["question", "Which logger?", true]);
  const clean = env({ session: () => ({ exit: 0, structured: answer }), run: async () => ok("") });
  const nothing = await build.run(clean.env, needs);
  assert.deepEqual([nothing.outcome, nothing.keep], ["no-change", false]);
});

test("prove runs groundwork rules prove per rule, passes with no rule, and stops with the failure's output as the retry detail", async () => {
  const none = env();
  assert.equal((await prove.run(none.env, { worktree: "/wt", build: { rules: [] } })).pass, true);
  assert.equal(none.calls.length, 0);

  const red = env({ run: async (program, args) => (args[3] === "b" ? fail('{"ok":false}', "the violation passed") : ok()) });
  const s = await prove.run(red.env, { worktree: "/wt", build: { rules: ["a", "b"] } });
  assert.deepEqual([s.outcome, s.keep, s.value.rules], ["prove-failed", true, [{ id: "a", pass: true }, { id: "b", pass: false }]]);
  assert.match(s.detail, /^b:\n[\s\S]*the violation passed/);
  assert.deepEqual(red.calls.map((c) => [c.args.slice(1, 4), c.cwd]), [[["rules", "prove", "a"], "/wt"], [["rules", "prove", "b"], "/wt"]]);
});

test("describe writes a conventional subject and a body naming the class, its fix and the misses it drew on", async () => {
  const c = await describe.run({}, { cls: TSCONFIG, build: { subject: "Fixed it", changes: ["adding the rule"], proof: "proved on 3f2a9c1" } });
  assert.equal(c.subject, `chore(rules): ${TSCONFIG.summary}`.slice(0, 100));
  assert.deepEqual(c.bullets, ["adding the rule"]);
  assert.match(c.body, /^- converting `tsconfig-rewrite`[\s\S]*- proving: proved on 3f2a9c1\n- drawing on 2 observations/);
});
