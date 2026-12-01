// Turns the evaluator's evidenced findings into observations, whatever the verdict.
import fs from "node:fs";
import path from "node:path";
import { ledgerFile } from "../../lib/observe/ledger.ts";
import type { JobMeta } from "../../lib/types.ts";
import { isEvidenced } from "./evaluate.ts";
import type { CleanupLine, Finding } from "../../lib/cleanup/types.ts";

export const meta = {
  id: "cleanup.observe-findings",
  why: "Sends each evidenced evaluator finding to the tune harness, so a mistake cleaners repeat becomes a fix.",
  effects: ["appends:<store>/observations/cleanup.jsonl"],
} satisfies JobMeta;

/** Appends each evidenced evaluator finding to cleanup.jsonl and returns the observations written. */
export function observeFindings({ logs, repo }: { logs: CleanupLine[]; repo: string }) {
  const lines = logs
    .flatMap((o) => {
      const findings: Finding[] = o.evaluate?.answer?.findings ?? [];
      return findings
        .filter(isEvidenced)
        .map((f, n) => ({
          at: o.finished,
          source: "cleanup",
          key: `cleanup:${o.round}:${o.item}:${n + 1}`,
          ...(o.file ? { file: o.file } : {}),
          what: f.claim,
          evidence: f.evidence,
          ref: { round: o.round, item: o.item, pr: o.pr },
        }));
    });
  if (lines.length) {
    const file = ledgerFile(repo, "cleanup");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, lines.map((l) => JSON.stringify(l) + "\n").join(""));
  }
  return lines;
}
