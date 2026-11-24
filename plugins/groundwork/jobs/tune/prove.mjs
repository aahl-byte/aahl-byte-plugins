// Proves each rule the build wrote against its fixtures.
import { job, stop } from "../../lib/harness.mjs";
import { MINUTE, groundwork, tail } from "../../lib/rh.mjs";

export const meta = {
  id: "tune.prove",
  why: "Shows each new rule fails its violation and passes clean code, so a fix that proves nothing never ships.",
  needs: ["worktree", "build"],
  gives: "prove",
  effects: ["runs:groundwork rules prove"],
};

export default job({
  ...meta,
  async run({ io }, { worktree, build }) {
    const rules = build.rules ?? [];
    if (!rules.length) return { pass: true, rules: [], note: "no rule to prove; the gate is the check" };
    const results = [];
    for (const id of rules) {
      const [program, ...args] = groundwork("rules", "prove", id, "--json");
      const r = await io.run(program, args, { cwd: worktree, timeoutMs: 10 * MINUTE });
      results.push({ id, pass: r.exit === 0, tail: tail(`${r.stdout}\n${r.stderr}`, 20) });
    }
    const failed = results.filter((r) => !r.pass);
    const value = { pass: failed.length === 0, rules: results.map(({ id, pass }) => ({ id, pass })) };
    if (value.pass) return value;
    return stop("prove-failed", { keep: true, value, detail: failed.map((r) => `${r.id}:\n${r.tail}`).join("\n\n") });
  },
});
