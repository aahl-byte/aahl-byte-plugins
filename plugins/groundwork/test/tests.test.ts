import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ensureBuild, fingerprint, linkOut, moveDir } from "../lib/tests/build.ts";
import { dotenv, lease, verifyLease } from "../lib/tests/db.ts";
import { addedLines, parseAddedLines } from "../lib/diff.ts";
import { checkGuards } from "../lib/tests/guards.ts";
import { describeProfile, profile } from "../lib/tests/profile.ts";
import { blocks, describe, latestRecords, parseJunit, runSuite, suiteFix, verdict } from "../lib/tests/suites.ts";
import { type Span, readTimeline } from "../lib/tests/timeline.ts";
import type { Config } from "../lib/types.ts";
import { ledgerFile } from "../lib/observe/ledger.ts";
import { runCheck } from "../lib/gate/check.ts";
import { PLUGIN, linkProject, readLines, tmpDir } from "./helpers.ts";

function gitRepo(): string {
  const repo = tmpDir();
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, ".gitignore"), ".TODO\n");
  git("add", ".gitignore");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");
  linkProject(repo);
  return repo;
}

function write(repo: string, rel: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), text);
}

/** A command that writes `xml` to `junit`, then exits with `exit`. */
const suiteCommand = (junit: string, xml: string, exit = 0): string[] => [
  process.execPath,
  "-e",
  `const fs=require("fs");fs.mkdirSync(require("path").dirname(${JSON.stringify(junit)}),{recursive:true});fs.writeFileSync(${JSON.stringify(junit)},${JSON.stringify(xml)});if(process.env.GROUNDWORK_TIMELINE)fs.appendFileSync(process.env.GROUNDWORK_TIMELINE,JSON.stringify({name:"b",cat:"test",start:Date.now()-10,end:Date.now(),worker:"w0",slot:0})+"\\n");process.exit(${exit})`,
];

const XML = `<testsuites>
  <testsuite name="review">
    <testcase classname="review.spec.ts" name="approve all &amp; send" file="e2e/review.spec.ts" time="2.5"/>
    <testcase classname="review.spec.ts" name="loads" time="0.4"></testcase>
    <testcase classname="status.test.ts" name="maps words" time="0.01"><failure message="x">boom</failure></testcase>
  </testsuite>
</testsuites>`;

test("a JUnit report gives each test's name, file, time, and whether it failed or was skipped", () => {
  assert.deepEqual(parseJunit(XML), [
    { name: "review.spec.ts > approve all & send", file: "e2e/review.spec.ts", ms: 2500, failed: false, skipped: false, message: "" },
    { name: "review.spec.ts > loads", file: null, ms: 400, failed: false, skipped: false, message: "" },
    { name: "status.test.ts > maps words", file: null, ms: 10, failed: true, skipped: false, message: "x" },
  ]);
  assert.equal(parseJunit('<testcase name="s" file="e2e/s.spec.ts"><skipped/></testcase>')[0].skipped, true);
});

test("a run is recorded with its wall time and slowest tests; over the soft line passes, and over the hard line, failed or unmeasured does not", async () => {
  const repo = gitRepo();
  const passing = XML.replace(/<failure[^<]*<\/failure>/, "");
  const cfg: Config = {
    commands: { test: suiteCommand("out/junit.xml", passing), e2e: [process.execPath, "-e", ""] },
    tests: { budgetSec: 60, suites: { test: { junit: "out/junit.xml" }, e2e: { junit: "out/e2e.xml" } } },
  };
  const r = await runSuite(repo, cfg, "test");
  assert.equal(verdict(r), "pass");
  assert.equal(r.tests, 3);
  assert.equal(r.slowest[0].name, "review.spec.ts > approve all & send");
  assert.deepEqual(latestRecords(repo, cfg).test, r);

  assert.deepEqual([verdict({ ...r, wallMs: 61_000 }), blocks({ ...r, wallMs: 61_000 })], ["over-soft-budget", false]);
  assert.deepEqual([verdict({ ...r, wallMs: 361_000 }), blocks({ ...r, wallMs: 361_000 })], ["over-hard-budget", true], "the hard line is 360s by default");
  assert.equal(verdict({ ...r, wallMs: 61_000, hardBudgetMs: undefined }), "over-hard-budget", "a record from before the hard line held its suite to its one budget");
  assert.equal(verdict(await runSuite(repo, cfg, "e2e")), "unmeasured");
  assert.equal(verdict(await runSuite(repo, { ...cfg, commands: { test: suiteCommand("out/junit.xml", XML) } }, "test")), "failed");
});

test("a run that fails before any test runs did not run: its setup is named, with the run's last lines", async () => {
  const repo = gitRepo();
  const setupFails = [process.execPath, "-e", "console.log('building'); console.error('Error: DATABASE_URL is required'); process.exit(1)"];
  const cfg: Config = { commands: { e2e: setupFails }, tests: { suites: { e2e: { junit: "out/e2e.xml" } } } };
  const r = await runSuite(repo, cfg, "e2e", undefined, "stderr");
  assert.deepEqual([verdict(r), blocks(r)], ["did-not-run", true]);
  assert.match(describe(r), /the run exited 1 before any test ran, so its setup failed: the build, the server or the database lease; its last lines:\n    building\n    Error: DATABASE_URL is required/);
  assert.equal(suiteFix(r), "fix the e2e run's setup, which stopped it before any test ran; its last lines say where");
  assert.equal(verdict({ ...r, tests: 4, failures: 1 }), "failed", "a run whose tests ran and failed is a failure");
});

test("a run that exits nonzero with no failing test exited: a flaky test its timeline shows is named, else its last lines", async () => {
  const repo = gitRepo();
  const span = (retry: number, status: string) => JSON.stringify({ name: "cal > loads", cat: "test", start: 0, end: 1, file: "e2e/cal.spec.ts", project: "phone", status, attrs: { retry } });
  const flaky = [process.execPath, "-e", `const fs=require("fs");fs.mkdirSync("out",{recursive:true});fs.writeFileSync("out/e2e.xml",'<testsuites><testcase name="loads" file="e2e/cal.spec.ts"/></testsuites>');fs.appendFileSync(process.env.GROUNDWORK_TIMELINE,${JSON.stringify(span(0, "failed") + "\n" + span(1, "passed") + "\n")});process.exit(1)`];
  const cfg: Config = { commands: { e2e: flaky }, tests: { suites: { e2e: { junit: "out/e2e.xml" } } } };
  const r = await runSuite(repo, cfg, "e2e", undefined, "stderr");
  assert.deepEqual([verdict(r), blocks(r), r.flaky], ["exited", true, [{ name: "cal > loads", file: "e2e/cal.spec.ts", project: "phone" }]]);
  assert.match(describe(r), /no test failed, but these failed a try and passed a retry, and the runner fails a run with a flaky test:\n    cal > loads \(e2e\/cal\.spec\.ts\) \[phone\]/);
  assert.equal(suiteFix(r), "make the flaky tests named above pass on their first try: the runner fails a run with a flaky test");
  const plain = { ...r, flaky: [], outputTail: "Error: worker teardown timed out" };
  assert.match(describe(plain), /exited 1 with no failing test in its report; its last lines:\n    Error: worker teardown timed out/);
});

test("the CLI passes a suite over its soft line and records it for the optimizer, and fails one over its hard line", () => {
  const repo = gitRepo();
  const cfg: Config = {
    commands: { test: suiteCommand("out/junit.xml", "<testcase name='a' time='0'/>") },
    tests: { budgetSec: 0, suites: { test: { junit: "out/junit.xml" } } },
    gate: { prePush: ["test"] },
  };
  linkProject(repo, cfg);
  const run = () => spawnSync(process.execPath, [path.join(PLUGIN, "bin/groundwork.mjs"), "tests", "run", "--pre-push"], { cwd: repo, encoding: "utf8" });
  const soft = run();
  assert.equal(soft.status, 0, soft.stderr);
  assert.match(soft.stderr, /test: over-soft-budget, [\d.]+s of 0s soft, 360s hard/);
  assert.match(soft.stderr, /recorded for the suite's optimizer/);
  assert.deepEqual(readLines(ledgerFile(repo, "gate")).map((o) => o.rule), ["tests-soft-budget"]);

  linkProject(repo, { ...cfg, tests: { ...cfg.tests, hardBudgetSec: 0 } });
  const hard = run();
  assert.equal(hard.status, 1);
  assert.match(hard.stderr, /test: over-hard-budget/);
  assert.match(hard.stderr, /slowest:/);
  assert.deepEqual(readLines(ledgerFile(repo, "gate")).map((o) => o.rule), ["tests-soft-budget", "tests-hard-budget"]);
});

test("a heavy suite's wall time leaves out its wait for the lock, and --no-observe records no budget observation", async () => {
  const repo = gitRepo();
  const cfg: Config = {
    commands: { test: suiteCommand("out/junit.xml", "<testcase name='a' time='0'><failure message='expected 2'>at a.test.ts:3</failure></testcase>") },
    tests: { budgetSec: 0, suites: { test: { junit: "out/junit.xml", heavy: true } } },
  };
  linkProject(repo, cfg);
  const [node, cli] = [process.execPath, path.join(PLUGIN, "bin/groundwork.mjs")];
  const holder = spawn(node, [cli, "lock", "heavy", "--", node, "-e", "setTimeout(() => {}, 1500)"], { stdio: "ignore" });
  const released = new Promise((done) => holder.on("exit", done));
  const holders = path.join(process.env.GROUNDWORK_DATA!, "locks/heavy.holders");
  for (let i = 0; i < 100 && !(fs.existsSync(holders) && fs.readdirSync(holders).length); i++) await new Promise((r) => setTimeout(r, 20));
  const r = await runSuite(repo, cfg, "test");
  await released;
  assert.ok((r.lockWaitMs ?? 0) > 1000, `waited ${r.lockWaitMs}`);
  assert.ok(r.wallMs < 1000, `wall ${r.wallMs}`);
  assert.deepEqual(r.failed, [{ name: "a", file: null, message: "expected 2" }]);

  const quiet = spawnSync(node, [cli, "tests", "run", "test", "--no-observe"], { cwd: repo, encoding: "utf8" });
  assert.equal(quiet.status, 1, "the failed test still fails the run");
  assert.equal(fs.existsSync(ledgerFile(repo, "gate")), false);
});

/** Holds the heavy lock exclusively for `ms` in another process; resolves once it holds it, with its exit. */
async function holdHeavy(ms: number): Promise<{ released: Promise<unknown> }> {
  const holder = spawn(process.execPath, [path.join(PLUGIN, "bin/groundwork.mjs"), "lock", "heavy", "--", process.execPath, "-e", `setTimeout(() => {}, ${ms})`], { stdio: "ignore" });
  const released = new Promise((done) => holder.on("exit", done));
  const holders = path.join(process.env.GROUNDWORK_DATA!, "locks/heavy.holders");
  for (let i = 0; i < 100 && !(fs.existsSync(holders) && fs.readdirSync(holders).length); i++) await new Promise((r) => setTimeout(r, 20));
  return { released };
}

/** How long `fn` took, in ms, with its result. */
async function timed<T>(fn: () => Promise<T>): Promise<{ ms: number; result: T }> {
  const started = Date.now();
  const result = await fn();
  return { ms: Date.now() - started, result };
}

test("a light suite's file runs skip the heavy lock while an exclusive holder has it; its full runs and measured runs still wait", async () => {
  const repo = gitRepo();
  const command = suiteCommand("out/junit.xml", "<testcase name='a' time='0'/>");
  const cfg: Config = { commands: { test: command }, tests: { suites: { test: { junit: "out/junit.xml", light: true, files: command } } } };
  linkProject(repo, cfg);

  const whileHeld = async (opts: { files?: string[]; exclusive?: boolean }) => {
    const { released } = await holdHeavy(2000);
    const { ms } = await timed(() => runSuite(repo, cfg, "test", undefined, "stderr", opts));
    await released;
    return ms;
  };
  assert.ok((await whileHeld({ files: ["a.test.ts"] })) < 1000, "a file run takes no lock");
  assert.ok((await whileHeld({})) > 1000, "a full run waits for the holder");
  assert.ok((await whileHeld({ files: ["a.test.ts"], exclusive: true })) > 1000, "a measured file run waits for the holder");
});

test("the gate's testRelated step skips the heavy lock when the unit suite is light, and waits for it otherwise", async () => {
  const repo = gitRepo();
  write(repo, "src/a.ts", "export const a = 1;\n");
  const related = [process.execPath, "-e", "0"];
  const check = (light: boolean) => {
    const cfg: Config = { commands: { testRelated: related }, tests: { suites: { test: { junit: "out/junit.xml", light } } } };
    return runCheck(repo, cfg, { base: "main", baseRef: "main", steps: ["testRelated"], output: "stderr", reuse: false });
  };
  const whileHeld = async (light: boolean) => {
    const { released } = await holdHeavy(2000);
    const { ms, result } = await timed(() => check(light));
    await released;
    assert.equal(result.ok, true, JSON.stringify(result));
    return ms;
  };
  assert.ok((await whileHeld(true)) < 1000, "light: no wait");
  assert.ok((await whileHeld(false)) > 1000, "not light: waits for the holder");
});

test("each guard fails its added line, and a reason comment on the line or above lets it through", () => {
  const repo = gitRepo();
  const cfg: Config = { e2e: { specDir: "e2e" } };
  write(repo, "e2e/review.spec.ts", ["test('a', async () => {", "  await page.waitForTimeout(500);", "});", "// browser: canvas strokes", "test('b', async () => {});"].join("\n"));
  write(repo, "playwright.config.ts", ["workers: 2,", "fullyParallel: false, // serial: one shared mail stub", "trace: 'retain-on-failure',"].join("\n"));
  write(repo, "src/status.test.ts", "it('maps', () => {});");
  const failures = checkGuards(repo, cfg, addedLines(repo, "HEAD"));
  assert.deepEqual(
    failures.map((f) => `${f.guard} ${f.file}:${f.line}`).sort(),
    ["browser-test e2e/review.spec.ts:1", "serial playwright.config.ts:1", "sleep e2e/review.spec.ts:2", "trace playwright.config.ts:3"],
  );
});

test("a focused test always fails, and a skipped one fails unless a skip: reason says what it waits on", () => {
  const repo = gitRepo();
  write(repo, "src/a.test.ts", ["it.only('a', f);", "// skip: waits on the mail stub", "it.skip('b', f);", "test.describe.skip('c', f);", "xit('d', f);", "// skip: nothing excuses focus", "fit('e', f);"].join("\n"));
  const failures = checkGuards(repo, {}, addedLines(repo, "HEAD")).filter((f) => f.guard === "focus" || f.guard === "skip");
  assert.deepEqual(failures.map((f) => `${f.guard} ${f.line}`), ["focus 1", "skip 4", "skip 5", "focus 7"]);
});

test("the browser-test guard sees tests declared through an extended test", () => {
  const repo = gitRepo();
  write(repo, "e2e/groups.spec.ts", ["const groups = test.extend({});", "groups('sends to a group', async () => {});", "groupTest('another', async () => {});", "test.describe('x', () => {});"].join("\n"));
  const failures = checkGuards(repo, { e2e: { specDir: "e2e" } }, addedLines(repo, "HEAD")).filter((f) => f.guard === "browser-test");
  assert.deepEqual(failures.map((f) => f.line), [2, 3]);
});

test("added lines are numbered as in the new file", () => {
  const diff = ["diff --git a/x.ts b/x.ts", "--- a/x.ts", "+++ b/x.ts", "@@ -3,0 +4,2 @@ ctx", "+one", "+two", "@@ -10 +12 @@", "-old", "+new"].join("\n");
  assert.deepEqual(parseAddedLines(diff), [
    { file: "x.ts", line: 4, text: "one" },
    { file: "x.ts", line: 5, text: "two" },
    { file: "x.ts", line: 12, text: "new" },
  ]);
});

test("the build's key covers the env it reads: tests.build.env, git-ignored env files, and the NEXT_PUBLIC_ values it bakes in", () => {
  const repo = gitRepo();
  fs.appendFileSync(path.join(repo, ".gitignore"), ".env.local\n");
  write(repo, "src/a.ts", "export const a = 1;");
  const command = [process.execPath, "-e", `const fs=require("fs");fs.mkdirSync("dist");fs.writeFileSync("dist/out.txt",process.env.NEXT_PUBLIC_RVFIX_URL ?? "")`];
  const build = { command, out: "dist", inputs: ["src"] };
  const built = () => ensureBuild(repo, build);

  const bare = built();
  write(repo, ".env.local", "NEXT_PUBLIC_RVFIX_URL=https://rvfix.example\n");
  const withEnvFile = built();
  assert.equal(withEnvFile.hit, false, "an env file appearing changes the key, though git ignores it");
  assert.notEqual(withEnvFile.fingerprint, bare.fingerprint);
  write(repo, ".env.local", "NEXT_PUBLIC_RVFIX_URL=https://other.example\n");
  assert.equal(built().hit, false, "so does its content changing");
  assert.equal(built().hit, true);

  assert.equal(ensureBuild(repo, { ...build, env: { DATABASE_URL: "postgres://x" } }).hit, false, "tests.build.env is in the key");
  process.env.NEXT_PUBLIC_RVFIX_URL = "https://from-the-shell.example";
  try {
    assert.equal(built().hit, false, "a NEXT_PUBLIC_ value in the process env is in the key");
  } finally {
    delete process.env.NEXT_PUBLIC_RVFIX_URL;
  }
  process.env.UNRELATED_VALUE = "x";
  try {
    assert.equal(built().hit, true, "other process env is not");
  } finally {
    delete process.env.UNRELATED_VALUE;
  }
});

test("the build is made once per fingerprint and linked into every checkout after", () => {
  const repo = gitRepo();
  write(repo, "src/a.ts", "export const a = 1;");
  const command = [process.execPath, "-e", `const fs=require("fs");fs.mkdirSync("dist");fs.writeFileSync("dist/out.txt",String(Date.now()));fs.appendFileSync("builds.log","x")`];
  const build = { command, out: "dist", inputs: ["src"] };

  const first = ensureBuild(repo, build);
  assert.equal(first.hit, false);
  assert.ok(fs.lstatSync(path.join(repo, "dist")).isDirectory(), "out is a real folder");
  assert.ok(fs.lstatSync(path.join(repo, "dist/out.txt")).isSymbolicLink(), "of links to the cached entries");
  const second = ensureBuild(repo, build);
  assert.deepEqual([second.hit, second.dir], [true, first.dir]);
  assert.equal(fs.readFileSync(path.join(repo, "builds.log"), "utf8"), "x");

  write(repo, "src/a.ts", "export const a = 2;");
  assert.notEqual(fingerprint(repo, ["src"], command), first.fingerprint);
  assert.equal(ensureBuild(repo, build).hit, false);
});

test("a build run straight in a linked checkout empties its own links and never the cached build, and each checkout keeps its cache folder", () => {
  const repo = gitRepo();
  write(repo, "src/a.ts", "export const a = 1;");
  const command = [process.execPath, "-e", `const fs=require("fs");fs.mkdirSync("dist/server",{recursive:true});fs.mkdirSync("dist/cache",{recursive:true});fs.writeFileSync("dist/BUILD_ID","1");fs.writeFileSync("dist/server/page.js","p");fs.writeFileSync("dist/cache/w.pack","own")`];
  const build = { command, out: "dist", inputs: ["src"] };
  const { dir } = ensureBuild(repo, build);
  assert.deepEqual(fs.readdirSync(dir).sort(), [".groundwork-build.json", "BUILD_ID", "server"], "the checkout's cache folder is not shared");
  assert.equal(fs.readFileSync(path.join(repo, "dist/cache/w.pack"), "utf8"), "own");

  // What next build does first: delete every entry of distDir but cache, without following links.
  for (const e of fs.readdirSync(path.join(repo, "dist"), { withFileTypes: true })) if (e.name !== "cache") fs.unlinkSync(path.join(repo, "dist", e.name));
  assert.deepEqual(fs.readdirSync(dir).sort(), [".groundwork-build.json", "BUILD_ID", "server"]);
  assert.equal(ensureBuild(repo, build).hit, true);
});

test("a cached build that lost an entry, or never said it was whole, is set aside and built again", () => {
  const repo = gitRepo();
  write(repo, "src/a.ts", "export const a = 1;");
  const command = [process.execPath, "-e", `const fs=require("fs");fs.mkdirSync("dist");fs.writeFileSync("dist/BUILD_ID","1");fs.appendFileSync("builds.log","x")`];
  const build = { command, out: "dist", inputs: ["src"] };
  const { dir } = ensureBuild(repo, build);
  fs.rmSync(path.join(dir, "BUILD_ID"));
  const lines: string[] = [];
  const again = ensureBuild(repo, build, (l) => lines.push(l));
  assert.equal(again.hit, false);
  assert.match(lines[0], /the cached build lost BUILD_ID; moved it to .*\.corrupt-\d{8}T\d{6}Z and building again/);
  assert.ok(fs.existsSync(path.join(dir, "BUILD_ID")));

  fs.rmSync(path.join(dir, ".groundwork-build.json"));
  assert.equal(ensureBuild(repo, build).hit, false, "a build cached before the sentinel existed is not trusted");
  assert.equal(fs.readFileSync(path.join(repo, "builds.log"), "utf8"), "xxx");
});

test("a cached build's links to the building checkout's externals lead to the main checkout's, so a server served from any checkout loads them", () => {
  const repo = gitRepo();
  write(repo, "src/a.ts", "export const a = 1;");
  write(repo, "node_modules/pg/index.js", "module.exports = { name: 'pg from main' };");
  execFileSync("git", ["add", "src"], { cwd: repo });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "src"], { cwd: repo });
  const wt = path.join(tmpDir(), "wt");
  execFileSync("git", ["worktree", "add", "-q", wt], { cwd: repo });
  write(wt, "node_modules/pg/index.js", "module.exports = { name: 'pg from the worktree' };");
  // As next build writes them: a hashed external linked relative to its own checkout, and a link inside the build.
  const command = [
    process.execPath,
    "-e",
    `const fs=require("fs");fs.mkdirSync("dist/node_modules",{recursive:true});fs.symlinkSync("../../node_modules/pg","dist/node_modules/pg-587764f7");fs.writeFileSync("dist/server.js","console.log(require('pg-587764f7').name)");fs.symlinkSync(require("path").resolve("dist/server.js"),"dist/start.js")`,
  ];
  const build = { command, out: "dist", inputs: ["src"] };

  const { dir, hit } = ensureBuild(wt, build);
  assert.equal(hit, false);
  assert.equal(fs.readlinkSync(path.join(dir, "start.js")), "server.js", "a link inside the build becomes relative");
  assert.equal(path.resolve(path.join(dir, "node_modules"), fs.readlinkSync(path.join(dir, "node_modules/pg-587764f7"))), path.join(repo, "node_modules/pg"));
  assert.equal(ensureBuild(repo, build).hit, true);
  for (const checkout of [wt, repo]) {
    assert.equal(execFileSync(process.execPath, ["dist/server.js"], { cwd: checkout, encoding: "utf8" }).trim(), "pg from main");
  }

  fs.rmSync(path.join(repo, "node_modules/pg"), { recursive: true });
  const lines: string[] = [];
  assert.equal(ensureBuild(wt, build, (l) => lines.push(l)).hit, false);
  assert.match(lines[0], /has links that lead nowhere: node_modules\/pg-587764f7/);
  assert.equal(execFileSync(process.execPath, ["dist/server.js"], { cwd: wt, encoding: "utf8" }).trim(), "pg from the worktree", "with no copy in the main checkout, the link keeps the building checkout's");
});

test("relinking a build never leaves a reader of its entries without them", async () => {
  const root = tmpDir();
  const [a, b] = ["a", "b"].map((n) => {
    write(root, `cache/${n}/types/routes.d.ts`, `// ${n}\n`);
    return path.join(root, "cache", n);
  });
  const out = path.join(root, ".next");
  linkOut(out, a, ["cache"]);
  // A reader in its own process, the way typecheck reads .next/types while the e2e step relinks the build.
  const reader = spawn(process.execPath, ["-e", `const fs=require("fs");let missing=0;const end=Date.now()+400;while(Date.now()<end){try{fs.readFileSync(${JSON.stringify(path.join(out, "types/routes.d.ts"))})}catch{missing++}}console.log(missing)`]);
  let said = "";
  reader.stdout.on("data", (d) => (said += d));
  const done = new Promise((r) => reader.on("close", r));
  const end = Date.now() + 300;
  for (let i = 0; Date.now() < end; i++) linkOut(out, i % 2 ? a : b, ["cache"]);
  await done;
  assert.equal(said.trim(), "0");
  assert.deepEqual(fs.readdirSync(out), ["types"], "no swap link is left behind");
});

test("a build moves into a cache on another filesystem by copying it", () => {
  const from = tmpDir();
  write(from, "out/server/page.js", "x");
  fs.symlinkSync("server/page.js", path.join(from, "out/link.js"));
  const to = path.join(tmpDir(), "staged");
  const rename = fs.renameSync;
  fs.renameSync = () => {
    throw Object.assign(new Error("EXDEV: cross-device link not permitted"), { code: "EXDEV" });
  };
  try {
    moveDir(path.join(from, "out"), to);
  } finally {
    fs.renameSync = rename;
  }
  assert.deepEqual([fs.readFileSync(path.join(to, "server/page.js"), "utf8"), fs.readlinkSync(path.join(to, "link.js")), fs.existsSync(path.join(from, "out"))], ["x", "server/page.js", false]);
});

test("a lease maps the pool's JSON into the repo's env names, with the prepare key filled in, and keeps its url, expiry and fields", () => {
  const repo = gitRepo();
  write(repo, "docs/db/1.sql", "select 1;");
  const acquire = [process.execPath, "-e", `console.log(JSON.stringify({identity:"pool-1",url:"postgres://x/{y}",expiresAt:"2026-12-01T06:00:00Z",key:process.argv[1]}))`, "{prepareKey}"];
  const l = lease(repo, { acquire, release: ["true"], env: { WRITE_DATABASE_URI: "{url}", PREPARED: "{key}" }, prepareInputs: ["docs/db"] }, process.pid);
  assert.deepEqual([l.identity, l.url, l.expiresAt, l.fields.key], ["pool-1", "postgres://x/{y}", "2026-12-01T06:00:00Z", fingerprint(repo, ["docs/db"])]);
  assert.equal(l.env.WRITE_DATABASE_URI, "postgres://x/{y}");
  assert.equal(l.env.PREPARED, fingerprint(repo, ["docs/db"]));
  assert.match(dotenv(l), /^WRITE_DATABASE_URI="postgres:\/\/x\/\{y\}"\nPREPARED="[0-9a-f]{16}"\nGROUNDWORK_DB_IDENTITY="pool-1"$/);
});

test("a lease passes its ttl, tag and setup through tests.db.options, and refuses one the config can't pass", () => {
  const repo = gitRepo();
  const acquire = [process.execPath, "-e", `console.log(JSON.stringify({identity:"pool-3",args:process.argv.slice(1).join(" ")}))`, "--"];
  const db = { acquire, release: ["true"], env: { ARGS: "{args}" }, options: { ttl: ["--ttl", "{ttl}"], tag: ["--tag", "{tag}"] } };
  assert.equal(lease(repo, db, process.pid, { ttl: 480, tag: "fixtures" }).env.ARGS, "--ttl 480 --tag fixtures");
  assert.equal(lease(repo, db, process.pid).env.ARGS, "");
  assert.throws(() => lease(repo, db, process.pid, { setup: "/sql" }), /tests\.db\.options\.setup doesn't say how the pool takes it/);
});

test("a lease that names no setup gets the folder tests.db.setup prints for the checkout, and one that names its own keeps it", () => {
  const repo = gitRepo();
  const acquire = [process.execPath, "-e", `console.log(JSON.stringify({identity:"pool-5",args:process.argv.slice(1).join(" ")}))`, "--"];
  const setup = [process.execPath, "-e", "console.log('preparing'); console.log('branch-sql')"];
  const db = { acquire, release: ["true"], env: { ARGS: "{args}" }, options: { setup: ["--sql-dir", "{setup}"] }, setup };
  assert.equal(lease(repo, db, process.pid).env.ARGS, `--sql-dir ${path.join(repo, "branch-sql")}`);
  assert.equal(lease(repo, db, process.pid, { setup: "/own" }).env.ARGS, "--sql-dir /own");
  assert.equal(lease(repo, { ...db, setup: ["true"] }, process.pid).env.ARGS, "", "a setup command that prints nothing adds no setup");
  assert.throws(() => lease(repo, { ...db, setup: [process.execPath, "-e", "console.error('no db-request folder'); process.exit(3)"] }, process.pid), /tests\.db\.setup .* exited 3: no db-request folder/);
});

test("verify runs against a fresh lease's env and the clone is released either way", () => {
  const repo = gitRepo();
  const log = path.join(repo, "released.log");
  const db = {
    acquire: [process.execPath, "-e", `console.log(JSON.stringify({identity:"pool-2",url:"postgres://stale"}))`],
    release: [process.execPath, "-e", `require("fs").appendFileSync(${JSON.stringify(log)}, process.argv[1] + "\\n")`, "{identity}"],
    env: { DATABASE_URL: "{url}" },
  };
  assert.deepEqual(verifyLease(repo, { ...db, verify: [process.execPath, "-e", `process.exit(process.env.DATABASE_URL === "postgres://stale" ? 0 : 1)`] }), { ok: true });
  const stale = verifyLease(repo, { ...db, verify: [process.execPath, "-e", `console.error("missing inspection_finding.decision_note"); process.exit(1)`] });
  assert.equal(stale.ok, false);
  assert.match(stale.ok ? "" : stale.why, /failed on a fresh clone: missing inspection_finding\.decision_note/);
  assert.equal(fs.readFileSync(log, "utf8"), "pool-2\npool-2\n");
});

test("lease db with a command runs it with the clone's env and its url in GROUNDWORK_DB_URL, exits with its code, and releases the clone", () => {
  const repo = gitRepo();
  const log = path.join(repo, "released.log");
  const db = {
    acquire: [process.execPath, "-e", `console.log(JSON.stringify({identity:"pool-4",url:"postgres://clone-4"}))`],
    release: [process.execPath, "-e", `require("fs").appendFileSync(${JSON.stringify(log)}, process.argv[1] + "\\n")`, "{identity}"],
    env: { DATABASE_URL: "{url}" },
  };
  linkProject(repo, { tests: { db } });
  const run = (...args: string[]) => spawnSync(process.execPath, [path.join(PLUGIN, "bin/groundwork.mjs"), "tests", "lease", "db", ...args], { cwd: repo, encoding: "utf8" });
  const r = run("--", process.execPath, "-e", "console.log(process.env.DATABASE_URL, process.env.GROUNDWORK_DB_URL); process.exit(3)");
  assert.deepEqual([r.status, r.stdout.trim()], [3, "postgres://clone-4 postgres://clone-4"]);
  assert.equal(fs.readFileSync(log, "utf8"), "pool-4\n");
  assert.equal(run("--owner-pid", "1", "--", "true").status, 1, "a lease that runs a command owns its clone itself");
});

test("a profile splits the wall time into setup, tests and idle slots, and groups steps by what they are", () => {
  const spans: Span[] = [
    { name: "e2e", cat: "suite", start: 0, end: 10_000 },
    { name: "build", cat: "setup", kind: "build", start: 100, end: 900 },
    { name: "a", cat: "test", start: 1000, end: 3000, worker: "w0", slot: 0, project: "phone", file: "a.spec.ts" },
    { name: "Navigate to \"/review/1\"", cat: "step", kind: "pw:api", start: 1100, end: 1800, parent: "a" },
    { name: "Click getByTestId('x')", cat: "step", kind: "pw:api", start: 1800, end: 1900, parent: "a" },
    { name: "b", cat: "test", start: 3000, end: 4000, worker: "w0", slot: 0, project: "phone", file: "a.spec.ts" },
    { name: "Navigate to \"/home\"", cat: "step", kind: "pw:api", start: 3000, end: 3500, parent: "b" },
    { name: "c", cat: "test", start: 1000, end: 2000, worker: "w1", slot: 1, project: "tablet", file: "b.spec.ts" },
    { name: "d", cat: "test", start: 5000, end: 9000, worker: "w2", slot: 1, project: "tablet", file: "b.spec.ts" },
  ];
  const p = profile(spans);
  assert.equal(p.wallMs, 10_000);
  assert.equal(p.firstTestAtMs, 1000);
  assert.equal(p.tailMs, 1000);
  assert.deepEqual(p.tests, { count: 4, sumMs: 8000, medianMs: 2000, p90Ms: 4000 });
  assert.deepEqual(p.workers, { processes: 3, slots: 2, slotsMeasured: true, firstTestMedianMs: 2000, laterTestMedianMs: 1000 });
  assert.equal(p.idealWallMs, 4000);
  assert.equal(p.idleSlotMs, 2 * 8000 - 8000);
  assert.deepEqual(p.steps.map((g) => [g.name, g.count, g.sumMs]), [["pw:api: Navigate", 2, 1200], ["pw:api: Click", 1, 100]]);
  assert.deepEqual(p.setup.map((g) => g.name), ["build"]);
  assert.deepEqual(p.projects.map((g) => [g.name, g.startMs, g.endMs]), [["phone", 1000, 4000], ["tablet", 1000, 9000]]);
  assert.match(describeProfile("e2e", p), /before the first test  1.0s/);
});

test("nested steps count once, and a runner that names no workers gets its slots from peak concurrency", () => {
  const p = profile([
    { name: "Before Hooks", cat: "step", kind: "hook", start: 0, end: 1000, id: "h" },
    { name: "Fixture \"appUrl\"", cat: "step", kind: "fixture", start: 100, end: 900, id: "f", parent: "h" },
    { name: "a.test.ts", cat: "module", start: 0, end: 500 },
    { name: "b.test.ts", cat: "module", start: 100, end: 600 },
    { name: "c.test.ts", cat: "module", start: 700, end: 800 },
    { name: "x", cat: "test", start: 10, end: 20 },
  ]);
  assert.deepEqual(p.steps.map((g) => [g.name, g.sumMs]), [["fixture: Fixture \"appUrl\"", 800], ["hook: Before Hooks", 200]]);
  assert.deepEqual([p.workers.slots, p.workers.slotsMeasured], [2, false]);
});

test("a profile reports timeouts, CPU samples and the server's share of test time", () => {
  const p = profile([
    { name: "a", cat: "test", id: "a#0", start: 0, end: 4000, status: "passed", attrs: { timeoutMs: 5000 } },
    { name: "b", cat: "test", id: "b#0", start: 0, end: 5000, status: "timedOut", attrs: { timeoutMs: 5000 } },
    { name: "GET /api/inspections/:id", cat: "server", start: 100, end: 300, attrs: { test: "a#0" } },
    { name: "cpu", cat: "sample", start: 0, end: 500, attrs: { cpuBusyPct: 95, cores: 56 } },
    { name: "cpu", cat: "sample", start: 500, end: 1000, attrs: { cpuBusyPct: 45, cores: 56 } },
  ]);
  assert.deepEqual(p.timeouts, { timedOut: 1, near: [{ name: "a", ms: 4000, timeoutMs: 5000 }] });
  assert.deepEqual(p.cpu, { cores: 56, meanBusyPct: 70, peakBusyPct: 95, shareOfRunAbove90Pct: 50 });
  assert.equal(p.server?.serverMsInTests, 200);
  assert.equal(p.server?.shareOfTestTime, 2);
  assert.deepEqual(p.findings.map((f) => f.step), [1, 5]);
  assert.match(p.findings[1].saw, /1 tests timed out and 1 used half their timeout/);
});

/** Jest's per-file results from a real Jest 30 run of two files, with their folder as /repo. */
const jestFileResults = () => JSON.parse(fs.readFileSync(path.join(PLUGIN, "test/fixtures/jest-file-results.json"), "utf8"));

/** groundwork's Jest reporter as Jest constructs it, with GROUNDWORK_TIMELINE naming `timeline`, or unset. */
async function jestReporter(timeline: string | undefined) {
  const { default: JestTimeline } = await import(path.join(PLUGIN, "templates/timing/jest.mjs"));
  const outer = process.env.GROUNDWORK_TIMELINE;
  if (timeline) process.env.GROUNDWORK_TIMELINE = timeline;
  else delete process.env.GROUNDWORK_TIMELINE;
  try {
    return new JestTimeline({ rootDir: "/repo" });
  } finally {
    if (outer === undefined) delete process.env.GROUNDWORK_TIMELINE;
    else process.env.GROUNDWORK_TIMELINE = outer;
  }
}

test("the Jest reporter writes each file's phases and each test it placed, and the profile reads them", async () => {
  const timeline = path.join(tmpDir(), "timeline.jsonl");
  const reporter = await jestReporter(timeline);
  for (const { test, result } of jestFileResults()) reporter.onTestFileResult(test, result);
  reporter.onRunComplete();

  const spans = readTimeline(timeline);
  const b = spans.find((s) => s.cat === "module" && s.file === "b.test.js");
  assert.deepEqual(b?.attrs, { environmentSetupMs: 154, setupMs: 375, collectMs: 10, testsMs: 36 });
  assert.deepEqual(
    spans.filter((s) => s.cat === "test").map((s) => [s.name, s.status, s.end - s.start, s.parent === `m::${s.file}`]),
    [["fails", "failed", 8, true], ["math adds", "passed", 5, true], ["math waits", "passed", 31, true], ["math skipped", "skipped", 0, true], ["math later", "skipped", 0, true]],
  );
  const p = profile(spans);
  assert.equal(p.tests.count, 3);
  assert.deepEqual([p.workers.slots, p.workers.slotsMeasured], [2, false]);
  assert.deepEqual(p.modulePhases.map((g) => g.name), ["environmentSetup", "collect", "setup", "tests"]);
});

test("a Jest file that failed before it ran leaves no module span, and outside a timed run the reporter writes nothing", async () => {
  const dir = tmpDir();
  const zeroed = { end: 0, loadTestEnvironmentEnd: 0, loadTestEnvironmentStart: 0, runtime: 0, setupAfterEnvEnd: 0, setupAfterEnvStart: 0, setupFilesEnd: 0, setupFilesStart: 0, slow: false, start: 0 };
  const timed = await jestReporter(path.join(dir, "timed.jsonl"));
  timed.onTestFileResult({ path: "/repo/broken.test.js" }, { testFilePath: "/repo/broken.test.js", perfStats: zeroed, testResults: [] });
  timed.onRunComplete();

  const untimed = await jestReporter(undefined);
  for (const { test, result } of jestFileResults()) untimed.onTestFileResult(test, result);
  untimed.onRunComplete();
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("the timeout guard fails a raised timeout without a slow: reason", () => {
  const repo = gitRepo();
  write(repo, "e2e/a.spec.ts", ["test.setTimeout(60_000);", "await expect(x).toBeVisible({ timeout: 10000 }); // slow: OCR on a real photo", "await expect(y).toBeVisible({ timeout: 500 });"].join("\n"));
  write(repo, "playwright.config.ts", "expect: { timeout: 5000 },");
  const failures = checkGuards(repo, { e2e: { specDir: "e2e" } }, addedLines(repo, "HEAD")).filter((f) => f.guard === "timeout");
  assert.deepEqual(failures.map((f) => `${f.file}:${f.line}`), ["e2e/a.spec.ts:1", "playwright.config.ts:1"]);
});

test("a partial unit run on Jest through commands.test takes its files as paths, so a bracketed route folder still names its file", async () => {
  const argvLog = path.join(tmpDir(), "argv.json");
  /** Stands in for the unit command: records its argv and writes an empty JUnit report. */
  const unit = [process.execPath, "-e", `require("fs").writeFileSync(${JSON.stringify(argvLog)}, JSON.stringify(process.argv.slice(1)));require("fs").mkdirSync("out",{recursive:true});require("fs").writeFileSync("out/junit.xml","<testsuites/>")`, "--", "--maxWorkers=50%"];
  const file = "app/ro/[loc]/[rono]/info/infoPanelConfig.test.ts";
  const argsFor = async (devDependencies: Record<string, string>) => {
    const repo = gitRepo();
    write(repo, "package.json", JSON.stringify({ devDependencies }));
    await runSuite(repo, { commands: { test: unit }, tests: { suites: { test: { junit: "out/junit.xml" } } } }, "test", undefined, "stderr", { files: [file] });
    return JSON.parse(fs.readFileSync(argvLog, "utf8")) as string[];
  };
  assert.deepEqual((await argsFor({ jest: "30.0.0" })).slice(-3), ["--maxWorkers=50%", "--runTestsByPath", file]);
  assert.deepEqual((await argsFor({ vitest: "3.0.0" })).slice(-2), ["--maxWorkers=50%", file], "Vitest takes paths as they are");
});
