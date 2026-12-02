// Records each gate failure in the project store's observations/gate.jsonl, once per key.
import fs from "node:fs";
import path from "node:path";
import { git } from "../checkout.ts";
import { tail } from "../rh.ts";
import { ledgerFile, originFromEnv } from "../observe/ledger.ts";
import type { CheckReport } from "./check.ts";

const MAX_WHAT = 300;
/** How many of a failure's last lines its observation keeps, so a class can be traced to what the command said. */
const OUTPUT_LINES = 20;

/** Appends a line per failure whose key is not in the ledger yet, and returns how many it appended. */
export function observeFailures(checkout: string, report: CheckReport, at: Date): number {
  const file = ledgerFile(checkout, "gate");
  const known = new Set(
    fs.existsSync(file)
      ? fs
          .readFileSync(file, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => (JSON.parse(l) as { key: string }).key)
      : [],
  );
  const branch = git(checkout, ["branch", "--show-current"]);
  const sha = git(checkout, ["rev-parse", "--short", "HEAD"]);
  const origin = originFromEnv();
  const lines: string[] = [];
  for (const f of report.steps.flatMap((s) => s.failures ?? [])) {
    const key = `gate:${sha ?? "worktree"}:${f.rule}${f.file ? `:${f.file}` : ""}${f.line ? `:${f.line}` : ""}`;
    if (known.has(key)) continue;
    known.add(key);
    const what = f.message.split("\n")[0].slice(0, MAX_WHAT);
    const outputTail = f.message.includes("\n") ? tail(f.message, OUTPUT_LINES) : undefined;
    lines.push(JSON.stringify({ at: at.toISOString(), source: "gate", key, ...(branch ? { branch } : {}), ...(sha ? { sha } : {}), ...(f.file ? { file: f.file } : {}), ...(f.line ? { line: f.line } : {}), rule: f.rule, what, fix: f.fix, ...(outputTail ? { outputTail } : {}), ...(origin ? { ref: { origin } } : {}) }));
  }
  if (lines.length) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${lines.join("\n")}\n`);
  }
  return lines.length;
}
