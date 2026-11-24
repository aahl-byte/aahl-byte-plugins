// A cleanup round's summary.md: the report's sections, the triage, the plan and each item's outcome.
import { MINUTE } from "../rh.ts";
import type { Rh } from "../types.ts";
import type { CleanupLine, PlanEntry, Report, Triage } from "./types.ts";

export function cleanupSummary(values: Record<string, unknown>, { round }: Rh): string {
  const { report, triage, plan, outcomes = [] } = values as { report?: Report; triage?: Triage; plan?: PlanEntry[]; outcomes?: CleanupLine[] };
  const out = [`# Cleanup ${round}`, ""];
  if (report) out.push(`report at ${report.head ?? "(no head)"}: ${report.items.length} items (${Object.entries(report.sections).map(([k, s]) => `${k} ${s.count}`).join(", ")})`);
  if (triage) {
    const count = (verdict: string) => triage.items.filter((t) => t.verdict === verdict).length;
    out.push(`triage: ${count("real")} real (${triage.items.filter((t) => t.question).length} waiting on a question), ${count("pedantic")} pedantic`);
  }
  out.push("");
  if (plan) out.push("## Plan", "", ...plan.map((p, i) => `${i + 1}. \`${p.id}\` ${p.item.title}: ${p.plan}`), "");
  const questions = triage?.items.filter((t) => t.question) ?? [];
  if (questions.length) out.push("## Waiting on a question", "", ...questions.map((t) => `- \`${t.id}\`: ${t.question}`), "");
  if (outcomes.length) {
    out.push("## Outcomes", "", "| item | outcome | gate | verdict | PR | clean $ | eval $ | minutes |", "|---|---|---|---|---|---|---|---|");
    for (const o of outcomes) {
      const clean = o.clean?.session;
      const evaluate = o.evaluate?.session;
      const minutes = ((clean?.durationMs ?? 0) + (evaluate?.durationMs ?? 0)) / MINUTE;
      out.push(
        `| \`${o.item}\` | ${o.outcome} | ${o.gate ? (o.gate.pass ? "pass" : "fail") : "-"} | ${o.evaluate?.verdict ?? "-"} | ${o.pr ?? "-"} | ${clean?.costUsd?.toFixed(2) ?? "-"} | ${evaluate?.costUsd?.toFixed(2) ?? "-"} | ${minutes.toFixed(1)} |`
      );
    }
    out.push("");
  }
  return out.join("\n");
}
