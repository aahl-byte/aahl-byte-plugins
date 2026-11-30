// Writes the PR's subject and body for one class.
import { commitSubject } from "../../lib/rh.ts";
import type { Change, JobMeta } from "../../lib/types.ts";
import type { BuildAnswer, MistakeClass } from "../../lib/tune/types.ts";

export const meta = {
  id: "tune.describe",
  why: "Tells the reviewer which misses a fix came from, which kind of fix it is and how it was proven.",
  effects: [],
} satisfies JobMeta;

/** What ship commits and opens for one class; the subject falls back to the class summary when the session's is not conventional. */
export function describe(cls: MistakeClass, built: BuildAnswer): Change {
  const changes = built.changes ?? [];
  return {
    subject: commitSubject(built.subject, `chore(rules): ${cls.summary}`),
    bullets: changes,
    body: [
      `- converting \`${cls.id}\`: ${cls.summary}`,
      `- choosing ${cls.fix.kind}: ${cls.fix.why}`,
      ...changes.map((c) => `- ${c}`),
      `- proving: ${built.proof}`,
      `- drawing on ${cls.observations.length} observations: ${cls.observations.map((k) => `\`${k}\``).join(", ")}`,
    ].join("\n"),
  };
}
