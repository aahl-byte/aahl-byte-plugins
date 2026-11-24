// Has an independent session judge one cleanup PR.
import fs from "node:fs";
import path from "node:path";
import { itemBlock } from "./clean.ts";
import type { JobMeta, Rh } from "../../lib/types.ts";
import type { CleanAnswer, Evaluation, PlanEntry, VerdictAnswer } from "../../lib/cleanup/types.ts";

export const meta = {
  id: "cleanup.evaluate",
  why: "Judges each PR with a session that did not write it, and needs evidence for every failure it claims.",
  effects: ["writes:<round>/<branch>.diff", "runs:role tools in <worktree>"],
  brief: "cleanup-evaluate",
  session: { role: "verify", model: "fable", effort: "high", timeoutMin: 150 },
} satisfies JobMeta;

export const VERDICT_SCHEMA = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["PASS", "FAIL"] },
    summary: { type: "string", description: "one line" },
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          claim: { type: "string" },
          evidence: {
            type: "object",
            properties: { kind: { type: "string", enum: ["command", "screenshot", "behavior"] }, detail: { type: "string", minLength: 1 } },
            required: ["kind", "detail"],
            additionalProperties: false,
          },
        },
        required: ["claim", "evidence"],
        additionalProperties: false,
      },
    },
    checked: { type: "array", items: { type: "string" }, description: "each command run, with its result" },
  },
  required: ["verdict", "summary", "findings", "checked"],
  additionalProperties: false,
  if: { properties: { verdict: { const: "FAIL" } } },
  then: { properties: { findings: { minItems: 1 } } },
};

/** PASS, FAIL with evidenced findings, or INVALID: a FAIL with no evidence is not a verdict. */
export function checkVerdict(v: VerdictAnswer | null): Evaluation["verdict"] {
  if (!v || (v.verdict !== "PASS" && v.verdict !== "FAIL")) return "INVALID";
  if (v.verdict === "PASS") return "PASS";
  const evidenced = (v.findings ?? []).filter((f) => f?.evidence?.detail?.trim());
  return evidenced.length ? "FAIL" : "INVALID";
}

const INLINE_DIFF_BYTES = 60_000;

/** Has a session that did not write the PR judge it, given the PR's diff. Returns the answer, the checked verdict and the session. */
export async function evaluate(
  rh: Pick<Rh, "io" | "rec" | "session">,
  { entry, cleaned, pr, worktree, base }: { entry: PlanEntry; cleaned: CleanAnswer; pr: string; worktree: string; base: string }
): Promise<Evaluation> {
  const branch = path.basename(worktree);
  const diff = (await rh.io.run("git", ["diff", `${base}...HEAD`], { cwd: worktree })).stdout;
  const diffFile = rh.rec.file(`${branch}.diff`);
  fs.writeFileSync(diffFile, diff);
  const inline = Buffer.byteLength(diff) <= INLINE_DIFF_BYTES ? diff : `${diff.slice(0, INLINE_DIFF_BYTES)}\n[cut; the whole diff is ${diffFile}]`;
  const { answer, session } = await rh.session<VerdictAnswer>(meta, {
    cwd: worktree,
    schema: VERDICT_SCHEMA,
    prompt: [
      itemBlock(entry),
      "",
      "## The cleaner's account",
      "",
      ...(cleaned.changes ?? []).map((c) => `- ${c}`),
      `behavior: ${cleaned.behavior ?? "(none given)"}`,
      "",
      `## The PR: ${pr}`,
      "",
      "```diff",
      inline,
      "```",
    ].join("\n"),
    base,
    log: `${branch}.evaluate`,
  });
  return { answer, verdict: checkVerdict(answer), session };
}
