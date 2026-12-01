// The observation ledger: one JSON-lines file per source in the project store's observations/.
import fs from "node:fs";
import path from "node:path";
import { storePath } from "../store.ts";
import type { Observation } from "../tune/types.ts";

export type Source = Observation["source"];

export const SOURCES: Source[] = ["gate", "todo", "requests", "reviews", "transcripts", "cleanup"];

export const isSource = (s: string): s is Source => (SOURCES as string[]).includes(s);

/** A source's ledger file, for any checkout of the repo. */
export function ledgerFile(checkout: string, source: Source): string {
  return storePath(checkout, "observations", `${source}.jsonl`);
}

/** Appends each miss whose key the file doesn't hold yet; returns how many were appended. */
export function appendNew(file: string, misses: Observation[]): number {
  const seen = new Set(readLedger(file).observations.map((o) => o.key));
  const fresh = misses.filter((o) => !seen.has(o.key) && seen.add(o.key));
  if (!fresh.length) return 0;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, fresh.map((o) => `${JSON.stringify(o)}\n`).join(""));
  return fresh.length;
}

/** Every observation in one source file, and the line numbers that don't parse; an absent file holds none. */
export function readLedger(file: string): { observations: Observation[]; unreadable: number[] } {
  const observations: Observation[] = [];
  const unreadable: number[] = [];
  if (!fs.existsSync(file)) return { observations, unreadable };
  for (const [n, text] of fs.readFileSync(file, "utf8").split("\n").entries()) {
    if (!text.trim()) continue;
    try {
      observations.push(JSON.parse(text) as Observation);
    } catch {
      unreadable.push(n + 1);
    }
  }
  return { observations, unreadable };
}

/** Every observation in the named sources' files since the cutoff, newest first, and each `file:line` that doesn't parse. */
export function readObservations(main: string, sources: Source[], since: Date | null): { observations: Observation[]; unreadable: string[] } {
  const observations: Observation[] = [];
  const unreadable: string[] = [];
  for (const source of sources) {
    const file = ledgerFile(main, source);
    const read = readLedger(file);
    observations.push(...read.observations.filter(happenedSince(since)));
    unreadable.push(...read.unreadable.map((n) => `${path.basename(file)}:${n}`));
  }
  observations.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return { observations, unreadable };
}

/** Whether an observation happened at or after `since`; with no cutoff, every one does. */
export const happenedSince = (since: Date | null) => (o: Observation): boolean => since === null || Date.parse(o.at) >= since.getTime();
