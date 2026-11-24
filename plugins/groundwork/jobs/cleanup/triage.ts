// Judges each report item real or pedantic, and plans each real fix.
import { fromAnswer, triageSchema, validateTriage } from "../../lib/cleanup/triage.ts";
import type { JobMeta, Rh } from "../../lib/types.ts";
import type { Report, Triage } from "../../lib/cleanup/types.ts";

export const meta = {
  id: "cleanup.triage",
  why: "Decides which report items are real and plans each fix.",
  effects: [],
  brief: "cleanup-triage",
  session: { tools: ["Read", "Grep", "Glob"], model: "opus", effort: "high", timeoutMin: 90 },
} satisfies JobMeta;

/** One read-only session in the checkout; a triage that fails validation gets one fresh session told why. */
export async function triageReport(
  rh: Pick<Rh, "round" | "rec" | "session">,
  { report, checkout, base }: { report: Report; checkout: string; base: string }
): Promise<Triage> {
  const { answer, session } = await rh.session(meta, {
    cwd: checkout,
    schema: triageSchema(report),
    prompt: [
      "## This round",
      "",
      `The report is ${rh.rec.file("report.md")}, with every field in ${rh.rec.file("report.json")}.`,
      `The current directory is a read-only checkout of ${base} at ${report.head}. Return the triage as structured output.`,
    ].join("\n"),
    accept(a) {
      const candidate = fromAnswer(a, report);
      const errors = validateTriage(candidate, report);
      return errors.length ? { errors } : { value: candidate as Triage };
    },
  });
  return { round: rh.round, head: report.head, items: answer.items, session };
}
