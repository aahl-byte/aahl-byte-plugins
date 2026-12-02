// Has an independent session judge one cleanup PR.
import { savePrDiff } from "../shared/review.ts";
import { itemBlock } from "./clean.ts";
import type { JobMeta, Rh, Wt } from "../../lib/types.ts";
import type { CleanAnswer, Evaluation, Finding, PlanEntry, VerdictAnswer } from "../../lib/cleanup/types.ts";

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

/** Whether a finding carries evidence a person can check. */
export const isEvidenced = (f: Finding): boolean => f.evidence.detail.trim() !== "";

/** PASS, FAIL with evidenced findings, or INVALID: no answer, or a FAIL with no evidence, is not a verdict. */
export function checkVerdict(v: VerdictAnswer | null): Evaluation["verdict"] {
  if (!v) return "INVALID";
  if (v.verdict === "PASS") return "PASS";
  return v.findings.some(isEvidenced) ? "FAIL" : "INVALID";
}

/** Has a session that did not write the PR judge it, given the PR's diff. Returns the answer, the checked verdict and the session. */
export async function evaluate(
  rh: Pick<Rh, "io" | "rec" | "session">,
  { entry, cleaned, pr, wt, base }: { entry: PlanEntry; cleaned: CleanAnswer; pr: string; wt: Wt; base: string }
): Promise<Evaluation> {
  const diff = await savePrDiff(rh, { wt, base });
  const { answer, session, attempts } = await rh.session<VerdictAnswer>(meta, {
    cwd: wt.path,
    schema: VERDICT_SCHEMA,
    prompt: [
      itemBlock(entry),
      "",
      "## The cleaner's account",
      "",
      ...cleaned.changes.map((c) => `- ${c}`),
      `behavior: ${cleaned.behavior}`,
      "",
      `## The PR: ${pr}`,
      "",
      "```diff",
      diff,
      "```",
    ].join("\n"),
    base,
    log: `${wt.branch}.evaluate`,
  });
  return { answer, verdict: checkVerdict(answer), session, attempts };
}

/** The evaluation as a PR comment: the verdict, its summary and each finding with its evidence. */
export function evaluationComment(e: Evaluation): string {
  const a = e.answer;
  const head = `**Evaluation: ${e.verdict}**${a ? `: ${a.summary}` : ": the evaluator gave no valid answer"}`;
  const findings = (a?.findings ?? []).map((f) => `- ${f.claim}\n  - evidence (${f.evidence.kind}): ${f.evidence.detail}`);
  return [head, ...(findings.length ? ["", ...findings] : [])].join("\n");
}
