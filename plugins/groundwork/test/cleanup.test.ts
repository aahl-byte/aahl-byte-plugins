import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { harness as cleanup } from "../rh/cleanup.rh.ts";
import { CLEANER_SCHEMA } from "../jobs/cleanup/clean.ts";
import { VERDICT_SCHEMA } from "../jobs/cleanup/evaluate.ts";
import { runHarness } from "../lib/harness/run.ts";
import { triageSchema, validateTriage } from "../lib/cleanup/triage.ts";
import { cleanupSummary } from "../lib/cleanup/summary.ts";
import type { CleanupCache, CleanupLine, Report, Triage } from "../lib/cleanup/types.ts";
import type { HarnessOptions, Io } from "../lib/types.ts";
import { ledgerFile } from "../lib/observe/ledger.ts";
import { storePath } from "../lib/store.ts";
import { REPORT_FILE, answered, fakeIo, fail, ok, linkProject, readLines, tmpDir, type FakeRun, type FakeSession } from "./helpers.ts";

const config = (more = "") => `// committed at origin/cleanup
{${more}
  "commands": { "test": ["npm", "test"] },
  "worktrees": {
    "run": {
      "new": ["node", "scripts/wt.mjs", "new", "{name}", "--base", "{base}"],
      "newDetached": ["node", "scripts/wt.mjs", "new", "{name}", "--base", "{base}", "--detach"],
      "rm": ["node", "scripts/wt.mjs", "rm", "{name}"],
    },
  },
  "gate": { "run": ["npm", "run", "check"], "env": { "CHECK_BASE": "{base}" } },
  "cleanup": { "base": "origin/cleanup", "prBase": "cleanup" },
}`;

/** A fake repo and world: the report step copies the fixture report, git and gh answer from a script. */
function world({
  status = " M src/routes/findings.ts\n",
  gateExit = 0,
  verdict,
  cleanOutcome = "changed",
  triage,
  more = "",
}: { status?: string; gateExit?: number; verdict?: unknown; cleanOutcome?: string; triage?: (report: Report) => unknown; more?: string } = {}) {
  const repo = tmpDir();
  linkProject(repo, config(more));
  const run: FakeRun = (program, args) => {
    if (args[0] === "scripts/wt.mjs" && args[1] === "new") {
      fs.mkdirSync(path.join(repo, ".claude/worktrees", args[2]), { recursive: true });
      return ok();
    }
    if (args[0] === "scripts/wt.mjs") return ok();
    if (args[0]?.endsWith("lib/cleanup/report.mjs")) {
      const out = args[args.indexOf("--out") + 1];
      fs.copyFileSync(REPORT_FILE, path.join(out, "report.json"));
      fs.writeFileSync(path.join(out, "report.md"), "# Cleanup report\n");
      return ok("4 items");
    }
    if (program === "git" && args[0] === "status") return ok(status);
    if (program === "git" && args[0] === "diff") return ok("diff --git a/src/routes/findings.ts b/src/routes/findings.ts\n");
    if (program === "git" && args[0] === "rev-parse") return fail();
    if (program === "git" && args[0] === "ls-remote") return ok("");
    if (program === "git") return ok();
    if (program === "npm") return gateExit ? fail("[tsc] failed") : ok("check: pass");
    if (program === "gh" && args[1] === "create") return ok("https://github.com/o/r/pull/7\n");
    if (program === "gh") return ok();
    throw new Error(`unexpected ${program} ${args.join(" ")}`);
  };
  const session: FakeSession = (s) => {
    const meta = { exit: 0, costUsd: 0.5, durationMs: 60_000, turns: 9, sessionId: `${s.kind}-1` };
    if (s.kind === "triage") {
      const report = JSON.parse(fs.readFileSync(path.join(s.addDirs?.[0] ?? "", "report.json"), "utf8")) as Report;
      const verdicts: Record<string, unknown> = {
        "raw-components-screen": { verdict: "real", reason: "five raw controls with hand-rolled styles", plan: "render the ui doors", rank: 1 },
        "seed-alert-dialog-unstyled": { verdict: "real", reason: "three dialogs work around the door", plan: "add an unstyled option to the door", rank: 2 },
        "seed-logging": { verdict: "real", reason: "console output has no levels", plan: "adopt a logger", question: "Which logger?" },
      };
      const structured = triage
        ? triage(report)
        : { items: Object.fromEntries(report.items.map((i) => [i.id, verdicts[i.id] ?? { verdict: "pedantic", reason: "boilerplate that reads better inline" }])) };
      return { ...meta, structured };
    }
    if (s.kind === "clean") return { ...meta, structured: { outcome: cleanOutcome, subject: "refactor(screen): render the ui doors", changes: ["replacing raw controls with ui doors"], flags: [], behavior: "Screen tests pass unchanged" } };
    return { ...meta, costUsd: 1.25, structured: verdict ?? { verdict: "PASS", summary: "no behavior change", findings: [], checked: ["Test src/components: pass"] } };
  };
  const { io, calls, sessions } = fakeIo({ run, session, now: "2026-11-23T12:00:00Z" });
  return { repo, calls, sessions, io };
}

const runCleanup = (opts: HarnessOptions, io: Io) => runHarness(cleanup, opts, io);
const rounds = (repo: string) => storePath(repo, "rounds", "cleanup");
const read = (dir: string, f: string) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
const cached = (dir: string): CleanupCache => read(dir, "cache.json");
const wtCalls = (w: ReturnType<typeof world>) => w.calls.filter((c) => c.args[0] === "scripts/wt.mjs").map((c) => c.args.slice(1).join(" "));

test("a round makes the report and the triage in a checkout of the base, caches them, and plans the real items in rank order", async () => {
  const w = world();
  const result = await runCleanup({ repo: w.repo, round: "round-0" }, w.io);
  const dir = path.join(rounds(w.repo), "round-0");
  assert.equal(result.roundDir, dir);
  const cache = cached(dir);
  assert.deepEqual(cache.plan?.map((p) => p.id), ["raw-components-screen", "seed-alert-dialog-unstyled"]);
  for (const f of ["report.json", "report.md", "cache.json", "summary.md"]) assert.ok(fs.existsSync(path.join(dir, f)), f);
  assert.deepEqual(validateTriage(cache.triage, read(dir, "report.json")), []);
  assert.deepEqual(w.sessions.filter((s) => s.kind === "triage").length, 1);
  assert.deepEqual(wtCalls(w).slice(0, 2), ["new cleanup-round-0 --base origin/cleanup --detach", "rm cleanup-round-0"]);
});

test("a rerun of a round skips the jobs and items its cache holds and retries an item that errored before its PR", async () => {
  const w = world();
  await runCleanup({ repo: w.repo, round: "round-1" }, w.io);
  const dir = path.join(rounds(w.repo), "round-1");
  const cache = cached(dir);
  cache.items["seed-alert-dialog-unstyled"].outcome = "error";
  delete cache.items["seed-alert-dialog-unstyled"].pr;
  fs.writeFileSync(path.join(dir, "cache.json"), JSON.stringify(cache));
  w.sessions.length = 0;
  w.calls.length = 0;
  const rerun = await runCleanup({ repo: w.repo, round: "round-1" }, w.io);
  assert.deepEqual(w.sessions.map((s) => s.kind), ["clean", "evaluate"]);
  assert.match(w.sessions[0].prompt, /id: seed-alert-dialog-unstyled/);
  assert.deepEqual(rerun.lines.map((l) => l.outcome), ["merged", "merged"], "the run reports each item's latest line");
  assert.ok(!wtCalls(w).some((c) => c.includes("--detach")), "with the report and triage cached, no checkout is made");
});

test("a rerun skips an item that errored after its PR opened, and honours --items", async () => {
  const w = world();
  await runCleanup({ repo: w.repo, round: "round-1" }, w.io);
  const dir = path.join(rounds(w.repo), "round-1");
  const cache = cached(dir);
  for (const id of Object.keys(cache.items)) cache.items[id].outcome = "error";
  delete cache.items["seed-alert-dialog-unstyled"].pr;
  fs.writeFileSync(path.join(dir, "cache.json"), JSON.stringify(cache));
  w.sessions.length = 0;
  await runCleanup({ repo: w.repo, round: "round-1", only: ["raw-components-screen"] }, w.io);
  assert.equal(w.sessions.length, 0, "raw-components-screen has a PR, and --items leaves out the other");
  await runCleanup({ repo: w.repo, round: "round-1" }, w.io);
  assert.match(w.sessions[0].prompt, /id: seed-alert-dialog-unstyled/);
});

test("a checkout left behind by an earlier run does not stop the round", async () => {
  const w = world();
  fs.mkdirSync(path.join(w.repo, ".claude/worktrees/cleanup-round-1"), { recursive: true });
  await runCleanup({ repo: w.repo, round: "round-1" }, w.io);
  assert.deepEqual(wtCalls(w).slice(0, 2), ["new cleanup-round-1-2 --base origin/cleanup --detach", "rm cleanup-round-1-2"]);
});

test("the triage session is read-only, on the configured model, and asked for the report's own schema", async () => {
  const w = world();
  await runCleanup({ repo: w.repo, round: "round-0" }, w.io);
  const [s] = w.sessions;
  assert.deepEqual([s.model, s.effort, s.tools, s.role], ["opus", "high", ["Read", "Grep", "Glob"], undefined]);
  assert.deepEqual(s.schema, triageSchema(JSON.parse(fs.readFileSync(REPORT_FILE, "utf8"))));
  assert.equal(s.cwd, path.join(w.repo, ".claude/worktrees/cleanup-round-0"));
  assert.match(s.prompt, /report\.md/);
});

test("a triage that fails validation gets one fresh session, told why, then the round stops", async () => {
  let n = 0;
  const w = world({ triage: () => (n++, { items: {} }) });
  await assert.rejects(runCleanup({ repo: w.repo, round: "round-0" }, w.io), /triage is invalid after 2 sessions/);
  assert.equal(n, 2);
  assert.match(w.sessions[1].prompt, /not triaged/);
});

test("--items runs only the ids asked for; the cache keeps the whole plan", async () => {
  const w = world();
  const result = await runCleanup({ repo: w.repo, round: "round-0", only: ["seed-alert-dialog-unstyled"] }, w.io);
  assert.deepEqual(result.lines.map((l) => (l as CleanupLine).item), ["seed-alert-dialog-unstyled"]);
  assert.equal(cached(result.roundDir).plan?.length, 2);
});

test("an item that passes: fresh worktree, cleaner, gate, commit, push, PR into cleanup, evaluator, merge, one run line", async () => {
  const w = world();
  await runCleanup({ repo: w.repo, round: "round-1", only: ["raw-components-screen"] }, w.io);
  assert.deepEqual(w.sessions.map((s) => [s.kind, s.role ?? null, s.model, s.effort]), [
    ["triage", null, "opus", "high"],
    ["clean", "cleanup", "opus", "high"],
    ["evaluate", "verify", "fable", "high"],
  ]);
  const wt = path.join(w.repo, ".claude/worktrees/cleanup-raw-components-screen");
  assert.ok(wtCalls(w).includes("new cleanup-raw-components-screen --base origin/cleanup"));
  assert.deepEqual([w.calls.find((c) => c.program === "npm")?.cwd, w.calls.find((c) => c.program === "npm")?.env?.CHECK_BASE], [wt, "origin/cleanup"]);
  assert.deepEqual(w.calls.find((c) => c.program === "git" && c.args[0] === "push")?.args, ["push", "-u", "origin", "cleanup-raw-components-screen"]);
  assert.deepEqual(w.calls.find((c) => c.program === "gh" && c.args[1] === "create")?.args.slice(0, 6), ["pr", "create", "--base", "cleanup", "--head", "cleanup-raw-components-screen"]);
  assert.deepEqual(
    w.calls.filter((c) => c.program === "gh").map((c) => c.args.slice(0, 3).join(" ")),
    ["pr create --base", "pr comment https://github.com/o/r/pull/7", "pr checks https://github.com/o/r/pull/7", "pr merge https://github.com/o/r/pull/7"]
  );
  assert.match(w.sessions[2].prompt, /diff --git a\/src\/routes\/findings\.ts/);
  const [line] = readLines(path.join(rounds(w.repo), "runs.jsonl"));
  assert.deepEqual([line.item, line.gate.pass, line.pr, line.evaluate.verdict, line.evaluate.session.costUsd, line.clean.session.costUsd, line.outcome], ["raw-components-screen", true, "https://github.com/o/r/pull/7", "PASS", 1.25, 0.5, "merged"]);
  assert.match(fs.readFileSync(path.join(rounds(w.repo), "round-1/summary.md"), "utf8"), /raw-components-screen/);
});

test("a FAIL with evidence leaves the PR open and becomes an observation; a FAIL with none is not a verdict", async () => {
  const failing = { verdict: "FAIL", summary: "the Save button lost its focus ring", findings: [{ claim: "focus ring gone", evidence: { kind: "command", detail: "E2E e2e/ui-polish.spec.ts: 1 failed" } }], checked: [] };
  const w = world({ verdict: failing });
  await runCleanup({ repo: w.repo, round: "round-1", only: ["raw-components-screen"] }, w.io);
  assert.ok(!w.calls.some((c) => c.program === "gh" && c.args[1] === "merge"));
  const [line] = readLines(path.join(rounds(w.repo), "runs.jsonl"));
  assert.equal(line.outcome, "left-open");
  const [obs] = readLines(ledgerFile(w.repo, "cleanup"));
  assert.deepEqual(
    [obs.source, obs.key, obs.file, obs.what, obs.evidence.kind, obs.ref.pr],
    ["cleanup", "cleanup:round-1:raw-components-screen:1", "src/components/Screen.tsx", "focus ring gone", "command", "https://github.com/o/r/pull/7"]
  );

  const bare = world({ verdict: { verdict: "FAIL", summary: "looks risky", findings: [{ claim: "looks risky", evidence: { kind: "behavior", detail: "  " } }], checked: [] } });
  await runCleanup({ repo: bare.repo, round: "round-1", only: ["raw-components-screen"] }, bare.io);
  const [line2] = readLines(path.join(rounds(bare.repo), "runs.jsonl"));
  assert.deepEqual([line2.evaluate.verdict, line2.outcome], ["INVALID", "evaluate-failed"]);
  assert.ok(!fs.existsSync(ledgerFile(bare.repo, "cleanup")), "a finding with no evidence is not an observation");
});

test("no diff means no PR; a failing gate keeps the worktree and opens nothing", async () => {
  const quiet = world({ status: "", cleanOutcome: "no-change" });
  await runCleanup({ repo: quiet.repo, round: "round-1", only: ["raw-components-screen"] }, quiet.io);
  assert.equal(readLines(path.join(rounds(quiet.repo), "runs.jsonl"))[0].outcome, "no-change");
  assert.ok(!quiet.calls.some((c) => c.program === "gh"));

  const red = world({ gateExit: 1 });
  await runCleanup({ repo: red.repo, round: "round-1", only: ["raw-components-screen"] }, red.io);
  const [line] = readLines(path.join(rounds(red.repo), "runs.jsonl"));
  assert.equal(line.outcome, "gate-failed");
  assert.match(line.gate.tail, /\[tsc\] failed/);
  assert.ok(!red.calls.some((c) => c.program === "gh" || (c.program === "git" && c.args[0] === "push")));
  assert.ok(!wtCalls(red).includes("rm cleanup-raw-components-screen"), "the failing worktree is kept to look at");
});

test("a cleaner session that ends with no answer is not committed: no gate, no PR, the worktree kept", async () => {
  const w = world();
  const session = w.io.session;
  w.io.session = async (s) => (s.kind === "clean" ? answered(null, { exit: 1, costUsd: 0.2, durationMs: 1000, turns: 3, sessionId: "c", subtype: "error_max_turns" }) : session(s));
  await runCleanup({ repo: w.repo, round: "round-1", only: ["raw-components-screen"] }, w.io);
  assert.equal(readLines(path.join(rounds(w.repo), "runs.jsonl"))[0].outcome, "clean-failed");
  assert.ok(!w.calls.some((c) => c.program === "npm" || c.program === "gh"));
  assert.ok(!wtCalls(w).includes("rm cleanup-raw-components-screen"));
});

test("the cleaner's and evaluator's schemas hold the rules the harness checks, so a session fixes a violation in-session", () => {
  assert.equal(CLEANER_SCHEMA.properties.subject.pattern, "^[a-z]+(\\([^)]+\\))?!?: \\S");
  assert.equal(CLEANER_SCHEMA.properties.subject.maxLength, 100);
  assert.deepEqual(VERDICT_SCHEMA.if, { properties: { verdict: { const: "FAIL" } } });
  assert.deepEqual(VERDICT_SCHEMA.then, { properties: { findings: { minItems: 1 } } });
});

test("a rerun of an item gets a fresh worktree and branch name, never the old one", async () => {
  const w = world();
  fs.mkdirSync(path.join(w.repo, ".claude/worktrees/cleanup-raw-components-screen"), { recursive: true });
  await runCleanup({ repo: w.repo, round: "round-2", only: ["raw-components-screen"] }, w.io);
  assert.ok(wtCalls(w).includes("new cleanup-raw-components-screen-2 --base origin/cleanup"));
});

test("the config is read from the store whatever the base, so a base needs no committed config", async () => {
  const w = world();
  await runCleanup({ repo: w.repo, round: "round-0", base: "origin/main" }, w.io);
  assert.ok(!w.calls.some((c) => c.program === "git" && c.args[0] === "show"));
  assert.equal(wtCalls(w)[0], "new cleanup-round-0 --base origin/main --detach");
});

test("the summary counts only real items as waiting on a question, and lists every question", () => {
  const triage: Triage = {
    items: [
      { id: "a", verdict: "real", reason: "r", plan: "p", question: "which logger?" },
      { id: "b", verdict: "real", reason: "r", plan: "p" },
      { id: "c", verdict: "pedantic", reason: "r", question: "keep it?" },
    ],
  };
  const summary = cleanupSummary({ round: "round-1" }, { triage, items: {} });
  assert.match(summary, /triage: 2 real \(1 waiting on a question\), 1 pedantic/);
  assert.match(summary, /- `a`: which logger\?\n- `c`: keep it\?/);
});

test("a refused merge is recorded as merge-failed with gh's message", async () => {
  const w = world();
  const run = w.io.run;
  w.io.run = async (program, args, opts) => (program === "gh" && args[1] === "merge" ? fail("", "Pull request is not mergeable") : run(program, args, opts));
  await runCleanup({ repo: w.repo, round: "round-1", only: ["raw-components-screen"] }, w.io);
  const [line] = readLines(path.join(rounds(w.repo), "runs.jsonl"));
  assert.deepEqual([line.outcome, line.error, line.merge.ok], ["merge-failed", "Pull request is not mergeable", false]);
});

test("review.modes.cleanup: manual runs no evaluator, and advise comments the verdict but leaves the merge to a person", async () => {
  const manual = world({ more: `"review": { "modes": { "cleanup": "manual" } },` });
  await runCleanup({ repo: manual.repo, round: "round-1", only: ["raw-components-screen"] }, manual.io);
  assert.deepEqual(manual.sessions.map((s) => s.kind), ["triage", "clean"]);
  assert.equal(readLines(path.join(rounds(manual.repo), "runs.jsonl"))[0].outcome, "pr-open");

  const advise = world({ more: `"review": { "modes": { "cleanup": "advise" } },` });
  await runCleanup({ repo: advise.repo, round: "round-1", only: ["raw-components-screen"] }, advise.io);
  const gh = advise.calls.filter((c) => c.program === "gh");
  assert.deepEqual(gh.map((c) => c.args[1]), ["create", "comment"]);
  assert.match(gh[1].args.at(-1)!, /^\*\*Evaluation: PASS\*\*/);
  assert.equal(readLines(path.join(rounds(advise.repo), "runs.jsonl"))[0].outcome, "approved");
});
