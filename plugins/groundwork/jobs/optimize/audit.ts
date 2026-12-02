// The quality loop on one kept change: a cold auditor judges what code can't, runs of the mutations it asks for answer
// its doubts, a fresh optimizer session fixes or reverts, and after three rounds anything unresolved is reverted.
import { must } from "../../lib/rh.ts";
import type { JobMeta, Rh, SuiteName, Wt } from "../../lib/types.ts";
import type { AuditFinding, Candidate, ChangeAnswer, Measure, Proof } from "../../lib/optimize/types.ts";
import { acceptChange, CHANGE_SCHEMA, writeDiff } from "./change.ts";
import { checkChange } from "./checks.ts";
import { runAt } from "./measure.ts";
import { prove, proveAll } from "./proofs.ts";

export const auditMeta = {
  id: "optimize.audit",
  why: "Judges each kept change with a session that never saw the optimizer's reasoning, for what no code check can decide.",
  effects: ["writes:<round>/<candidate>.audit-<n>.diff", "runs:role tools in <worktree>"],
  brief: "optimize-audit",
  session: { role: "audit-tests", model: "opus", effort: "high", timeoutMin: 90 },
} satisfies JobMeta;

export const fixMeta = {
  id: "optimize.fix",
  why: "Answers an auditor's findings in a fresh session: fix the change so it proves what it should, or revert it.",
  effects: ["writes:<worktree> test files and test config", "runs:role tools in <worktree>"],
  brief: "optimize-fix",
  session: { role: "optimize", model: "opus", effort: "high", timeoutMin: 90 },
} satisfies JobMeta;

const MAX_ROUNDS = 3;

const TEST_REF = CHANGE_SCHEMA.properties.tests.items.properties;
export const AUDIT_SCHEMA = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["sound", "findings"] },
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          file: TEST_REF.file,
          test: TEST_REF.test,
          problem: { type: "string", minLength: 1, description: "what the test no longer proves, or proves of the mock instead of the app" },
          mutation: TEST_REF.mutation,
          catchers: TEST_REF.catchers,
        },
        required: ["file", "test", "problem"],
        additionalProperties: false,
      },
    },
    checked: { type: "array", items: { type: "string" }, description: "each test you read or ran, with what you found" },
  },
  required: ["verdict", "findings", "checked"],
  additionalProperties: false,
};

const FIX_SCHEMA = { ...CHANGE_SCHEMA, properties: { ...CHANGE_SCHEMA.properties, outcome: { type: "string", enum: ["changed", "revert"] } } };

export interface AuditResult {
  verdict: "sound" | "fixed" | "unresolved";
  rounds: number;
  findings: AuditFinding[];
  answer: ChangeAnswer;
  proofs: Proof[];
}

/** Runs up to three audit rounds on the commit at HEAD; the caller reverts an unresolved change. */
export async function auditLoop(
  rh: Pick<Rh, "io" | "cfg" | "rec" | "session">,
  { wt, base, candidate, answer, proofs, measure, suites }: { wt: Wt; base: string; candidate: Candidate; answer: ChangeAnswer; proofs: Proof[]; measure: Measure; suites: SuiteName[] },
): Promise<AuditResult> {
  let findings: AuditFinding[] = [];
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    const diff = (await must(rh.io, "git", ["show", "--stat", "--patch", "HEAD"], { cwd: wt.path })).stdout;
    const diffFile = writeDiff(rh.rec, `${candidate.id}.audit-${round}`, diff);
    const audited = await rh.session<{ verdict: "sound" | "findings"; findings: AuditFinding[] }>(auditMeta, {
      cwd: wt.path,
      base,
      schema: AUDIT_SCHEMA,
      prompt: auditPrompt({ answer, proofs, measure, diffFile }),
      log: `${candidate.id}.audit-${round}`,
    });
    if (!audited.answer) return { verdict: "unresolved", rounds: round, findings: [{ file: "", test: "", problem: "the auditor gave no answer" }], answer, proofs };
    if (audited.answer.verdict === "sound" || !audited.answer.findings.length) return { verdict: round === 1 ? "sound" : "fixed", rounds: round, findings, answer, proofs };

    // Each mutation the auditor asks for is run; a catcher failing answers that doubt with evidence either way.
    findings = [];
    for (const f of audited.answer.findings) {
      const catchers = f.catchers?.length ? f.catchers : [{ file: f.file, test: f.test }];
      findings.push(f.mutation ? { ...f, proof: await prove(rh, { wt: wt.path, test: f, kind: "audit", mutation: f.mutation, catchers }) } : f);
    }
    if (round === MAX_ROUNDS) break;

    const fixed = await rh.session<Omit<ChangeAnswer, "outcome"> & { outcome: "changed" | "revert" }>(fixMeta, {
      cwd: wt.path,
      base,
      schema: FIX_SCHEMA,
      prompt: fixPrompt({ candidate, answer, findings }),
      log: `${candidate.id}.fix-${round}`,
      accept: acceptChange as never,
    });
    if (!fixed.answer || fixed.answer.outcome === "revert") return { verdict: "unresolved", rounds: round, findings, answer, proofs };

    // The fix becomes the change: amended in, checked and proven again, and the suite must stay green.
    await must(rh.io, "git", ["add", "-A"], { cwd: wt.path });
    await rh.io.run("git", ["commit", "--quiet", "--amend", "--no-edit"], { cwd: wt.path });
    answer = { ...fixed.answer, outcome: "changed" };
    const head = (await must(rh.io, "git", ["rev-parse", "HEAD"], { cwd: wt.path })).stdout.trim();
    const checked = await checkChange(rh, { wt: wt.path, sha: head, answer });
    if (!checked.ok) return { verdict: "unresolved", rounds: round, findings: [...findings, ...checked.problems.map((p) => ({ file: "", test: "", problem: `after the fix: ${p}` }))], answer, proofs };
    proofs = await proveAll(rh, { wt: wt.path, tests: answer.tests });
    const bad = proofs.filter((p) => p.result !== "proven");
    if (bad.length) return { verdict: "unresolved", rounds: round, findings: [...findings, ...bad.map((p) => ({ ...p.test, problem: `after the fix, ${p.result}: ${p.detail}` }))], answer, proofs };
    const branch = (await must(rh.io, "git", ["branch", "--show-current"], { cwd: wt.path })).stdout.trim();
    const run = await runAt(rh, { wt: wt.path, sha: head, suites });
    await must(rh.io, "git", ["checkout", "--quiet", branch], { cwd: wt.path });
    if (!run.green) return { verdict: "unresolved", rounds: round, findings: [...findings, { file: "", test: "", problem: `after the fix the suite is red: ${run.failed.map((f) => f.test).join(", ")}` }], answer, proofs };
  }
  return { verdict: "unresolved", rounds: MAX_ROUNDS, findings, answer, proofs };
}

function auditPrompt({ answer, proofs, measure, diffFile }: { answer: ChangeAnswer; proofs: Proof[]; measure: Measure; diffFile: string }): string {
  return [
    "## The change",
    "",
    answer.summary,
    "",
    `The commit's diff is ${diffFile}.`,
    `It measured ${(measure.savedMs / 1000).toFixed(1)}s faster: ${measure.why}.`,
    "",
    "## The optimizer's mutation proofs",
    "",
    ...(proofs.length ? proofs.map((p) => `- ${p.test.file} "${p.test.test}" (${p.kind}): ${p.mutation.file}, ${JSON.stringify(p.mutation.find)} -> ${JSON.stringify(p.mutation.replace)}; ${p.result}${p.failedTest ? `, caught by ${p.failedTest}` : ""}`) : ["(none: the change removed, merged, weakened or rewrote no test)"]),
  ].join("\n");
}

function fixPrompt({ candidate, answer, findings }: { candidate: Candidate; answer: ChangeAnswer; findings: AuditFinding[] }): string {
  return [
    "## The candidate",
    "",
    candidate.text,
    "",
    "## The change at HEAD",
    "",
    answer.summary,
    "",
    "## The auditor's findings",
    "",
    ...findings.map((f) => {
      const ran = f.proof ? ` The mutation it asked for: ${f.proof.result === "proven" ? `caught by ${f.proof.failedTest}` : `${f.proof.result}, ${f.proof.detail}`}.` : "";
      return `- ${f.file} "${f.test}": ${f.problem}${ran}`;
    }),
  ].join("\n");
}
