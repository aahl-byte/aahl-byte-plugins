// Writes the PR's subject and body for one cleaned item.
import { commitSubject } from "../../lib/rh.ts";
import type { Change, JobMeta } from "../../lib/types.ts";
import type { CleanAnswer, PlanEntry } from "../../lib/cleanup/types.ts";

export const meta = {
  id: "cleanup.describe",
  why: "Tells the evaluator and reviewer what was cleaned, why triage called it real and how behavior was kept.",
  effects: [],
} satisfies JobMeta;

/** `{ subject, bullets, body }` for ship, from the plan item and the cleaner's answer. */
export function describe(entry: PlanEntry, cleaned: CleanAnswer): Change {
  const changes = cleaned.changes ?? [];
  return {
    subject: commitSubject(cleaned.subject, `refactor(cleanup): ${cleaned.subject || entry.item.title}`),
    bullets: changes,
    body: [
      `- cleaning \`${entry.id}\`: ${entry.item.title}`,
      `- triaged real: ${entry.reason}`,
      ...changes.map((c) => `- ${c}`),
      ...(cleaned.flags?.length ? [`- tuning flags: ${cleaned.flags.join(", ")}`] : []),
      `- keeping behavior: ${cleaned.behavior ?? "(cleaner gave no evidence)"}`,
    ].join("\n"),
  };
}
