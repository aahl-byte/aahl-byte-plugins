// Judges each report item real or pedantic, and plans each real fix.
import { sessionJob } from "../../lib/harness.mjs";
import { fromAnswer, triageSchema, validateTriage } from "../../lib/cleanup/triage.mjs";

export const meta = {
  id: "cleanup.triage",
  why: "Decides which report items are real and plans each fix.",
  needs: ["report", "checkout", "base", "round"],
  gives: "triage",
  effects: [],
  brief: "cleanup-triage",
  session: { tools: ["Read", "Grep", "Glob"], model: "opus", effort: "high", timeoutMin: 90 },
};

export default sessionJob({
  ...meta,
  cwd: ({ checkout }) => checkout,
  schema: ({ report }) => triageSchema(report),
  prompt: ({ report, base }, { rec }) =>
    [
      "## This round",
      "",
      `The report is ${rec.file("report.md")}, with every field in ${rec.file("report.json")}.`,
      `The current directory is a read-only checkout of ${base} at ${report.head}. Return the triage as structured output.`,
    ].join("\n"),
  accept(answer, { report }) {
    const candidate = fromAnswer(answer, report);
    const errors = validateTriage(candidate, report);
    return errors.length ? { errors } : { value: candidate };
  },
  result: (answer, { report, round }, env, session) => ({ round, head: report.head, items: answer.items, session }),
});
