// Runs the repo's gate in a worktree: `groundwork check`, or the repo's own command in gate.run.
import { MINUTE, fill, gateEnv, groundwork, tail } from "../../lib/rh.mjs";

export const meta = {
  id: "gate",
  why: "Proves the worktree passes the repo's own checks before anything ships.",
  effects: ["runs:gate"],
};

/** Returns `{ pass, ms, tail }`. */
export async function runGate(rh, { worktree, base }) {
  const [program, ...args] = rh.cfg.gate?.run ? fill(rh.cfg.gate.run, { base }) : groundwork("check");
  const r = await rh.io.run(program, args, { cwd: worktree, env: gateEnv(rh.cfg, base), timeoutMs: (rh.cfg.gate?.timeoutMin ?? 30) * MINUTE });
  return { pass: r.exit === 0, ms: r.ms, tail: tail(`${r.stdout}\n${r.stderr}`, 30) };
}
