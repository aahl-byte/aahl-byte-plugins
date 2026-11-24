// Writes the PR's subject and body for one class.
import { job } from "../../lib/harness.mjs";
import { commitSubject } from "../../lib/rh.mjs";

export const meta = {
  id: "tune.describe",
  why: "Tells the reviewer which misses a fix came from, which kind of fix it is and how it was proven.",
  needs: ["cls", "build"],
  gives: "change",
  effects: [],
};

export default job({
  ...meta,
  async run(env, { cls, build }) {
    const changes = build.changes ?? [];
    return {
      subject: commitSubject(build.subject, `chore(rules): ${cls.summary}`),
      bullets: changes,
      body: [
        `- converting \`${cls.id}\`: ${cls.summary}`,
        `- choosing ${cls.fix.kind}: ${cls.fix.why}`,
        ...changes.map((c) => `- ${c}`),
        `- proving: ${build.proof}`,
        `- drawing on ${cls.observations.length} observations: ${cls.observations.map((k) => `\`${k}\``).join(", ")}`,
      ].join("\n"),
    };
  },
});
