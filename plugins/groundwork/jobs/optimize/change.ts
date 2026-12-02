// One optimization in a fresh no-shell session: the candidate, the suite's numbers, and the rules every change keeps.
import fs from "node:fs";
import path from "node:path";
import type { JobMeta, Rh, Wt } from "../../lib/types.ts";
import type { Candidate, ChangeAnswer, Measure, Run } from "../../lib/optimize/types.ts";

export const meta = {
  id: "optimize.change",
  why: "Makes one test-suite optimization in a session that has seen no other, so each change stands on its own proof.",
  effects: ["writes:<worktree> test files and test config", "runs:role tools in <worktree>"],
  brief: "optimize-change",
  session: { role: "optimize", model: "opus", effort: "high", timeoutMin: 90 },
} satisfies JobMeta;

const MUTATION = {
  type: "object",
  properties: {
    file: { type: "string", description: "an app code file, relative to the worktree" },
    find: { type: "string", minLength: 1, description: "text that occurs exactly once in the file" },
    replace: { type: "string", description: "what breaks the behavior the test proves" },
  },
  required: ["file", "find", "replace"],
  additionalProperties: false,
};
const TEST_REF = { type: "object", properties: { file: { type: "string" }, test: { type: "string", minLength: 1 } }, required: ["file", "test"], additionalProperties: false };

export const CHANGE_SCHEMA = {
  type: "object",
  properties: {
    outcome: { type: "string", enum: ["changed", "proposal", "nothing"] },
    kind: { type: "string", enum: ["speed", "timeouts", "flakes"] },
    subject: { type: "string", pattern: "^[a-z]+(\\([^)]+\\))?!?: \\S", maxLength: 100, description: "a conventional commit subject, e.g. test(e2e): open the SR screen inside the loaded app" },
    summary: { type: "string", description: "what changed and why it is faster, in two or three sentences" },
    tests: {
      type: "array",
      items: {
        type: "object",
        properties: {
          ...TEST_REF.properties,
          kind: { type: "string", enum: ["new", "rewritten", "removed", "merged", "weakened"] },
          mutation: MUTATION,
          catchers: { type: "array", items: TEST_REF, minItems: 1, description: "tests that must fail under the mutation" },
        },
        required: ["file", "test", "kind", "mutation", "catchers"],
        additionalProperties: false,
      },
    },
    proposal: {
      type: "object",
      properties: { summary: { type: "string" }, files: { type: "array", items: { type: "string" } }, estimateSec: { type: "number", minimum: 0 } },
      required: ["summary", "files", "estimateSec"],
      additionalProperties: false,
    },
    notes: { type: "string" },
  },
  required: ["outcome", "kind", "subject", "summary", "tests"],
  additionalProperties: false,
};

/** Rejects an answer whose proofs could not hold: a new or rewritten test must catch its own mutation, and a removed one cannot. */
export function acceptChange(answer: unknown): { value: ChangeAnswer } | { errors: string[] } {
  const a = answer as ChangeAnswer;
  const errors: string[] = [];
  if (a.outcome === "proposal" && !a.proposal) errors.push("a proposal outcome needs the proposal field: its summary, files and estimateSec");
  for (const t of a.tests) {
    const self = t.catchers.some((c) => c.file === t.file && c.test === t.test);
    if ((t.kind === "new" || t.kind === "rewritten") && !self) errors.push(`${t.file} "${t.test}" is ${t.kind}, so it must be one of its own catchers: it has to fail under its mutation`);
    if ((t.kind === "removed" || t.kind === "merged") && self) errors.push(`${t.file} "${t.test}" is ${t.kind}; its catchers must be other tests that still run`);
  }
  return errors.length ? { errors } : { value: a };
}

/** The candidate and the numbers it is measured against, as the session reads them. */
export function changePrompt({ candidate, baseline, flakesNote, measure }: { candidate: Candidate; baseline: Run[]; flakesNote: string; measure?: Measure }): string {
  const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
  return [
    "## Your candidate",
    "",
    `source: ${candidate.source}${candidate.section ? `, fast-tests section ${candidate.section}` : ""}`,
    "",
    candidate.text,
    "",
    "## The suite now",
    "",
    `baseline runs: ${baseline.map((r) => secs(r.wallMs)).join(", ")}${measure ? `; the last kept change measured ${secs(measure.candidateMedianMs)}` : ""}`,
    flakesNote,
  ].join("\n");
}

/** Runs the change session in `wt` and returns its answer, null when it gave none. */
export async function makeChange(rh: Pick<Rh, "session" | "rec">, { wt, candidate, prompt, base }: { wt: Wt; candidate: Candidate; prompt: string; base: string }) {
  const asked = await rh.session<ChangeAnswer>(meta, { cwd: wt.path, base, schema: CHANGE_SCHEMA, prompt, log: `${candidate.id}.change`, accept: acceptChange });
  return asked;
}

export const writeDiff = (rec: Rh["rec"], name: string, diff: string) => {
  const file = rec.file(`${name}.diff`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, diff);
  return file;
};
