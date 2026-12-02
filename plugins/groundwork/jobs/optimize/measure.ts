// Runs the measured suites at a commit, and baseline and candidate commits in turn, and applies the keep rule.
import path from "node:path";
import { groundwork, must, MINUTE } from "../../lib/rh.ts";
import { latestAt } from "../../lib/tests/suites.ts";
import { readTimeline } from "../../lib/tests/timeline.ts";
import type { Rh, SuiteName } from "../../lib/types.ts";
import type { ChangeAnswer, Measure, Run } from "../../lib/optimize/types.ts";

export const meta = {
  id: "optimize.measure",
  why: "Times every suite at the baseline and the candidate in turn, so a change is kept only on a saving larger than the run-to-run noise.",
  effects: ["git:checkout in <worktree>", "runs:groundwork tests run --no-observe"],
};

/** The smallest saving worth keeping, as a share of the baseline. */
const MIN_SHARE = 0.02;

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/**
 * Runs every suite once at `sha` through `groundwork tests run`, which takes the heavy lock for each heavy suite and
 * leaves the wait out of the time. A red run is run again once, since one red run may be a flake.
 */
export async function runAt(rh: Pick<Rh, "io">, { wt, sha, suites }: { wt: string; sha: string; suites: SuiteName[] }): Promise<Run> {
  await must(rh.io, "git", ["checkout", "--quiet", "--detach", sha], { cwd: wt });
  let run = await once(rh, wt, sha, suites);
  if (!run.green) run = await once(rh, wt, sha, suites);
  return run;
}

async function once(rh: Pick<Rh, "io">, wt: string, sha: string, suites: SuiteName[]): Promise<Run> {
  // Measured runs hold the machine alone, so both sides of a pair see the same background.
  // Background work: each measured run has the machine to itself, but waits for a gap rather than holding up tickets.
  const [program, ...args] = groundwork("tests", "run", ...suites, "--no-observe", "--exclusive", "--polite");
  await rh.io.run(program, args, { cwd: wt, timeoutMs: 60 * MINUTE });
  const short = (await must(rh.io, "git", ["rev-parse", "--short", sha], { cwd: wt })).stdout.trim();
  const run: Run = { sha, wallMs: 0, green: true, failed: [], flaky: [] };
  for (const suite of suites) {
    const record = latestAt(wt, suite, short);
    if (!record) {
      run.green = false;
      run.failed.push({ suite, test: "(the suite)", file: null, message: "no run was recorded" });
      continue;
    }
    run.wallMs += record.wallMs;
    if (record.exit !== 0 || (record.failures ?? 0) > 0) run.green = false;
    for (const f of record.failed ?? []) run.failed.push({ suite, test: f.name, file: f.file, message: f.message });
    run.flaky.push(...flakyIn(record.runDir).map((t) => ({ suite, ...t })));
  }
  return run;
}

/** Tests the timeline shows failing and then passing on a retry. */
function flakyIn(runDir: string): { test: string; file: string | null }[] {
  const tests = readTimeline(path.join(runDir, "timeline.jsonl")).filter((s) => s.cat === "test");
  const failedFirst = new Set(tests.filter((t) => t.status && t.status !== "passed" && t.status !== "skipped").map((t) => `${t.file}\0${t.name}`));
  return tests
    .filter((t) => t.status === "passed" && Number(t.attrs?.retry ?? 0) > 0 && failedFirst.has(`${t.file}\0${t.name}`))
    .map((t) => ({ test: t.name, file: t.file ?? null }));
}

/**
 * Runs the baseline and the candidate `pairs` times, alternating so slow drift on the machine falls on both, and
 * returns to `returnTo`, a branch or a commit. A speed change is kept when the median saving beats half the baseline's spread and 2% of its
 * median and most pairs agree; a timeouts or flakes change when every candidate run is green and it is no slower.
 */
export async function measurePair(
  rh: Pick<Rh, "io">,
  { wt, returnTo, baseline, candidate, suites, pairs, kind }: { wt: string; returnTo: string; baseline: string; candidate: string; suites: SuiteName[]; pairs: number; kind: ChangeAnswer["kind"] },
): Promise<Measure> {
  const base: Run[] = [];
  const cand: Run[] = [];
  try {
    for (let i = 0; i < pairs; i++) {
      base.push(await runAt(rh, { wt, sha: baseline, suites }));
      cand.push(await runAt(rh, { wt, sha: candidate, suites }));
    }
  } finally {
    await must(rh.io, "git", ["checkout", "--quiet", returnTo], { cwd: wt });
  }
  return judge(base, cand, kind);
}

export function judge(base: Run[], cand: Run[], kind: ChangeAnswer["kind"]): Measure {
  const baselineMedianMs = median(base.map((r) => r.wallMs));
  const candidateMedianMs = median(cand.map((r) => r.wallMs));
  const savedMs = baselineMedianMs - candidateMedianMs;
  const noiseMs = (Math.max(...base.map((r) => r.wallMs)) - Math.min(...base.map((r) => r.wallMs))) / 2;
  const out = { baseline: base, candidate: cand, baselineMedianMs, candidateMedianMs, savedMs, noiseMs };
  const red = cand.filter((r) => !r.green).length;
  if (red) return { ...out, keep: false, why: `the suite was red in ${red} of ${cand.length} candidate runs, after a re-run each` };
  const floor = Math.max(noiseMs, MIN_SHARE * baselineMedianMs);
  if (kind !== "speed") {
    const slower = -savedMs > floor;
    return { ...out, keep: !slower, why: slower ? `${Math.round(-savedMs / 1000)}s slower, beyond the noise` : "green in every run and no slower" };
  }
  const agreeing = base.filter((b, i) => b.wallMs > cand[i].wallMs).length;
  if (savedMs <= floor) return { ...out, keep: false, why: `saved ${Math.round(savedMs / 1000)}s, within the noise of ${Math.round(floor / 1000)}s` };
  if (agreeing * 2 <= base.length) return { ...out, keep: false, why: `only ${agreeing} of ${base.length} pairs were faster` };
  return { ...out, keep: true, why: `saved ${Math.round(savedMs / 1000)}s, beyond the noise of ${Math.round(floor / 1000)}s, in ${agreeing} of ${base.length} pairs` };
}
