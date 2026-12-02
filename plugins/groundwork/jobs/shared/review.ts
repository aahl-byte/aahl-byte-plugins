// Has a session that did not write a harness PR judge it, and records its verdict on the PR.
import fs from "node:fs";
import { MINUTE, must } from "../../lib/rh.ts";
import type { Config, JobMeta, Review, ReviewAnswer, ReviewFinding, ReviewMode, Rh, Wt } from "../../lib/types.ts";

export const meta = {
  id: "pr.review",
  why: "Judges each harness PR with a session that did not write it, so a mode of merge can ship it without a person.",
  effects: ["writes:<round>/<branch>.diff", "runs:role tools in <worktree>", "gh:pr-comment"],
  brief: "review",
  session: { role: "verify", model: "fable", effort: "high", timeoutMin: 90 },
} satisfies JobMeta;

/** Each harness's mode when the config names none: cleanup merges into its own batch branch, the rest wait for a person. */
const DEFAULT_MODES: Record<string, ReviewMode> = { cleanup: "merge" };
const FALLBACK_MODE: ReviewMode = "advise";

/** The mode for a kind such as "tune.lint": the config's entry for the kind, then for its harness, then the default. */
export function reviewMode(cfg: Config, kind: string): ReviewMode {
  const harness = kind.split(".")[0];
  const modes = cfg.review?.modes ?? {};
  return modes[kind] ?? modes[harness] ?? DEFAULT_MODES[harness] ?? FALLBACK_MODE;
}

/** Fix rounds a "changes" verdict gets before the PR is left unresolved. */
export const fixRounds = (cfg: Config): number => cfg.review?.fixRounds ?? 2;

const FINDING = {
  type: "object",
  properties: {
    claim: { type: "string" },
    evidence: {
      type: "object",
      properties: { kind: { type: "string", enum: ["command", "file", "behavior"] }, detail: { type: "string", minLength: 1 } },
      required: ["kind", "detail"],
      additionalProperties: false,
    },
    fix: { type: "string", description: "the change that would settle it" },
  },
  required: ["claim", "evidence", "fix"],
  additionalProperties: false,
};

export const REVIEW_SCHEMA = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["approve", "changes", "reject"] },
    summary: { type: "string", description: "one line" },
    findings: { type: "array", items: FINDING },
    checked: { type: "array", items: { type: "string" }, description: "each file read and command run, with what it showed" },
  },
  required: ["verdict", "summary", "findings", "checked"],
  additionalProperties: false,
  if: { properties: { verdict: { enum: ["changes", "reject"] } } },
  then: { properties: { findings: { minItems: 1 } } },
};

const isEvidenced = (f: ReviewFinding): boolean => f.evidence.detail.trim() !== "";

/** The answer's verdict, or invalid: no answer, or changes or reject with no evidenced finding, is not a verdict. */
export function checkReview(a: ReviewAnswer | null): Review["verdict"] {
  if (!a) return "invalid";
  if (a.verdict === "approve") return "approve";
  return a.findings.some(isEvidenced) ? a.verdict : "invalid";
}

const INLINE_DIFF_BYTES = 60_000;

/** Saves the PR's whole diff in the round folder and returns it for a prompt, cut to what a prompt can hold. Throws when git diff fails. */
export async function savePrDiff(rh: Pick<Rh, "io" | "rec">, { wt, base }: { wt: Wt; base: string }): Promise<string> {
  const diff = (await must(rh.io, "git", ["diff", `${base}...HEAD`], { cwd: wt.path })).stdout;
  const diffFile = rh.rec.file(`${wt.branch}.diff`);
  fs.writeFileSync(diffFile, diff);
  return Buffer.byteLength(diff) <= INLINE_DIFF_BYTES ? diff : `${diff.slice(0, INLINE_DIFF_BYTES)}\n[cut; the whole diff is ${diffFile}]`;
}

/**
 * Has a fresh session judge the PR checked out in `wt`: `kind` says what sort of change it is, `account` is what the
 * PR claims, and `context` holds more the reviewer needs, such as rules that live outside the diff. `round` names the
 * session's log, so each fix round keeps its own.
 */
export async function review(
  rh: Pick<Rh, "io" | "rec" | "session">,
  { kind, pr, wt, base, account, context = [], round = 1 }: { kind: string; pr: string; wt: Wt; base: string; account: string; context?: string[]; round?: number }
): Promise<Review> {
  const diff = await savePrDiff(rh, { wt, base });
  const { answer, session, attempts } = await rh.session<ReviewAnswer>(meta, {
    cwd: wt.path,
    schema: REVIEW_SCHEMA,
    prompt: [`## The PR: ${pr}`, "", `kind: ${kind}`, "", "## What it claims", "", account, ...context, "", "## Its diff", "", "```diff", diff, "```"].join("\n"),
    base,
    log: `${wt.branch}.review-${round}`,
  });
  return { answer, verdict: checkReview(answer), session, attempts };
}

/** The review as a PR comment: the verdict, its summary and each finding with its evidence. */
export function reviewComment(r: Review, round: number): string {
  const a = r.answer;
  const head = `**Review ${round}: ${r.verdict}**${a ? `: ${a.summary}` : ": the reviewer gave no valid answer"}`;
  const findings = (a?.findings ?? []).map((f) => `- ${f.claim}\n  - evidence (${f.evidence.kind}): ${f.evidence.detail}\n  - fix: ${f.fix}`);
  return [head, ...(findings.length ? ["", ...findings] : [])].join("\n");
}

/** The findings as a builder's failure note, for a fix round. */
export const reviewFailure = (r: Review): string =>
  ["The PR's reviewer asked for changes:", ...(r.answer?.findings ?? []).map((f) => `- ${f.claim}\n  evidence: ${f.evidence.detail}\n  fix: ${f.fix}`)].join("\n");

/** Posts `body` on the PR. Throws when gh refuses. */
export async function commentOnPr(rh: Pick<Rh, "io">, { pr, cwd, body }: { pr: string; cwd: string; body: string }): Promise<void> {
  await must(rh.io, "gh", ["pr", "comment", pr, "--body", body], { cwd, timeoutMs: 2 * MINUTE });
}

/** Closes the PR with `why` as its last comment. Throws when gh refuses. */
export async function closePr(rh: Pick<Rh, "io">, { pr, cwd, why }: { pr: string; cwd: string; why: string }): Promise<void> {
  await must(rh.io, "gh", ["pr", "close", pr, "--comment", why], { cwd, timeoutMs: 2 * MINUTE });
}

/** A one-line reason for an unmerged PR, from its last review. */
export const unresolvedWhy = (r: Review | undefined): string => r?.answer?.summary ?? "the reviewer gave no valid answer";
