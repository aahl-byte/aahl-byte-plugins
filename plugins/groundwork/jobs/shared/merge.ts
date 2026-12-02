// Merges a reviewed PR once its checks pass.
import { MINUTE, tail } from "../../lib/rh.ts";
import type { JobMeta, Merged, Rh } from "../../lib/types.ts";

export const meta = {
  id: "merge",
  why: "Merges a PR the reviewer approved, and only once the repo's own checks on it pass.",
  effects: ["gh:pr-merge"],
} satisfies JobMeta;

const NO_CHECKS = /no checks reported/i;

/**
 * Waits for the PR's checks, then merges it. A PR with no checks merges at once. A failed check, a wait past
 * review.checksTimeoutMin, or a refused merge comes back with gh's message rather than throwing.
 */
export async function mergeWhenGreen(rh: Pick<Rh, "io" | "cfg">, { pr, cwd }: { pr: string; cwd: string }): Promise<Merged> {
  const timeoutMs = (rh.cfg.review?.checksTimeoutMin ?? 30) * MINUTE;
  const checks = await rh.io.run("gh", ["pr", "checks", pr, "--watch", "--fail-fast", "--interval", "30"], { cwd, timeoutMs });
  if (checks.exit !== 0 && !NO_CHECKS.test(`${checks.stdout}\n${checks.stderr}`)) {
    return { ok: false, error: `checks did not pass: ${tail(checks.stdout || checks.stderr, 10)}` };
  }
  const merged = await rh.io.run("gh", ["pr", "merge", pr, "--merge"], { cwd, timeoutMs: 5 * MINUTE });
  return merged.exit === 0 ? { ok: true } : { ok: false, error: tail(merged.stderr || merged.stdout, 10) };
}
