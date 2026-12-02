// The optimizer's report: before and after, each kept change with its proofs and audit, what was dropped and why,
// the app-code proposals, the config changes the branch can't carry, the flaky tests, and the next largest cost.
import type { Config, Rh } from "../../lib/types.ts";
import type { Candidate, ConfigChange, OptimizeCache, OptimizeReport } from "../../lib/optimize/types.ts";
import type { SuiteName } from "../../lib/types.ts";
import { flakesIn } from "./candidates.ts";

export const meta = {
  id: "optimize.report",
  why: "Writes what the round did as JSON for the program that launched it and as Markdown for the person who decides on its branch.",
  effects: ["writes:<round>/report.json", "writes:<round>/report.md"],
};

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

export function buildReport({ cache, suite, base, branch }: { cache: OptimizeCache; suite: SuiteName; base: string; branch: string }): OptimizeReport {
  const before = (cache.baseline ?? []).map((r) => r.wallMs);
  const last = cache.changes.at(-1)?.measure.candidate.map((r) => r.wallMs) ?? before;
  const tried = new Set(cache.done);
  const nextCandidate: Candidate | undefined = (cache.candidates ?? []).find((c) => !tried.has(c.id));
  return {
    suite,
    base,
    branch,
    outcome: cache.changes.length ? "improved" : "nothing-worth-doing",
    before: { wallMs: median(before), runsMs: before },
    after: { wallMs: median(last), runsMs: last },
    changes: cache.changes,
    dropped: cache.dropped,
    proposals: cache.proposals,
    configChanges: cache.configChanges,
    flakes: flakesIn(cache.runs),
    next: nextCandidate ? { candidate: nextCandidate.text, costMs: null } : null,
  };
}

/** Each removed spec file a route in gate.relatedTest.routes still names, which the store's config must drop. */
export function routeChanges(cfg: Config, removed: string[]): ConfigChange[] {
  const routes = cfg.gate?.relatedTest?.routes ?? {};
  return Object.entries(routes).flatMap(([route, specs]) =>
    specs.filter((s) => removed.includes(s)).map((s) => ({ key: `gate.relatedTest.routes["${route}"]`, change: `drop ${s}, which the branch removes` })),
  );
}

export function reportMarkdown(r: OptimizeReport): string {
  const secs = (ms: number | null) => (ms === null ? "unmeasured" : `${(ms / 1000).toFixed(1)}s`);
  const out = [
    `# Test optimizer: ${r.suite} on ${r.branch}`,
    "",
    `**${r.outcome === "improved" ? `${secs(r.before.wallMs - r.after.wallMs)} faster` : "Nothing worth doing"}:** ${secs(r.before.wallMs)} before, ${secs(r.after.wallMs)} after, both suites summed, median of ${r.before.runsMs.length} and ${r.after.runsMs.length} runs. Base ${r.base}.`,
    "",
    "## Changes",
    "",
  ];
  if (!r.changes.length) out.push("None kept.", "");
  for (const c of r.changes) {
    out.push(`### ${c.subject} (${c.commit.slice(0, 8)})`, "", c.summary, "", `- **Saved:** ${secs(c.savedMs)}; ${c.measure.why}.`, `- **Auditor:** ${c.auditorVerdict} after ${c.rounds} round${c.rounds === 1 ? "" : "s"}.`);
    for (const p of c.mutations) out.push(`- **Proof:** ${p.test.file} "${p.test.test}" (${p.kind}): ${p.mutation.file} ${JSON.stringify(p.mutation.find)} -> ${JSON.stringify(p.mutation.replace)}, caught by ${p.failedTest}.`);
    out.push("");
  }
  out.push("## Dropped", "");
  if (!r.dropped.length) out.push("None.");
  for (const d of r.dropped) out.push(`- **${d.candidate.text.split("\n")[0].slice(0, 120)}:** ${d.reason}`);
  out.push("", "## Proposals (app code, not on the branch)", "");
  if (!r.proposals.length) out.push("None.");
  for (const p of r.proposals) out.push(`- **${p.summary}** (${p.files.join(", ")}): estimated ${p.estimateSec}s, measured ${secs(p.savedMs)}${p.patch ? `; patch ${p.patch}` : ""}`);
  if (r.configChanges.length) out.push("", "## Config changes the branch can't carry", "", ...r.configChanges.map((c) => `- ${c.key}: ${c.change}`));
  out.push("", "## Flaky tests", "");
  if (!r.flakes.length) out.push("None seen.");
  for (const f of r.flakes) out.push(`- ${f.suite} ${f.file ?? "?"} "${f.test}": ${f.count} of ${f.runs} runs; ${f.failure}`);
  out.push("", "## Next largest cost", "", r.next ? r.next.candidate : "Every candidate was tried.");
  return out.join("\n") + "\n";
}
