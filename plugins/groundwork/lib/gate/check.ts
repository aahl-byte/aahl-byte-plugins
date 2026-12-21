// The gate: runs the configured steps on a change and names the fix for every failure.
import path from "node:path";
import fs from "node:fs";
import { git } from "../checkout.ts";
import { readChange, type Change } from "../diff.ts";
import { CHANGE_STEPS, type StepOutcome } from "./steps/index.ts";
import { gateEnv, PLUGIN, tail } from "../rh.ts";
import { missingScript, violations } from "../rules/evaluate.ts";
import { keepPassed, passedBefore, verdictKey } from "./verdicts.ts";
import { baselinedIds, ratchetStatus } from "../rules/ratchet.ts";
import { loadRules, type Registry } from "../rules/registry.ts";
import { runProgram } from "../sessions.ts";
import { checkGuards } from "../tests/guards.ts";
import { blocks, describe, filesCommand, lightSuite, overSoftBudget, runSuite, suiteFix, verdict } from "../tests/suites.ts";
import { specsReached } from "./steps/related-test.ts";
import { observeOverBudget } from "../tests/observe.ts";
import { HEAVY, underLock } from "../lock.ts";
import { syncCheckoutDeps } from "../isolation/deps.ts";
import type { CommandName, Config, GateStep, SuiteName } from "../types.ts";

/** Raised when a field of the report changes meaning or goes away; added fields keep it. */
export const CHECK_VERSION = 1;

/** One thing the change must fix: the rule or step that failed, where, and what to do. */
export interface Failure {
  rule: string;
  file?: string;
  line?: number;
  message: string;
  fix: string;
}

/** One step's verdict; a step with nothing to read is ok and says why it was skipped. */
export interface StepResult {
  step: GateStep;
  ok: boolean;
  ms: number;
  skipped?: string;
  failures?: Failure[];
  /** the step passed on this same tree, base, config and rules before, so its earlier verdict stands */
  cached?: boolean;
}

/**
 * What `groundwork check --json` prints. `ok` is true only when every step is. `head` is the commit judged; a pass
 * holds for that commit only when `dirty` is false, since uncommitted changes were judged with it.
 */
export interface CheckReport {
  version: typeof CHECK_VERSION;
  ok: boolean;
  base: string;
  baseSha: string | null;
  head: string | null;
  dirty: boolean;
  files: string[];
  steps: StepResult[];
}

export interface CheckOptions {
  /** the ref the change is measured from, already resolved to a commit or the merge base */
  base: string;
  /** the ref as the person or config named it, reported as `base` */
  baseRef: string;
  steps: GateStep[];
  files?: string[];
  staged?: boolean;
  /** where a suite step's output goes; stderr when stdout carries the report */
  output?: "stdout" | "stderr";
  /** what kind of change this is, such as refactor; gate.exempt names the steps each tag skips */
  tags?: string[];
  /** false runs every step even when it passed on this same state before */
  reuse?: boolean;
  /** the commit redGreen's tests must fail on, in place of the merge base, such as the head a rework starts from */
  redBase?: string;
}


const RULE_STEPS: GateStep[] = ["rules", "ratchet", "testCost"];
const SUITES: SuiteName[] = ["test", "e2e"];
/** Steps that may rebuild or relink the build output, whose generated types typecheck reads. */
const WRITES_BUILD: GateStep[] = ["build", "e2e", "testTime"];
/** Steps whose command is given the changed files it reads. */
const PER_FILE: GateStep[] = ["lint", "testRelated"];
const DEFAULT_TIMEOUT_MIN = 30;

/** The steps a config turns on: `gate.steps`, or each part the config has. */
export function defaultSteps(cfg: Config): GateStep[] {
  if (cfg.gate?.steps?.length) return cfg.gate.steps;
  const steps: GateStep[] = ["rules", "ratchet"];
  if (cfg.tests) steps.push("testCost");
  for (const c of ["typecheck", "lint", "testRelated"] as const) if (cfg.commands?.[c]) steps.push(c);
  if (cfg.doors) steps.push("doors");
  return steps;
}

/**
 * Runs every step on the change and returns the report; never throws for a step, since a step that cannot run is a
 * failed step. The repo's commands run side by side, each in its own process, while the rule steps run in this one;
 * a step that may rebuild the build starts once typecheck is done.
 */
export async function runCheck(checkout: string, cfg: Config, asked: CheckOptions): Promise<CheckReport> {
  const opts = { ...asked, steps: withSectionLock(cfg, asked.steps) };
  await syncCheckoutDeps(checkout);
  const change = readChange(checkout, opts.base, { files: opts.files, staged: opts.staged });
  const registry = opts.steps.some((s) => s === "rules" || s === "ratchet") ? await loadRules(checkout) : null;
  const results = new Map<GateStep, StepResult>();
  const exempt = exemptions(cfg, opts.tags ?? []);
  for (const [step, tag] of exempt) if (opts.steps.includes(step)) results.set(step, { step, ok: true, ms: 0, skipped: `exempt: ${tag}` });
  // A step that passed on exactly this tree, base, config and rules passes again without running.
  const key = opts.reuse === false ? null : verdictKey(checkout, cfg, opts);
  if (key) for (const [step, r] of passedBefore(checkout, key)) if (opts.steps.includes(step) && step !== "sections" && !results.has(step)) results.set(step, { ...r, cached: true });
  const commandSteps = opts.steps.filter((s) => !RULE_STEPS.includes(s) && !results.has(s));
  const run = (step: GateStep) => timed(step, () => commandStep(step, checkout, cfg, change, opts));
  // A step that rebuilds or relinks the build waits for typecheck, which reads the build's generated types.
  const typecheck = commandSteps.includes("typecheck") ? run("typecheck") : Promise.resolve(null);
  // testTime also waits for the e2e step, whose run of the changed specs it reuses rather than running them again.
  const e2e = commandSteps.includes("e2e") ? typecheck.then(() => run("e2e")) : Promise.resolve(null);
  const order = (step: GateStep): Promise<StepResult> => {
    if (step === "typecheck") return typecheck as Promise<StepResult>;
    if (step === "e2e") return e2e as Promise<StepResult>;
    if (step === "testTime") return Promise.all([typecheck, e2e]).then(() => run(step));
    return WRITES_BUILD.includes(step) ? typecheck.then(() => run(step)) : run(step);
  };
  const commands = Promise.all(commandSteps.map(order));
  // The rule steps run in this process while the repo's commands run in theirs.
  for (const step of opts.steps.filter((s) => RULE_STEPS.includes(s) && !results.has(s))) {
    results.set(step, await timed(step, () => ruleStep(step, checkout, cfg, change, registry!)));
  }
  for (const r of await commands) results.set(r.step, r);
  const steps = opts.steps.map((s) => results.get(s)!);
  if (key) keepPassed(checkout, key, steps.filter((s) => !s.cached && s.step !== "sections" && !exempt.has(s.step)));
  return {
    version: CHECK_VERSION,
    ok: steps.every((s) => s.ok),
    base: opts.baseRef,
    baseSha: git(checkout, ["rev-parse", "--verify", "--quiet", `${opts.base}^{commit}`]),
    head: git(checkout, ["rev-parse", "--verify", "--quiet", "HEAD"]),
    dirty: git(checkout, ["status", "--porcelain", "--untracked-files=normal"]) !== null,
    files: change.files,
    steps,
  };
}

export const withSectionLock = (cfg: Config, steps: GateStep[]): GateStep[] => (cfg.sections && !steps.includes("sections") ? ["sections", ...steps] : steps);

/** Each step a tag of this change exempts, and the tag that does. */
function exemptions(cfg: Config, tags: string[]): Map<GateStep, string> {
  const out = new Map<GateStep, string>();
  for (const tag of tags) for (const step of cfg.gate?.exempt?.[tag] ?? []) if (step !== "sections" && !out.has(step)) out.set(step, tag);
  return out;
}

async function timed(step: GateStep, run: () => Promise<StepOutcome>): Promise<StepResult> {
  const started = Date.now();
  let outcome: StepOutcome;
  try {
    outcome = await run();
  } catch (e) {
    outcome = [{ rule: step, message: `the ${step} step could not run: ${(e as Error).message}`, fix: `fix what stops ${step} from running, or drop it from gate.steps` }];
  }
  const ms = Date.now() - started;
  if (!Array.isArray(outcome)) return { step, ok: true, ms, skipped: outcome.skipped };
  return outcome.length ? { step, ok: false, ms, failures: outcome } : { step, ok: true, ms };
}

async function ruleStep(step: GateStep, checkout: string, cfg: Config, change: Change, registry: Registry): Promise<StepOutcome> {
  if (step === "testCost") {
    return checkGuards(checkout, cfg, change.added).map((f) => ({ rule: `tests-${f.guard}`, file: f.file, line: f.line, message: `adds: ${f.text}`, fix: f.fix }));
  }
  if (step === "ratchet") return ratchetFailures(checkout, cfg, registry, change);
  const problems: Failure[] = registry.problems.map((p) => ({ rule: "rules", message: p, fix: "fix the entry in .groundwork/rules/; groundwork rules list names each problem" }));
  // A baselined rule is the ratchet's: its existing violations may move, so it is counted across the repo instead.
  const baselined = baselinedIds(checkout, cfg);
  const scope = { checkout, root: checkout, files: change.files, lines: change.added, wholeFiles: false };
  const found: Failure[] = [];
  const notInForce: string[] = [];
  for (const rule of registry.rules.filter((r) => !baselined.has(r.id))) {
    const missing = missingScript(rule, checkout);
    if (missing) {
      notInForce.push(`${rule.id} runs ${missing}, which this checkout lacks`);
      continue;
    }
    for (const v of await violations(rule, scope)) found.push({ rule: v.rule, file: v.file, line: v.line, message: v.message, fix: rule.fix });
  }
  const failures = [...problems, ...found];
  if (!failures.length && notInForce.length) return { skipped: `not in force here: ${notInForce.join("; ")}` };
  return failures;
}

async function ratchetFailures(checkout: string, cfg: Config, registry: Registry, change: Change): Promise<StepOutcome> {
  const status = await ratchetStatus(checkout, cfg, registry, change.base);
  if (!status.rules.length) return { skipped: "no rule has a baseline" };
  return status.rules.flatMap((r) =>
    r.over.map((o) => {
      const inChange = o.seen.filter((place) => change.files.includes(place.replace(/:\d+$/, "")));
      const places = [...inChange, ...o.seen.filter((place) => !inChange.includes(place))];
      const [file, line] = (places[0] ?? "").split(":");
      return {
        rule: r.rule,
        ...(file ? { file } : {}),
        ...(line ? { line: Number(line) } : {}),
        message: `${o.count} of ${o.fingerprint} where ${Math.max(o.baseline, o.atBase)} are allowed (baseline ${o.baseline}, ${o.atBase} at the merge base), at ${places.join(", ")}`,
        fix: registry.rules.find((x) => x.id === r.rule)?.fix ?? "fix the new violation",
      };
    }),
  );
}

/**
 * A step that runs beside the others: one groundwork computes from the change, the suite runner for a configured
 * suite, the doors checker, or the repo's own command.
 */
async function commandStep(step: GateStep, checkout: string, cfg: Config, change: Change, opts: CheckOptions): Promise<StepOutcome> {
  const own = CHANGE_STEPS[step];
  if (own) return own({ checkout, cfg, change, opts });
  if (step === "doors") return doorsStep(checkout, cfg, change, opts.base);
  if (step === "e2e") return e2eStep(checkout, cfg, change, opts);
  if ((SUITES as GateStep[]).includes(step) && cfg.tests?.suites?.[step as SuiteName]) return suiteStep(step as SuiteName, checkout, cfg, opts);
  const argv = cfg.commands?.[step as CommandName];
  if (!argv?.length) return [{ rule: step, message: `gate.steps names ${step} but commands.${step} is not set`, fix: `add commands.${step} to .groundwork/config.jsonc, or drop ${step} from gate.steps` }];
  let files: string[] = [];
  if (PER_FILE.includes(step)) {
    files = filesFor(step, checkout, cfg, change);
    if (!files.length) return { skipped: "no changed file it reads" };
  }
  return runCommand(step, [...argv, ...files], checkout, cfg, opts.base);
}

/** The changed files still on disk, narrowed by gate.files.<step> when the config names globs for it. */
function filesFor(step: GateStep, checkout: string, cfg: Config, change: Change): string[] {
  const globs = cfg.gate?.files?.[step];
  return change.files.filter((f) => fs.existsSync(path.join(checkout, f)) && (!globs?.length || globs.some((g) => path.matchesGlob(f, g))));
}

/** The repo's commands that load the machine; each shares the heavy lock, so none lands on a full suite's run. */
const CPU_HEAVY: GateStep[] = ["typecheck", "lint", "testRelated", "build"];

/** testRelated runs a few of the unit suite's files, so a light unit suite's related run takes no lock. */
const takesHeavy = (step: GateStep, cfg: Config): boolean => CPU_HEAVY.includes(step) && !(step === "testRelated" && lightSuite(cfg, "test"));

async function runCommand(step: GateStep, argv: string[], checkout: string, cfg: Config, base: string): Promise<Failure[]> {
  const [program, ...args] = takesHeavy(step, cfg) ? underLock(HEAVY, argv, { shared: true }) : argv;
  const r = await runProgram(program, args, { cwd: checkout, env: { ...gateEnv(cfg, base), FORCE_COLOR: "0" }, timeoutMs: (cfg.gate?.timeoutMin ?? DEFAULT_TIMEOUT_MIN) * 60_000 });
  if (r.exit === 0) return [];
  const how = r.timedOut ? `ran past gate.timeoutMin (${cfg.gate?.timeoutMin ?? DEFAULT_TIMEOUT_MIN} min)` : r.exit === null ? "could not start" : `exited ${r.exit}`;
  return [{ rule: step, message: `\`${argv.slice(0, 4).join(" ")}${argv.length > 4 ? " ..." : ""}\` ${how}:\n${tail(`${r.stdout}\n${r.stderr}`, 40)}`, fix: `fix what ${step} reports above` }];
}

async function suiteStep(suite: SuiteName, checkout: string, cfg: Config, opts: CheckOptions): Promise<Failure[]> {
  const record = await runSuite(checkout, cfg, suite, undefined, opts.output ?? "stdout");
  const v = verdict(record);
  if (v === "over-hard-budget") observeOverBudget(checkout, record, "hard");
  else if (overSoftBudget(record)) observeOverBudget(checkout, record, "soft");
  if (!blocks(record)) return [];
  return [{ rule: suite === "test" ? "tests-test" : "tests-e2e", ...(record.slowest[0]?.file ? { file: record.slowest[0].file } : {}), message: describe(record), fix: suiteFix(record) }];
}

/**
 * The e2e step runs only the specs the change reaches: none for a change that touches no screen. It runs them through
 * the e2e suite's single-file command as a partial run, or appended to commands.e2e when the suite has none.
 */
async function e2eStep(checkout: string, cfg: Config, change: Change, opts: CheckOptions): Promise<StepOutcome> {
  const specs = specsReached(checkout, cfg, change);
  if (!specs.length) return { skipped: "the change reaches no screen a spec covers" };
  if (cfg.tests?.suites?.e2e && filesCommand(cfg, "e2e")) {
    const record = await runSuite(checkout, cfg, "e2e", undefined, opts.output ?? "stdout", { files: specs });
    if (!blocks(record)) return [];
    return [{ rule: "tests-e2e", ...(record.failed?.[0]?.file ? { file: record.failed[0].file } : {}), message: `${specs.length} spec${specs.length === 1 ? "" : "s"} the change reaches: ${describe(record)}`, fix: suiteFix(record) }];
  }
  const argv = cfg.commands?.e2e;
  if (!argv?.length) return [{ rule: "e2e", message: "gate.steps names e2e but commands.e2e is not set", fix: "add commands.e2e, or tests.suites.e2e.files for a command that runs the specs appended to it" }];
  return runCommand("e2e", [...argv, ...specs], checkout, cfg, opts.base);
}

/** groundwork's doors checker, as its own process, on the changed files measured from the change's base. */
async function doorsStep(checkout: string, cfg: Config, change: Change, base: string): Promise<StepOutcome> {
  if (!cfg.doors) return [{ rule: "doors", message: "gate.steps names doors but the config has no doors section", fix: "add a doors section with groundwork install --part doors, or drop doors from gate.steps" }];
  if (!change.files.length) return { skipped: "no changed file" };
  const args = [path.join(PLUGIN, "lib/doors/check.mjs"), "--repo", checkout, `--files=${change.files.join(",")}`, `--base=${base}`];
  const r = await runProgram(process.execPath, args, { cwd: checkout, timeoutMs: (cfg.gate?.timeoutMin ?? DEFAULT_TIMEOUT_MIN) * 60_000 });
  if (r.exit === 0) return [];
  return [{ rule: "doors", message: tail(`${r.stdout}\n${r.stderr}`, 40), fix: "use the door the finding names; when none fits, stop and report the flag id and file:line, and leave the code unsigned" }];
}

/** The report as people read it: each step, then each failure with its fix. */
export function describeCheck(r: CheckReport): string {
  const lines = [`check: ${r.ok ? "pass" : "FAIL"} against ${r.base}, ${r.files.length} changed file(s)`];
  for (const s of r.steps) {
    lines.push(`  ${s.ok ? "ok  " : "FAIL"} ${s.step} ${s.cached ? "cached" : `${(s.ms / 1000).toFixed(1)}s`}${s.skipped ? ` (skipped: ${s.skipped})` : ""}`);
    for (const f of s.failures ?? []) lines.push(`       [${f.rule}]${f.file ? ` ${f.file}${f.line ? `:${f.line}` : ""}` : ""} ${f.message.split("\n").join("\n         ")}\n       fix: ${f.fix}`);
  }
  return lines.join("\n");
}
