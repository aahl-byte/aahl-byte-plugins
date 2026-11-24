// Orders the real items for cleaning.
import { cleaningList } from "../../lib/cleanup/triage.ts";
import type { JobMeta } from "../../lib/types.ts";
import type { CleanupLine, PlanEntry, Report, Triage } from "../../lib/cleanup/types.ts";

export const meta = {
  id: "cleanup.plan",
  why: "Lists the real items in rank order, narrowed to the ones asked for.",
  effects: [],
} satisfies JobMeta;

/** The real items in rank order, or only the ids in `only`. */
export const planItems = ({ triage, report, only }: { triage: Triage; report: Report; only: string[] }): PlanEntry[] => cleaningList(triage, report, only?.length ? only : undefined);

/** The start of an item's runs.jsonl line: which item it is. */
export const line = (entry: PlanEntry): CleanupLine => ({
  item: entry.id,
  kind: entry.item.kind,
  title: entry.item.title,
  size: entry.item.size,
  triage: { verdict: entry.verdict, reason: entry.reason, plan: entry.plan },
});
