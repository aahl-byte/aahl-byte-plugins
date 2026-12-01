// Proves a rule against its fixtures: each real violation must fail it and each sanctioned sample must pass it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { violations, type Scope } from "./evaluate.ts";
import type { Rule, Sample } from "./registry.ts";

/** How one sample came out: `failed` when the rule flagged it, with the first message. */
export interface SampleResult {
  sample: Sample;
  result: "failed" | "passed";
  message?: string;
}

/** `ok` when every `fails` sample failed and every `passes` sample passed. */
export interface Proof {
  rule: string;
  ok: boolean;
  fails: SampleResult[];
  passes: SampleResult[];
}

export async function prove(rule: Rule, checkout: string): Promise<Proof> {
  const fails: SampleResult[] = [];
  for (const sample of rule.fixtures.fails) fails.push(await runSample(rule, checkout, sample));
  const passes: SampleResult[] = [];
  for (const sample of rule.fixtures.passes) passes.push(await runSample(rule, checkout, sample));
  const ok = fails.every((s) => s.result === "failed") && passes.every((s) => s.result === "passed");
  return { rule: rule.id, ok, fails, passes };
}

/** Runs the rule on one sample, written to a scratch folder so a command rule reads it as a file. */
async function runSample(rule: Rule, checkout: string, sample: Sample): Promise<SampleResult> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "groundwork-prove-"));
  try {
    const found = await violations(rule, sampleScope(checkout, root, sample));
    return found.length ? { sample, result: "failed", message: found[0].message } : { sample, result: "passed" };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/** The scope a sample stands for; the files it writes are all part of the one change, as the rule would see them. */
function sampleScope(checkout: string, root: string, sample: Sample): Scope {
  if ("changed" in sample || "added" in sample) {
    const files = "changed" in sample ? sample.changed : sample.added;
    return { checkout, root, files, lines: [], wholeFiles: true };
  }
  const written = "files" in sample ? sample.files : [sample];
  for (const s of written) {
    fs.mkdirSync(path.dirname(path.join(root, s.file)), { recursive: true });
    fs.writeFileSync(path.join(root, s.file), s.text);
  }
  const lines = written.flatMap((s) => s.text.split("\n").map((text, i) => ({ file: s.file, line: i + 1, text })));
  return { checkout, root, files: written.map((s) => s.file), lines, wholeFiles: true };
}

/** The proof as people read it: one line per sample, the wrong ones marked. */
export function describeProof(p: Proof): string {
  const line = (s: SampleResult, want: SampleResult["result"]) =>
    `  ${s.result === want ? "ok  " : "WRONG"} ${want === "failed" ? "fails " : "passes"} ${JSON.stringify(s.sample)}${s.result === want ? "" : `: it ${s.result}${s.message ? ` (${s.message})` : ""}`}`;
  return [`${p.rule}: ${p.ok ? "proven" : "not proven"}`, ...p.fails.map((s) => line(s, "failed")), ...p.passes.map((s) => line(s, "passed"))].join("\n");
}
