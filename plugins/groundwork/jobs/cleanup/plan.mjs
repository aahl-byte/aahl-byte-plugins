// Orders the real items for cleaning.
import { cleaningList } from "../../lib/cleanup/triage.mjs";

export const meta = {
  id: "cleanup.plan",
  why: "Lists the real items in rank order, narrowed to the ones asked for.",
  effects: [],
};

/** The real items in rank order, or only the ids in `only`. */
export const planItems = ({ triage, report, only }) => cleaningList(triage, report, only?.length ? only : undefined);

/** An item's fields on its runs.jsonl line. */
export const line = (entry) => ({
  item: entry.id,
  kind: entry.item.kind,
  title: entry.item.title,
  size: entry.item.size,
  triage: { verdict: entry.verdict, reason: entry.reason, plan: entry.plan },
});
