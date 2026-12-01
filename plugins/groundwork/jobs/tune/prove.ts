// Proves each rule the build wrote against its fixtures.
import { MINUTE, groundwork, tail } from "../../lib/rh.ts";
import type { JobMeta, Rh } from "../../lib/types.ts";
import type { Proof } from "../../lib/tune/types.ts";

export const meta = {
  id: "tune.prove",
  why: "Shows each new rule fails its violation and passes clean code, so a fix that proves nothing never ships.",
  effects: ["runs:groundwork rules prove"],
} satisfies JobMeta;

/** Runs `groundwork rules prove` on each rule, from `dir` when the rules are staged there; a failed proof's detail is the failing rules' output, for the next build attempt. */
export async function prove(rh: Pick<Rh, "io">, { worktree, rules, dir }: { worktree: string; rules: string[]; dir?: string }): Promise<Proof> {
  if (!rules.length) return { pass: true, rules: [], note: "no rule to prove; the gate is the check" };
  const results: { id: string; pass: boolean; tail: string }[] = [];
  for (const id of rules) {
    const [program, ...args] = groundwork("rules", "prove", id, "--json", ...(dir ? ["--dir", dir] : []));
    const r = await rh.io.run(program, args, { cwd: worktree, timeoutMs: 10 * MINUTE });
    results.push({ id, pass: r.exit === 0, tail: tail(`${r.stdout}\n${r.stderr}`, 20) });
  }
  const summary = results.map(({ id, pass }) => ({ id, pass }));
  const failed = results.filter((r) => !r.pass);
  if (!failed.length) return { pass: true, rules: summary };
  return { pass: false, rules: summary, detail: failed.map((r) => `${r.id}:\n${r.tail}`).join("\n\n") };
}
