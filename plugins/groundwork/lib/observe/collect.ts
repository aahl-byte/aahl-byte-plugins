// Collects misses from each source that has a reader into the observation ledger, never appending a key twice.
import fs from "node:fs";
import path from "node:path";
import { appendNew, happenedSince, ledgerFile, type Source } from "./ledger.ts";
import { requestLedgerPath, requestMisses } from "./requests.ts";
import { todoMisses } from "./todo.ts";
import type { Observation } from "../tune/types.ts";

/** What collect did for one source: appended new misses, found nothing to read, or left it to another writer. */
export type Collected =
  | { source: Source; found: number; added: number }
  | { source: Source; missing: string }
  | { source: Source; skipped: string };

/** A source's misses, or the place it looked and found nothing. */
type Read = { misses: Observation[] } | { missing: string };

const READERS: Partial<Record<Source, (main: string, env: NodeJS.ProcessEnv) => Read>> = {
  todo: (main) => {
    const store = path.join(main, ".TODO");
    return fs.existsSync(store) ? { misses: todoMisses(store) } : { missing: `no .TODO store at ${store}` };
  },
  requests: (main, env) => {
    const ledger = requestLedgerPath(env);
    return fs.existsSync(ledger) ? { misses: requestMisses(ledger, main) } : { missing: `no agent-tools ledger at ${ledger}` };
  },
};

/** Why collect reads nothing for each source without a reader. */
const NOT_READ: Partial<Record<Source, string>> = {
  gate: "appended by the gate",
  reviews: "appended by a pipeline's harness",
  cleanup: "appended by the cleanup round",
  transcripts: "not collected: spotting a correction in a transcript takes judgement",
  audits: "appended by a pipeline's run audits",
};

/** Collects each source in turn into `<main>/.groundwork/observations/<source>.jsonl`. */
export function collect(main: string, sources: Source[], { since, env = process.env }: { since: Date | null; env?: NodeJS.ProcessEnv }): Collected[] {
  return sources.map((source) => {
    const reader = READERS[source];
    if (!reader) return { source, skipped: NOT_READ[source] ?? "not collected" };
    const read = reader(main, env);
    if ("missing" in read) return { source, missing: read.missing };
    const misses = read.misses.filter(happenedSince(since));
    return { source, found: misses.length, added: appendNew(ledgerFile(main, source), misses) };
  });
}

export function describeCollected(c: Collected): string {
  if ("skipped" in c) return `${c.source}: ${c.skipped}`;
  if ("missing" in c) return `${c.source}: ${c.missing}`;
  return `${c.source}: ${c.added} new of ${c.found} found`;
}
