// The optimizer's backlog: the baseline's flaky tests first, since a flaky suite makes every keep decision noise, then
// the backlog file's items, then the baseline's profile findings in fast-tests order.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { profile } from "../../lib/tests/profile.ts";
import { latestAt } from "../../lib/tests/suites.ts";
import { readTimeline } from "../../lib/tests/timeline.ts";
import type { SuiteName } from "../../lib/types.ts";
import type { Candidate, Flake, Run } from "../../lib/optimize/types.ts";

export const meta = {
  id: "optimize.candidates",
  why: "Orders what the optimizer tries by what makes the suite trustworthy first and cheapest-layer first after.",
  effects: [],
};

const id = (source: string, text: string) => `${source}-${crypto.createHash("sha256").update(text).digest("hex").slice(0, 8)}`;

export function candidates({ wt, baselineShort, suites, flakes, backlog }: { wt: string; baselineShort: string; suites: SuiteName[]; flakes: Flake[]; backlog?: string }): Candidate[] {
  const out: Candidate[] = [];
  if (flakes.length) {
    const text = ["Make these flaky tests pass every time, by fixing the race or the shared state behind each, never by retrying, skipping or raising a timeout:", ...flakes.map((f) => `- ${f.file ?? "?"} "${f.test}" (${f.count} of ${f.runs} runs): ${f.failure}`)].join("\n");
    out.push({ id: id("flakes", text), source: "flakes", section: 5, text });
  }
  for (const item of backlogItems(backlog)) out.push({ id: id("backlog", item), source: "backlog", section: null, text: item });
  const findings = suites.flatMap((suite) => {
    const run = latestAt(wt, suite, baselineShort);
    return run ? profile(readTimeline(path.join(run.runDir, "timeline.jsonl"))).findings.map((f) => ({ ...f, suite })) : [];
  });
  for (const f of findings.sort((a, b) => a.step - b.step)) {
    const text = `${f.suite}: ${f.saw}\nfix: ${f.fix}`;
    out.push({ id: id("profile", text), source: "profile", section: f.step, text });
  }
  return out;
}

/** A backlog file's items: each list item or paragraph, headings left out. */
function backlogItems(file?: string): string[] {
  if (!file) return [];
  const text = fs.readFileSync(file, "utf8");
  const items: string[] = [];
  let current: string[] = [];
  const flush = () => (current.length && items.push(current.join(" ").trim()), (current = []));
  for (const line of text.split("\n")) {
    if (/^\s*#/.test(line) || !line.trim()) flush();
    else if (/^\s*([-*]|\d+[.)])\s+/.test(line)) (flush(), current.push(line.replace(/^\s*([-*]|\d+[.)])\s+/, "")));
    else current.push(line.trim());
  }
  flush();
  return items;
}

/** Each test that failed in some runs or passed only on a retry, with its first failure and how often. */
export function flakesIn(runs: Run[]): Flake[] {
  const seen = new Map<string, Flake>();
  for (const run of runs) {
    const here = new Set<string>();
    for (const f of [...run.failed.map((f) => ({ ...f })), ...run.flaky.map((f) => ({ ...f, message: "passed only on a retry" }))]) {
      const key = `${f.suite}\0${f.file}\0${f.test}`;
      if (here.has(key)) continue;
      here.add(key);
      const prev = seen.get(key);
      seen.set(key, { suite: f.suite, test: f.test, file: f.file, failure: prev?.failure ?? f.message, count: (prev?.count ?? 0) + 1, runs: runs.length });
    }
  }
  return [...seen.values()].map((f) => ({ ...f, runs: runs.length })).sort((a, b) => b.count - a.count);
}
