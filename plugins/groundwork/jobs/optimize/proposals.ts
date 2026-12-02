// Proposals: optimizations that need app code, which the test-only branch can't carry. The few with the largest
// estimates are built and measured in a throwaway worktree; the rest are reported as estimates.
import { must } from "../../lib/rh.ts";
import type { JobMeta, Rh, SuiteName } from "../../lib/types.ts";
import type { ChangeAnswer, Proposal } from "../../lib/optimize/types.ts";
import { acceptChange, CHANGE_SCHEMA } from "./change.ts";
import { measurePair } from "./measure.ts";

export const meta = {
  id: "optimize.proposal",
  why: "Builds an app-code optimization in a throwaway worktree only to measure it, so a proposal carries a real number.",
  effects: ["worktree:create detached", "writes:<round>/proposal-<n>.patch", "worktree:remove"],
  brief: "optimize-proposal",
  session: { role: "optimize", model: "opus", effort: "high", timeoutMin: 90 },
} satisfies JobMeta;

export const MEASURED_PROPOSALS = 3;

/** Measures the top proposals by estimate in place; each keeps its patch and saving, or says why it has none. */
export async function measureProposals(rh: Pick<Rh, "io" | "cfg" | "rec" | "session" | "worktrees" | "keep" | "base">, { proposals, suites, pairs }: { proposals: Proposal[]; suites: SuiteName[]; pairs: number }): Promise<void> {
  const top = [...proposals].filter((p) => p.savedMs === null && p.patch === null).sort((a, b) => b.estimateSec - a.estimateSec).slice(0, MEASURED_PROPOSALS);
  for (const [i, p] of top.entries()) {
    const name = await rh.worktrees.freshName(`optimize-proposal-${p.candidate.id}`);
    const wt = await rh.worktrees.createDetached(name);
    try {
      const asked = await rh.session<ChangeAnswer>(meta, {
        cwd: wt,
        base: rh.base,
        schema: CHANGE_SCHEMA,
        prompt: ["## The proposal", "", p.summary, "", `files: ${p.files.join(", ")}`, `estimate: ${p.estimateSec}s`].join("\n"),
        log: `${p.candidate.id}.proposal`,
        accept: acceptChange,
      });
      if (!asked.answer || asked.answer.outcome !== "changed") continue;
      await must(rh.io, "git", ["add", "-A"], { cwd: wt });
      if ((await rh.io.run("git", ["commit", "--quiet", "-m", asked.answer.subject], { cwd: wt })).exit !== 0) continue;
      const sha = (await must(rh.io, "git", ["rev-parse", "HEAD"], { cwd: wt })).stdout.trim();
      const m = await measurePair(rh, { wt, returnTo: sha, baseline: `${sha}~1`, candidate: sha, suites, pairs, kind: "speed" });
      p.savedMs = m.candidate.every((r) => r.green) ? m.savedMs : null;
      const patch = rh.rec.file(`proposal-${i + 1}.patch`);
      rh.rec.write(`proposal-${i + 1}.patch`, (await must(rh.io, "git", ["format-patch", "-1", "--stdout", sha], { cwd: wt })).stdout);
      p.patch = patch;
    } finally {
      if (!rh.keep) await rh.worktrees.remove(name).catch(() => {});
    }
  }
}
