import { execFileSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { runHarness, realIo } from "../lib/harness/run.ts";
import { harness } from "../rh/optimize.rh.ts";
import { judge } from "../jobs/optimize/measure.ts";
import { candidates, flakesIn } from "../jobs/optimize/candidates.ts";
import { checkChange } from "../jobs/optimize/checks.ts";
import type { Config, Io, SessionSpec } from "../lib/types.ts";
import type { ChangeAnswer, OptimizeReport, Run } from "../lib/optimize/types.ts";
import { answered, linkProject, tmpDir } from "./helpers.ts";

const git = (repo: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" }).trim();
const run = (wallMs: number, green = true, extra: Partial<Run> = {}): Run => ({ sha: "s", wallMs, green, failed: [], flaky: [], ...extra });

test("a speed change is kept on a saving beyond the noise in most pairs; a timeouts change only needs to be green and no slower", () => {
  assert.equal(judge([run(100_000), run(102_000), run(101_000)], [run(80_000), run(81_000), run(79_000)], "speed").keep, true);
  assert.match(judge([run(100_000), run(130_000), run(101_000)], [run(95_000), run(96_000), run(97_000)], "speed").why, /within the noise of 15s/);
  assert.match(judge([run(100_000)], [run(80_000, false)], "speed").why, /red in 1 of 1 candidate runs/);
  assert.equal(judge([run(100_000), run(100_500)], [run(100_400), run(100_600)], "timeouts").keep, true);
});

test("flaky tests are tallied across runs, and a backlog file's items come after them and before profile findings", () => {
  const runs = [run(1, false, { failed: [{ suite: "e2e", test: "saves", file: "e2e/a.spec.ts", message: "timed out" }] }), run(1), run(1, true, { flaky: [{ suite: "e2e", test: "saves", file: "e2e/a.spec.ts" }] })];
  const flakes = flakesIn(runs);
  assert.deepEqual(flakes, [{ suite: "e2e", test: "saves", file: "e2e/a.spec.ts", failure: "timed out", count: 2, runs: 3 }]);
  const backlog = path.join(tmpDir(), "backlog.md");
  fs.writeFileSync(backlog, "# Backlog\n\n- Navigate inside the loaded app\n  for screen tests.\n2. Retune workers\n");
  const list = candidates({ wt: tmpDir(), baselineShort: "x", suites: [], flakes, backlog });
  assert.deepEqual(list.map((c) => [c.source, c.text.split("\n")[0]]), [
    ["flakes", "Make these flaky tests pass every time, by fixing the race or the shared state behind each, never by retrying, skipping or raising a timeout:"],
    ["backlog", "Navigate inside the loaded app for screen tests."],
    ["backlog", "Retune workers"],
  ]);
});

/** A repo whose one suite runs each test file under test/, waiting the milliseconds it exports, and writes JUnit. */
function suiteRepo(): { repo: string; cfg: Config } {
  const repo = tmpDir();
  git(repo, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, ".gitignore"), ".TODO\nout/\n.claude/\n");
  fs.mkdirSync(path.join(repo, "src"));
  fs.mkdirSync(path.join(repo, "test"));
  fs.writeFileSync(path.join(repo, "src/add.mjs"), "export const add = (a, b) => a + b;\n");
  // A saving of seconds, so the keep rule sees it through a loaded machine's noise.
  fs.writeFileSync(path.join(repo, "test/add.test.mjs"), "export const ms = 2000;\nexport const title = 'adds';\n");
  fs.writeFileSync(
    path.join(repo, "run-tests.mjs"),
    `import fs from "node:fs";
const cases = [];
for (const f of fs.readdirSync("test")) {
  const t = await import("./test/" + f + "?" + Date.now());
  const start = Date.now();
  await new Promise((r) => setTimeout(r, t.ms));
  cases.push('<testcase classname="' + f + '" name="' + t.title + '" time="' + (Date.now() - start) / 1000 + '"/>');
}
fs.mkdirSync("out", { recursive: true });
fs.writeFileSync("out/junit.xml", "<testsuites>" + cases.join("") + "</testsuites>");
if (process.env.GROUNDWORK_TIMELINE) fs.appendFileSync(process.env.GROUNDWORK_TIMELINE, JSON.stringify({ name: "adds", cat: "test", start: 0, end: 1 }) + "\\n");
`,
  );
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  const cfg: Config = {
    commands: { test: [process.execPath, "run-tests.mjs"] },
    tests: { suites: { test: { junit: "out/junit.xml" } } },
    gate: { base: "main", steps: ["rules"] },
  };
  linkProject(repo, cfg);
  return { repo, cfg };
}

test("checks refuse a change that reaches app code, and one that asserts less without a proof", async () => {
  const { repo, cfg } = suiteRepo();
  fs.writeFileSync(path.join(repo, "src/add.mjs"), "export const add = (a, b) => a + b + 0;\n");
  fs.writeFileSync(path.join(repo, "test/sum.test.mjs"), "expect(add(1, 2)).toBe(3);\nexpect(add(0, 0)).toBe(0);\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "a");
  fs.writeFileSync(path.join(repo, "test/sum.test.mjs"), "expect(add(1, 2)).toBe(3);\n");
  git(repo, "commit", "-qam", "b");
  const answer: ChangeAnswer = { outcome: "changed", kind: "speed", subject: "test: x", summary: "", tests: [] };
  const io = realIo();
  const app = await checkChange({ io, cfg }, { wt: repo, sha: git(repo, "rev-parse", "HEAD~1"), answer });
  assert.match(app.problems.join("\n"), /touches app code, which belongs in a proposal: src\/add\.mjs/);
  const less = await checkChange({ io, cfg }, { wt: repo, sha: git(repo, "rev-parse", "HEAD"), answer });
  assert.deepEqual(less.problems, ["test/sum.test.mjs asserts less (2 to 1) with no mutation proof in the answer"]);
});

test("a round keeps a measured saving, drops a change that makes the suite slower, files a proposal, and writes the report", async () => {
  const { repo } = suiteRepo();
  const backlog = path.join(tmpDir(), "backlog.md");
  fs.writeFileSync(backlog, "- make it faster\n- make it slower\n- stub the server\n");
  const sessions: SessionSpec[] = [];
  const answer = (over: Partial<ChangeAnswer>): ChangeAnswer => ({ outcome: "changed", kind: "speed", subject: "test: wait less", summary: "waits less", tests: [], ...over });
  const io: Io = {
    ...realIo(),
    log: () => {},
    session: async (s) => {
      sessions.push(s);
      if (s.kind === "audit") return answered({ verdict: "sound", findings: [], checked: ["test/add.test.mjs"] });
      if (s.kind === "proposal") return answered(answer({ outcome: "nothing", summary: "not here" }));
      if (s.prompt.includes("make it faster")) fs.writeFileSync(path.join(s.cwd, "test/add.test.mjs"), "export const ms = 0;\nexport const title = 'adds';\n");
      if (s.prompt.includes("make it slower")) fs.writeFileSync(path.join(s.cwd, "test/add.test.mjs"), "export const ms = 1500;\nexport const title = 'adds slowly';\n");
      if (s.prompt.includes("stub the server")) return answered(answer({ outcome: "proposal", proposal: { summary: "stub the API", files: ["src/api.mjs"], estimateSec: 3 } }));
      return answered(answer({}));
    },
  };
  const r = await runHarness(harness, { repo, base: "main", args: ["test"], flags: { backlog, pairs: "2", branch: "optimize-t" } }, io);
  const report = JSON.parse(fs.readFileSync(path.join(r.roundDir, "report.json"), "utf8")) as OptimizeReport;
  assert.equal(report.outcome, "improved");
  assert.deepEqual(report.changes.map((c) => [c.subject, c.auditorVerdict, c.rounds]), [["test: wait less", "sound", 1]]);
  assert.ok(report.changes[0].savedMs > 1000, `saved ${report.changes[0].savedMs}`);
  // The toy suite's profile may add findings of its own, about the machine; only the backlog's items are scripted.
  assert.deepEqual(report.dropped.filter((d) => d.candidate.source === "backlog").map((d) => [d.candidate.text, d.reason.split(":")[0]]), [["make it slower", "measured"]]);
  assert.deepEqual(report.proposals.map((p) => [p.summary, p.savedMs]), [["stub the API", null]]);
  assert.match(fs.readFileSync(path.join(r.roundDir, "report.md"), "utf8"), /^# Test optimizer: test on optimize-t/);
  assert.equal(git(path.join(repo, ".claude/worktrees/optimize-t"), "log", "--format=%s", "main..HEAD"), "test: wait less");
});
