#!/usr/bin/env node
// The test optimizer runner harness: makes a suite faster on a test-only branch, one candidate at a time, keeping a
// change only when the suite stays green, every loosened test is answered by a mutation proof, the saving beats the
// noise, a cold auditor finds nothing it can't fix, and the gate passes.
import { harnessCli } from "../lib/harness/cli.ts";
import { readConfig } from "../lib/config.ts";
import { groundwork, hasChanges, must, MINUTE, tail } from "../lib/rh.ts";
import { suiteNames } from "../lib/tests/suites.ts";
import { candidates, flakesIn } from "../jobs/optimize/candidates.ts";
import { changePrompt, makeChange } from "../jobs/optimize/change.ts";
import { checkChange } from "../jobs/optimize/checks.ts";
import { proveAll } from "../jobs/optimize/proofs.ts";
import { measurePair, runAt } from "../jobs/optimize/measure.ts";
import { auditLoop } from "../jobs/optimize/audit.ts";
import { measureProposals } from "../jobs/optimize/proposals.ts";
import { buildReport, reportMarkdown, routeChanges } from "../jobs/optimize/report.ts";
import type { Harness, HarnessOptions, Io, Rh, RoundParams, RunLine, SuiteName, Wt } from "../lib/types.ts";
import type { Candidate, OptimizeCache } from "../lib/optimize/types.ts";

export const meta = {
  why: "Runs the test optimizer with every git step, measurement and proof in code, and a fresh session per change and per audit.",
  layer: "verify",
  takes: ["optimize-tests"],
};

export interface OptimizeParams extends RoundParams {
  suite: SuiteName;
  branch: string;
  backlog?: string;
  maxChanges: number;
  maxHours: number;
  /** baseline and candidate runs per measurement */
  pairs: number;
}

const DEFAULTS = { maxChanges: 5, maxHours: 4, pairs: 3 };

type Line = RunLine & { item: string; report?: string };

export async function optimize(rh: Rh, p: OptimizeParams): Promise<RunLine[]> {
  const cache = rh.loadCache<OptimizeCache>({ changes: [], dropped: [], proposals: [], configChanges: [], runs: [], done: [] });
  cache.startedAt ??= rh.io.now().toISOString();
  const suites = suiteNames(rh.cfg);
  const log: Line = { item: p.branch };

  const line = await rh.inNamedWorktree(p.branch, log, async (wt) => {
    const git = async (...args: string[]) => (await must(rh.io, "git", args, { cwd: wt.path })).stdout.trim();
    // A resumed round starts from its last kept change, whatever a stopped candidate left in the tree.
    cache.head ??= await git("rev-parse", "HEAD");
    const restore = async () => {
      await git("checkout", "--quiet", p.branch);
      await git("reset", "--quiet", "--hard", cache.head!);
      await git("clean", "-fdq");
    };
    await restore();

    if (!cache.baseline) {
      const runs = [];
      for (let i = 0; i < p.pairs; i++) runs.push(await runAt(rh, { wt: wt.path, sha: cache.head, suites }));
      await git("checkout", "--quiet", p.branch);
      cache.baseline = runs;
      cache.runs.push(...runs);
      rh.saveCache(cache);
    }
    if (!cache.baseline.some((r) => r.green)) return { outcome: "baseline-red", error: `every baseline run was red: ${cache.baseline.flatMap((r) => r.failed.map((f) => f.test)).join(", ")}`, keep: true };

    cache.candidates ??= candidates({ wt: wt.path, baselineShort: await git("rev-parse", "--short", cache.head), suites, flakes: flakesIn(cache.baseline), backlog: p.backlog });
    rh.saveCache(cache);
    const deadline = Date.parse(cache.startedAt!) + p.maxHours * 60 * MINUTE;
    // Stops only between candidates, so no change is left half measured.
    for (const candidate of cache.candidates.filter((c) => !p.only.length || p.only.includes(c.id))) {
      if (cache.done.includes(candidate.id)) continue;
      if (cache.changes.length >= p.maxChanges || rh.io.now().getTime() >= deadline) break;
      await tryCandidate(rh, { wt, p, cache, candidate, suites, restore });
      cache.done.push(candidate.id);
      rh.saveCache(cache);
      writeReport(rh, cache, p);
    }

    await measureProposals(rh, { proposals: cache.proposals, suites, pairs: p.pairs });
    const removed = (await git("diff", "--name-only", "--diff-filter=D", `${rh.base}...HEAD`)).split("\n").filter(Boolean);
    cache.configChanges = routeChanges(rh.cfg, removed);
    rh.saveCache(cache);
    log.report = writeReport(rh, cache, p);
    return cache.changes.length ? { outcome: "improved", keep: true } : { outcome: "nothing-worth-doing" };
  });

  // Nothing kept leaves the branch at its base, so removing the worktree deletes the branch with it.
  if (line.outcome === "nothing-worth-doing" && !rh.keep) await rh.worktrees.remove(p.branch).catch((e: Error) => rh.log(`removing ${p.branch}: ${e.message}`));
  return [line];
}

/** One candidate from session to kept commit, or back to the last kept change with the reason it was dropped. */
async function tryCandidate(
  rh: Rh,
  { wt, p, cache, candidate, suites, restore }: { wt: Wt; p: OptimizeParams; cache: OptimizeCache; candidate: Candidate; suites: SuiteName[]; restore: () => Promise<void> },
): Promise<void> {
  const git = async (...args: string[]) => (await must(rh.io, "git", args, { cwd: wt.path })).stdout.trim();
  const drop = async (reason: string) => {
    await restore();
    cache.dropped.push({ candidate, reason });
    rh.log(`${candidate.id} dropped: ${reason.split("\n")[0]}`);
  };

  const flakes = flakesIn(cache.runs);
  const flakesNote = flakes.length ? `flaky so far: ${flakes.map((f) => `${f.file} "${f.test}" (${f.count}/${f.runs})`).join("; ")}` : "no flaky tests seen so far";
  const asked = await makeChange(rh, { wt, candidate, base: rh.base, prompt: changePrompt({ candidate, baseline: cache.baseline!, flakesNote, measure: cache.changes.at(-1)?.measure }) });
  const answer = asked.answer;
  if (!answer) return drop("the session gave no answer");
  if (answer.outcome === "nothing") return drop(`nothing worth doing: ${answer.summary}`);
  if (answer.outcome === "proposal") {
    await restore();
    cache.proposals.push({ candidate, summary: answer.proposal!.summary, files: answer.proposal!.files, estimateSec: answer.proposal!.estimateSec, savedMs: null, patch: null });
    return;
  }
  if (!(await hasChanges(rh.io, wt.path))) return drop("the session said it changed something, and the tree is unchanged");

  await git("add", "-A");
  await git("commit", "--quiet", "-m", answer.subject);
  const sha = await git("rev-parse", "HEAD");

  const checked = await checkChange(rh, { wt: wt.path, sha, answer });
  if (!checked.ok) return drop(`checks: ${checked.problems.join("; ")}`);
  const proofs = await proveAll(rh, { wt: wt.path, tests: answer.tests });
  const bad = proofs.filter((x) => x.result !== "proven");
  if (bad.length) return drop(`mutation proofs: ${bad.map((x) => `${x.test.file} "${x.test.test}" ${x.result}: ${x.detail}`).join("; ")}`);

  const measure = await measurePair(rh, { wt: wt.path, returnTo: p.branch, baseline: `${sha}~1`, candidate: sha, suites, pairs: p.pairs, kind: answer.kind });
  cache.runs.push(...measure.baseline, ...measure.candidate);
  if (!measure.keep) return drop(`measured: ${measure.why}`);

  const audit = await auditLoop(rh, { wt, base: rh.base, candidate, answer, proofs, measure, suites });
  if (audit.verdict === "unresolved") return drop(`auditor, after ${audit.rounds} round${audit.rounds === 1 ? "" : "s"}: ${audit.findings.map((f) => `${f.file ? `${f.file} "${f.test}": ` : ""}${f.problem}`).join("; ")}`);

  // The delivery lane runs the gate tagged optimize, which exempts the per-change test-time allowance.
  const [program, ...args] = groundwork("check", "--tags", "optimize", "--base", rh.base);
  const gate = await rh.io.run(program, args, { cwd: wt.path, timeoutMs: 60 * MINUTE });
  if (gate.exit !== 0) return drop(`gate: ${tail(`${gate.stdout}\n${gate.stderr}`, 15)}`);

  cache.head = await git("rev-parse", "HEAD");
  cache.changes.push({
    candidate,
    commit: cache.head,
    subject: audit.answer.subject,
    summary: audit.answer.summary,
    kind: audit.answer.kind,
    savedMs: measure.savedMs,
    mutations: audit.proofs,
    auditorVerdict: audit.verdict === "fixed" ? "fixed" : "sound",
    rounds: audit.rounds,
    measure,
  });
  rh.log(`${candidate.id} kept: ${measure.why}`);
}

function writeReport(rh: Rh, cache: OptimizeCache, p: OptimizeParams): string {
  const report = buildReport({ cache, suite: p.suite, base: rh.base, branch: p.branch });
  rh.rec.write("report.json", report);
  rh.rec.write("report.md", reportMarkdown(report));
  return rh.rec.file("report.json");
}

async function prepare(opts: HarnessOptions, io: Io) {
  await io.run("git", ["fetch", "--quiet", "origin"], { cwd: opts.repo });
  const cfg = readConfig(opts.repo);
  const suite = opts.args?.[0] as SuiteName | undefined;
  if (!suite || !suiteNames(cfg).includes(suite)) throw new Error(`name a suite to optimize: ${suiteNames(cfg).join(" or ") || "the config has no tests.suites"}`);
  const num = (flag: string, fallback: number) => {
    const v = opts.flags?.[flag];
    if (v === undefined) return fallback;
    const n = Number(v);
    if (!(n > 0)) throw new Error(`--${flag} takes a positive number, not ${v}`);
    return n;
  };
  const date = io.now().toISOString().slice(0, 10);
  return {
    cfg,
    base: opts.base ?? cfg.gate?.base ?? "origin/main",
    prBase: "",
    only: opts.only ?? [],
    suite,
    branch: typeof opts.flags?.branch === "string" ? opts.flags.branch : `optimize-${suite}-${date}`,
    backlog: typeof opts.flags?.backlog === "string" ? opts.flags.backlog : undefined,
    maxChanges: num("max-changes", DEFAULTS.maxChanges),
    maxHours: num("max-hours", DEFAULTS.maxHours),
    pairs: num("pairs", DEFAULTS.pairs),
  };
}

export const harness: Harness<OptimizeParams> = {
  name: "optimize",
  command: "groundwork tests optimize",
  background: true,
  usage: "make a suite faster on a test-only branch, each change proven, measured and audited",
  list: { flag: "--candidates", does: "try only these candidate ids, in the round's own order" },
  args: "<suite>",
  flags: {
    branch: { type: "string", does: "the branch to build on (default optimize-<suite>-<date>)" },
    backlog: { type: "string", does: "a file of extra candidates, one per list item or paragraph" },
    "max-changes": { type: "string", does: `stop after this many kept changes (default ${DEFAULTS.maxChanges})` },
    "max-hours": { type: "string", does: `stop between candidates past this many hours (default ${DEFAULTS.maxHours})` },
    pairs: { type: "string", does: `baseline and candidate runs per measurement (default ${DEFAULTS.pairs})` },
  },
  prepare,
  run: optimize,
  exitCode: (lines) => (lines.some((l) => l.outcome === "error" || l.outcome === "baseline-red") ? 1 : lines.some((l) => l.outcome === "nothing-worth-doing") ? 3 : 0),
};

if (import.meta.main) process.exitCode = await harnessCli(harness, process.argv.slice(2));
