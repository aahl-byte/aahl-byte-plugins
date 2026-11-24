// Runs the repo's gate in the item's worktree: `groundwork check`, or the repo's own command in gate.run.
import { job, stop } from "../../lib/harness.mjs";
import { MINUTE, fill, gateEnv, groundwork, tail } from "../../lib/rh.mjs";

export const meta = {
  id: "gate",
  why: "Proves the worktree passes the repo's own checks before anything ships.",
  needs: ["worktree", "base"],
  gives: "gate",
  effects: ["runs:gate"],
};

export default job({
  ...meta,
  async run({ io, cfg }, { worktree, base }) {
    const [program, ...args] = cfg.gate?.run ? fill(cfg.gate.run, { base }) : groundwork("check");
    const r = await io.run(program, args, { cwd: worktree, env: gateEnv(cfg, base), timeoutMs: (cfg.gate?.timeoutMin ?? 30) * MINUTE });
    const result = { pass: r.exit === 0, ms: r.ms, tail: tail(`${r.stdout}\n${r.stderr}`, 30) };
    return result.pass ? result : stop("gate-failed", { keep: true, value: result });
  },
});
