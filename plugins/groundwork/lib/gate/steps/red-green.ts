// The redGreen step: each test file the change adds or modifies fails on the base's source and passes with the change.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { git } from "../../checkout.ts";
import { blobs, readChange, type Change } from "../../diff.ts";
import { dbTestMatcher, dbTestsUnrunnable, runDbTests } from "../db-tests.ts";
import { exportShapes } from "../exports.ts";
import { isCode } from "../imports.ts";
import { mustGit } from "../../isolation/place.ts";
import { gateEnv, tail } from "../../rh.ts";
import { unitRunnerRuns } from "../../adopt/assess.ts";
import { runProgram } from "../../sessions.ts";
import { takingPaths } from "../../tests/suites.ts";
import type { Failure } from "../check.ts";
import type { Config } from "../../types.ts";
import type { StepContext, StepOutcome } from "./index.ts";

/** Unit test files by default; `.spec` files are left out, since most repos name their browser specs so. */
const DEFAULT_TESTS = ["**/*.test.{ts,tsx,js,jsx,mts,cts,mjs,cjs}"];
const E2E_DIRS = ["**/e2e/**"];
const DEFAULT_TIMEOUT_MIN = 30;

/**
 * What a failure looks like when the test never reached an assertion because a module or export the change adds is
 * missing on the base: Jest, Node, Vite and Vitest resolution errors, TypeScript's, and the call of a missing named
 * export that Babel, SWC, tsc and Vite compile to `(0, mod.name)(...)`.
 */
const UNRESOLVED_IMPORT = [
  /Cannot find module/i,
  /Cannot find package/i,
  /ERR_MODULE_NOT_FOUND/,
  /Module not found/i,
  /Failed to (?:resolve|load) (?:import|url)/i,
  /is not exported by/i,
  /does not provide an export named/i,
  /has no exported member/i,
  /\(0\s*,\s*[\w$]+\.[\w$]+\) is not a function/,
  /__vi(?:te)?_(?:ssr_)?import_\d+__\.[\w$]+ is not a (?:function|constructor)/,
  /\b(?:_[\w$]+|[\w$]+_\d+)\.[\w$]+ is not a constructor/,
];

/** The module an unresolved-import error names: Jest's and Node's `Cannot find module 'x'`, Vite's `Failed to resolve import "x"` and `Failed to load url x`. */
const MISSING_MODULE = [/Cannot find module ['"]([^'"]+)['"]/g, /Failed to resolve import ['"]([^'"]+)['"]/g, /Failed to load url (\S+)/g];

/** The export an unresolved-import error names, in each of the forms UNRESOLVED_IMPORT recognizes. */
const MISSING_EXPORT = [
  /does not provide an export named ['"]([\w$]+)['"]/g,
  /has no exported member ['"]([\w$]+)['"]/g,
  /['"]([\w$]+)['"] is not exported by/g,
  /\(0\s*,\s*[\w$]+\.([\w$]+)\) is not a function/g,
  /__vi(?:te)?_(?:ssr_)?import_\d+__\.([\w$]+) is not a (?:function|constructor)/g,
  /\b(?:_[\w$]+|[\w$]+_\d+)\.([\w$]+) is not a constructor/g,
];

/** What the change brings that the base lacks: the files it adds, and the names its changed code files newly export. */
interface Added {
  files: string[];
  exports: Set<string>;
}

/** One failing test, or the whole file when `test` is absent, and the runner's lines about it. */
interface TestFailure {
  test?: string;
  lines: string[];
}

/** What a runner said about one test file: whether it passed, each failure, and the passing tests it named. */
interface FileRun {
  status: "pass" | "fail" | "unreported";
  failures: TestFailure[];
  passed: string[];
}

interface TestRun {
  output: string;
  files: Map<string, FileRun>;
}

/**
 * Runs the change's test files once on the base's source, where each must fail on an assertion, and once at head,
 * where each must pass. A file the runner does not report fails, since nothing was proved about it. With redBase the
 * base is that commit itself and the tests are those changed since it.
 */
export async function redGreen({ checkout, cfg, change: gated, opts }: StepContext): Promise<StepOutcome> {
  const change = opts.redBase ? changeSince(checkout, opts.redBase, opts.files) : gated;
  const tests = changedTests(checkout, cfg, change.files);
  if (!tests.length) return { skipped: "no changed test file" };
  // Database tests run through gate.testDb against a leased clone; the rest through the unit command.
  const isDbTest = dbTestMatcher(cfg);
  const dbTests = tests.filter(isDbTest);
  const unitTests = tests.filter((f) => !isDbTest(f));
  const unrunnable = dbTests.length ? dbTestsUnrunnable(cfg) : null;
  if (unrunnable) return [{ rule: "redGreen", file: dbTests[0], ...unrunnable }];
  const command = cfg.gate?.redGreen?.command ?? cfg.commands?.testRelated ?? (cfg.commands?.test && takingPaths(checkout, cfg.commands.test));
  if (unitTests.length && !command?.length) {
    return [{ rule: "redGreen", message: "no command runs the test files", fix: "set gate.redGreen.command, commands.testRelated or commands.test to a command the test files can be appended to" }];
  }
  const runBoth = async (cwd: string): Promise<TestRun> =>
    joinRuns(
      unitTests.length ? await runTests(command!, unitTests, cwd, cfg, change.base) : null,
      dbTests.length ? await runDbTestFiles(checkout, dbTests, cwd, cfg, change.base) : null,
    );
  const snapshots = change.files.filter((f) => f.includes("__snapshots__/") && fs.existsSync(path.join(checkout, f)));
  const base = await inBaseTree(checkout, cfg, change.base, [...tests, ...snapshots], runBoth);
  const head = await runBoth(checkout);
  const added = addedByChange(checkout, change.base, change.files);
  // The unit runner's config says which files it skips; a database test is run by its own command.
  const unitRunner = unitRunnerRuns(checkout);
  const runner = (file: string) => (isDbTest(file) ? null : unitRunner);
  return tests.flatMap((file) => [...judgeBase(file, base, added, runner(file)), ...judgeHead(file, head, runner(file))]);
}

/** The working tree's change over exactly `ref`, rather than its merge base, narrowed to `files` when given. */
function changeSince(checkout: string, ref: string, files?: string[]): Change {
  const commit = git(checkout, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  if (!commit) throw new Error(`--red-base ${ref} names no commit in ${checkout}`);
  return readChange(checkout, commit, { files });
}

/** The changed files still on disk that gate.redGreen.tests calls tests, never one under an e2e folder. */
export function changedTests(checkout: string, cfg: Config, files: string[]): string[] {
  const globs = cfg.gate?.redGreen?.tests ?? DEFAULT_TESTS;
  const e2e = [...E2E_DIRS, ...(cfg.e2e?.specDir ? [`${cfg.e2e.specDir}/**`] : [])];
  const matches = (f: string, gs: string[]) => gs.some((g) => path.matchesGlob(f, g));
  return files.filter((f) => matches(f, globs) && !matches(f, e2e) && fs.existsSync(path.join(checkout, f)));
}

function addedByChange(checkout: string, base: string, files: string[]): Added {
  const atBase = blobs(checkout, files.map((f) => `${base}:${f}`));
  const exports = new Set<string>();
  files.forEach((file, i) => {
    const now = path.join(checkout, file);
    if (atBase[i] === null || !isCode(file) || !fs.existsSync(now)) return;
    const was = exportShapes(atBase[i]!, file);
    const is = exportShapes(fs.readFileSync(now, "utf8"), file);
    for (const name of is?.keys() ?? []) if (name && !was?.has(name)) exports.add(name);
  });
  return { files: files.filter((_, i) => atBase[i] === null), exports };
}

/**
 * A test file fails on the base when it never reaches an assertion. Code the change adds is the exception: a test
 * of a brand-new module or export cannot import it on the base, so that failure counts as red.
 */
function judgeBase(file: string, run: TestRun, added: Added, runner: ((file: string) => boolean) | null): Failure[] {
  const r = run.files.get(file)!;
  if (r.status === "unreported") return [unreported(file, "on the base", run, runner)];
  if (r.status === "pass") {
    const named = r.passed.length ? ` (${r.passed.join("; ")})` : "";
    return [{ rule: "redGreen", file, message: `passes without the change${named}`, fix: "this test passes without the change, so it proves nothing; assert the behavior the change adds" }];
  }
  if (r.failures.length && r.failures.every((f) => missesOnlyAdded(f.lines, file, added))) return [];
  if (r.failures.length && r.failures.every((f) => isUnresolvedImport(f.lines))) {
    return [
      {
        rule: "redGreen",
        file,
        message: `fails without the change only because an import does not resolve, so it never reached an assertion:\n${describeFailures(r)}`,
        fix: "make the test reach an assertion on the base: test the new behavior through an existing entry point, or add a separate assertion that can fail without the change",
      },
    ];
  }
  return [];
}

function judgeHead(file: string, run: TestRun, runner: ((file: string) => boolean) | null): Failure[] {
  const r = run.files.get(file)!;
  if (r.status === "unreported") return [unreported(file, "with the change", run, runner)];
  if (r.status === "pass") return [];
  return [{ rule: "redGreen", file, message: `fails with the change:\n${describeFailures(r)}`, fix: "fix the code or the test until it passes with the change" }];
}

/** The runner said nothing of the file: named as the runner's config leaving it out when that is why. */
function unreported(file: string, where: string, run: TestRun, runs: ((file: string) => boolean) | null): Failure {
  if (runs && !runs(file))
    return {
      rule: "redGreen",
      file,
      message: `the unit runner never runs ${file}: its testMatch or testRegex leaves it out, or its testPathIgnorePatterns excludes it, so the test proved nothing`,
      fix: "put the test where the unit suite runs, beside the code it tests as the runner's other tests are, or give that folder its own suite and point gate.redGreen at it",
    };
  return {
    rule: "redGreen",
    file,
    message: `the test runner did not report this file ${where}, so it proved nothing:\n${tail(run.output, 30)}`,
    fix: "make gate.redGreen.command run the files appended to it and print each file's result, as Jest's and Vitest's default reporters do",
  };
}

function isUnresolvedImport(lines: string[]): boolean {
  const text = lines.join("\n");
  return UNRESOLVED_IMPORT.some((p) => p.test(text));
}

/**
 * Whether the failure names something missing and all of it is code the change adds: each module a file it adds, by
 * its path from the test or its tail, and each export a name a changed file newly exports.
 */
function missesOnlyAdded(lines: string[], testFile: string, added: Added): boolean {
  const text = lines.join("\n");
  const named = (patterns: RegExp[]) => patterns.flatMap((p) => [...text.matchAll(p)].map((m) => m[1]));
  const modules = named(MISSING_MODULE);
  const exports = named(MISSING_EXPORT);
  if (!modules.length && !exports.length) return false;
  const stem = (f: string) => f.replace(/\.[cm]?[jt]sx?$/, "").replace(/\/index$/, "");
  const stems = added.files.map(stem);
  const addedModule = (spec: string) => {
    const wanted = spec.startsWith(".") ? stem(path.posix.join(path.posix.dirname(testFile), spec)) : stem(spec.replace(/^[@~#]\//, ""));
    // A bare name with no slash is a package, never a file the change adds under some folder.
    const byTail = !spec.startsWith(".") && wanted.includes("/");
    return stems.some((s) => s === wanted || (byTail && (wanted.endsWith(`/${s}`) || s.endsWith(`/${wanted}`))));
  };
  return modules.every(addedModule) && exports.every((name) => added.exports.has(name));
}

function describeFailures(r: FileRun): string {
  const text = r.failures.flatMap((f) => [...(f.test ? [`${f.test}:`] : []), ...f.lines]).join("\n");
  return tail(text, 40);
}

/**
 * Runs `fn` in a detached worktree of `base` that holds the checkout's node_modules, its worktrees.copy files and the
 * change's versions of `files`; the worktree is always removed after.
 */
async function inBaseTree<T>(checkout: string, cfg: Config, base: string, files: string[], fn: (tree: string) => Promise<T>): Promise<T> {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "groundwork-red-green-"));
  const tree = path.join(scratch, "base");
  try {
    // No hooks: a post-checkout hook has no business in a throwaway tree.
    mustGit(checkout, ["-c", "core.hooksPath=/dev/null", "worktree", "add", "--quiet", "--detach", tree, base]);
    try {
      linkDependencies(checkout, tree);
      for (const rel of [...(cfg.worktrees?.copy ?? []), ...files]) copyInto(checkout, tree, rel);
      return await fn(tree);
    } finally {
      mustGit(checkout, ["worktree", "remove", "--force", tree]);
    }
  } finally {
    if (!fs.readdirSync(scratch).length) fs.rmdirSync(scratch);
  }
}

/** Links the checkout's root node_modules into the tree, and each one beside a workspace's package.json. */
function linkDependencies(checkout: string, tree: string): void {
  const manifests = (git(tree, ["ls-files", "**/package.json"]) ?? "").split("\n").filter(Boolean);
  for (const dir of new Set([".", ...manifests.map((m) => path.dirname(m))])) {
    const deps = path.join(checkout, dir, "node_modules");
    const link = path.join(tree, dir, "node_modules");
    if (fs.existsSync(deps) && !fs.existsSync(link)) fs.symlinkSync(deps, link, "dir");
  }
}

function copyInto(checkout: string, tree: string, rel: string): void {
  const from = path.join(checkout, rel);
  if (!fs.existsSync(from)) return;
  fs.mkdirSync(path.dirname(path.join(tree, rel)), { recursive: true });
  fs.cpSync(from, path.join(tree, rel), { recursive: true });
}

/** One run's output and results from the unit run and the database run, whichever happened. */
function joinRuns(...runs: (TestRun | null)[]): TestRun {
  const done = runs.filter((r): r is TestRun => r !== null);
  return { output: done.map((r) => r.output).join("\n"), files: new Map(done.flatMap((r) => [...r.files])) };
}

/** Runs the database test files in `cwd` against a clone leased for the checkout, and reads each file's result. */
async function runDbTestFiles(checkout: string, files: string[], cwd: string, cfg: Config, base: string): Promise<TestRun> {
  const r = await runDbTests(checkout, cwd, cfg, files, base, READABLE_OUTPUT);
  const output = r.output.replace(/\x1b\[[0-9;]*m/g, "");
  if (r.timedOut) throw new Error(`gate.testDb.command ran past gate.testDb.timeoutSec in ${cwd}`);
  if (r.exit === null) throw new Error(`gate.testDb.command could not start in ${cwd}: ${tail(output, 10)}`);
  return { output, files: readRun(output, files) };
}

/** The step reads the runner's default output; under an agent, Jest 30 picks a terse reporter that prints no PASS lines. */
const READABLE_OUTPUT = { FORCE_COLOR: "0", NO_COLOR: "1", AI_AGENT: undefined, CLAUDECODE: undefined };

/** Runs `command` with the test files appended, in `cwd`, and reads each file's result; throws when it cannot run. */
async function runTests(command: string[], files: string[], cwd: string, cfg: Config, base: string): Promise<TestRun> {
  const [program, ...args] = command;
  const timeoutMin = cfg.gate?.timeoutMin ?? DEFAULT_TIMEOUT_MIN;
  const env = { ...gateEnv(cfg, base), ...READABLE_OUTPUT };
  const r = await runProgram(program, [...args, ...files], { cwd, env, timeoutMs: timeoutMin * 60_000 });
  const output = `${r.stdout}\n${r.stderr}`.replace(/\x1b\[[0-9;]*m/g, "");
  if (r.timedOut) throw new Error(`\`${command.join(" ")}\` ran past gate.timeoutMin (${timeoutMin} min) in ${cwd}`);
  if (r.exit === null) throw new Error(`\`${command.join(" ")}\` could not start in ${cwd}: ${tail(output, 10)}`);
  return { output, files: readRun(output, files) };
}

const STOP = /^\s*(?:Test Suites:|Tests:|Test Files\s)|⎯/;
const STATUS_LINE = /^\s*(PASS|FAIL)\s+(.*)$/;
const VITEST_FILE_LINE = /^\s*([✓❯×])\s+(\S+)\s+\(\d+ tests?\b/;
const JEST_FAILURE = /^\s*● (.+)$/;
const PASSED_TEST = /^\s*[✓√]\s+(.+?)(?:\s+\(\d+(?:\.\d+)? m?s\)|\s+\d+m?s)?$/;

/**
 * Each file's result from Jest's or Vitest's default output: Jest's `PASS file` and `FAIL file` blocks with a `●`
 * line per failure, and Vitest's `✓ file (n tests)` lines with a `FAIL file > test` block per failure.
 */
export function readRun(output: string, files: string[]): Map<string, FileRun> {
  const runs = new Map<string, FileRun>(files.map((f) => [f, { status: "unreported", failures: [], passed: [] }]));
  let current: FileRun | null = null;
  let failure: TestFailure | null = null;
  for (const line of output.split("\n")) {
    if (/^\s*Summary of all failing tests/.test(line)) break;
    const status = STATUS_LINE.exec(line);
    const vitestFile = VITEST_FILE_LINE.exec(line);
    if (status) {
      const [file, rest] = fileAndRest(status[2], files);
      current = file ? runs.get(file)! : null;
      failure = null;
      if (!current) continue;
      mark(current, status[1] === "PASS");
      // Vitest heads each failure `FAIL file > describe > test`, or `FAIL file [ file ]` for the whole file.
      if (rest.startsWith(">") || rest.startsWith("[")) {
        failure = { test: rest.startsWith(">") ? rest.slice(1).trim() : undefined, lines: [] };
        current.failures.push(failure);
      }
    } else if (vitestFile) {
      const file = files.find((f) => samePath(vitestFile[2], f));
      current = file ? runs.get(file)! : null;
      failure = null;
      if (current) mark(current, vitestFile[1] === "✓");
    } else if (STOP.test(line)) {
      current = null;
      failure = null;
    } else if (current && JEST_FAILURE.test(line)) {
      const name = JEST_FAILURE.exec(line)![1].trim();
      failure = { test: name === "Test suite failed to run" ? undefined : name, lines: [] };
      // Jest heads a test's console output `● Console`; it is not a failure.
      if (name !== "Console") current.failures.push(failure);
    } else if (failure) {
      failure.lines.push(line);
    } else if (current && PASSED_TEST.test(line)) {
      current.passed.push(PASSED_TEST.exec(line)![1]);
    }
  }
  return runs;
}

/** A file fails once any line says it failed. */
function mark(run: FileRun, passed: boolean): void {
  run.status = passed && run.status !== "fail" ? "pass" : "fail";
}

/** The changed file a status line names, and the text after it; a Jest project badge may come first. */
function fileAndRest(text: string, files: string[]): [string | null, string] {
  const tokens = text.trim().split(/\s+/);
  for (let i = 0; i < tokens.length; i++) {
    const file = files.find((f) => samePath(tokens[i], f));
    if (file) return [file, tokens.slice(i + 1).join(" ")];
  }
  return [null, ""];
}

function samePath(printed: string, file: string): boolean {
  const p = printed.replace(/\\/g, "/").replace(/^\.\//, "");
  return p === file || p.endsWith(`/${file}`) || file.endsWith(`/${p}`);
}
