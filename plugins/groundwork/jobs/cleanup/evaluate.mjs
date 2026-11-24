// Has an independent session judge one cleanup PR.
import fs from "node:fs";
import { sessionJob, stop } from "../../lib/harness.mjs";
import { itemBlock } from "./clean.mjs";

export const meta = {
  id: "cleanup.evaluate",
  why: "Judges each PR with a session that did not write it, and needs evidence for every failure it claims.",
  needs: ["entry", "clean", "pr", "worktree", "branch", "base"],
  gives: "evaluate",
  effects: ["writes:<round>/<branch>.diff", "runs:role tools in <worktree>"],
  brief: "cleanup-evaluate",
  session: { role: "verify", model: "fable", effort: "high", timeoutMin: 150 },
};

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
export function checkVerdict(v) {
  if (!v || (v.verdict !== "PASS" && v.verdict !== "FAIL")) return "INVALID";
  if (v.verdict === "PASS") return "PASS";
  const evidenced = (v.findings ?? []).filter((f) => f?.evidence?.detail?.trim());
  return evidenced.length ? "FAIL" : "INVALID";
}

const INLINE_DIFF_BYTES = 60_000;

export default sessionJob({
  ...meta,
  schema: VERDICT_SCHEMA,
  async prompt({ entry, clean, pr, worktree, branch, base }, { io, rec }) {
    const diff = (await io.run("git", ["diff", `${base}...HEAD`], { cwd: worktree })).stdout;
    const diffFile = rec.file(`${branch}.diff`);
    fs.writeFileSync(diffFile, diff);
    const inline = Buffer.byteLength(diff) <= INLINE_DIFF_BYTES ? diff : `${diff.slice(0, INLINE_DIFF_BYTES)}\n[cut; the whole diff is ${diffFile}]`;
    return [
      itemBlock(entry),
      "",
      "## The cleaner's account",
      "",
      ...(clean.changes ?? []).map((c) => `- ${c}`),
      `behavior: ${clean.behavior ?? "(none given)"}`,
      "",
      `## The PR: ${pr}`,
      "",
      "```diff",
      inline,
      "```",
    ].join("\n");
  },
  result(answer, needs, env, session) {
    const value = { ...answer, verdict: checkVerdict(answer), findings: answer?.findings ?? [], session };
    return value.verdict === "PASS" ? value : stop("left-open", { value });
  },
});
