// Orders the real items for cleaning.
import { order } from "../../lib/cleanup/triage.ts";
import type { JobMeta } from "../../lib/types.ts";
import type { CleanupLine, PlanEntry, Report, ReportItem, Triage } from "../../lib/cleanup/types.ts";

export const meta = {
  id: "cleanup.plan",
  why: "Lists the real items in rank order, each with its report item.",
  effects: [],
} satisfies JobMeta;

/** The real items with no open question, ranked first and then in triage order, each with its report item. */
export function planItems({ triage, report }: { triage: Triage; report: Report }): PlanEntry[] {
  const byId = new Map<string, ReportItem>(report.items.map((i) => [i.id, i]));
  return triage.items
    .map((t, n) => ({ ...t, n }))
    .filter((t) => t.verdict === "real" && !t.question)
    .sort((a, b) => order(a) - order(b) || a.n - b.n)
    .map(({ n, ...t }) => ({ ...t, item: byId.get(t.id) as ReportItem }));
}

/** The start of an item's runs.jsonl line: which item it is. */
export const line = (entry: PlanEntry): CleanupLine => ({
  item: entry.id,
  kind: entry.item.kind,
  title: entry.item.title,
  size: entry.item.size,
  ...(entry.item.files[0] ? { file: entry.item.files[0] } : {}),
  triage: { verdict: entry.verdict, reason: entry.reason, plan: entry.plan },
});
