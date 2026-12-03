// Runs a repo's test suites, times them from their JUnit reports, and keeps one record per run.
import { spawn } from "node:child_process";
import { HEAVY, KILL_GRACE_MS, TIMED_OUT_EXIT, underLock } from "../lock.ts";
import { signalGroup, track, untrack } from "../reaper.ts";
import { testRunners } from "../adopt/assess.ts";
import fs from "node:fs";
import path from "node:path";
import { git, workingTreeId } from "../checkout.ts";
import { storePath } from "../store.ts";
import { syncCheckoutDeps } from "../isolation/deps.ts";
import { tail } from "../rh.ts";
import { sampleCpu } from "./cpu.ts";
import { TIMELINE_ENV, readTimeline, recordSpan, type Span } from "./timeline.ts";
import type { Config, SuiteName } from "../types.ts";

export const DEFAULT_BUDGET_SEC = 180;
export const DEFAULT_HARD_BUDGET_SEC = 360;
const MIN_DEFAULT_TIMEOUT_SEC = 30 * 60;
const SLOWEST = 10;

export interface TestTime {
  name: string;
  file: string | null;
  ms: number;
}

/** One run of one suite, as a line in the project store's timings/<suite>.jsonl. */
/** How much of a run's output is kept, and how many of its last lines a record holds. */
const OUTPUT_KEPT = 64 * 1024;
const OUTPUT_LINES = 20;
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

export interface SuiteRecord {
  ts: string;
  suite: SuiteName;
  branch: string | null;
  commit: string | null;
  checkout: string;
  wallMs: number;
  /** the soft line */
  budgetMs: number;
  /** the hard line; a record made before there was one held its suite to budgetMs */
  hardBudgetMs?: number;
  exit: number;
  /** null when the run left no JUnit report */
  tests: number | null;
  failures: number | null;
  slowest: TestTime[];
  /** each failed test with the first line of its failure; absent from records made before it was kept */
  failed?: FailedTest[];
  /** time the run waited for the heavy lock, left out of wallMs */
  lockWaitMs?: number;
  /** the test files a partial run was given; a partial run times them and is never held to the suite's budgets */
  files?: string[];
  /** the working tree the run judged, uncommitted files included (git's tree id), so another step can reuse the run */
  tree?: string;
  /** the run's folder: its timeline.jsonl and a copy of its JUnit report */
  runDir: string;
  /** spans the runner's timeline reporter wrote for tests; 0 means the run is unprofiled */
  timedTests: number;
  /** the last lines the run printed, which say where a run that ran no test stopped */
  outputTail?: string;
  /** tests the timeline shows failing and then passing on a retry */
  flaky?: FlakyTest[];
  /** the run passed its timeout and its process group was stopped */
  timedOut?: boolean;
}

/** A test that failed a try and passed a later one. */
export interface FlakyTest {
  name: string;
  file: string | null;
  project?: string;
}

/**
 * What a run came to: timed out (stopped at its timeout), did not run (it failed before any test ran, so its setup did), exited (nonzero with no failing
 * test, as when the runner fails a run for a flaky test), failed, unmeasured (no JUnit report), over its hard line, unprofiled (no timeline of its tests), over its soft line, or passed. Only a soft-line
 * run counts as passing among the rest.
 */
export type Verdict = "pass" | "timed-out" | "did-not-run" | "exited" | "failed" | "unmeasured" | "over-hard-budget" | "unprofiled" | "over-soft-budget";

export function verdict(r: SuiteRecord): Verdict {
  if (r.timedOut) return "timed-out";
  if (r.exit !== 0 && !r.tests) return "did-not-run";
  if ((r.failures ?? 0) > 0) return "failed";
  if (r.exit !== 0) return r.failures === 0 ? "exited" : "failed";
  if (r.tests === null) return "unmeasured";
  if (r.wallMs > (r.hardBudgetMs ?? r.budgetMs)) return "over-hard-budget";
  if (!r.timedTests) return "unprofiled";
  if (overSoftBudget(r)) return "over-soft-budget";
  return "pass";
}

/** What a run that blocks the gate asks for: its setup fixed, its time brought back inside its hard line, or its failing tests fixed. */
export function suiteFix(r: SuiteRecord): string {
  const v = verdict(r);
  if (v === "timed-out") return `find where the ${r.suite} run hung, which its last lines show; if it is only slow, tests.suites.${r.suite}.timeoutSec raises its timeout`;
  if (v === "did-not-run") return `fix the ${r.suite} run's setup, which stopped it before any test ran; its last lines say where`;
  if (v === "exited" && r.flaky?.length) return "make the flaky tests named above pass on their first try: the runner fails a run with a flaky test";
  if (v === "exited") return `the ${r.suite} runner exited ${r.exit} with no failing test in its report; its last lines say why`;
  if (v === "over-hard-budget") return "bring the suite back inside its hard line; groundwork tests profile shows where the time went";
  return `fix the failing ${r.suite} tests`;
}

/** A run that fails a gate: anything but a pass or a run over only its soft line. */
export const blocks = (r: SuiteRecord): boolean => !["pass", "over-soft-budget"].includes(verdict(r));

/** Over the soft line, whatever else the run came to; this is what calls for the optimizer. */
export const overSoftBudget = (r: SuiteRecord): boolean => r.wallMs > r.budgetMs;

export const suiteNames = (cfg: Config): SuiteName[] => Object.keys(cfg.tests?.suites ?? {}) as SuiteName[];

export const budgetMs = (cfg: Config, suite: SuiteName): number =>
  (cfg.tests?.suites?.[suite]?.budgetSec ?? cfg.tests?.budgetSec ?? DEFAULT_BUDGET_SEC) * 1000;

export const hardBudgetMs = (cfg: Config, suite: SuiteName): number =>
  (cfg.tests?.suites?.[suite]?.hardBudgetSec ?? cfg.tests?.hardBudgetSec ?? DEFAULT_HARD_BUDGET_SEC) * 1000;

/** How long a run may take once it holds the lock: the suite's timeoutSec, the tests' default, else 5 times its hard line, at least 30 min. */
export const timeoutSec = (cfg: Config, suite: SuiteName): number =>
  cfg.tests?.suites?.[suite]?.timeoutSec ?? cfg.tests?.timeoutSec ?? Math.max(MIN_DEFAULT_TIMEOUT_SEC, (5 * hardBudgetMs(cfg, suite)) / 1000);

/** Whether tests.suites.<suite>.light marks the suite's file runs as too small to take the heavy lock. */
export const lightSuite = (cfg: Config, suite: SuiteName): boolean => cfg.tests?.suites?.[suite]?.light === true;

/**
 * Runs one suite's command in `checkout`, sampling the CPU meanwhile, and records the run. Its output goes to the
 * terminal's stdout, or to stderr when stdout carries a report.
 */
export async function runSuite(
  checkout: string,
  cfg: Config,
  suite: SuiteName,
  now: () => Date = () => new Date(),
  output: "stdout" | "stderr" = "stdout",
  { files, exclusive: exclusiveRun = false, polite = false }: { files?: string[]; exclusive?: boolean; polite?: boolean } = {},
): Promise<SuiteRecord> {
  const command = files ? filesCommand(cfg, suite, checkout) : cfg.commands?.[suite];
  const junit = cfg.tests?.suites?.[suite]?.junit;
  if (!command?.length) throw new Error(files ? `tests.suites.${suite}.files is not set; name the command that runs only the test files appended to it` : `commands.${suite} is not set; name the command that runs the ${suite} suite`);
  const full = files ? [...command, ...files] : command;
  // A full run of a heavy suite, or any run the caller measures, holds the machine to itself; every other run shares
  // it, and a shared browser run also holds one of the machine's few e2e slots.
  const exclusive = (cfg.tests?.suites?.[suite]?.heavy && !files) || exclusiveRun;
  const slot = suite === "e2e" && !exclusive ? "e2e" : undefined;
  // A light suite's file run is too small to load the machine, so it never queues behind a full browser run.
  const unlocked = !!files && lightSuite(cfg, suite) && !exclusive && !slot;
  const argv = unlocked ? full : underLock(HEAVY, full, { shared: !exclusive, polite, slot, timeoutSec: timeoutSec(cfg, suite) });
  if (!junit) throw new Error(`tests.suites.${suite}.junit is not set; name the JUnit report the suite writes`);
  await syncCheckoutDeps(checkout);

  const tree = workingTreeId(checkout);
  const report = path.join(checkout, junit);
  fs.rmSync(report, { force: true });
  const runDir = path.join(storePath(checkout, "timings"), "runs", `${suite}-${now().toISOString().replace(/[:.]/g, "-")}`);
  fs.mkdirSync(runDir, { recursive: true });
  const timeline = path.join(runDir, "timeline.jsonl");
  const env = { ...process.env, [TIMELINE_ENV]: timeline };

  const started = Date.now();
  const stopSampling = sampleCpu();
  // The output passes through to the terminal, and its last lines are kept for a run that stops before its tests.
  const sink = output === "stdout" ? process.stdout : process.stderr;
  let kept = "";
  const keep = (chunk: Buffer) => {
    sink.write(chunk);
    kept = (kept + chunk.toString("utf8")).slice(-OUTPUT_KEPT);
  };
  const exit = await new Promise<number>((resolve) => {
    // Its own process group, ended with this process however this process ends.
    const child = spawn(argv[0], argv.slice(1), { cwd: checkout, stdio: ["ignore", "pipe", "pipe"], env, detached: true });
    track(child.pid);
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    // A locked run's timeout is the lock's; an unlocked run keeps its own.
    let timedOut = false;
    let force: NodeJS.Timeout | undefined;
    const stop = unlocked
      ? setTimeout(() => {
          timedOut = true;
          signalGroup(child.pid, "SIGTERM");
          force = setTimeout(() => signalGroup(child.pid, "SIGKILL"), KILL_GRACE_MS);
        }, timeoutSec(cfg, suite) * 1000)
      : undefined;
    child.on("error", () => resolve(127));
    child.on("close", (code) => {
      clearTimeout(stop);
      clearTimeout(force);
      if (timedOut) signalGroup(child.pid, "SIGKILL");
      untrack(child.pid);
      resolve(timedOut ? TIMED_OUT_EXIT : (code ?? 1));
    });
  });
  const ended = Date.now();
  for (const sample of stopSampling()) recordSpan(sample, env);
  recordSpan({ name: suite, cat: "suite", start: started, end: ended, attrs: { command: argv.join(" ") } }, env);
  // Time spent waiting for the heavy lock is other work's, so the run's wall time leaves it out.
  const lockWaitMs = readTimeline(timeline).filter((s) => s.kind === "lock-wait").reduce((n, s) => n + (s.end - s.start), 0);
  const wallMs = ended - started - lockWaitMs;
  const cases = fs.existsSync(report) ? parseJunit(fs.readFileSync(report, "utf8")) : null;
  if (fs.existsSync(report)) fs.copyFileSync(report, path.join(runDir, path.basename(report)));

  const record: SuiteRecord = {
    ts: now().toISOString(),
    suite,
    branch: git(checkout, ["branch", "--show-current"]),
    commit: git(checkout, ["rev-parse", "--short", "HEAD"]),
    checkout,
    wallMs,
    budgetMs: budgetMs(cfg, suite),
    hardBudgetMs: hardBudgetMs(cfg, suite),
    exit,
    tests: cases ? cases.length : null,
    failures: cases ? cases.filter((c) => c.failed).length : null,
    slowest: cases ? [...cases].sort((a, b) => b.ms - a.ms).slice(0, SLOWEST).map(({ name, file, ms }) => ({ name, file, ms })) : [],
    failed: cases ? cases.filter((c) => c.failed).map(({ name, file, message }) => ({ name, file, message })) : [],
    ...(files ? { files } : {}),
    ...(tree ? { tree } : {}),
    ...(lockWaitMs ? { lockWaitMs } : {}),
    runDir,
    timedTests: readTimeline(timeline).filter((s) => s.cat === "test").length,
    outputTail: tail(kept.replace(ANSI, ""), OUTPUT_LINES),
    flaky: flakyTests(readTimeline(timeline)),
    ...(exit === TIMED_OUT_EXIT ? { timedOut: true } : {}),
  };
  appendRecord(checkout, record);
  return record;
}

/** Each suite's latest run, from the records every checkout of the repo shares. */
/** Each suite's latest full run; a partial run of a few files says nothing about the suite. */
export function latestRecords(checkout: string, cfg: Config): Partial<Record<SuiteName, SuiteRecord>> {
  const out: Partial<Record<SuiteName, SuiteRecord>> = {};
  for (const suite of suiteNames(cfg)) {
    const lines = readRecords(checkout, suite).filter((r) => !r.files);
    if (lines.length) out[suite] = lines[lines.length - 1];
  }
  return out;
}

/**
 * The command that runs only the test files appended to it: tests.suites.<suite>.files, else for the unit suite its
 * own command, taking the files as paths in `checkout`; undefined when the suite has neither.
 */
export function filesCommand(cfg: Config, suite: SuiteName, checkout?: string): string[] | undefined {
  const own = cfg.tests?.suites?.[suite]?.files;
  if (own || suite !== "test" || !cfg.commands?.test) return own;
  return checkout ? takingPaths(checkout, cfg.commands.test) : cfg.commands.test;
}

/** Jest reads bare arguments as path regexes, where a route folder such as [loc] is a character class; this makes it take them as the files named. */
const JEST_BY_PATH = "--runTestsByPath";

/**
 * `command` ready for unit test files appended to it: a command that runs Jest, by its own words or the repo's
 * dependencies, gets --runTestsByPath unless it already picks files its own way; Vitest takes paths as they are.
 */
export function takingPaths(checkout: string, command: string[]): string[] {
  const names = (runner: string) => command.some((a) => path.basename(a) === runner);
  const jest = names("jest") || (!names("vitest") && testRunners(checkout).unit === "jest");
  const picksFiles = command.some((a) => a === JEST_BY_PATH || a.startsWith("--findRelatedTests"));
  return jest && !picksFiles ? [...command, JEST_BY_PATH] : command;
}

/** The suite's latest run on exactly `tree` that ran every one of `files`: a full run, or a partial run given them all. */
export function latestOnTree(checkout: string, suite: SuiteName, tree: string, files: string[]): SuiteRecord | undefined {
  return readRecords(checkout, suite).findLast((r) => r.tree === tree && (!r.files || files.every((f) => r.files!.includes(f))));
}

/** The suite's latest run at `commit`, full or partial, or undefined when none ran there. */
export function latestAt(checkout: string, suite: SuiteName, commit: string): SuiteRecord | undefined {
  return readRecords(checkout, suite).findLast((r) => r.commit === commit);
}

export function readRecords(checkout: string, suite: SuiteName): SuiteRecord[] {
  const file = recordsFile(checkout, suite);
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as SuiteRecord);
}

function appendRecord(checkout: string, record: SuiteRecord): void {
  const file = recordsFile(checkout, record.suite);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(record)}\n`);
}

const recordsFile = (checkout: string, suite: SuiteName) => storePath(checkout, "timings", `${suite}.jsonl`);

interface TestCase extends TestTime {
  failed: boolean;
  skipped: boolean;
  message: string;
}

/** A failed test and the first line of what its runner said. */
export interface FailedTest {
  name: string;
  file: string | null;
  message: string;
}

/** Every <testcase> in a JUnit report: its name, file, time, whether it failed or errored, and whether it was skipped. */
export function parseJunit(xml: string): TestCase[] {
  const cases: TestCase[] = [];
  const re = /<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g;
  for (const m of xml.matchAll(re)) {
    const attrs = attributes(m[1]);
    const body = m[3] ?? "";
    cases.push({
      name: [attrs.classname, attrs.name].filter(Boolean).join(" > "),
      file: attrs.file ?? null,
      ms: Math.round(Number(attrs.time ?? 0) * 1000),
      failed: /<(failure|error)\b/.test(body),
      skipped: /<skipped\b/.test(body),
      message: failureMessage(body),
    });
  }
  return cases;
}

/** A <failure> or <error>'s message attribute, else the first line of its text. */
function failureMessage(body: string): string {
  const m = /<(failure|error)\b([^>]*?)(\/>|>([\s\S]*?)<\/\1>)/.exec(body);
  if (!m) return "";
  const attr = attributes(m[2]).message;
  return (attr || unescapeXml(m[4] ?? "").replace(/<!\[CDATA\[|\]\]>/g, "")).trim().split("\n")[0].slice(0, 300);
}

function attributes(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of text.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[m[1]] = unescapeXml(m[2] ?? m[3]);
  return out;
}

const unescapeXml = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/** One line per run: the verdict, wall time against budget, counts, and the slowest tests when it went over. */
export function describe(r: SuiteRecord): string {
  const secs = (ms: number) => `${Math.round(ms / 100) / 10}s`;
  const v = verdict(r);
  const lines = r.hardBudgetMs ? `${secs(r.budgetMs)} soft, ${secs(r.hardBudgetMs)} hard` : secs(r.budgetMs);
  const head = `${r.suite}: ${v}, ${secs(r.wallMs)} of ${lines}, ${r.tests ?? "?"} tests${r.failures ? `, ${r.failures} failed` : ""} (${r.branch ?? "?"} ${r.commit ?? ""})`.trimEnd();
  const unprofiled = r.timedTests === 0 ? `\n  fix: the run left no test spans in its timeline; add groundwork's timeline reporter (.groundwork/timing/) to the ${r.suite} runner's config` : "";
  const lastLines = (r.outputTail ?? "(none kept)").split("\n").map((l) => `    ${l}`).join("\n");
  if (v === "exited" && r.flaky?.length) return `${head}\n  no test failed, but these failed a try and passed a retry, and the runner fails a run with a flaky test:\n${r.flaky.map((t) => `    ${t.name}${t.file ? ` (${t.file})` : ""}${t.project ? ` [${t.project}]` : ""}`).join("\n")}`;
  if (v === "timed-out") return `${head}\n  the run passed its timeout and its process group was stopped; its last lines:\n${lastLines}`;
  if (v === "exited") return `${head}\n  the run exited ${r.exit} with no failing test in its report; its last lines:\n${lastLines}`;
  if (v === "did-not-run") return `${head}\n  the run exited ${r.exit} before any test ran, so its setup failed: the build, the server or the database lease; its last lines:\n${lastLines}`;
  if (v === "unmeasured") return `${head}\n  fix: the run wrote no JUnit report; configure the runner's junit reporter to write tests.suites.${r.suite}.junit`;
  if (v !== "over-hard-budget" && v !== "over-soft-budget") return `${head}\n  profile: groundwork tests profile ${r.suite}${unprofiled}`;
  const slow = r.slowest.map((t) => `  ${secs(t.ms).padStart(7)}  ${t.name}${t.file ? ` (${path.basename(t.file)})` : ""}`);
  const fix =
    v === "over-hard-budget"
      ? "  fix: move these to a cheaper layer, or remove the cost they share (setup, waits, serial settings)"
      : "  over the soft line, which passes: the run is recorded for the suite's optimizer, and a change's own tests are held to tests.changeBudgetSec";
  return [head, "  slowest:", ...slow, fix, `  profile: groundwork tests profile ${r.suite}${unprofiled}`].join("\n");
}

/** The tests whose timeline shows a failed try followed by a passing one, once each. */
export function flakyTests(spans: Span[]): FlakyTest[] {
  const tries = new Map<string, Span[]>();
  for (const s of spans.filter((s) => s.cat === "test" && s.status)) {
    const key = `${s.file ?? ""}\0${s.project ?? ""}\0${s.name}`;
    tries.set(key, [...(tries.get(key) ?? []), s]);
  }
  const out: FlakyTest[] = [];
  for (const runs of tries.values()) {
    const ordered = runs.sort((a, b) => Number(a.attrs?.retry ?? 0) - Number(b.attrs?.retry ?? 0));
    const failedFirst = ordered.findIndex((s) => s.status !== "passed" && s.status !== "skipped");
    if (failedFirst === -1 || !ordered.slice(failedFirst + 1).some((s) => s.status === "passed")) continue;
    const t = ordered[0];
    out.push({ name: t.name, file: t.file ?? null, ...(t.project ? { project: t.project } : {}) });
  }
  return out;
}
