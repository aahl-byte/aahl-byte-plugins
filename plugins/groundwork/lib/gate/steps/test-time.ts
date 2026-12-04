// The testTime step: the slot time a change's own new and changed tests took in the latest run at head, held to
// tests.changeBudgetSec, so each change pays for its own tests and the whole suite's cost is the optimizer's.
import fs from "node:fs";
import path from "node:path";
import { git, workingTreeId } from "../../checkout.ts";
import type { AddedLine } from "../../diff.ts";
import { filesCommand, latestAt, latestOnTree, parseJunit, runSuite, suiteNames, type SuiteRecord } from "../../tests/suites.ts";
import { unitRunnerRuns } from "../../adopt/assess.ts";
import { readTimeline, type Span } from "../../tests/timeline.ts";
import type { Config, SuiteName } from "../../types.ts";
import type { Failure } from "../check.ts";
import { fileMatcher, testGlobs } from "../test-files.ts";
import type { StepContext, StepOutcome } from "./index.ts";

const COSTLIEST = 5;

/** A test span with the suite whose run timed it. */
type Timed = Span & { suite: SuiteName };

export async function testTime({ checkout, cfg, change, opts }: StepContext): Promise<StepOutcome> {
  const budgetSec = cfg.tests?.changeBudgetSec;
  if (budgetSec === undefined) return { skipped: "no tests.changeBudgetSec" };
  const isTest = fileMatcher(testGlobs(cfg));
  const files = change.files.filter((f) => isTest(f) && fs.existsSync(path.join(checkout, f)));
  if (!files.length) return { skipped: "no changed test file" };

  const head = git(checkout, ["rev-parse", "--short", "HEAD"]) ?? "";
  // Each test file belongs to one suite: the e2e suite's folder, or the unit suite for the rest. A file whose suite
  // isn't configured is run by nothing, so it costs nothing.
  const configured = suiteNames(cfg);
  const owner = (f: string): SuiteName => (inSpecDir(cfg, f) ? "e2e" : "test");
  // A file under a test folder that the unit runner's own config leaves out, such as a helper, runs no test.
  const unitRuns = unitRunnerRuns(checkout);
  const runs = (f: string) => owner(f) !== "test" || !unitRuns || unitRuns(f);
  const bySuite = new Map<SuiteName, string[]>();
  for (const f of files.filter(runs)) if (configured.includes(owner(f))) bySuite.set(owner(f), [...(bySuite.get(owner(f)) ?? []), f]);

  const timed: Timed[] = [];
  const unmeasured: Failure[] = [];
  for (const [suite, own] of bySuite) {
    const spans = await timeFiles({ checkout, cfg, suite, files: own, head, output: opts.output ?? "stderr" });
    if ("unmeasured" in spans) {
      unmeasured.push({ rule: "testTime", file: own[0], message: `unmeasured: ${spans.unmeasured}`, fix: spans.fix });
      continue;
    }
    timed.push(...spans.map((s) => ({ ...s, suite })));
  }
  if (unmeasured.length) return unmeasured;
  const tests = timed.filter((s) => s.cat === "test" && s.file && files.some((f) => samePath(s.file!, f)));

  const isNew = (file: string) => !gitHas(checkout, change.base, file);
  // The judged version of a test file: the index for a staged check, else the working tree.
  const sourceOf = (file: string): string[] => {
    const f = files.find((c) => samePath(file, c))!;
    return ((opts.staged ? git(checkout, ["show", `:${f}`]) : fs.readFileSync(path.join(checkout, f), "utf8")) ?? "").split("\n");
  };
  const own = tests.filter((t) => isNew(t.file!) || touched(t, tests, change.added, sourceOf));
  const ms = (s: Span) => s.end - s.start;
  const totalMs = own.reduce((n, t) => n + ms(t), 0);
  if (totalMs <= budgetSec * 1000) return [];

  const costliest = [...own].sort((a, b) => ms(b) - ms(a)).slice(0, COSTLIEST);
  const secs = (n: number) => `${(n / 1000).toFixed(1)}s`;
  const lines = costliest.map((t) => {
    const where = `${t.file}${t.attrs?.line ? `:${t.attrs.line}` : ""}${t.project ? ` [${t.project}]` : ""}`;
    return `  ${secs(ms(t)).padStart(7)}  ${t.name} (${where})\n           fast-tests: ${advice(t, timed)}`;
  });
  return [
    {
      rule: "testTime",
      file: costliest[0].file,
      ...(typeof costliest[0].attrs?.line === "number" ? { line: costliest[0].attrs.line } : {}),
      message: `the change's own ${own.length} test runs took ${secs(totalMs)} of slot time at ${head}, over its ${budgetSec}s allowance; the costliest:\n${lines.join("\n")}`,
      fix: "make the costliest tests cheaper as the named fast-tests section says, then run the suite again at the new commit",
    },
  ];
}

/**
 * The spans of the suite's run of these files: a fresh partial run when the suite has a command for single files, so
 * the times are the working tree's; else the latest run at HEAD, which holds only for files committed as they are.
 */
async function timeFiles({ checkout, cfg, suite, files, head, output }: { checkout: string; cfg: Config; suite: SuiteName; files: string[]; head: string; output: "stdout" | "stderr" }): Promise<Span[] | { unmeasured: string; fix: string }> {
  const fixCommand = `set tests.suites.${suite}.files to the command that runs only the test files appended to it`;
  // A run of these files on this exact tree, such as the e2e step's just now, already timed them.
  const tree = workingTreeId(checkout);
  let record: SuiteRecord | undefined = tree ? latestOnTree(checkout, suite, tree, files) : undefined;
  if (!record && filesCommand(cfg, suite)) record = await runSuite(checkout, cfg, suite, undefined, output, { files });
  else if (!record) {
    const dirty = (git(checkout, ["status", "--porcelain", "--", ...files]) ?? "").trim();
    if (dirty) return { unmeasured: `${files.join(", ")} changed since the last commit, and the ${suite} suite has no command to time single files`, fix: fixCommand };
    record = latestAt(checkout, suite, head);
    if (!record) return { unmeasured: `no ${suite} run at ${head} timed ${files.join(", ")}`, fix: `${fixCommand}, or run groundwork tests run ${suite} at this commit` };
  }
  const spans = readTimeline(path.join(record.runDir, "timeline.jsonl")).filter((s) => s.cat === "test" || s.cat === "step");
  // A file the passing run's JUnit report shows no test run in, as for a spec its tests skip, costs nothing.
  const ranNothing = ranNoTest(record, cfg, suite);
  const untimed = files.filter((f) => !spans.some((s) => s.cat === "test" && s.file && samePath(s.file, f)) && !ranNothing(f));
  if (untimed.length) return { unmeasured: `the ${suite} run at ${head} timed no test in ${untimed.join(", ")}`, fix: `check the ${suite} runner loads groundwork's timeline reporter (.groundwork/timing/), and that ${untimed.join(", ")} hold tests it runs` };
  return spans;
}

/**
 * Whether a passing run ran no test in a file, read from its JUnit report; never, when the run failed or its report
 * names no files, since then nothing shows the file ran nothing.
 */
function ranNoTest(record: SuiteRecord, cfg: Config, suite: SuiteName): (file: string) => boolean {
  const junit = cfg.tests?.suites?.[suite]?.junit;
  const copy = junit ? path.join(record.runDir, path.basename(junit)) : "";
  if (record.exit !== 0 || !copy || !fs.existsSync(copy)) return () => false;
  const cases = parseJunit(fs.readFileSync(copy, "utf8"));
  if (!cases.some((c) => c.file)) return () => false;
  return (file) => !cases.some((c) => c.file && samePath(c.file, file) && !c.skipped);
}

const inSpecDir = (cfg: Config, file: string) => file.startsWith(`${(cfg.e2e?.specDir ?? "e2e").replace(/\/$/, "")}/`);

/** Whether git holds `file` at `rev`. */
function gitHas(checkout: string, rev: string, file: string): boolean {
  return git(checkout, ["ls-tree", "--name-only", rev, "--", file]) !== null;
}

const COMMENT_OR_BLANK = /^\s*(\/\/|\/\*|\*|$)/;

/** The first line of the unbroken run of comment and blank lines directly above `start`, or `start` itself. */
function leadingBlock(lines: string[], start: number): number {
  let first = start;
  while (first > 1 && COMMENT_OR_BLANK.test(lines[first - 2] ?? "")) first--;
  return first;
}

/**
 * Whether the change touched this test: an added line from the comment block above it to the comment block above
 * the next test in the file, or, for a runner that records no line, its title in an added line.
 */
function touched(t: Span, tests: Span[], added: AddedLine[], sourceOf: (file: string) => string[]): boolean {
  const inFile = added.filter((a) => samePath(t.file!, a.file));
  const line = t.attrs?.line;
  if (typeof line === "number") {
    if (!inFile.length) return false;
    const lines = sourceOf(t.file!);
    const starts = [...new Set(tests.filter((o) => o.file === t.file && typeof o.attrs?.line === "number").map((o) => o.attrs!.line as number))].sort((a, b) => a - b);
    const next = starts.find((l) => l > line);
    const from = leadingBlock(lines, line);
    const to = next === undefined ? Infinity : leadingBlock(lines, next);
    return inFile.some((a) => a.line >= from && a.line < to);
  }
  const title = t.name.split(" > ").pop()!;
  return inFile.some((a) => a.text.includes(title));
}

/** The fast-tests section that would make this test cheaper, from where its own steps spent the time. */
function advice(t: Span, spans: Span[]): string {
  const steps = descendants(t, spans);
  const share = (pick: (s: Span) => boolean) => steps.filter(pick).reduce((n, s) => n + (s.end - s.start), 0) / Math.max(1, t.end - t.start);
  const navigation = share((s) => s.kind === "pw:api" && /^(Navigate|Wait for (load state|navigation|URL))/i.test(s.name));
  const setup = share((s) => s.kind === "hook" || s.kind === "fixture");
  const waiting = share((s) => s.kind === "expect" || /wait/i.test(s.name));
  const biggest = Math.max(navigation, setup, waiting);
  if (biggest < 0.4) return "1. The cheapest layer that proves it: prove this behavior below the browser if anything lower can";
  if (biggest === navigation) return `4. A cheap browser test: ${Math.round(navigation * 100)}% is page loads; navigate inside the loaded app and keep the browser warm`;
  if (biggest === setup) return `3. Infrastructure once per run: ${Math.round(setup * 100)}% is hooks and fixtures; set them up once per run`;
  return `6. Overlap the waiting: ${Math.round(waiting * 100)}% is waiting; wait on the signal itself and overlap what remains`;
}

/** Every step under a test, at any depth, keyed by the parent ids its reporter wrote. */
function descendants(t: Span, spans: Span[]): Span[] {
  if (!t.id) return [];
  const out: Span[] = [];
  const parents = new Set([t.id]);
  for (const s of spans) if (s.cat === "step" && s.parent && parents.has(s.parent)) (out.push(s), s.id && parents.add(s.id));
  return out;
}

function samePath(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "");
  const [x, y] = [norm(a), norm(b)];
  return x === y || x.endsWith(`/${y}`) || y.endsWith(`/${x}`);
}
