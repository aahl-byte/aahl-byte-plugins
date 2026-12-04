import { execFileSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { runCheck, type CheckReport } from "../lib/gate/check.ts";
import { storePath } from "../lib/store.ts";
import type { Config } from "../lib/types.ts";
import { linkProject, tmpDir } from "./helpers.ts";

const git = (repo: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" }).trim();

const SPEC = ["test('lists', async () => {", "  await go('/a');", "});", "", "test('filters', async () => {", "  await go('/b');", "});", ""].join("\n");

/** A repo whose main branch has e2e/a.spec.ts with two tests, checked out on a feature branch. */
function repo(cfg: Config): string {
  const r = tmpDir();
  git(r, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(r, ".gitignore"), ".TODO\n");
  fs.mkdirSync(path.join(r, "e2e"));
  fs.writeFileSync(path.join(r, "e2e/a.spec.ts"), SPEC);
  git(r, "add", "-A");
  git(r, "commit", "-q", "-m", "init");
  git(r, "checkout", "-q", "-b", "feature");
  linkProject(r, cfg);
  return r;
}

/** Records an e2e run at HEAD whose timeline holds these test spans and their steps. */
function runAtHead(r: string, spans: object[]): void {
  const runDir = storePath(r, "timings", "runs", "e2e-1");
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, "timeline.jsonl"), spans.map((s) => JSON.stringify(s)).join("\n") + "\n");
  const record = { ts: "2026-12-02T08:00:00Z", suite: "e2e", branch: "feature", commit: git(r, "rev-parse", "--short", "HEAD"), checkout: r, wallMs: 1, budgetMs: 1, exit: 0, tests: 3, failures: 0, slowest: [], runDir, timedTests: 3 };
  fs.appendFileSync(storePath(r, "timings", "e2e.jsonl"), JSON.stringify(record) + "\n");
}

const span = (name: string, file: string, line: number, ms: number, id = name) => ({ name, cat: "test", start: 0, end: ms, id, file, project: "phone", attrs: { line } });
const check = (r: string, cfg: Config) => runCheck(r, cfg, { base: "main", baseRef: "main", steps: ["testTime"], output: "stderr" });
const failures = (rep: CheckReport) => rep.steps[0].failures ?? [];
const CFG: Config = { commands: { e2e: ["true"] }, tests: { changeBudgetSec: 10, suites: { e2e: { junit: "out/e2e.xml" } } } };

test("a change pays for the tests it adds and the tests whose bodies it edits, and over its allowance names the costliest with the fast-tests step", async () => {
  const r = repo(CFG);
  fs.writeFileSync(path.join(r, "e2e/a.spec.ts"), SPEC.replace("go('/b')", "go('/b?x=1')"));
  fs.writeFileSync(path.join(r, "e2e/b.spec.ts"), "test('new', async () => {});\n");
  git(r, "add", "-A");
  git(r, "commit", "-q", "-m", "change");
  runAtHead(r, [
    span("lists", "e2e/a.spec.ts", 1, 50_000),
    span("filters", "e2e/a.spec.ts", 5, 6_000),
    { name: "Navigate to \"/b?x=1\"", cat: "step", kind: "pw:api", start: 0, end: 4_000, parent: "filters" },
    span("new", "e2e/b.spec.ts", 1, 5_000),
  ]);
  const [f, ...more] = failures(await check(r, CFG));
  assert.deepEqual(more, []);
  assert.match(f.message, /^the change's own 2 test runs took 11\.0s of slot time at [0-9a-f]+, over its 10s allowance; the costliest:/);
  assert.match(f.message, /6\.0s {2}filters \(e2e\/a\.spec\.ts:5 \[phone\]\)\n\s+fast-tests: 4\. A cheap browser test: 67% is page loads/);
  assert.match(f.message, /5\.0s {2}new \(e2e\/b\.spec\.ts:1 \[phone\]\)\n\s+fast-tests: 1\. The cheapest layer that proves it/);
  assert.doesNotMatch(f.message, /lists/, "an untouched test in a changed file costs the change nothing");

  const roomy = { ...CFG, tests: { ...CFG.tests, changeBudgetSec: 20 } };
  linkProject(r, roomy);
  assert.deepEqual(failures(await check(r, roomy)), []);
});

test("a comment block added directly above a test is billed to that test, not to the test above it", async () => {
  const r = repo(CFG);
  fs.writeFileSync(path.join(r, "e2e/a.spec.ts"), SPEC.replace("test('filters'", "/**\n * Verifies: the filter narrows the list.\n */\ntest('filters'"));
  git(r, "add", "-A");
  git(r, "commit", "-q", "-m", "change");
  runAtHead(r, [span("lists", "e2e/a.spec.ts", 1, 50_000), span("filters", "e2e/a.spec.ts", 8, 6_000)]);
  assert.deepEqual(failures(await check(r, CFG)), []);

  const tight = { ...CFG, tests: { ...CFG.tests, changeBudgetSec: 5 } };
  linkProject(r, tight);
  const [f] = failures(await check(r, tight));
  assert.match(f.message, /^the change's own 1 test runs took 6\.0s/);
  assert.match(f.message, /filters \(e2e\/a\.spec\.ts:8/);
  assert.doesNotMatch(f.message, /lists/);
});

test("a changed test no run can time is unmeasured, not passed, and with no allowance the step skips", async () => {
  const r = repo(CFG);
  fs.writeFileSync(path.join(r, "e2e/b.spec.ts"), "test('new', async () => {});\n");
  const [dirty] = failures(await check(r, CFG));
  assert.match(dirty.message, /^unmeasured: e2e\/b\.spec\.ts changed since the last commit, and the e2e suite has no command to time single files/);
  git(r, "add", "-A");
  git(r, "commit", "-q", "-m", "b");
  const [f] = failures(await check(r, CFG));
  assert.match(f.message, /^unmeasured: no e2e run at [0-9a-f]+ timed e2e\/b\.spec\.ts/);
  assert.equal(f.fix, "set tests.suites.e2e.files to the command that runs only the test files appended to it, or run groundwork tests run e2e at this commit");

  const off: Config = { ...CFG, tests: { suites: CFG.tests!.suites } };
  linkProject(r, off);
  assert.deepEqual((await check(r, off)).steps[0].skipped, "no tests.changeBudgetSec");
});

test("a changed unit test is timed by running only it through the unit suite's command, with no e2e run needed", async () => {
  // The runner writes a JUnit report and one test span per file it is given, 12s each.
  const runner = [process.execPath, "-e", `const fs=require("fs");const files=process.argv.slice(1);fs.mkdirSync("out",{recursive:true});fs.writeFileSync("out/unit.xml","<testsuites>"+files.map(f=>'<testcase name="t" file="'+f+'"/>').join("")+"</testsuites>");for(const f of files)fs.appendFileSync(process.env.GROUNDWORK_TIMELINE,JSON.stringify({name:"maps",cat:"test",start:0,end:12000,file:f})+"\\n");`];
  const cfg: Config = { commands: { test: runner, e2e: ["true"] }, tests: { changeBudgetSec: 10, suites: { test: { junit: "out/unit.xml" }, e2e: { junit: "out/e2e.xml" } } } };
  const r = repo(cfg);
  fs.mkdirSync(path.join(r, "lib"));
  fs.writeFileSync(path.join(r, "lib/map.test.ts"), "test('maps', () => {});\n");
  const [f] = failures(await check(r, cfg));
  assert.match(f.message, /^the change's own 1 test runs took 12\.0s of slot time/);
  assert.match(f.message, /maps \(lib\/map\.test\.ts\)/);
});

test("a file no test ran in costs nothing: a helper the unit runner's config leaves out, and a spec a passing run skipped", async () => {
  // The e2e runner times a.spec.ts and reports skip.spec.ts's only test as skipped.
  const e2e = [process.execPath, "-e", `const fs=require("fs");fs.mkdirSync("out",{recursive:true});fs.writeFileSync("out/e2e.xml",'<testsuites><testcase name="t" file="e2e/a.spec.ts"/><testcase name="s" file="e2e/skip.spec.ts"><skipped/></testcase></testsuites>');fs.appendFileSync(process.env.GROUNDWORK_TIMELINE,JSON.stringify({name:"t",cat:"test",start:0,end:1000,file:"e2e/a.spec.ts"})+"\\n");`];
  const cfg: Config = { commands: { e2e: ["true"], test: ["true"] }, tests: { changeBudgetSec: 10, suites: { e2e: { junit: "out/e2e.xml", files: e2e }, test: { junit: "out/unit.xml" } } } };
  const r = repo(cfg);
  fs.writeFileSync(path.join(r, "package.json"), JSON.stringify({ devDependencies: { jest: "29" }, scripts: { test: "jest" } }));
  fs.writeFileSync(path.join(r, "jest.config.js"), "module.exports = { testMatch: ['**/*.test.ts'] };\n");
  fs.mkdirSync(path.join(r, "__tests__/db"), { recursive: true });
  fs.writeFileSync(path.join(r, "__tests__/db/probe-env.ts"), "export const probe = 1;\n");
  fs.writeFileSync(path.join(r, "e2e/skip.spec.ts"), "test.skip('s', async () => {});\n");
  fs.appendFileSync(path.join(r, "e2e/a.spec.ts"), "test('new', async () => {});\n");
  const rep = await check(r, cfg);
  assert.deepEqual([rep.steps[0].ok, rep.steps[0].skipped, failures(rep)], [true, undefined, []], JSON.stringify(rep.steps[0]));
});

test("testTime reuses the e2e step's run of the changed specs on the same tree instead of running them again", async () => {
  const log = path.join(tmpDir(), "runs.log");
  const e2e = [process.execPath, "-e", `const fs=require("fs");fs.appendFileSync(${JSON.stringify(log)},"run\\n");const files=process.argv.slice(1);fs.mkdirSync("out",{recursive:true});fs.writeFileSync("out/e2e.xml","<testsuites>"+files.map(f=>'<testcase name="t" file="'+f+'"/>').join("")+"</testsuites>");for(const f of files)fs.appendFileSync(process.env.GROUNDWORK_TIMELINE,JSON.stringify({name:"lists",cat:"test",start:0,end:1000,file:f,attrs:{line:1}})+"\\n");`];
  const cfg: Config = { commands: { e2e: ["true"] }, tests: { changeBudgetSec: 10, suites: { e2e: { junit: "out/e2e.xml", files: e2e } } } };
  const r = repo(cfg);
  fs.appendFileSync(path.join(r, ".gitignore"), "out/\n");
  fs.appendFileSync(path.join(r, "e2e/a.spec.ts"), "test('new', async () => {});\n");
  const rep = await runCheck(r, cfg, { base: "main", baseRef: "main", steps: ["e2e", "testTime"], output: "stderr" });
  assert.deepEqual(rep.steps.map((s) => [s.step, s.ok]), [["e2e", true], ["testTime", true]], JSON.stringify(rep.steps));
  assert.equal(fs.readFileSync(log, "utf8").trim().split("\n").length, 1, "one run of the spec serves both steps");
});
