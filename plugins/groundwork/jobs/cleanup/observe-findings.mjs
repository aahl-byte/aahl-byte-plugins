// Turns the evaluator's evidenced findings into observations, whatever the verdict.
import fs from "node:fs";
import path from "node:path";
import { job } from "../../lib/harness.mjs";

export const meta = {
  id: "cleanup.observe-findings",
  why: "Sends each evidenced evaluator finding to the tune harness, so a mistake cleaners repeat becomes a fix.",
  needs: ["outcomes", "plan", "repo"],
  gives: "findings",
  effects: ["appends:.groundwork/observations/cleanup.jsonl"],
};

export default job({
  ...meta,
  async run(env, { outcomes, plan, repo }) {
    const lines = outcomes
      .filter((o) => o.evaluate?.findings?.length)
      .flatMap((o) => {
        const file = plan.find((p) => p.id === o.item)?.item.files[0];
        return o.evaluate.findings
          .filter((f) => f?.evidence?.detail?.trim())
          .map((f, n) => ({
            at: o.finished,
            source: "cleanup",
            key: `cleanup:${o.round}:${o.item}:${n + 1}`,
            ...(file ? { file } : {}),
            what: f.claim,
            evidence: f.evidence,
            ref: { round: o.round, item: o.item, pr: o.pr },
          }));
      });
    if (lines.length) {
      const dir = path.join(repo, ".groundwork", "observations");
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(path.join(dir, "cleanup.jsonl"), lines.map((l) => JSON.stringify(l) + "\n").join(""));
    }
    return lines;
  },
});
