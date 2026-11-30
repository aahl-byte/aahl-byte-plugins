// Runs the repo's gate in a worktree: `groundwork check`, or the repo's own command in gate.run.
import { MINUTE, fill, gateEnv, groundwork, tail } from "../../lib/rh.ts";
import type { GateResult, JobMeta, Rh } from "../../lib/types.ts";

export const meta = {
  id: "gate",
  why: "Proves the worktree passes the repo's own checks before anything ships.",
  effects: ["runs:gate"],
} satisfies JobMeta;

/** Never throws: a gate that fails, times out or cannot start comes back with pass false and its output's tail. */
export async function runGate(rh: Pick<Rh, "io" | "cfg">, { worktree, base }: { worktree: string; base: string }): Promise<GateResult> {
  const [program, ...args] = rh.cfg.gate?.run ? fill(rh.cfg.gate.run, { base }) : groundwork("check");
  const r = await rh.io.run(program, args, { cwd: worktree, env: gateEnv(rh.cfg, base), timeoutMs: (rh.cfg.gate?.timeoutMin ?? 30) * MINUTE });
  return { pass: r.exit === 0, ms: r.ms, tail: tail(`${r.stdout}\n${r.stderr}`, 30) };
}
