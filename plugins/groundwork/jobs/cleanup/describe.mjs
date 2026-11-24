// Writes the PR's subject and body for one cleaned item.
import { job } from "../../lib/harness.mjs";
import { commitSubject } from "../../lib/rh.mjs";

export const meta = {
  id: "cleanup.describe",
  why: "Tells the evaluator and reviewer what was cleaned, why triage called it real and how behavior was kept.",
  needs: ["entry", "clean"],
  gives: "change",
  effects: [],
};

export default job({
  ...meta,
  async run(env, { entry, clean }) {
    const changes = clean.changes ?? [];
    return {
      subject: commitSubject(clean.subject, `refactor(cleanup): ${clean.subject || entry.item.title}`),
      bullets: changes,
      body: [
        `- cleaning \`${entry.id}\`: ${entry.item.title}`,
        `- triaged real: ${entry.reason}`,
        ...changes.map((c) => `- ${c}`),
        ...(clean.flags?.length ? [`- tuning flags: ${clean.flags.join(", ")}`] : []),
        `- keeping behavior: ${clean.behavior ?? "(cleaner gave no evidence)"}`,
      ].join("\n"),
    };
  },
});
