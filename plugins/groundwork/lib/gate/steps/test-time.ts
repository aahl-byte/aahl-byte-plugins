// The testTime step: the slot time a change's own new and changed tests took in the latest run at head, held to
// tests.changeBudgetSec, so each change pays for its own tests and the whole suite's cost is the optimizer's.
import fs from "node:fs";
import path from "node:path";
import { git } from "../../checkout.ts";
import type { AddedLine } from "../../diff.ts";
import { latestAt, suiteNames } from "../../tests/suites.ts";
import { readTimeline, type Span } from "../../tests/timeline.ts";
import type { SuiteName } from "../../types.ts";
import type { Failure } from "../check.ts";
import { fileMatcher, testGlobs } from "../test-files.ts";
import type { StepContext, StepOutcome } from "./index.ts";

const COSTLIEST = 5;

/** A test span with the suite whose run timed it. */
type Timed = Span & { suite: SuiteName };

export async function testTime({ checkout, cfg, change }: StepContext): Promise<StepOutcome> {
  const budgetSec = cfg.tests?.changeBudgetSec;
  if (budgetSec === undefined) return { skipped: "no tests.changeBudgetSec" };
  const isTest = fileMatcher(testGlobs(cfg));
  const files = change.files.filter((f) => isTest(f) && fs.existsSync(path.join(checkout, f)));
  if (!files.length) return { skipped: "no changed test file" };

  const head = git(checkout, ["rev-parse", "--short", "HEAD"]) ?? "";
  const runs = suiteNames(cfg).map((suite) => ({ suite, record: latestAt(checkout, suite, head) }));
  const timed: Timed[] = runs.flatMap(({ suite, record }) =>
    record ? readTimeline(path.join(record.runDir, "timeline.jsonl")).filter((s) => s.cat === "test" || s.cat === "step").map((s) => ({ ...s, suite })) : [],
  );
  const tests = timed.filter((s) => s.cat === "test" && s.file && files.some((f) => samePath(s.file!, f)));

  // A changed test file no run at head timed is unmeasured when a suite has not run at head; when every suite has,
  // no suite runs it, so it costs nothing.
  const notRun = runs.filter((r) => !r.record).map((r) => r.suite);
  const untimed = files.filter((f) => !tests.some((t) => samePath(t.file!, f)));
  if (untimed.length && notRun.length) {
    return [
      {
        rule: "testTime",
        file: untimed[0],
        message: `unmeasured: no ${notRun.join(" or ")} run at ${head} timed ${untimed.join(", ")}, so the change's test time is unknown`,
        fix: `run groundwork tests run ${notRun.join(" ")} at this commit, then check again`,
      },
    ];
  }

  const isNew = (file: string) => !gitHas(checkout, change.base, file);
  const own = tests.filter((t) => isNew(t.file!) || touched(t, tests, change.added));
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

/** Whether git holds `file` at `rev`. */
function gitHas(checkout: string, rev: string, file: string): boolean {
  return git(checkout, ["ls-tree", "--name-only", rev, "--", file]) !== null;
}

/**
 * Whether the change touched this test: an added line inside its body, from its line to the next test's in the file,
 * or, for a runner that records no line, its title in an added line.
 */
function touched(t: Span, tests: Span[], added: AddedLine[]): boolean {
  const inFile = added.filter((a) => samePath(t.file!, a.file));
  const line = t.attrs?.line;
  if (typeof line === "number") {
    const starts = [...new Set(tests.filter((o) => o.file === t.file && typeof o.attrs?.line === "number").map((o) => o.attrs!.line as number))].sort((a, b) => a - b);
    const next = starts.find((l) => l > line) ?? Infinity;
    return inFile.some((a) => a.line >= line && a.line < next);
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
