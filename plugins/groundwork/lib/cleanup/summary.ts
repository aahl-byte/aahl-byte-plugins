// A cleanup round's summary.md: the report's sections, the triage, the plan and each item's outcome.
import { MINUTE } from "../rh.ts";
import type { Rh } from "../types.ts";
import type { CleanupCache, CleanupLine } from "./types.ts";

export function cleanupSummary({ round }: Pick<Rh, "round">, { report, triage, plan, items }: CleanupCache): string {
  const outcomes = Object.values(items);
  const out = [`# Cleanup ${round}`, ""];
  if (report) out.push(`report at ${report.head ?? "(no head)"}: ${report.items.length} items (${Object.entries(report.sections).map(([k, s]) => `${k} ${s.count}`).join(", ")})`);
  if (triage) {
    const real = triage.items.filter((t) => t.verdict === "real");
    const pedantic = triage.items.length - real.length;
    out.push(`triage: ${real.length} real (${real.filter((t) => t.question).length} waiting on a question), ${pedantic} pedantic`);
  }
  out.push("");
  if (plan) out.push("## Plan", "", ...plan.map((p, i) => `${i + 1}. \`${p.id}\` ${p.item.title}: ${p.plan}`), "");
  const questions = triage?.items.filter((t) => t.question) ?? [];
  if (questions.length) out.push("## Waiting on a question", "", ...questions.map((t) => `- \`${t.id}\`: ${t.question}`), "");
  if (outcomes.length) {
    out.push("## Outcomes", "", "| item | outcome | gate | verdict | PR | clean $ | eval $ | minutes |", "|---|---|---|---|---|---|---|---|");
    out.push(...outcomes.map(outcomeRow), "");
  }
  return out.join("\n");
}

/** One item's row in the outcomes table, with the cleaner's and evaluator's cost and their minutes together. */
function outcomeRow(o: CleanupLine): string {
  const clean = o.clean?.session;
  const evaluate = o.evaluate?.session;
  const gate = o.gate ? (o.gate.pass ? "pass" : "fail") : "-";
  const minutes = ((clean?.durationMs ?? 0) + (evaluate?.durationMs ?? 0)) / MINUTE;
  const cost = (usd: number | null | undefined) => usd?.toFixed(2) ?? "-";
  return `| \`${o.item}\` | ${o.outcome} | ${gate} | ${o.evaluate?.verdict ?? "-"} | ${o.pr ?? "-"} | ${cost(clean?.costUsd)} | ${cost(evaluate?.costUsd)} | ${minutes.toFixed(1)} |`;
}
