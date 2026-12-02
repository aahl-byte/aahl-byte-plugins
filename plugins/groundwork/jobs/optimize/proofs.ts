// Mutation proofs: breaks the app code a test covered and requires a test to fail, so no optimization leaves a
// behavior unproven and no new test passes on broken code.
import fs from "node:fs";
import path from "node:path";
import { must, MINUTE } from "../../lib/rh.ts";
import { agentToolsDir } from "../../lib/sessions.ts";
import type { Rh } from "../../lib/types.ts";
import type { Mutation, Proof, TestRef, TouchedTest } from "../../lib/optimize/types.ts";
import { testOnly } from "./checks.ts";

export const meta = {
  id: "optimize.proofs",
  why: "Proves each removed, merged, weakened, rewritten or new test against a mutation of the code it covers, run by agent-tools' own Test and E2E.",
  effects: ["writes:<worktree> app code, restored after each mutation", "runs:agent-tools call dev Test|E2E"],
};

/** Every touched test's proof, each mutation applied alone and restored before the next. */
export async function proveAll(rh: Pick<Rh, "io" | "cfg">, { wt, tests }: { wt: string; tests: TouchedTest[] }): Promise<Proof[]> {
  const out: Proof[] = [];
  for (const t of tests) out.push(await prove(rh, { wt, test: t, kind: t.kind, mutation: t.mutation, catchers: t.catchers }));
  return out;
}

/**
 * Applies `mutation`, runs each catcher until one fails, and restores the file. Proven when a catcher failed on an
 * assertion; broken when the mutation is not app code, does not match exactly once, or stops the tests loading.
 */
export async function prove(
  rh: Pick<Rh, "io" | "cfg">,
  { wt, test, kind, mutation, catchers }: { wt: string; test: TestRef; kind: Proof["kind"]; mutation: Mutation; catchers: TestRef[] },
): Promise<Proof> {
  const base = { test: { file: test.file, test: test.test }, kind, mutation };
  const file = path.join(wt, mutation.file);
  if (testOnly(rh.cfg)(mutation.file)) return { ...base, result: "broken", failedTest: null, detail: `${mutation.file} is a test file; a mutation breaks app code` };
  if (!fs.existsSync(file)) return { ...base, result: "broken", failedTest: null, detail: `${mutation.file} does not exist` };
  const original = fs.readFileSync(file, "utf8");
  const hits = original.split(mutation.find).length - 1;
  if (hits !== 1) return { ...base, result: "broken", failedTest: null, detail: `the mutation's find text occurs ${hits} times in ${mutation.file}; it must occur once` };
  fs.writeFileSync(file, original.replace(mutation.find, mutation.replace));
  try {
    const notes: string[] = [];
    for (const c of catchers) {
      const r = await runOne(rh, wt, c);
      notes.push(`${c.file} "${c.test}": ${r.status}`);
      if (r.verdict === "failed") return { ...base, result: "proven", failedTest: `${c.file} "${c.test}"`, detail: r.status };
      if (r.verdict === "broken") return { ...base, result: "broken", failedTest: null, detail: `${c.file} "${c.test}" did not run under the mutation: ${r.status}` };
    }
    return { ...base, result: "unproven", failedTest: null, detail: `every catcher passed with the code broken: ${notes.join("; ")}` };
  } finally {
    fs.writeFileSync(file, original);
    await must(rh.io, "git", ["diff", "--quiet", "--", mutation.file], { cwd: wt }, `restoring ${mutation.file}`);
  }
}

/** Runs one test through agent-tools' Test or E2E, as a session would, and reads its status line. */
async function runOne(rh: Pick<Rh, "io" | "cfg">, wt: string, c: TestRef): Promise<{ verdict: "failed" | "passed" | "broken"; status: string }> {
  const e2e = isSpec(rh.cfg, c.file);
  const input = e2e ? { spec: c.file, grep: c.test } : { files: [c.file] };
  const bin = path.join(agentToolsDir(), "bin", "agent-tools.mjs");
  const r = await rh.io.run(process.execPath, [bin, "call", "dev", e2e ? "E2E" : "Test", "--cwd", wt], { cwd: wt, stdin: JSON.stringify(input), timeoutMs: 45 * MINUTE });
  const status = r.stdout.split("\n")[0] ?? "";
  const failed = Number(/: (\d+) failed/.exec(status)?.[1] ?? 0);
  if (/failed to load|build|could not start|timed out|refused/.test(status)) return { verdict: "broken", status };
  if (failed > 0) return { verdict: "failed", status };
  if (r.exit === 0) return { verdict: "passed", status };
  return { verdict: "broken", status: status || r.stderr.trim().slice(0, 200) };
}

const isSpec = (cfg: Rh["cfg"], file: string) => {
  const dir = cfg.e2e?.specDir?.replace(/\/$/, "") ?? "e2e";
  return file.startsWith(`${dir}/`) || /\.spec\.[cm]?[jt]sx?$/.test(file);
};
