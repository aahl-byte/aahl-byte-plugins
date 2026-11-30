import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { collect, pendingObservations } from "../jobs/tune/collect.ts";
import { classify } from "../jobs/tune/classify.ts";
import { line } from "../jobs/tune/plan.ts";
import { build } from "../jobs/tune/build.ts";
import { prove } from "../jobs/tune/prove.ts";
import { describe } from "../jobs/tune/describe.ts";
import type { MistakeClass, BuildAnswer, TuneLine } from "../lib/tune/types.ts";
import { CLASSES, EXAMPLES, fail, fakeRh, ok } from "./helpers.ts";

const TSCONFIG = CLASSES.classes.find((c) => c.id === "tsconfig-rewrite") as MistakeClass;

type ClassifySchema = { properties: { classes: { items: { properties: { observations: { items: { enum: string[] } } } } } } };

async function withObservations(sources: string[]) {
  const w = await fakeRh({ harness: "tune" });
  fs.mkdirSync(path.join(w.repo, ".groundwork/observations"), { recursive: true });
  for (const s of sources) fs.copyFileSync(path.join(EXAMPLES, `observations/${s}.jsonl`), path.join(w.repo, `.groundwork/observations/${s}.jsonl`));
  return w;
}

test("collect returns every miss in the window once, minus the misses a shipped class used", async () => {
  const w = await withObservations(["gate", "requests", "todo", "cleanup"]);
  assert.equal((await collect(w.rh, { repo: w.repo, sinceDays: 30 })).length, 8);
  const shippedLine: TuneLine = { ...line(TSCONFIG), round: "round-1", outcome: "pr-open" };
  const failedLine: TuneLine = { ...line(TSCONFIG), observations: ["cleanup:2026-11-20:raw-components-screen:1"], outcome: "gate-failed" };
  w.rh.rec.append(shippedLine);
  w.rh.rec.append(failedLine);
  const after = await collect(w.rh, { repo: w.repo, sinceDays: 30 });
  assert.equal(after.length, 6);
  assert.ok(!after.some((o) => TSCONFIG.observations.includes(o.key)));
});

test("pendingObservations reports a line that is not JSON or lacks a key, time or description, and keeps the rest", async () => {
  const w = await withObservations(["todo"]);
  const file = path.join(w.repo, ".groundwork/observations/todo.jsonl");
  const kept = fs.readFileSync(file, "utf8").trim().split("\n").length;
  fs.appendFileSync(file, '{"key":"todo:x","at":"2026-11-25T00:00:00Z","source":"todo"}\n{not json\n');
  const r = pendingObservations(w.repo, { now: new Date("2026-11-30T00:00:00Z"), sinceDays: 30, shipped: new Set() });
  assert.deepEqual([r.observations.length, r.unreadable], [kept, [`todo.jsonl:${kept + 1}`, `todo.jsonl:${kept + 2}`]]);
});

test("classify asks one read-only session with the keys pinned, and returns the accepted answer with its session", async () => {
  const source = await withObservations(["gate", "requests", "todo", "cleanup"]);
  const pending = await collect(source.rh, { repo: source.repo, sinceDays: 30 });
  const w = await fakeRh({ session: () => ({ exit: 0, structured: structuredClone(CLASSES), costUsd: 0.09 }) });
  const r = await classify(w.rh, { pending, repo: w.repo, repeats: 2 });
  assert.deepEqual([r.classes.length, r.session.costUsd], [3, 0.09]);
  const [s] = w.sessions;
  assert.deepEqual([s.tools, s.model, s.cwd, (s.schema as ClassifySchema).properties.classes.items.properties.observations.items.enum.length], [["Read", "Grep", "Glob"], "sonnet", w.repo, 8]);
  assert.match(s.prompt, /pending\.json, 8 of them/);
});

test("line names the class, its fix and the misses it used", () => {
  assert.deepEqual(line(TSCONFIG), { class: "tsconfig-rewrite", fix: "gate-rule", observations: TSCONFIG.observations });
});

test("build runs one session in the worktree on the dev role, marks the fixture, passes on a failure, and says whether the worktree changed", async () => {
  const pending = TSCONFIG.observations.map((key, n) => ({ key, at: `2026-11-1${n}T00:00:00Z`, source: "gate" as const, what: "edited tsconfig" }));
  const answer: BuildAnswer = { class: TSCONFIG.id, outcome: "built", subject: "chore(rules): x", changes: ["adding x"], rules: ["tsconfig-untouched"], proof: "proved" };
  const w = await fakeRh({ session: () => ({ exit: 0, structured: answer }), run: async () => ok(" M a\n"), cfg: { gate: { env: { CHECK_BASE: "{base}" } } } });
  const r = await build(w.rh, { cls: TSCONFIG, pending, wt: { path: "/wt/tune-x", branch: "tune-x" }, base: "origin/staging", failure: "rule r let the violation pass", attempt: 2 });
  const [s] = w.sessions;
  assert.ok(r.answer);
  assert.deepEqual([r.answer.outcome, r.changed, s.role, s.model, s.effort, s.cwd, s.env], ["built", true, "dev", "opus", "xhigh", "/wt/tune-x", { CHECK_BASE: "origin/staging" }]);
  assert.match(s.prompt, /\(the fixture\) [\s\S]*## The last attempt failed[\s\S]*rule r let the violation pass/);
  assert.match(s.logFile, /tune-x\.build-2\.jsonl$/);

  const quiet = await fakeRh({ run: async () => ok("") });
  const none = await build(quiet.rh, { cls: TSCONFIG, pending, wt: { path: "/wt/tune-x", branch: "tune-x" }, base: "origin/staging", failure: null, attempt: 1 });
  assert.deepEqual([none.answer, none.changed], [null, false]);
  assert.doesNotMatch(quiet.sessions[0].prompt, /last attempt failed/);
});

test("prove runs groundwork rules prove per rule, passes with no rule, and returns the failing rules' output as detail", async () => {
  const none = await fakeRh();
  assert.equal((await prove(none.rh, { worktree: "/wt", rules: [] })).pass, true);
  assert.equal(none.calls.length, 0);

  const red = await fakeRh({ run: async (program, args) => (args[3] === "b" ? fail('{"ok":false}', "the violation passed") : ok()) });
  const r = await prove(red.rh, { worktree: "/wt", rules: ["a", "b"] });
  assert.deepEqual([r.pass, r.rules], [false, [{ id: "a", pass: true }, { id: "b", pass: false }]]);
  assert.ok(!r.pass);
  assert.match(r.detail, /^b:\n[\s\S]*the violation passed/);
  assert.deepEqual(red.calls.map((c) => [c.args.slice(1, 4), c.cwd]), [[["rules", "prove", "a"], "/wt"], [["rules", "prove", "b"], "/wt"]]);
});

test("describe writes a conventional subject and a body naming the class, its fix and the misses it drew on", () => {
  const c = describe(TSCONFIG, { subject: "Fixed it", changes: ["adding the rule"], proof: "proved on 3f2a9c1" } as BuildAnswer);
  assert.equal(c.subject, `chore(rules): ${TSCONFIG.summary}`.slice(0, 100));
  assert.deepEqual(c.bullets, ["adding the rule"]);
  assert.match(c.body, /^- converting `tsconfig-rewrite`[\s\S]*- proving: proved on 3f2a9c1\n- drawing on 2 observations/);
});
