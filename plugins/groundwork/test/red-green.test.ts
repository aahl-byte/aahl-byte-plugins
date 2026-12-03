import { execFileSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { runCheck, type CheckReport } from "../lib/gate/check.ts";
import { changedTests, readRun } from "../lib/gate/steps/red-green.ts";
import type { Config } from "../lib/types.ts";
import { linkProject, tmpDir } from "./helpers.ts";

/** Stands in for Jest: imports each test file, runs its `tests`, and prints Jest's default report. */
const RUNNER = `import path from "node:path";
import { pathToFileURL } from "node:url";
let failed = 0;
for (const file of process.argv.slice(2)) {
  let mod;
  try {
    mod = await import(pathToFileURL(path.resolve(file)).href);
  } catch (e) {
    failed++;
    console.error("FAIL " + file + "\\n  \\u25cf Test suite failed to run\\n\\n    " + e.message + "\\n");
    continue;
  }
  const lines = [];
  const details = [];
  for (const [name, fn] of Object.entries(mod.tests)) {
    try {
      fn();
      lines.push("  \\u2713 " + name + " (1 ms)");
    } catch (e) {
      lines.push("  \\u2715 " + name + " (1 ms)");
      details.push("  \\u25cf " + name + "\\n\\n    " + e.message + "\\n");
    }
  }
  if (details.length) failed++;
  console.error((details.length ? "FAIL " : "PASS ") + file + "\\n" + lines.join("\\n") + "\\n\\n" + details.join("\\n"));
}
console.error("Test Suites: " + failed + " failed");
process.exit(failed ? 1 : 0);
`;

/** An assertion library under node_modules, so a test passes only when the base tree can reach the checkout's deps. */
const EXPECT = "export function equal(a, b) { if (a !== b) throw new Error(`expected ${b}, received ${a}`); }\n";

const CFG: Config = { gate: { redGreen: { command: ["node", "run-tests.mjs"] } } };

const git = (repo: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" }).trim();

/** A repo whose main branch has a subtraction where addition belongs, checked out on a feature branch. */
function repoWithBug(): string {
  const repo = tmpDir();
  git(repo, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, ".gitignore"), ".TODO\nnode_modules\n");
  fs.writeFileSync(path.join(repo, "run-tests.mjs"), RUNNER);
  fs.writeFileSync(path.join(repo, "math.mjs"), "export const add = (a, b) => a - b;\n");
  fs.mkdirSync(path.join(repo, "node_modules/expect"), { recursive: true });
  fs.writeFileSync(path.join(repo, "node_modules/expect/package.json"), JSON.stringify({ name: "expect", type: "module", main: "index.js" }));
  fs.writeFileSync(path.join(repo, "node_modules/expect/index.js"), EXPECT);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  git(repo, "checkout", "-q", "-b", "feature");
  linkProject(repo, CFG);
  return repo;
}

const fixAdd = (repo: string) => fs.writeFileSync(path.join(repo, "math.mjs"), "export const add = (a, b) => a + b;\n");

function writeTest(repo: string, file: string, imports: string, tests: Record<string, string>): void {
  const body = Object.entries(tests).map(([name, assertion]) => `  ${JSON.stringify(name)}: () => ${assertion},`);
  fs.writeFileSync(path.join(repo, file), `import { equal } from "expect";\n${imports}\nexport const tests = {\n${body.join("\n")}\n};\n`);
}

const check = (repo: string, tags?: string[]) => runCheck(repo, CFG, { base: "main", baseRef: "main", steps: ["redGreen"], output: "stderr", tags });
const failures = (r: CheckReport) => r.steps[0].failures ?? [];

test("a test that fails on the base and passes with the change proves it, and the base tree is removed after", async () => {
  const repo = repoWithBug();
  fixAdd(repo);
  writeTest(repo, "math.test.mjs", 'import { add } from "./math.mjs";', { "adds two numbers": "equal(add(1, 2), 3)" });

  const r = await check(repo);
  assert.deepEqual(r.steps[0].failures, undefined);
  assert.equal(r.ok, true);
  assert.equal(git(repo, "worktree", "list").split("\n").length, 1, "only the checkout's own worktree is left");
  assert.ok(fs.existsSync(path.join(repo, "node_modules/expect/index.js")), "removing the base tree leaves the linked node_modules alone");
});

test("a test that passes without the change fails the step, naming the file, the test and the fix", async () => {
  const repo = repoWithBug();
  fixAdd(repo);
  writeTest(repo, "math.test.mjs", 'import { add } from "./math.mjs";', { "adds zero": "equal(add(0, 0), 0)" });

  const [f, ...more] = failures(await check(repo));
  assert.deepEqual(more, []);
  assert.deepEqual([f.rule, f.file, f.message], ["redGreen", "math.test.mjs", "passes without the change (adds zero)"]);
  assert.match(f.fix, /passes without the change, so it proves nothing; assert the behavior the change adds/);
});

test("a test that fails with the change fails the step with the runner's output", async () => {
  const repo = repoWithBug();
  fixAdd(repo);
  writeTest(repo, "math.test.mjs", 'import { add } from "./math.mjs";', { "adds wrongly": "equal(add(1, 2), 4)" });

  const [f, ...more] = failures(await check(repo));
  assert.deepEqual(more, []);
  assert.equal(f.file, "math.test.mjs");
  assert.match(f.message, /^fails with the change:\nadds wrongly:[\s\S]*expected 4, received 3/);
});

test("a test of a module or an export the change adds counts its base failure on the missing code as red", async () => {
  const repo = repoWithBug();
  fs.mkdirSync(path.join(repo, "lib"));
  fs.writeFileSync(path.join(repo, "lib/doors.mjs"), "export const doors = () => 2;\n");
  writeTest(repo, "lib/doors.test.mjs", 'import { doors } from "./doors.mjs";', { counts: "equal(doors(), 2)" });
  fs.writeFileSync(path.join(repo, "math.mjs"), "export const add = (a, b) => a - b;\nexport const half = (n) => n / 2;\n");
  writeTest(repo, "half.test.mjs", 'import { half } from "./math.mjs";', { halves: "equal(half(4), 2)" });
  writeTest(repo, "compiled.test.mjs", 'import * as math from "./math.mjs";', { halves: "equal((0, math.half)(4), 2)" });
  assert.deepEqual(failures(await check(repo)), []);
});

test("a test that fails on the base only because a module or an export the change did not add is missing proves nothing", async () => {
  const repo = repoWithBug();
  fs.writeFileSync(path.join(repo, "math.mjs"), "export const add = (a, b) => a - b;\nexport const half = (n) => n / 2;\n");
  writeTest(repo, "gone.test.mjs", 'import { gone } from "./gone.mjs";', { gone: "equal(gone, 1)" });
  writeTest(repo, "triple.test.mjs", 'import { triple } from "./math.mjs";', { triples: "equal(triple(1), 3)" });

  const r = await check(repo);
  const onBase = failures(r).filter((f) => f.message.startsWith("fails without the change only because an import does not resolve"));
  assert.deepEqual(onBase.map((f) => f.file), ["gone.test.mjs", "triple.test.mjs"]);
  assert.match(onBase[0].message, /Cannot find module/);
  assert.match(onBase[1].message, /does not provide an export named 'triple'/);
  assert.match(onBase[0].fix, /test the new behavior through an existing entry point, or add a separate assertion/);
});

test("a change tagged for exemption skips redGreen without running a test", async () => {
  const repo = repoWithBug();
  writeTest(repo, "math.test.mjs", 'import { add } from "./math.mjs";', { "adds zero": "equal(add(0, 0), 0)" });
  const cfg: Config = { ...CFG, gate: { ...CFG.gate, exempt: { refactor: ["redGreen"] } } };

  const r = await runCheck(repo, cfg, { base: "main", baseRef: "main", steps: ["redGreen"], tags: ["refactor"] });
  assert.deepEqual(r.steps, [{ step: "redGreen", ok: true, ms: 0, skipped: "exempt: refactor" }]);
  assert.equal((await check(repo, ["feature"])).ok, false);
});

test("unit test files count by default and e2e specs never do", () => {
  const repo = tmpDir();
  const files = ["a.test.ts", "lib/b.test.tsx", "lib/c.ts", "e2e/d.test.ts", "__tests__/e2e/e.spec.ts", "scripts/walk.spec.ts", "specs/f.test.ts"];
  for (const f of files) fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }), fs.writeFileSync(path.join(repo, f), "");
  assert.deepEqual(changedTests(repo, { e2e: { specDir: "specs" } }, files), ["a.test.ts", "lib/b.test.tsx"]);
  assert.deepEqual(changedTests(repo, { gate: { redGreen: { tests: ["**/*.spec.ts"] } } }, files), ["scripts/walk.spec.ts"]);
});

test("Jest's report gives each file its result, skipping console output and the closing summary", () => {
  const jest = [
    "PASS lib/a.test.ts",
    "  ● Console",
    "",
    "    console.log",
    "      Cannot find module 'noise'",
    "",
    "FAIL lib/b.test.ts (1.2 s)",
    "  calc",
    "    ✓ keeps (2 ms)",
    "    ✕ adds (3 ms)",
    "",
    "  ● calc › adds",
    "",
    "    TypeError: (0 , _calc.add) is not a function",
    "",
    "Summary of all failing tests",
    "FAIL lib/b.test.ts",
    "  ● calc › other",
    "Test Suites: 1 failed, 1 passed, 2 total",
  ].join("\n");
  const runs = readRun(jest, ["lib/a.test.ts", "lib/b.test.ts", "lib/c.test.ts"]);
  assert.deepEqual(runs.get("lib/a.test.ts"), { status: "pass", failures: [], passed: [] });
  assert.deepEqual(runs.get("lib/b.test.ts"), { status: "fail", failures: [{ test: "calc › adds", lines: ["", "    TypeError: (0 , _calc.add) is not a function", ""] }], passed: ["keeps"] });
  assert.equal(runs.get("lib/c.test.ts")!.status, "unreported");
});

test("Vitest's report gives each file its result and each failure under its FAIL heading", () => {
  const vitest = [
    " ✓ src/a.test.ts (2 tests) 3ms",
    " ❯ src/b.test.ts (0 test)",
    " ❯ src/c.test.ts (2 tests | 1 failed) 5ms",
    "   × sums 2ms",
    "",
    "⎯⎯⎯⎯⎯⎯ Failed Suites 1 ⎯⎯⎯⎯⎯⎯⎯",
    "",
    " FAIL  src/b.test.ts [ src/b.test.ts ]",
    'Error: Failed to resolve import "./new" from "src/b.test.ts". Does the file exist?',
    "⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯",
    "",
    " FAIL  src/c.test.ts > math > sums",
    "AssertionError: expected 1 to be 2",
    "⎯⎯⎯[1/1]⎯",
    " Test Files  2 failed | 1 passed (3)",
  ].join("\n");
  const runs = readRun(vitest, ["src/a.test.ts", "src/b.test.ts", "src/c.test.ts"]);
  assert.equal(runs.get("src/a.test.ts")!.status, "pass");
  assert.deepEqual(runs.get("src/b.test.ts")!.failures, [{ test: undefined, lines: ['Error: Failed to resolve import "./new" from "src/b.test.ts". Does the file exist?'] }]);
  assert.deepEqual(runs.get("src/c.test.ts")!.failures, [{ test: "math > sums", lines: ["AssertionError: expected 1 to be 2"] }]);
});

test("the tests run without the agent variables, under which Jest 30 prints no PASS lines", async () => {
  const repo = repoWithBug();
  const runner = path.join(repo, "run-tests.mjs");
  // Stands in for Jest 30's agent reporter: no per-file lines while an agent variable is set.
  fs.writeFileSync(runner, `if (process.env.AI_AGENT || process.env.CLAUDECODE) process.exit(0);\n${fs.readFileSync(runner, "utf8")}`);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "agent-aware runner");
  fixAdd(repo);
  writeTest(repo, "math.test.mjs", 'import { add } from "./math.mjs";', { "adds two numbers": "equal(add(1, 2), 3)" });
  const saved = [process.env.AI_AGENT, process.env.CLAUDECODE];
  process.env.AI_AGENT = "1";
  process.env.CLAUDECODE = "1";
  try {
    assert.equal((await check(repo)).ok, true);
  } finally {
    [process.env.AI_AGENT, process.env.CLAUDECODE] = saved;
    if (saved[0] === undefined) delete process.env.AI_AGENT;
    if (saved[1] === undefined) delete process.env.CLAUDECODE;
  }
});

test("with redBase, each test changed since that commit must fail on it, so a rework's test must fail on the head QA rejected", async () => {
  const repo = repoWithBug();
  fixAdd(repo);
  writeTest(repo, "math.test.mjs", 'import { add } from "./math.mjs";', { "adds two numbers": "equal(add(1, 2), 3)" });
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "the head QA rejected");
  const rejected = git(repo, "rev-parse", "HEAD");
  // The rework adds a test that already passes on the rejected head, so it proves nothing about the rework.
  writeTest(repo, "rework.test.mjs", 'import { add } from "./math.mjs";', { "adds zero": "equal(add(2, 0), 2)" });

  const fromMergeBase = await check(repo);
  assert.equal(fromMergeBase.ok, false, "on the merge base, add subtracts, but 2 - 0 is 2, so even there the test passes");
  writeTest(repo, "rework.test.mjs", 'import { add } from "./math.mjs";', { "adds negatives": "equal(add(-1, -2), -3)" });
  assert.equal((await check(repo)).ok, true, "on the merge base the new test fails, so it counts as red there");

  const r = await runCheck(repo, CFG, { base: "main", baseRef: "main", redBase: rejected, steps: ["redGreen"], output: "stderr" });
  assert.deepEqual(failures(r).map((f) => [f.file, f.message.split(" (")[0]]), [["rework.test.mjs", "passes without the change"]], "on the rejected head it passes, and math.test.mjs, unchanged since, is not judged");
});
