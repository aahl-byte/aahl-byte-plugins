// Code checks on one optimizer commit: it touches only test files and test config, passes the test-cost guards, and
// drops no assertion, weakens no matcher and mocks no module under test without a mutation proof to answer for it.
import path from "node:path";
import { groundwork, must, MINUTE } from "../../lib/rh.ts";
import { fileMatcher, testGlobs } from "../../lib/gate/test-files.ts";
import type { Config, Rh } from "../../lib/types.ts";
import type { ChangeAnswer } from "../../lib/optimize/types.ts";

export const meta = {
  id: "optimize.checks",
  why: "Refuses an optimizer change that reaches app code or loosens what a test asserts without proof, before any time is spent measuring it.",
  effects: ["runs:git diff", "runs:groundwork tests check"],
};

const RUNNER_CONFIG = /(^|\/)(playwright|vitest|jest)[^/]*\.config\.[cm]?[jt]s$/;
/** Matchers a test may not trade a stronger one for. */
const WEAK = /\.(toBeTruthy|toBeFalsy|toBeDefined|toBeVisible|toBeAttached|toBeInTheDocument)\(/;
const STRONG = /\.(toHaveText|toContainText|toHaveValue|toHaveCount|toHaveURL|toHaveAttribute|toEqual|toStrictEqual|toBe|toMatch|toMatchObject|toHaveBeenCalledWith|toHaveLength)\(/;
const ASSERTION = /\b(expect|assert)(\.\w+)?\s*\(/g;
const MOCK = /\b(?:vi|jest)\.mock\(\s*["'`]([^"'`]+)["'`]/;

export interface CheckResult {
  ok: boolean;
  problems: string[];
  /** test files whose assertions shrank or weakened; each needs a touched test with a mutation in the answer */
  needsProof: string[];
  files: string[];
}

/** The files a test-only change may touch: the test globs, the e2e folder, runner configs and tests.optimizer.testPaths. */
export function testOnly(cfg: Config): (file: string) => boolean {
  const isTest = fileMatcher([...testGlobs(cfg), ...(cfg.tests?.optimizer?.testPaths ?? []), ".groundwork/timing/**"]);
  const specDir = cfg.e2e?.specDir?.replace(/\/$/, "");
  return (f) => isTest(f) || RUNNER_CONFIG.test(f) || (!!specDir && f.startsWith(`${specDir}/`));
}

/** Checks the commit `sha` against its parent. */
export async function checkChange(rh: Pick<Rh, "io" | "cfg">, { wt, sha, answer }: { wt: string; sha: string; answer: ChangeAnswer }): Promise<CheckResult> {
  const git = async (...args: string[]) => (await must(rh.io, "git", args, { cwd: wt })).stdout;
  const files = (await git("diff", "--name-only", `${sha}~1`, sha)).split("\n").filter(Boolean);
  const problems: string[] = [];

  const allowed = testOnly(rh.cfg);
  const app = files.filter((f) => !allowed(f));
  if (app.length) problems.push(`touches app code, which belongs in a proposal: ${app.join(", ")}`);
  // A test file the build reads is app code to the build, unless the config names it as a test path.
  const inputs = rh.cfg.tests?.build?.inputs;
  if (inputs?.length) {
    const explicit = fileMatcher(rh.cfg.tests?.optimizer?.testPaths ?? []);
    const built = (await git("diff", "--name-only", `${sha}~1`, sha, "--", ...inputs)).split("\n").filter((f) => f && !explicit(f));
    if (built.length) problems.push(`changes what the build reads, so the app's build changes: ${built.join(", ")}`);
  }

  const [program, ...args] = groundwork("tests", "check", "--base", `${sha}~1`, "--json", "--no-observe");
  const guards = await rh.io.run(program, args, { cwd: wt, timeoutMs: 5 * MINUTE });
  if (guards.exit !== 0) {
    let listed: { guard: string; file: string; line: number; text: string }[] = [];
    try {
      listed = JSON.parse(guards.stdout).failures ?? [];
    } catch {
      problems.push(`the test-cost guards could not run: ${guards.stderr.trim().slice(0, 300)}`);
    }
    for (const f of listed) problems.push(`guard ${f.guard} at ${f.file}:${f.line}: ${f.text.trim()}`);
  }

  const needsProof: string[] = [];
  const proven = new Set(answer.tests.filter((t) => t.kind !== "new").map((t) => t.file));
  for (const file of files.filter(allowed)) {
    const before = await rh.io.run("git", ["show", `${sha}~1:${file}`], { cwd: wt });
    const after = await rh.io.run("git", ["show", `${sha}:${file}`], { cwd: wt });
    const was = before.exit === 0 ? before.stdout : "";
    const is = after.exit === 0 ? after.stdout : "";
    const count = (t: string) => (t.match(ASSERTION) ?? []).length;
    const removed = diffLines(was, is, "-");
    const added = diffLines(was, is, "+");
    const weaker = added.some((l) => WEAK.test(l)) && removed.some((l) => STRONG.test(l));
    if ((was && count(is) < count(was)) || weaker) {
      needsProof.push(file);
      if (!proven.has(file)) problems.push(`${file} ${weaker ? "trades a stronger matcher for a weaker one" : `asserts less (${count(was)} to ${count(is)})`} with no mutation proof in the answer`);
    }
    const subject = path.basename(file).replace(/\.(test|spec)\.[cm]?[jt]sx?$/, "");
    for (const line of added) {
      const mocked = MOCK.exec(line)?.[1];
      if (mocked && path.basename(mocked).replace(/\.[cm]?[jt]sx?$/, "") === subject) problems.push(`${file} mocks ${mocked}, the module it tests`);
    }
  }
  return { ok: problems.length === 0, problems, needsProof, files };
}

/** The lines only one side has, by a multiset difference; enough to see what a change added or took away. */
function diffLines(was: string, is: string, side: "+" | "-"): string[] {
  const [from, to] = side === "+" ? [was, is] : [is, was];
  const pool = new Map<string, number>();
  for (const l of from.split("\n")) pool.set(l, (pool.get(l) ?? 0) + 1);
  const out: string[] = [];
  for (const l of to.split("\n")) {
    const n = pool.get(l) ?? 0;
    if (n) pool.set(l, n - 1);
    else out.push(l);
  }
  return out;
}
